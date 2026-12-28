#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { createReadStream } from 'node:fs'
import { discover, brief, overview, planMany } from './lib/service.mjs'
import { bench } from './lib/local.mjs'
import { findProjectDir } from './lib/policy.mjs'
import { classify, normalize, plan } from './lib/router.mjs'
import { dispatch } from './lib/dispatch.mjs'
import { clearCalibration } from './lib/calibration.mjs'
import { bundledPricing, pricingSummary } from './lib/pricing.mjs'
import { clearLogs, formatLogLine, readRecentLogs } from './lib/logger.mjs'

const help = `Frontier Route · 在 Orca 本机编排前将简单/中等/困难任务路由到帕累托三档代表点

  node cli.mjs scan      [--bench code] [--cost-view effective|api]
  node cli.mjs plan      [--level easy|medium|hard] [--bench general] [--mode auto] [--cost-view effective] [--json]
  node cli.mjs batch     [--file tasks.json | --stdin]
  node cli.mjs start     --spec-file <task.md|-> [--level medium] [--bench code]
  node cli.mjs calibrate [--reset] [--pool codex] [--json]
  node cli.mjs logs      [--limit 50] [--clear] [--json]

  --level      direct | easy | medium | hard  (兼容 routine = medium)
  --bench      general | code | terminal | reasoning
  --mode       auto | rules | quality | economy | speed
  --cost-view  effective | api  (默认 effective：固定套餐折算前沿，无限=$0)
  --no-cycle-balance  关闭本次周期余量调度（仅按静态帕累托前沿基准）
  --project    指定项目目录以读取 .frontier-route.json（默认自动向上查找）
  --source     both | orca | codexbar
  --config     指定策略 JSON，默认叠加 ~/.config/frontier-route/policy.json
  --generic    使用通用默认，忽略本机绑定、偏好与项目配置
  --exclude    忽略指定的 agent ID，以逗号分隔
  --min-score  质量下限 0 到 100
  --agent / --model / --effort   指定值优先，原样保留
  --file       batch 默认从 stdin 读取 JSON 数组，可指定文件路径或用 - 读取 stdin
  --spec-file  plan 和 start 从文件读取任务正文，用 - 读取 stdin，最多 256 KiB
  --reset      与 calibrate 连用，清除本地校准缓存（可配合 --pool 指定单个池）
  --json       显示结构化决策、原因和候选
  --help       查看用法

批量试排传入 1 至 32 项任务，最多 128 KiB，每项必填 level 和 bench。
  printf '%s\\n' '[{"level":"medium","bench":"code"}]' | node cli.mjs batch
batch 输出 JSON，退出码 0 表示完成，2 表示含暂缓项，1 表示错误。
仅 start 会在当前工作区创建 worker。
`
const print = (value) => console.log(JSON.stringify(value, null, 2))
const formatCost = (n) => (n == null ? '缺测' : n === 0 ? '$0 (无限)' : '$' + Number(n.toFixed(n < 1 ? 4 : 2)))

async function readInput(path, limitKiB) {
  const stream = path === '-' ? process.stdin : createReadStream(path)
  const chunks = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.length
    if (size > limitKiB * 1024) throw new Error(`输入不能超过 ${limitKiB} KiB`)
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text.trim()) throw new Error('输入不能为空')
  return text
}

async function readJobs(path) {
  const input = await readInput(path, 128)
  let jobs
  try {
    jobs = JSON.parse(input)
  } catch {
    throw new Error('批次输入应为 JSON 数组')
  }
  if (!Array.isArray(jobs) || jobs.length < 1 || jobs.length > 32)
    throw new Error('每批需要 1 至 32 项任务组成的 JSON 数组')
  for (const [index, job] of jobs.entries()) {
    try {
      if (!job?.level || !job.bench) throw new Error('需要 level 和 bench')
      normalize(job)
    } catch (err) {
      throw new Error(`第 ${index + 1} 项任务校验失败（${err.message}）`)
    }
  }
  return jobs
}

