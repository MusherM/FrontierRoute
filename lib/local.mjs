import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { combineQuotas, quotaPool, availability } from './quota.mjs'
import { catalogFromOrca, summary } from './catalog.mjs'
import { bench, validateConfig } from './policy.mjs'
import { budgets, record } from './budget.mjs'
import { bundledPricing, detectPlanTiers } from './pricing.mjs'
import {
  mergeObservations,
  readCalibration,
  sanitizeCostLog,
  summarizeCalibration,
  writeCalibration
} from './calibration.mjs'

export { bench, validateConfig }
export const orcaBinary = () =>
  process.env.ORCA_CLI_COMMAND ||
  (process.env.ORCA_DEV_REPO_ROOT ? 'orca-dev' : process.platform === 'linux' ? 'orca-ide' : 'orca')

/** 只在内存中处理原始输出，异常不携带子进程的 stderr、命令或账号。 */
export function readJSON(binary, args, timeout, signal) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      binary,
      args,
      { timeout, signal, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error)
          return reject(new Error(error.code === 'ENOENT' ? '未安装' : error.killed ? '超时' : '查询失败'))
        try {
          resolve(JSON.parse(stdout))
        } catch {
          reject(new Error('响应格式错误'))
        }
      }
    )
    child.stdin?.end()
  })
}

