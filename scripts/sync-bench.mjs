#!/usr/bin/env node
// 同步官方帕累托基准快照：支持本地 data.js、Artificial Analysis API v2，以及可选 OpenRouter 公开价目核对。
import { parseArgs } from 'node:util'
import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

const help = `sync-bench.mjs · 更新 data/bench.json 评测与 API 基准费用快照

  node scripts/sync-bench.mjs --source local [--input PATH] [--check] [--dry-run]
  AA_API_KEY=... node scripts/sync-bench.mjs --source aa [--endpoint URL] [--dry-run]
  node scripts/sync-bench.mjs --openrouter-check

  --source            local | aa（默认 local）
  --input             本地 data.js 路径（默认读取 ../ModelHarnessBench/dev/model-harness-bench/reorg/kit/data.js）
  --endpoint          自定义 Artificial Analysis API v2 模型端点
  --openrouter-check  从 OpenRouter 公开 API 拉取当前标价并与本地目录核对
  --check             核对当前 data/bench.json 是否与源一致
  --dry-run           仅打印变更摘要，不写入文件
  --help              查看说明
`

const target = new URL('../data/bench.json', import.meta.url)
const defaultLocalSource = new URL('../../ModelHarnessBench/dev/model-harness-bench/reorg/kit/data.js', import.meta.url)
const DEFAULT_AA_ENDPOINTS = [
  'https://artificialanalysis.ai/api/v2/data/llms/models',
  'https://artificialanalysis.ai/api/v2/language/models'
]

function formatBench(snapshot) {
  return (
    JSON.stringify(snapshot, null, 2).replace(
      /\[\n {10}"([^"\n]+)",\n {10}(.*?),\n {10}(.*?),\n {10}(.*?),\n {10}(.*?)\n {8}\]/g,
      '["$1", $2, $3, $4, $5]'
    ) + '\n'
  )
}

