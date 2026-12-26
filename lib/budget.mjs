import { missing, stamp, windowScore } from './quota.mjs'

export const units = ['USD', 'CNY', 'credits', 'requests', 'tokens']
export const record = (x) => !!x && typeof x === 'object' && !Array.isArray(x)
export const budgetId = (name) =>
  typeof name === 'string' &&
  /^[a-z0-9][a-z0-9_-]{0,39}$/i.test(name) &&
  !Object.hasOwn(Object.prototype, name)
const amount = (n, u) =>
  Number.isFinite(n) &&
  n >= 0 &&
  n <= Number.MAX_SAFE_INTEGER &&
  (!['requests', 'tokens'].includes(u) || Number.isSafeInteger(n))
const fields = ['unit', 'limit', 'perJob', 'ttlMinutes', 'feed']

export function checkBudget(def) {
  if (!record(def)) throw new Error('预算需要有效配置')
  const { unit, limit, perJob, ttlMinutes, feed } = def
  const manual = feed === 'manual'
  if (
    !units.includes(unit) ||
    !amount(limit, unit) ||
    !limit ||
    !amount(perJob, unit) ||
    !perJob ||
    perJob > limit ||
    !Number.isSafeInteger(ttlMinutes) ||
    ttlMinutes < 1 ||
    ttlMinutes > 43200
  )
    throw new Error('请检查预算单位、总额、单次预留与有效分钟数')
  if (!(
    manual ||
    feed === 'file' ||
    (feed === 'orca:deepseek' && ['CNY', 'USD'].includes(unit)) ||
    (typeof feed === 'string' && /^codexbar:[a-z0-9][a-z0-9-]{0,39}$/.test(feed))
  ))
    throw new Error('未知的余额来源或货币单位')
  const allowed = manual ? [...fields, 'remaining', 'updatedAt', 'resetAt'] : fields
  if (Object.keys(def).some((k) => !allowed.includes(k))) throw new Error('此余额来源不接受附加字段')
  if (
    manual &&
    (!amount(def.remaining, unit) ||
      def.remaining > limit ||
      !stamp(def.updatedAt) ||
      (def.resetAt != null && !stamp(def.resetAt)))
  )
    throw new Error('请检查手动余额和时间戳')
}

// 来自不同账号、币种和单位的金额禁止换算。API 余额绝不从基准价格推算。
function reading(key, def, { file, account, dashboard }) {
  if (def.feed === 'manual') return def
  if (def.feed === 'file')
    return file?.version === 1 && record(file.balances) && Object.hasOwn(file.balances, key)
      ? file.balances[key]
      : null
  if (def.feed === 'orca:deepseek') {
    const q = account?.rateLimits?.deepseek
    if (q?.status !== 'ok' || q.error) return null
    const wallet = q.prepaidBalance
    if (wallet?.available === false) return { remaining: 0, unit: def.unit, updatedAt: q.updatedAt }
    if (wallet?.available !== true || !Array.isArray(wallet.entries)) return null
    const rows = wallet.entries.filter((x) => x?.currencyCode === def.unit)
    if (rows.length !== 1 || !Number.isFinite(rows[0].total)) return null
    return { remaining: Math.max(0, rows[0].total), unit: def.unit, updatedAt: q.updatedAt }
  }
  const provider = def.feed.split(':')[1]
  const rows = Array.isArray(dashboard?.providers)
    ? dashboard.providers.filter((x) => x?.id === provider)
    : []
  const row = rows[0]
  if (rows.length !== 1 || (row.error && (!record(row.error) || Object.keys(row.error).length))) return null
  return { unit: row.credits?.unit, remaining: row.credits?.remaining, updatedAt: row.updatedAt }
}

export function budgets(config, feeds, now) {
  const result = {}
  for (const [key, def] of Object.entries(config.budgets ?? {})) {
    const pool = 'budget:' + key
    const source =
      { manual: '手动预算', file: '余额文件', 'orca:deepseek': 'Orca · DeepSeek' }[def.feed] ??
      'CodexBar · ' + def.feed.split(':')[1]
    const row = reading(key, def, feeds)
    const updatedAt = stamp(row?.updatedAt)
    const ttlMinutes = ['file', 'manual'].includes(def.feed) ? def.ttlMinutes : Math.min(10, def.ttlMinutes)
    if (!record(row) || row.unit !== def.unit || !amount(row.remaining, def.unit)) {
      result[pool] = missing(source, '余额缺失、格式错误或单位不匹配')
      continue
    }
    const resetAt = row.resetAt == null ? null : stamp(row.resetAt)
    if (
      !updatedAt ||
      updatedAt > now + 60_000 ||
      now - updatedAt > ttlMinutes * 60_000 ||
      (row.resetAt != null && (!resetAt || resetAt <= now))
    ) {
      result[pool] = missing(source, '余额已过期或已到重置时间')
      continue
    }
    const remaining = 100 * Math.min(1, row.remaining / def.limit)
    const budget = {
      unit: def.unit,
      limit: def.limit,
      perJob: def.perJob,
      ttlMinutes,
      step: 100 * (def.perJob / def.limit),
      balance: row.remaining
    }
    result[pool] = {
      status: remaining > 0 ? 'ok' : 'empty',
      source,
      remaining,
      updatedAt,
      budget,
      score: windowScore(remaining, resetAt, now),
      windows: [{ kind: 'budget', remaining, resetAt, source }]
    }
  }
  return result
}