export async function scan({
  signal,
  query = readJSON,
  now = Date.now,
  config = {},
  fileData,
  pricingCatalog = bundledPricing,
  project = null,
  revision = '',
  source = 'both',
  generic = false,
  home = homedir(),
  calibrate = true,
  persistCalibration,
  logger = null
} = {}) {
  validateConfig(config)
  if (!['both', 'orca', 'codexbar'].includes(source)) throw new Error('额度来源不支持')
  const scanStart = now()
  const orca = orcaBinary()
  const issues = []
  let codexbarMissing = false
  async function request(label, bin, args, timeout) {
    const t0 = now()
    try {
      const data = await query(bin, args, timeout, signal)
      if (bin === orca && data?.ok !== true) throw new Error('查询失败')
      const elapsed = Math.max(0, now() - t0)
      if (elapsed >= 2000) logger?.warn('cli.slow', { label, bin }, elapsed)
      else logger?.debug('cli.ok', { label, bin }, elapsed)
      return bin === orca ? data.result : data
    } catch (err) {
      if (signal?.aborted) throw new Error('已取消')
      if (bin === 'codexbar' && err.message === '未安装') codexbarMissing = true
      const reason = ['未安装', '超时', '查询失败', '响应格式错误'].includes(err.message)
        ? err.message
        : '查询失败'
      logger?.warn('cli.err', { label, bin, reason }, Math.max(0, now() - t0))
      issues.push(label + ' · ' + reason)
      return null
    }
  }
  const discover = (what, extra = []) =>
    request(
      'Orca ' + what + (extra.length ? ' ' + extra[1] : ''),
      orca,
      ['agent', what, ...extra, '--environment', 'local', '--json'],
      what === 'installed' ? 6000 : 16000
    )
  const [installed, all, account, bar] = await Promise.all([
    discover('installed'),
    discover('models'),
    source === 'codexbar' ? null : request('Orca 额度', orca, ['account', 'list', '--json'], 10000),
    source === 'orca'
      ? null
      : request(
          'CodexBar',
          'codexbar',
          ['dashboard', '--no-cost', '--identity', 'redacted', '--timeout', '15'],
          18000
        )
  ])
  if (!Array.isArray(installed?.agents))
    throw new Error('无法读取本机 Orca 清单，请检查 Orca 运行状态与 ORCA_CLI_COMMAND')
  const groups = Array.isArray(all) ? [...all] : []
  const absent = installed.agents.filter(
    (a) =>
      typeof a?.id === 'string' &&
      /^[a-z0-9][a-z0-9-]*$/i.test(a.id) &&
      !groups.some((g) => g?.agent === a.id && Array.isArray(g.models) && g.models.length)
  )
  if (absent.length) {
    const recovered = await Promise.all(absent.map((a) => discover('models', ['--agent', a.id])))
    for (const g of recovered) {
      if (g && Array.isArray(g.models)) groups.unshift(g)
    }
  }
  const agents = catalogFromOrca(installed, groups, bench, config.aliases)
  for (const a of agents) {
    if (!a.models.length) issues.push(a.id + ' · 未报告模型')
    if (a.invalid) issues.push(a.id + ' · 已忽略 ' + a.invalid + ' 条无效或重复 ID')
    if (!a.supported) issues.push(a.id + ' · 未确认逐次指定模型的能力')
  }
  const at = now()
  // 未核实 Orca 的当前账号时，默认不借用系统登录的额度。
  const verifyAccount = source === 'both' && (!record(account) || !record(account.rateLimits))
  const managedProviders = ['codex', 'claude', 'antigravity']
  const usableBar =
    source === 'both' && bar && !verifyAccount
      ? {
          ...bar,
          providers: Array.isArray(bar.providers)
            ? bar.providers.filter((row) => {
                if (!managedProviders.includes(row?.id)) return true
                const accountState = account[row.id]
                return (
                  record(accountState) &&
                  Object.hasOwn(accountState, 'activeAccountId') &&
                  (accountState.activeAccountId == null || typeof accountState.activeAccountId === 'string')
                )
              })
            : []
        }
      : verifyAccount
        ? null
        : bar
  const available = combineQuotas(account, usableBar, at)
  Object.assign(available, budgets(config, { file: fileData, account, dashboard: bar }, at))
  const used = new Set(
    agents.flatMap((a) =>
      a.models.map((m) => quotaPool(a.id, m.id, m.family, config.bindings, m.requiresBinding))
    )
  )
  if (used.has('claude')) {
    for (const key of Object.keys(available))
      if (key.startsWith('claude:') && available[key].observed) used.add(key)
  }
  const quotas = Object.fromEntries([...used].map((k) => [k, available[k] ?? availability(k, {}, at)]))
  if (verifyAccount) issues.push('无法核实 Orca 账号，暂停使用订阅池')

  const detectedPlans = detectPlanTiers(account, usableBar)
  const shouldPersist = persistCalibration ?? (query === readJSON && !generic)

  // 可选本地用量自校准：仅在检测到 CodexBar 时读取脱敏日汇总，缺失时静默回退到 pricing.json 先验。
  let calibration = {}
  let calibrationStatus = 'prior'
  let calibrationHint = null
  if (generic || !calibrate) {
    calibrationStatus = 'prior'
    calibrationHint = '当前使用内置套餐先验（pricing.json）。'
  } else if (source === 'orca') {
    const existing = await readCalibration(home)
    calibration = summarizeCalibration(existing, at)
    calibrationStatus = Object.keys(calibration).length ? 'cached' : 'orca-only'
    calibrationHint =
      calibrationStatus === 'cached'
        ? '已沿用本地历史校准缓存（仅 Orca 模式下不刷新日志）。'
        : '仅使用 Orca 数据源，订阅折算价采用内置套餐先验（pricing.json）。'
  } else if (!bar) {
    const existing = await readCalibration(home)
    calibration = summarizeCalibration(existing, at)
    calibrationStatus = codexbarMissing ? 'no-codexbar' : 'prior'
    calibrationHint = codexbarMissing
      ? '未检测到 CodexBar，订阅折算价已回退到内置套餐先验（pricing.json）。安装 CodexBar 可自动按本机用量校准，也可在「额度」页手调套餐等级或系数。'
      : 'CodexBar 暂不可用，当前使用内置套餐先验（pricing.json）。'
  } else {
    const existing = await readCalibration(home)
    const providersToCalibrate = []
    if (used.has('codex') && quotas.codex?.status === 'ok') providersToCalibrate.push('codex')
    if (used.has('claude') && quotas.claude?.status === 'ok') providersToCalibrate.push('claude')
    if (used.has('antigravity:gemini') && quotas['antigravity:gemini']?.status === 'ok')
      providersToCalibrate.push('antigravity')
    const costLogs = {}
    if (providersToCalibrate.length) {
      const fetched = await Promise.all(
        providersToCalibrate.map(async (provider) => {
          const t0 = now()
          try {
            const raw = await query(
              'codexbar',
              ['cost', '--provider', provider, '--days', '7', '--format', 'json'],
              4000,
              signal
            )
            logger?.debug('cli.ok', { label: 'CodexBar cost ' + provider, bin: 'codexbar' }, Math.max(0, now() - t0))
            return [provider, sanitizeCostLog(raw)]
          } catch (err) {
            logger?.warn('cli.err', { label: 'CodexBar cost ' + provider, bin: 'codexbar', reason: err?.message || 'err' }, Math.max(0, now() - t0))
            return [provider, null]
          }
        })
      )
      for (const [provider, log] of fetched) {
        if (log) costLogs[provider] = log
      }
    }
    const merged = mergeObservations(existing, quotas, costLogs, at)
    calibration = merged.summary
    if (shouldPersist && Object.keys(costLogs).length) {
      await writeCalibration(merged.doc, home).catch(() => {})
    }
    if (Object.keys(calibration).length) {
      calibrationStatus = 'calibrated'
      calibrationHint = null
    } else {
      calibrationStatus = 'warming'
      calibrationHint =
        '已连接 CodexBar，积累本机窗口用量后将自动校准折算系数，当前先用内置先验（pricing.json）。'
    }
  }

  const result = {
    at,
    agents,
    counts: summary(agents),
    quotas,
    detectedPlans,
    calibration,
    calibrationStatus,
    calibrationHint,
    pricingCatalog,
    project,
    issues: issues.sort(),
    config,
    revision
  }
  logger?.info(
    'scan.done',
    { source, agents: agents.length, issues: issues.length, cal: calibrationStatus },
    Math.max(0, now() - scanStart)
  )
  return result
}