async function main() {
  const allowed = {
    scan: ['bench', 'cost-view'],
    plan: [
      'level',
      'bench',
      'mode',
      'cost-view',
      'no-cycle-balance',
      'agent',
      'model',
      'effort',
      'spec-file',
      'min-score',
      'exclude'
    ],
    start: [
      'level',
      'bench',
      'mode',
      'cost-view',
      'no-cycle-balance',
      'agent',
      'model',
      'effort',
      'spec-file',
      'min-score',
      'exclude'
    ],
    batch: ['file', 'stdin'],
    calibrate: ['reset', 'pool'],
    logs: ['limit', 'clear']
  }
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      ...Object.fromEntries(
        [...new Set([...Object.values(allowed).flat(), 'source', 'config', 'project'])]
          .filter((n) => !['reset', 'no-cycle-balance', 'clear', 'stdin'].includes(n))
          .map((n) => [n, { type: 'string' }])
      ),
      help: { short: 'h', type: 'boolean' },
      json: { type: 'boolean' },
      generic: { type: 'boolean' },
      reset: { type: 'boolean' },
      clear: { type: 'boolean' },
      stdin: { type: 'boolean' },
      'no-cycle-balance': { type: 'boolean' }
    }
  })
  const cmd = positionals[0] ?? 'plan'
  if (v.help) return console.log(help)
  if (positionals.length > 1 || !Object.hasOwn(allowed, cmd))
    throw new Error('未知命令，使用 --help 查看用法')
  const common = ['source', 'config', 'project', 'json', 'generic']
  if (Object.keys(v).some((k) => ![...common, ...allowed[cmd]].includes(k)))
    throw new Error('参数不适用于此命令')
  if (cmd === 'logs') {
    if (v.clear) {
      const res = await clearLogs()
      return v.json ? print(res) : console.log('已清空日志：' + res.file)
    }
    const res = await readRecentLogs({ limit: v.limit ? Number(v.limit) : 80 })
    if (v.json) return print(res)
    if (!res.entries.length) return console.log('暂无运行日志（' + res.file + '）。')
    for (const entry of res.entries) console.log(formatLogLine(entry))
    return
  }
  const projectDir = v.generic ? undefined : (v.project ?? (await findProjectDir(process.cwd())))
  const options = { path: v.config, generic: v.generic, source: v.source, projectDir }
  if (cmd === 'batch') {
    if (v.stdin && v.file != null) throw new Error('--stdin 和 --file 只能选择一个')
    if (v.file == null && !v.stdin && process.stdin.isTTY)
      throw new Error('请通过管道传入任务数组，或使用 --file 指定文件')
    const jobs = await readJobs(v.file ?? '-')
    const output = planMany(await discover(options), jobs)
    print(output)
    if (output.plans.some((p) => p.decision === 'hold')) process.exitCode = 2
    return
  }
  if (cmd === 'calibrate') {
    if (v.reset) {
      await clearCalibration(v.pool ?? null)
      print({ ok: true, cleared: v.pool ?? 'all' })
      return
    }
    const state = await discover(options)
    const summary = pricingSummary(state, state.pricingCatalog ?? bundledPricing)
    const report = {
      at: state.at,
      calibrationStatus: state.calibrationStatus,
      calibrationHint: state.calibrationHint,
      detectedPlans: state.detectedPlans,
      calibration: state.calibration,
      pools: summary.pools
    }
    if (v.json) return print(report)
    console.log('校准状态 · ' + state.calibrationStatus + (state.calibrationHint ? ' · ' + state.calibrationHint : ''))
    for (const [pool, p] of Object.entries(summary.pools)) {
      console.log(
        [
          pool,
          p.tierLabel,
          '系数 ' + (p.factor * 100).toFixed(2) + '%',
          p.weeklyApiEquivUSD != null ? '周等效 $' + p.weeklyApiEquivUSD : null,
          p.source + (p.observedPct ? ' (' + p.observedPct + '% 样本)' : '')
        ]
          .filter(Boolean)
          .join(' · ')
      )
    }
    return
  }
  if (cmd === 'start' && !v['spec-file']) throw new Error('start 需要 --spec-file')
  const input = v['spec-file'] != null ? await readInput(v['spec-file'], 256) : ''
  const req = input ? classify(input) : {}
  for (const key of ['level', 'bench', 'mode', 'agent', 'model', 'effort'])
    if (v[key] != null) req[key] = v[key]
  if (v['cost-view'] != null) req.costView = v['cost-view']
  if (v['no-cycle-balance']) req.cycleBalance = false
  if (v['min-score'] != null) req.minScore = v['min-score'].trim() ? Number(v['min-score']) : NaN
  if (v.exclude != null) req.exclude = v.exclude.split(',').map((id) => id.trim())
  const request = normalize(req)
  const state = await discover(options)
  if (cmd === 'scan') return print(overview(state, request.bench, state.at, request.costView))
  const result = plan(state, bench, request)
  if (cmd === 'start' && result.decision === 'worker') {
    const outcome = await dispatch(result, input)
    print({ plan: brief(result, 0), ...outcome })
    if (!outcome.ok) process.exitCode = 1
    return
  }
  if (cmd === 'start' || v.json)
    print({
      at: state.at,
      project: state.project?.dir ? { dir: state.project.dir, file: state.project.file } : null,
      calibrationStatus: state.calibrationStatus,
      calibrationHint: state.calibrationHint,
      issues: state.issues,
      ...brief(result, 32)
    })
  else {
    const r = result.route
    console.log(result.suite + ' · ' + result.scope + ' · ' + result.decision + ' · ' + result.reason)
    if (r) {
      console.log(result.args.join(' '))
      const apiNote =
        result.costView !== 'api' && r.apiCost != null
          ? ' (原 API ' + formatCost(r.apiCost) + ')'
          : ''
      console.log(
        [
          r.quota.status === 'unlimited' ? '无限额度' : '最低余量 ' + r.quota.remaining.toFixed(1) + '%',
          r.score == null
            ? '同档缺测'
            : r.score + ' 分 · ' + formatCost(r.cost) + apiNote + ' · ' + r.time + ' 分钟/题'
        ].join(' · ')
      )
    }
    if (state.calibrationHint) console.log('提示 · ' + state.calibrationHint)
    for (const x of result.blocked) console.log(x.pool + ' · ' + x.reason)
    for (const x of state.issues) console.error(x)
  }
  if (result.decision === 'hold') process.exitCode = 2
}

main().catch((err) => {
  console.error(
    JSON.stringify({
      error:
        err instanceof SyntaxError
          ? '输入格式错误'
          : err.code
            ? '请检查命令参数、输入文件或本地权限'
            : err.message
    })
  )
  process.exitCode = 1
})
