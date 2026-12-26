#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { readFile } from 'node:fs/promises'
import { discover, brief, overview, planMany } from './lib/service.mjs'
import { bench } from './lib/local.mjs'
import { findProjectDir } from './lib/policy.mjs'
import { classify, normalize, plan } from './lib/router.mjs'
import { dispatch } from './lib/dispatch.mjs'
import { setConnection } from './lib/connection.mjs'
import { clearCalibration } from './lib/calibration.mjs'
import { bundledPricing, pricingSummary } from './lib/pricing.mjs'
import { clearLogs, formatLogLine, readRecentLogs } from './lib/logger.mjs'

const help = `Frontier Route · 在 Orca 本机编排前将简单/中等/困难任务路由到帕累托三档代表点

  node cli.mjs scan      [--bench code] [--cost-view effective|api]
  node cli.mjs plan      [--level easy|medium|hard] [--bench general] [--mode auto] [--cost-view effective] [--json]
  node cli.mjs batch     --file tasks.json
  node cli.mjs start     --spec-file task.md [--level medium] [--bench code]
  node cli.mjs calibrate [--reset] [--pool codex] [--json]
  node cli.mjs logs      [--limit 50] [--clear] [--json]
  node cli.mjs mcp
  node cli.mjs connect | disconnect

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
  --spec-file  仅在本地识别任务类型，指定的 level 和 bench 优先
  --reset      与 calibrate 连用，清除本地校准缓存（可配合 --pool 指定单个池）
  --json       显示结构化决策、原因和候选
  --help       查看用法

仅 start 会创建 worker，目标为当前工作区。batch 的输入是任务对象数组。
connect 记录 MCP 入口路径，disconnect 移除本插件登记的入口。
`
const print = (value) => console.log(JSON.stringify(value, null, 2))
const formatCost = (n) => (n == null ? '缺测' : n === 0 ? '$0 (无限)' : '$' + Number(n.toFixed(n < 1 ? 4 : 2)))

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
    batch: ['file'],
    calibrate: ['reset', 'pool'],
    logs: ['limit', 'clear'],
    mcp: [],
    connect: [],
    disconnect: []
  }
  const { values: v, positionals } = parseArgs({
    allowPositionals: true,
    strict: true,
    options: {
      ...Object.fromEntries(
        [...new Set([...Object.values(allowed).flat(), 'source', 'config', 'project'])]
          .filter((n) => !['reset', 'no-cycle-balance', 'clear'].includes(n))
          .map((n) => [n, { type: 'string' }])
      ),
      help: { short: 'h', type: 'boolean' },
      json: { type: 'boolean' },
      generic: { type: 'boolean' },
      reset: { type: 'boolean' },
      clear: { type: 'boolean' },
      'no-cycle-balance': { type: 'boolean' }
    }
  })
  const cmd = positionals[0] ?? 'plan'
  if (v.help) return console.log(help)
  if (positionals.length > 1 || !Object.hasOwn(allowed, cmd))
    throw new Error('未知命令，使用 --help 查看用法')
  const common = ['scan', 'plan', 'batch', 'start', 'calibrate', 'logs'].includes(cmd)
    ? ['source', 'config', 'project', 'json', 'generic']
    : []
  if (Object.keys(v).some((k) => ![...common, ...allowed[cmd]].includes(k)))
    throw new Error('参数不适用于此命令')
  if (cmd === 'mcp') return (await import('./mcp.mjs')).serve()
  if (['connect', 'disconnect'].includes(cmd)) return print(await setConnection(cmd === 'connect'))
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
  if (cmd === 'calibrate') {
    if (v.reset) {
      await clearCalibration(v.pool ?? null)
      print({ ok: true, cleared: v.pool ?? 'all' })
      return
    }
    const state = await discover({ path: v.config, generic: v.generic, source: v.source, projectDir })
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
  const input = v['spec-file'] ? await readFile(v['spec-file'], 'utf8') : ''
  if (v['spec-file'] && (!input.trim() || Buffer.byteLength(input) > 256 * 1024))
    throw new Error('任务应非空且不超过 256 KiB')
  const req = input ? classify(input) : {}
  for (const key of ['level', 'bench', 'mode', 'agent', 'model', 'effort'])
    if (v[key] != null) req[key] = v[key]
  if (v['cost-view'] != null) req.costView = v['cost-view']
  if (v['no-cycle-balance']) req.cycleBalance = false
  if (v['min-score'] != null) req.minScore = v['min-score'].trim() ? Number(v['min-score']) : NaN
  if (v.exclude != null) req.exclude = v.exclude.split(',').map((id) => id.trim())
  const request = normalize(req)
  let jobs
  if (cmd === 'batch') {
    if (!v.file) throw new Error('batch 需要 --file')
    try {
      jobs = JSON.parse(await readFile(v.file, 'utf8'))
    } catch {
      throw new Error('批次文件应为 JSON 数组')
    }
    if (!Array.isArray(jobs) || jobs.length < 1 || jobs.length > 32)
      throw new Error('每批需要 1 至 32 项任务')
    jobs.forEach(normalize)
  }
  const state = await discover({ path: v.config, generic: v.generic, source: v.source, projectDir })
  if (cmd === 'scan') return print(overview(state, request.bench, state.at, request.costView))
  if (cmd === 'batch') {
    const output = planMany(state, jobs)
    print(output)
    if (output.plans.some((p) => p.decision === 'hold')) process.exitCode = 2
    return
  }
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
