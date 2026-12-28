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
import { englishMessage, englishReason } from './lib/messages.mjs'

const isZh = /^zh/i.test(process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || 'zh')
const t = (zh, en) => isZh ? zh : en
const message = (text) => isZh ? text : englishMessage(text)

const help = `Frontier Route · ${t('在 Orca 本机编排前将简单/中等/困难任务路由到帕累托三档代表点', 'Choose a model and reasoning effort for each local Orca task')}

  node cli.mjs scan      [--bench code] [--cost-view effective|api]
  node cli.mjs plan      [--spec-file <task.md|->] [--level easy|medium|hard] [--bench general] [--json]
  node cli.mjs batch     [--file tasks.json | --stdin]
  node cli.mjs start     --spec-file <task.md|-> [--level medium] [--bench code]
  node cli.mjs calibrate [--reset] [--pool codex] [--json]
  node cli.mjs logs      [--limit 50] [--clear] [--json]

  --level      direct | easy | medium | hard  (${t('兼容 routine = medium', 'routine is an alias for medium')})
  --bench      general | code | terminal | reasoning
  --mode       auto | rules | quality | economy | speed
  --cost-view  effective | scarcity | api  (${t('默认 effective，按套餐折算，无限额度计 $0', 'effective by default, unlimited routes cost $0')})
  --no-cycle-balance  ${t('关闭本次周期余量调度（仅按静态帕累托前沿基准）', 'Disable quota balancing for this run')}
  --project    ${t('指定项目目录以读取 .frontier-route.json（默认自动向上查找）', 'Directory containing .frontier-route.json (default searches upward)')}
  --source     both | orca | codexbar
  --config     ${t('指定策略 JSON，默认叠加 ~/.config/frontier-route/policy.json', 'Policy JSON file (default ~/.config/frontier-route/policy.json)')}
  --generic    ${t('使用通用默认，忽略本机绑定、偏好与项目配置', 'Use bundled defaults and skip local and project settings')}
  --exclude    ${t('忽略指定的 agent ID，以逗号分隔', 'Comma-separated agent IDs to skip')}
  --min-score  ${t('质量下限 0 到 100', 'Minimum benchmark score from 0 to 100')}
  --agent / --model / --effort   ${t('指定值优先，原样保留', 'Keep the specified values')}
  --file       ${t('batch 默认从 stdin 读取 JSON 数组，可指定文件路径或用 - 读取 stdin', 'Read a JSON array from a file or - for stdin (default)')}
  --spec-file  ${t('plan 和 start 从文件读取任务正文，用 - 读取 stdin，最多 256 KiB', 'Read task text for plan or start from a file or - for stdin (up to 256 KiB)')}
  --reset      ${t('与 calibrate 连用，清除本地校准缓存（可配合 --pool 指定单个池）', 'Clear calibration data. Use --pool to clear a single pool.')}
  --json       ${t('显示结构化决策、原因和候选', 'Show decisions, reasons and candidates as JSON')}
  --help       ${t('查看用法', 'Show this help')}

${t('批量试排传入 1 至 32 项任务，最多 128 KiB，每项必填 level 和 bench。', 'Pass 1 to 32 jobs per batch (up to 128 KiB). Each job requires level and bench.')}
  printf '%s\\n' '[{"level":"medium","bench":"code"}]' | node cli.mjs batch
${t('batch 输出 JSON，退出码 0 表示完成，2 表示含暂缓项，1 表示错误。', 'batch returns JSON. Exit code 0 means success, 2 means jobs on hold, and 1 means an error.')}
${t('仅 start 会在当前工作区创建 worker。', 'Only start creates a worker in the current workspace.')}
`
const print = (value) => console.log(JSON.stringify(value, null, 2))
const formatCost = (n) => {
  if (n == null) return t('缺测', 'N/A')
  if (n === 0) return t('$0 (无限)', '$0 (unlimited)')
  return '$' + Number(n.toFixed(n < 1 ? 4 : 2))
}

async function readInput(path, limitKiB) {
  const stream = path === '-' ? process.stdin : createReadStream(path)
  const chunks = []
  let size = 0
  for await (const chunk of stream) {
    size += chunk.length
    if (size > limitKiB * 1024)
      throw new Error(t(`输入不能超过 ${limitKiB} KiB`, `Input exceeds ${limitKiB} KiB.`))
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text.trim()) throw new Error(t('输入不能为空', 'Input cannot be empty.'))
  return text
}

