// 绑定只从使用途径推断。模型家族相同不代表共享计费账号。
const MINUTE = 60_000
export const pools = {
  codex: ['session', 'weekly', 'monthly'],
  claude: ['session', 'weekly', 'monthly'],
  'antigravity:gemini': ['gemini-5h', 'gemini-weekly'],
  'antigravity:3p': ['3p-5h', '3p-weekly'],
  'claude:fable': ['fableWeekly'],
  'claude:opus': ['opusWeekly'],
  'claude:sonnet': ['sonnetWeekly'],
  minimax: ['session', 'weekly', 'monthly']
}
export const subscriptions = ['codex', 'claude', 'antigravity:gemini', 'antigravity:3p', 'minimax']

export function bindingKeys(agent, id) {
  const path = id.split('/')
  const keys = [agent + '/' + id]
  while (path.length > 1) {
    path.pop()
    keys.push(agent + '/' + path.join('/') + '/*')
  }
  return [...keys, agent]
}

export function quotaPool(agent, id, family, bindings = {}, requireBinding = false) {
  const binding = bindingKeys(agent, id).find((key) => Object.hasOwn(bindings, key))
  if (binding) return bindings[binding]
  // 网关、自定义目录与别名需要明确的计费绑定。标准短名称仅提供原生订阅推断。
  if (requireBinding || /[/:+@]/.test(id)) return 'unknown'
  if (
    family === 'claude' &&
    !/^claude[-._](?:(?:opus|sonnet|haiku|fable)[-._]\d|[0-9])[\da-z._-]*$/i.test(id)
  )
    return 'unknown'
  if (family === 'gpt' && !/^gpt[-._]?\d/i.test(id)) return 'unknown'
  if (family === 'gemini' && !/^gemini[-._](?:\d|helium$|pro-orchestrator(?:-|$))/i.test(id))
    return 'unknown'
  if (agent === 'codex' && family === 'gpt') return 'codex'
  if (['claude', 'claude-code', 'claudecode'].includes(agent) && family === 'claude') return 'claude'
  if (['antigravity', 'agy'].includes(agent)) {
    if (family === 'gemini') return 'antigravity:gemini'
    if (family === 'claude' || family === 'gpt') return 'antigravity:3p'
  }
  return 'unknown'
}

export function stamp(t) {
  if (Number.isSafeInteger(t) && t > 0 && t < 8.64e15) return t
  if (typeof t !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:?\d\d)$/.test(t))
    return null
  const ms = Date.parse(t)
  return Number.isFinite(ms) ? ms : null
}
const percent = (n) => Number.isFinite(n) && n >= 0 && n <= 100
export const missing = (source, reason) => ({
  status: 'unknown',
  source,
  reason,
  windows: [],
  remaining: null,
  score: null
})
const array = (value) => (Array.isArray(value) ? value : [])

// 与项目 quota.py 同口径。重置越近加分越多，低余量的加分同步收窄。
export function windowScore(left, reset, now) {
  return 0.85 * left + (reset == null ? 0 : Math.min(left, 15) / (1 + (reset - now) / (120 * MINUTE)))
}

function summarize(source, at, windows, unresolved, now) {
  const remaining = windows.length ? Math.min(...windows.map((w) => w.remaining)) : null
  const problems = [...new Set(unresolved)]
  const unknown = remaining !== 0 && (problems.length || !windows.length)
  if (unknown)
    return { ...missing(source, '窗口异常或已到重置时间'), updatedAt: at, windows, unresolved: problems }
  return {
    status: remaining === 0 ? 'empty' : 'ok',
    source,
    updatedAt: at,
    windows,
    remaining,
    score: Math.min(...windows.map((w) => windowScore(w.remaining, w.resetAt, now)))
  }
}

export function evaluate(pool, updated, input, now, source) {
  const at = stamp(updated)
  const selected = array(input).filter((w) => pools[pool]?.includes(w?.kind))
  if (!at || Math.abs(now - at) > 10 * MINUTE)
    return { ...missing(source, '额度时间无效或超过 10 分钟'), observed: !!selected.length }
  if (!selected.length) return missing(source, '缺少适用窗口')
  const windows = [],
    unresolved = []
  for (const w of selected) {
    const reset = w.resetAt == null || w.resetAt === '' ? null : stamp(w.resetAt)
    if (
      !percent(w.remainingPercent) ||
      (w.resetAt != null && w.resetAt !== '' && (!reset || reset <= now))
    ) {
      unresolved.push(w.kind)
      continue
    }
    windows.push({ kind: w.kind, remaining: w.remainingPercent, resetAt: reset, source })
  }
  return { ...summarize(source, at, windows, unresolved, now), observed: true }
}

export function codexBarQuotas(snapshot, now) {
  const result = {}
  for (const pool of Object.keys(pools)) {
    const provider = pool.split(':')[0]
    const rows = array(snapshot?.providers).filter((r) => r?.id === provider)
    const row = rows[0]
    if (
      rows.length !== 1 ||
      (row.error && (typeof row.error !== 'object' || Object.keys(row.error).length))
    ) {
      result[pool] = missing('CodexBar', '供应商数据不可用')
      continue
    }
    const windows = array(row.windows).map((w) => ({
      kind:
        typeof w?.kind === 'string'
          ? w.kind
              .replace(/^antigravity-quota-summary-/, '')
              .replace(/^claude-weekly-(?:scoped-)?(opus|sonnet|fable)$/, (_, s) => s + 'Weekly')
          : '',
      remainingPercent: w?.remainingPercent,
      resetAt: w?.resetAt
    }))
    result[pool] = evaluate(pool, row.updatedAt, windows, now, 'CodexBar')
  }
  return result
}