async function fetchJSON(url, headers = {}) {
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:') throw new Error('远程同步仅支持 https URL')
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(20_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status} (${parsed.hostname})`)
  return res.json()
}

function parseModelName(rawName) {
  const match = /^(.+?)(?: \(([^()]+)\))?$/.exec(String(rawName ?? '').trim())
  if (!match) return null
  return [match[1], match[2] ?? null]
}

async function syncLocal(inputPath) {
  const original = await readFile(inputPath || defaultLocalSource, 'utf8')
  const json = original.trim().match(/^const\s+DATA\s*=\s*(\{.*\});?$/s)
  if (!json) throw new Error('数据文件需要是单个 DATA 对象')
  const data = JSON.parse(json[1])
  const labels = {
    general: ['AA v5.1', 'AA_FULL', 'USD/task'],
    code: ['FrontierCode-AA 2.0', 'frontiercode-2-0', 'USD/suite'],
    terminal: ['Terminal-Bench 4.1', 'terminalbench-4-1', 'USD/suite'],
    reasoning: ['HLE-Diamond', 'hle-diamond', 'USD/suite']
  }
  const suites = {}
  for (const [key, [name, field, unit]] of Object.entries(labels)) {
    const raw = key === 'general' ? data.AA_FULL : data.AA_PB[field]
    if (!Array.isArray(raw) || !raw.length) throw new Error('缺少评测 ' + field)
    const rows = []
    const names = new Set()
    for (const r of raw) {
      const parsed = parseModelName(r.name)
      if (!parsed || names.has(r.name)) throw new Error('名称重复或格式未知 ' + r.name)
      names.add(r.name)
      if (!Number.isFinite(r.score) || r.score < 0 || r.score > 100) throw new Error('得分异常 ' + r.name)
      if ([r.cost, r.time].some((v) => v !== null && (!Number.isFinite(v) || v < 0))) {
        throw new Error('费用或时间异常 ' + r.name)
      }
      rows.push([parsed[0], parsed[1], r.score, r.cost, r.time])
    }
    suites[key] = { name, field, unit, rows }
  }
  return {
    date: '2026-12-22',
    source: 'dev/model-harness-bench/reorg/kit/data.js',
    sha256: createHash('sha256').update(original).digest('hex'),
    fields: ['model', 'effort', 'score', 'cost', 'minutesPerTask'],
    suites
  }
}

export function mapArtificialAnalysisPayload(payload, existing) {
  const list = Array.isArray(payload?.data) ? payload.data : Array.isArray(payload) ? payload : []
  if (!list.length) throw new Error('Artificial Analysis 响应为空')
  const generalRows = []
  const codeRows = []
  const terminalRows = []
  const reasoningRows = []
  const seen = new Set()

  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : null)
  for (const m of list) {
    const rawName = m?.name ?? m?.model_name
    const parsed = parseModelName(rawName)
    if (!parsed) continue
    const effort = m?.reasoning_effort ?? parsed[1] ?? null
    const idKey = parsed[0] + '|' + (effort ?? '')
    if (seen.has(idKey)) continue
    seen.add(idKey)
    const ev = m?.evaluations ?? {}
    const pr = m?.pricing ?? {}
    const generalScore = num(ev.artificial_analysis_intelligence_index ?? m?.intelligence_index)
    const codeScore = num(ev.frontiercode ?? ev.artificial_analysis_coding_index ?? m?.coding_index)
    const terminalScore = num(ev.terminalbench_hard ?? ev.terminalbench ?? ev.terminal_bench)
    const reasoningScore = num(ev.hle ?? ev.hle_diamond ?? ev.artificial_analysis_math_index)
    // 仅采纳单任务/整套任务成本字段；缺失时置 null，绝不用每百万 token 单价混充任务成本。
    const taskCost = num(m?.cost_per_task ?? pr.cost_per_task ?? ev.cost_per_task)
    const tps = num(m?.median_output_tokens_per_second)
    const timeMin = num(m?.minutes_per_task) ?? (tps && tps > 0 ? Number((2000 / tps / 60).toFixed(2)) : null)

    if (generalScore != null && generalScore >= 0 && generalScore <= 100) {
      generalRows.push([parsed[0], effort, generalScore, taskCost, timeMin])
    }
    if (codeScore != null && codeScore >= 0 && codeScore <= 100) {
      codeRows.push([parsed[0], effort, codeScore, num(ev.frontiercode_cost), timeMin])
    }
    if (terminalScore != null && terminalScore >= 0 && terminalScore <= 100) {
      terminalRows.push([parsed[0], effort, terminalScore, num(ev.terminalbench_cost), timeMin])
    }
    if (reasoningScore != null && reasoningScore >= 0 && reasoningScore <= 100) {
      reasoningRows.push([parsed[0], effort, reasoningScore, num(ev.hle_cost), timeMin])
    }
  }
  const sortDesc = (rows) => rows.sort((a, b) => b[2] - a[2])
  const suites = structuredClone(existing.suites)
  if (generalRows.length) suites.general = { ...suites.general, rows: sortDesc(generalRows) }
  if (codeRows.length) suites.code = { ...suites.code, rows: sortDesc(codeRows) }
  if (terminalRows.length) suites.terminal = { ...suites.terminal, rows: sortDesc(terminalRows) }
  if (reasoningRows.length) suites.reasoning = { ...suites.reasoning, rows: sortDesc(reasoningRows) }
  const today = new Date().toISOString().slice(0, 10)
  return {
    date: today,
    source: 'https://artificialanalysis.ai/api/v2',
    sha256: createHash('sha256').update(JSON.stringify(list)).digest('hex'),
    fields: ['model', 'effort', 'score', 'cost', 'minutesPerTask'],
    suites
  }
}

async function syncAA(endpoint) {
  const apiKey = process.env.AA_API_KEY
  if (!apiKey) throw new Error('同步 Artificial Analysis 需要设置环境变量 AA_API_KEY')
  const existing = JSON.parse(await readFile(target, 'utf8'))
  const urls = endpoint ? [endpoint] : DEFAULT_AA_ENDPOINTS
  let payload = null
  let lastErr = null
  for (const url of urls) {
    try {
      payload = await fetchJSON(url, { 'x-api-key': apiKey, accept: 'application/json' })
      break
    } catch (err) {
      lastErr = err
    }
  }
  if (!payload) throw lastErr ?? new Error('无法拉取 Artificial Analysis API')
  return mapArtificialAnalysisPayload(payload, existing)
}

async function checkOpenRouter() {
  const existing = JSON.parse(await readFile(target, 'utf8'))
  const payload = await fetchJSON('https://openrouter.ai/api/v1/models', { accept: 'application/json' })
  const models = Array.isArray(payload?.data) ? payload.data : []
  const benchNames = new Set(Object.values(existing.suites).flatMap((s) => s.rows.map((r) => r[0])))
  const matched = []
  for (const m of models) {
    const id = String(m?.id ?? '')
    const name = String(m?.name ?? '')
    const prompt1M = Number(m?.pricing?.prompt) * 1e6
    const completion1M = Number(m?.pricing?.completion) * 1e6
    if (!Number.isFinite(prompt1M) || !Number.isFinite(completion1M)) continue
    for (const bn of benchNames) {
      const norm = bn.toLowerCase().replace(/[^a-z0-9]+/g, '')
      if (
        id.toLowerCase().replace(/[^a-z0-9]+/g, '').includes(norm) ||
        name.toLowerCase().replace(/[^a-z0-9]+/g, '').includes(norm)
      ) {
        matched.push({
          model: bn,
          openrouterId: id,
          inputPer1M: Number(prompt1M.toFixed(3)),
          outputPer1M: Number(completion1M.toFixed(3))
        })
        break
      }
    }
  }
  console.log(
    JSON.stringify(
      {
        checkedAt: new Date().toISOString(),
        benchSnapshotDate: existing.date,
        openrouterTotal: models.length,
        matchedCount: matched.length,
        matched
      },
      null,
      2
    )
  )
}

async function main() {
  const { values: v } = parseArgs({
    strict: true,
    options: {
      source: { type: 'string', default: 'local' },
      input: { type: 'string' },
      endpoint: { type: 'string' },
      'openrouter-check': { type: 'boolean' },
      check: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      help: { short: 'h', type: 'boolean' }
    }
  })
  if (v.help) return console.log(help)
  if (v['openrouter-check']) return checkOpenRouter()
  if (!['local', 'aa'].includes(v.source)) throw new Error('未知 --source，可选 local 或 aa')

  const snapshot = v.source === 'aa' ? await syncAA(v.endpoint) : await syncLocal(v.input)
  const output = formatBench(snapshot)
  if (v.check) {
    const current = await readFile(target, 'utf8')
    if (output !== current) throw new Error('快照与源数据不一致，请核对版本后重新生成')
    console.log('OK', snapshot.date, snapshot.sha256.slice(0, 12))
    return
  }
  if (!v['dry-run']) await writeFile(target, output)
  console.log(
    JSON.stringify(
      {
        written: !v['dry-run'],
        date: snapshot.date,
        source: snapshot.source,
        sha256: snapshot.sha256.slice(0, 12),
        counts: Object.fromEntries(Object.entries(snapshot.suites).map(([k, s]) => [k, s.rows.length]))
      },
      null,
      2
    )
  )
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(JSON.stringify({ error: err.message }))
    process.exitCode = 1
  })
}