async function readJobs(path) {
  const input = await readInput(path, 128)
  let jobs
  try {
    jobs = JSON.parse(input)
  } catch {
    throw new Error(t('批次输入应为 JSON 数组', 'Batch input must be a JSON array.'))
  }
  if (!Array.isArray(jobs) || jobs.length < 1 || jobs.length > 32)
    throw new Error(t('每批需要 1 至 32 项任务组成的 JSON 数组', 'Provide a JSON array of 1 to 32 jobs.'))
  for (const [index, job] of jobs.entries()) {
    try {
      if (!job?.level || !job.bench) throw new Error(t('需要 level 和 bench', 'Both level and bench are required.'))
      normalize(job)
    } catch (err) {
      throw new Error(
        t(`第 ${index + 1} 项任务校验失败（${err.message}）`, `Invalid job ${index + 1}. ${message(err.message)}`)
      )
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
    throw new Error(t('未知命令，使用 --help 查看用法', 'Unknown command. Use --help to see available commands.'))
  const common = ['source', 'config', 'project', 'json', 'generic']
  if (Object.keys(v).some((k) => ![...common, ...allowed[cmd]].includes(k)))
    throw new Error(t('参数不适用于此命令', 'This command does not support the supplied options.'))
  if (cmd === 'logs') {
    if (v.clear) {
      const res = await clearLogs()
      return v.json ? print(res) : console.log(t('已清空日志', 'Logs cleared') + ' · ' + res.file)
    }
    const res = await readRecentLogs({ limit: v.limit ? Number(v.limit) : 80 })
    if (v.json) return print(res)
    if (!res.entries.length) return console.log(t('暂无运行日志', 'No log entries') + ' · ' + res.file)
    for (const entry of res.entries) console.log(formatLogLine(entry))
    return
  }
  const projectDir = v.generic ? undefined : (v.project ?? (await findProjectDir(process.cwd())))
  const options = { path: v.config, generic: v.generic, source: v.source, projectDir }
  if (cmd === 'batch') {
    if (v.stdin && v.file != null)
      throw new Error(t('--stdin 和 --file 只能选择一个', 'Choose either --stdin or --file.'))
    if (v.file == null && !v.stdin && process.stdin.isTTY)
      throw new Error(t('请通过管道传入任务数组，或使用 --file 指定文件', 'Pipe a JSON array of jobs or supply --file.'))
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
    const status = [t('校准状态', 'Calibration'), state.calibrationStatus, message(state.calibrationHint)]
    console.log(status.filter(Boolean).join(' · '))
    for (const [pool, p] of Object.entries(summary.pools)) {
      console.log(
        [
          pool,
          message(p.tierLabel),
          t('系数 ', 'Cost factor ') + (p.factor * 100).toFixed(2) + '%',
          p.weeklyApiEquivUSD != null ? t('周等效 $', 'Weekly API equivalent $') + p.weeklyApiEquivUSD : null,
          p.source + (p.observedPct ? ' (' + p.observedPct + t('% 样本)', '% observed)') : '')
        ]
          .filter(Boolean)
          .join(' · ')
      )
    }
    return
  }
  if (cmd === 'start' && !v['spec-file']) throw new Error(t('start 需要 --spec-file', 'start requires --spec-file.'))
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
    const reason = isZh ? result.reason : englishReason(result)
    console.log([result.suite, message(result.scope), result.decision, reason].filter(Boolean).join(' · '))
    if (r) {
      console.log(result.args.join(' '))
      const apiNote =
        result.costView !== 'api' && r.apiCost != null
          ? t(' (原 API ', ' (API price ') + formatCost(r.apiCost) + ')'
          : ''
      const quota = r.quota.status === 'unlimited'
        ? t('无限额度', 'Unlimited quota')
        : t('最低余量 ', 'Minimum remaining quota ') + r.quota.remaining.toFixed(1) + '%'
      const details = r.score == null
        ? [t('同档缺测', 'No benchmark for this effort')]
        : [
            t(`${r.score} 分`, `Score ${r.score}`),
            formatCost(r.cost) + apiNote,
            r.time + t(' 分钟/题', ' min/task')
          ]
      console.log([quota, ...details].join(' · '))
    }
    if (state.calibrationHint) console.log(t('提示', 'Note') + ' · ' + message(state.calibrationHint))
    for (const x of result.blocked) console.log(x.pool + ' · ' + message(x.reason))
    for (const x of state.issues) console.error(message(x))
  }
  if (result.decision === 'hold') process.exitCode = 2
}

main().catch((err) => {
  console.error(
    JSON.stringify({
      error:
        err instanceof SyntaxError
          ? t('输入格式错误', 'Invalid input format.')
          : err.code
            ? t('请检查命令参数、输入文件或本地权限', 'Check the command options, input file and permissions.')
            : message(err.message)
    })
  )
  process.exitCode = 1
})