export function orcaQuotas(result, now) {
  const out = {}
  for (const [pool, kinds] of Object.entries(pools)) {
    const provider = pool.split(':')[0]
    const row = result?.rateLimits?.[provider]
    if (row?.status !== 'ok' || row.error) {
      out[pool] = missing('Orca', '本机未报告有效窗口')
      continue
    }
    const raw =
      provider === 'antigravity'
        ? array(row.buckets)
        : kinds.flatMap((id) => (row[id] == null ? [] : [{ ...row[id], id }]))
    const windows = raw.map((w) => ({
      kind: w?.id,
      remainingPercent: percent(w?.usedPercent) ? 100 - w.usedPercent : null,
      resetAt: w?.resetsAt
    }))
    out[pool] = evaluate(pool, row.updatedAt, windows, now, 'Orca')
  }
  return out
}

export function combineQuotas(orcaResult, dashboard, now = Date.now()) {
  const local = orcaQuotas(orcaResult, now)
  const bar = codexBarQuotas(dashboard, now)
  const out = {}
  for (const pool of Object.keys(pools)) {
    const provider = pool.split(':')[0]
    const account = orcaResult?.[provider]
    // 只在内存比较选择、实际读取和目标的账号引用。null 是显式系统账号，字段缺失表示未报告。
    const targetInfo = orcaResult?.rateLimits?.[provider + 'Target']
    const meta = orcaResult?.rateLimits?.[provider]?.usageMetadata
    const ids = [
      account?.activeAccountId,
      account?.selectedAccountId,
      account?.activeAccountIdsByRuntime?.host,
      targetInfo?.accountId,
      meta?.readingAccount?.accountId,
      meta?.attemptedAccount?.accountId
    ]
      .filter((v) => v !== undefined)
      .map((v) => (v === null ? 'system' : v))
    if (ids.some((v) => typeof v !== 'string' || !v.trim()) || new Set(ids).size > 1) {
      out[pool] = missing('Orca', '订阅账号信息不一致，请确认当前计费账号')
      continue
    }
    const managed = ids.some((v) => v !== 'system')
    const host = local[pool],
      other = bar[pool]
    // 受管账号只用 Orca 的当前账号，避免将系统默认账号额度套在受管账号上。
    if (
      [targetInfo, meta?.readingAccount, meta?.attemptedAccount].some(
        (v) => v?.runtime && v.runtime !== 'host'
      )
    ) {
      out[pool] = missing('Orca', '额度属于另一运行环境')
      continue
    }
    if (managed) {
      out[pool] = host
      continue
    }
    // 预留后综合分可能逆转。同类窗口也独立保留，异常读数只由另一源的同类有效窗口补足。
    if (host.updatedAt && other.updatedAt) {
      const windows = [...host.windows, ...other.windows]
      const missingFrom = (a, b) => (a.unresolved ?? []).filter((k) => !b.windows.some((w) => w.kind === k))
      const unresolved = [...missingFrom(host, other), ...missingFrom(other, host)]
      out[pool] = {
        ...summarize(
          'Orca + CodexBar',
          Math.min(host.updatedAt, other.updatedAt),
          windows,
          unresolved,
          now
        ),
        observed: true
      }
    } else {
      const pick = host.updatedAt || !dashboard ? host : other
      out[pool] = host.observed || other.observed ? { ...pick, observed: true } : pick
    }
  }
  return out
}

// 每次决策重新校验日期，面板中的旧快照也会过期。批内预留仅用于本次规划。
export function availability(pool, quotas, now, reserved = 0, floor = 0) {
  if (pool === 'unlimited')
    return { status: 'unlimited', source: '本机声明', remaining: null, score: null, windows: [] }
  if (pool === 'disabled') return { ...missing('本机配置', '已停用'), status: 'disabled' }
  const q = quotas?.[pool]
  if (!q || q.status === 'unknown') return missing(q?.source ?? '本机', q?.reason || '未绑定额度池')
  const budget = pool.startsWith('budget:') && q.budget
  const ttl = budget ? q.budget.ttlMinutes : 10
  if (
    !['ok', 'empty'].includes(q.status) ||
    (!budget && !Object.hasOwn(pools, pool)) ||
    !stamp(q.updatedAt) ||
    !Number.isFinite(ttl) ||
    Math.abs(now - q.updatedAt) > ttl * MINUTE
  ) {
    return missing(q.source, '额度已过期，请刷新')
  }
  if (
    !percent(q.remaining) ||
    !Number.isFinite(q.score) ||
    !array(q.windows).length ||
    q.windows.some((w) => !percent(w?.remaining))
  )
    return missing('本机', '额度不完整')
  if (q.windows.some((w) => w.resetAt != null && w.resetAt <= now))
    return missing(q.source, '窗口已重置，需刷新')
  const left = Math.max(0, q.remaining - reserved)
  if (q.status === 'empty' || !left)
    return {
      ...q,
      status: 'empty',
      score: 0,
      remaining: 0,
      reason: reserved && q.remaining ? '本批已预留' : '额度已耗尽'
    }
  if (budget && left - q.budget.step < floor - 1e-9)
    return { ...q, status: 'reserve', remaining: left, reason: '扣除本项预算后将低于预留线' }
  if (left <= floor) return { ...q, status: 'reserve', remaining: left, reason: '触及预留线' }
  return {
    ...q,
    remaining: left,
    score: Math.min(
      ...q.windows.map((w) => windowScore(Math.max(0, w.remaining - reserved), w.resetAt, now))
    )
  }
}
