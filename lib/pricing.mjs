import { readFileSync } from 'node:fs'
import { bindingKeys } from './quota.mjs'

export const bundledPricing = JSON.parse(
  readFileSync(new URL('../data/pricing.json', import.meta.url), 'utf8')
)

export const costViews = {
  effective: '套餐折算价',
  scarcity: '稀缺加权价',
  api: 'API 原价'
}

const WEEKS_PER_MONTH = 30.4375 / 7
const HOUR_MS = 3_600_000
const PRIOR_WEIGHT = 15

const record = (x) => !!x && typeof x === 'object' && !Array.isArray(x)
const nonNeg = (n) => Number.isFinite(n) && n >= 0 && n <= 1e7
const pos = (n) => Number.isFinite(n) && n > 0 && n <= 1e7

export function validatePricingData(data) {
  if (!record(data) || data.version !== 1 || !record(data.plans))
    throw new Error('价格先验文件需要 version: 1 与 plans 对象')
  for (const [pool, def] of Object.entries(data.plans)) {
    if (!record(def) || !record(def.tiers) || typeof def.defaultTier !== 'string')
      throw new Error('套餐定义格式无效: ' + pool)
    if (!Object.hasOwn(def.tiers, def.defaultTier))
      throw new Error('默认档位不存在: ' + pool + '/' + def.defaultTier)
    for (const [tier, info] of Object.entries(def.tiers)) {
      if (!record(info) || !nonNeg(info.monthlyUSD) || !pos(info.weeklyApiEquivUSD))
        throw new Error('档位价格参数无效: ' + pool + '/' + tier)
    }
    if (def.modelMultipliers !== undefined) {
      if (!record(def.modelMultipliers)) throw new Error('模型倍率必须为对象: ' + pool)
      for (const v of Object.values(def.modelMultipliers)) {
        if (!pos(v) || v > 100) throw new Error('模型倍率必须在 (0, 100] 之间')
      }
    }
  }
  return data
}

export function normalizePlanTier(pool, raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null
  const text = raw.trim().toLowerCase()
  if (pool === 'codex') {
    if (/500/.test(text)) return 'pro-500'
    if (/100/.test(text)) return 'pro-100'
    if (/\bpro\b/.test(text)) return 'pro'
    if (/\bplus\b/.test(text)) return 'plus'
    if (/team|business|enterprise/.test(text)) return 'team'
    if (/\bgo\b/.test(text)) return 'go'
    if (/free/.test(text)) return 'free'
    return null
  }
  if (pool === 'claude') {
    if (/ultra|20x/.test(text)) return 'ultra'
    if (/max|5x/.test(text)) return 'max-5x'
    if (/\bpro\b/.test(text)) return 'pro'
    return null
  }
  if (pool === 'antigravity:gemini' || pool === 'antigravity:3p') {
    if (/ultra.*5x|ultra.*light|100/.test(text)) return 'ai-ultra-5x'
    if (/ultra|20x|200/.test(text)) return 'ai-ultra'
    if (/\bpro\b|20/.test(text)) return 'ai-pro'
    if (/free/.test(text)) return 'free'
    return null
  }
  if (pool === 'minimax') {
    if (/max/.test(text)) return 'coding-max'
    if (/pro/.test(text)) return 'coding-pro'
    if (/lite|starter/.test(text)) return 'coding-lite'
    return null
  }
  return null
}

/** 从 Orca 与 CodexBar 脱敏响应中仅提取订阅等级名，不保留账号或邮箱。 */
export function detectPlanTiers(orcaResult, dashboard) {
  const detected = {}
  const set = (pool, raw) => {
    if (detected[pool]) return
    const tier = normalizePlanTier(pool, raw)
    if (tier) detected[pool] = tier
  }
  const rl = orcaResult?.rateLimits
  set('codex', rl?.codex?.planType)
  set('codex', orcaResult?.codex?.systemDefault?.workspaceLabel)
  set('claude', rl?.claude?.planType)
  set('claude', orcaResult?.claude?.systemDefault?.workspaceLabel)
  set('antigravity:gemini', rl?.antigravity?.planType)
  set('antigravity:3p', rl?.antigravity?.planType)
  set('minimax', rl?.minimax?.planType)
  for (const row of Array.isArray(dashboard?.providers) ? dashboard.providers : []) {
    const plan = row?.identity?.plan
    if (typeof plan !== 'string') continue
    if (row.id === 'codex') set('codex', plan)
    if (row.id === 'claude') set('claude', plan)
    if (row.id === 'antigravity') {
      set('antigravity:gemini', plan)
      set('antigravity:3p', plan)
    }
    if (row.id === 'minimax') set('minimax', plan)
  }
  return detected
}

const isShortWindow = (kind) => typeof kind === 'string' && /5h|session/i.test(kind)

const windowDurationHours = (kind) => {
  if (typeof kind !== 'string') return 168
  if (/5h|session/i.test(kind)) return 5
  if (/month/i.test(kind)) return 24 * 30.4375
  return 168
}

const windowLabel = (kind) => {
  if (typeof kind !== 'string') return '周期'
  if (/5h|session/i.test(kind)) return '5h'
  if (/month/i.test(kind)) return '月'
  if (/week/i.test(kind)) return '周'
  return kind
}

export function formatCountdown(ms) {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  const mins = Math.max(1, Math.round(ms / 60_000))
  if (mins < 60) return `${mins} 分钟`
  const hours = mins / 60
  if (hours < 48) return `${hours >= 10 ? Math.round(hours) : Number(hours.toFixed(1))} 小时`
  const days = hours / 24
  return `${Number(days.toFixed(1))} 天`
}

/**
 * 订阅池周期余量状态（用于独立于帕累托图的「周期余量调度」）。
 * - 周期借调只考虑周/月等长周期限额，忽略 5h/session 短窗口的正常波动；
 * - 仅当 5h/session 窗口余量 < 5% 时触发紧急保护（tight），避免撞短时限流并禁止借入该池；
 * - 未启动计时（resetAt == null）的长周期窗口按 timeFrac = 1.0 处理，不误判为「即将重置浪费」；
 * - 有明确倒计时的长周期窗口按 pressure = 剩余时间比例 / 剩余额度比例 衡量：
 *   - pressure <= 0.65 且余量 >= 25%：本周期富余（surplus，临近重置不用即浪费）
 *   - pressure >= 1.4 或余量 <= 25%：本周期吃紧（tight，需保护）
 *   - 其余：均衡（balanced）
 */
export function poolCycleState(pool, quota, now = Date.now(), reserved = 0) {
  if (!pool || pool === 'unlimited' || pool === 'disabled' || pool === 'unknown' || pool.startsWith('budget:')) {
    return {
      pool,
      finite: false,
      pressure: pool === 'unlimited' ? 0 : 1,
      remaining: quota?.remaining ?? null,
      resetAt: null,
      windowKind: '',
      countdown: '',
      hasCountdown: false,
      status: 'none'
    }
  }
  if (!quota || quota.status !== 'ok') {
    return {
      pool,
      finite: true,
      pressure: 10,
      remaining: quota?.remaining ?? 0,
      resetAt: null,
      windowKind: '',
      countdown: '',
      hasCountdown: false,
      status: 'none'
    }
  }
  const windows = Array.isArray(quota.windows) ? quota.windows : []
  if (!windows.length) {
    const rem = Math.max(0, (quota.remaining ?? 100) - reserved)
    return {
      pool,
      finite: true,
      pressure: 1,
      remaining: rem,
      resetAt: null,
      windowKind: '',
      countdown: '',
      hasCountdown: false,
      status: rem <= 25 ? 'tight' : 'balanced'
    }
  }

  const shortWins = windows.filter((w) => isShortWindow(w.kind))
  const longWins = windows.filter((w) => !isShortWindow(w.kind))

  // 5h / session 短窗口：仅在余量 < 5% 时触发借调保护，其余情况不参与周期借调判定
  let criticalShort = null
  let minShortRem = 100
  for (const w of shortWins) {
    const rem = Math.max(0, Math.min(100, (w.remaining ?? 100) - reserved))
    if (rem < minShortRem) minShortRem = rem
    if (rem < 5 && (!criticalShort || rem < criticalShort.remaining)) {
      const activeReset = w.resetAt != null && w.resetAt > now
      criticalShort = { ...w, remaining: rem, activeReset }
    }
  }
  if (criticalShort) {
    const rem = Number(criticalShort.remaining.toFixed(1))
    return {
      pool,
      finite: true,
      pressure: 10,
      remaining: rem,
      spotlightRemaining: rem,
      resetAt: criticalShort.activeReset ? criticalShort.resetAt : null,
      windowKind: windowLabel(criticalShort.kind),
      countdown: criticalShort.activeReset ? formatCountdown(criticalShort.resetAt - now) : '',
      hasCountdown: criticalShort.activeReset,
      status: 'tight'
    }
  }

  // 无长周期（周/月）窗口且 5h >= 5%：保持均衡中性，不触发周期借调
  if (!longWins.length) {
    const rem = Number(minShortRem.toFixed(1))
    return {
      pool,
      finite: true,
      pressure: 1,
      remaining: rem,
      spotlightRemaining: rem,
      resetAt: null,
      windowKind: '',
      countdown: '',
      hasCountdown: false,
      status: 'balanced'
    }
  }

  let peak = 0
  let peakWin = null
  let minRem = 100
  let earliestSurplus = null
  let hasCountdown = false
  for (const w of longWins) {
    const rem = Math.max(0, Math.min(100, (w.remaining ?? 100) - reserved))
    if (rem < minRem) minRem = rem
    const remFrac = Math.max(0.05, rem / 100)
    const spanH = windowDurationHours(w.kind)
    const activeReset = w.resetAt != null && w.resetAt > now
    if (activeReset) hasCountdown = true
    const timeFrac = activeReset ? Math.max(0.02, Math.min(1, (w.resetAt - now) / HOUR_MS / spanH)) : 1
    const pressure = timeFrac / remFrac
    if (pressure >= peak) {
      peak = pressure
      peakWin = { ...w, remaining: rem, pressure, activeReset }
    }
    if (activeReset && pressure <= 0.65 && rem >= 25) {
      if (!earliestSurplus || w.resetAt < earliestSurplus.resetAt) {
        earliestSurplus = { ...w, remaining: rem, pressure, activeReset }
      }
    }
  }
  const pressure = Math.max(0.15, Math.min(10, peak))
  const status =
    pressure >= 1.4 || minRem <= 25
      ? 'tight'
      : hasCountdown && pressure <= 0.65 && minRem >= 25
        ? 'surplus'
        : 'balanced'
  const spotlight = status === 'surplus' && earliestSurplus ? earliestSurplus : peakWin
  return {
    pool,
    finite: true,
    pressure: Number(pressure.toFixed(4)),
    remaining: Number(minRem.toFixed(1)),
    spotlightRemaining: spotlight ? Number(spotlight.remaining.toFixed(1)) : Number(minRem.toFixed(1)),
    resetAt: spotlight?.activeReset ? spotlight.resetAt : null,
    windowKind: spotlight ? windowLabel(spotlight.kind) : '',
    countdown: spotlight?.activeReset ? formatCountdown(spotlight.resetAt - now) : '',
    hasCountdown,
    status
  }
}

/**
 * 稀缺度倍率：保留供兼容查询使用。
 */
export function scarcityMultiplier(pool, quota, now) {
  if (pool === 'unlimited') return 0
  if (!quota || !['ok', 'unlimited'].includes(quota.status)) return 1
  if (pool.startsWith('budget:')) return 1
  const windows = Array.isArray(quota.windows) ? quota.windows : []
  if (!windows.length) return 1
  let peak = 0
  for (const w of windows) {
    const remFrac = Math.max(0.05, Math.min(1, (w.remaining ?? 100) / 100))
    const spanH = windowDurationHours(w.kind)
    const timeFrac =
      w.resetAt != null && w.resetAt > now
        ? Math.max(0.02, Math.min(1, (w.resetAt - now) / HOUR_MS / spanH))
        : 0.5
    const pressure = timeFrac / remFrac
    if (pressure > peak) peak = pressure
  }
  return Math.max(0.15, Math.min(10, peak))
}

export function resolvePoolPricing(pool, state = {}, catalog = bundledPricing) {
  const pricingCfg = state.config?.pricing ?? {}
  const poolOverride = pricingCfg.pools?.[pool]
  const planDef = catalog.plans?.[pool]

  if (pool === 'unlimited') {
    return {
      pool,
      kind: 'unlimited',
      factor: 0,
      source: 'unlimited',
      tier: 'unlimited',
      tierLabel: '无限额度',
      monthlyUSD: 0,
      weeklyApiEquivUSD: null,
      priorWeeklyApiEquivUSD: null,
      observedPct: 0
    }
  }

  if (pool === 'disabled' || pool === 'unknown') {
    return {
      pool,
      kind: pool,
      factor: 1,
      source: 'api',
      tier: null,
      tierLabel: pool === 'disabled' ? '已停用' : '待绑定',
      monthlyUSD: null,
      weeklyApiEquivUSD: null,
      priorWeeklyApiEquivUSD: null,
      observedPct: 0
    }
  }

  if (pool.startsWith('budget:')) {
    const factor = poolOverride?.factor ?? 1
    return {
      pool,
      kind: 'budget',
      factor,
      source: poolOverride?.factor != null ? 'override' : 'api',
      tier: null,
      tierLabel: '按量 API 预算',
      monthlyUSD: null,
      weeklyApiEquivUSD: null,
      priorWeeklyApiEquivUSD: null,
      observedPct: 0
    }
  }

  if (!planDef) {
    const factor = poolOverride?.factor ?? 1
    return {
      pool,
      kind: 'other',
      factor,
      source: poolOverride?.factor != null ? 'override' : 'api',
      tier: null,
      tierLabel: pool,
      monthlyUSD: null,
      weeklyApiEquivUSD: null,
      priorWeeklyApiEquivUSD: null,
      observedPct: 0
    }
  }

  const detectedTier = state.detectedPlans?.[pool] ?? null
  const tier =
    (poolOverride?.tier && Object.hasOwn(planDef.tiers, poolOverride.tier) && poolOverride.tier) ||
    (detectedTier && Object.hasOwn(planDef.tiers, detectedTier) && detectedTier) ||
    planDef.defaultTier
  const tierInfo = planDef.tiers[tier]
  const monthlyUSD = poolOverride?.monthlyUSD ?? tierInfo.monthlyUSD
  const priorWeekly = poolOverride?.weeklyApiEquivUSD ?? tierInfo.weeklyApiEquivUSD

  if (poolOverride?.factor != null) {
    return {
      pool,
      kind: 'subscription',
      factor: poolOverride.factor,
      source: 'override',
      tier,
      tierLabel: tierInfo.label,
      tierDetected: !poolOverride?.tier && !!detectedTier,
      monthlyUSD,
      weeklyApiEquivUSD: priorWeekly,
      priorWeeklyApiEquivUSD: priorWeekly,
      observedPct: 0
    }
  }

  // Empirical Bayes 融合：用本机实测周等效容量向套餐先验平滑收敛，避免低消耗量化抖动。
  const cal = state.calibration?.[pool]
  const hasCal =
    cal &&
    Number.isFinite(cal.weeklyApiEquivUSD) &&
    cal.weeklyApiEquivUSD > 0 &&
    Number.isFinite(cal.observedPct) &&
    cal.observedPct >= 1 &&
    poolOverride?.weeklyApiEquivUSD == null

  let weeklyApiEquivUSD = priorWeekly
  let observedPct = 0
  let source =
    poolOverride?.monthlyUSD != null || poolOverride?.weeklyApiEquivUSD != null ? 'override' : 'prior'

  if (hasCal) {
    const clampedObs = Math.max(priorWeekly * 0.15, Math.min(priorWeekly * 6, cal.weeklyApiEquivUSD))
    const w = Math.min(200, cal.observedPct)
    weeklyApiEquivUSD = (PRIOR_WEIGHT * priorWeekly + w * clampedObs) / (PRIOR_WEIGHT + w)
    observedPct = Number(cal.observedPct.toFixed(1))
    source = 'calibrated'
  }

  const weeklyFee = monthlyUSD / WEEKS_PER_MONTH
  const factor = monthlyUSD === 0 ? 0 : weeklyFee / weeklyApiEquivUSD

  return {
    pool,
    kind: 'subscription',
    factor,
    source,
    tier,
    tierLabel: tierInfo.label,
    tierDetected: !poolOverride?.tier && !!detectedTier,
    monthlyUSD,
    weeklyApiEquivUSD: Number(weeklyApiEquivUSD.toFixed(2)),
    priorWeeklyApiEquivUSD: priorWeekly,
    observedPct
  }
}

export function priceRoute(route, apiCost, state = {}, now = Date.now(), catalog = bundledPricing) {
  const pricingCfg = state.config?.pricing ?? {}
  const base = resolvePoolPricing(route.pool, state, catalog)

  // 范围级折扣覆写（例如折扣 API 网关 pi/gateway/* -> 0.3x，或将无用量接口 API 设为 1.0x 原价）
  const scopeKey = bindingKeys(route.agent, route.model).find((k) =>
    Object.hasOwn(pricingCfg.scopes ?? {}, k)
  )
  const scopeOverride = scopeKey ? pricingCfg.scopes[scopeKey] : null
  const planFactor = scopeOverride?.factor ?? base.factor
  const source = scopeOverride?.factor != null ? 'override' : base.source
  const effectiveTierLabel =
    route.pool === 'unlimited' && scopeOverride?.factor != null
      ? scopeOverride.factor === 0
        ? '不限额 · $0'
        : Math.abs(scopeOverride.factor - 1) < 1e-6
          ? '不限额 · API 原价'
          : '不限额 · ' + Number((scopeOverride.factor * 100).toFixed(1)) + '%'
      : base.tierLabel

  // 模型级倍率（订阅内部按模型扣减差异，优先用户自定义，其次先验表）
  const modelKey = route.pool + '|' + (route.canonical ?? route.name)
  const customMul = pricingCfg.models?.[modelKey]
  const priorMul = catalog.plans?.[route.pool]?.modelMultipliers?.[route.canonical ?? route.name]
  const modelMultiplier = customMul ?? priorMul ?? 1

  const effectiveFactor = planFactor * modelMultiplier
  const effectiveCost =
    apiCost == null ? null : effectiveFactor === 0 ? 0 : Number((apiCost * effectiveFactor).toPrecision(6))

  const sMul = scarcityMultiplier(route.pool, route.quota, now)
  let scarcityCost = null
  if (apiCost != null) {
    if (route.pool === 'unlimited') {
      scarcityCost = effectiveCost
    } else if (effectiveCost === 0 && base.kind === 'subscription') {
      // 免费有限档（如 Free tier）：静态出账为 $0，稀缺视图按小额影子基线乘以稀缺压力。
      scarcityCost = Number(Math.min(apiCost, apiCost * 0.005 * modelMultiplier * sMul).toPrecision(6))
    } else {
      const scaled = effectiveCost * sMul
      // 订阅影子价上限不超过直接按量 API 标价（超出时理论上可直接切回 API）。
      scarcityCost = Number(
        (base.kind === 'subscription' ? Math.min(apiCost, scaled) : scaled).toPrecision(6)
      )
    }
  }

  return {
    apiCost,
    effectiveCost,
    scarcityCost,
    pricing: {
      factor: Number(effectiveFactor.toPrecision(4)),
      planFactor: Number(planFactor.toPrecision(4)),
      modelMultiplier,
      scarcityMultiplier: Number(sMul.toFixed(2)),
      source,
      tier: base.tier,
      tierLabel: effectiveTierLabel,
      tierDetected: !!base.tierDetected,
      monthlyUSD: base.monthlyUSD,
      weeklyApiEquivUSD: base.weeklyApiEquivUSD,
      observedPct: base.observedPct
    }
  }
}

export function costForView(priced, view = 'effective') {
  if (view === 'api') return priced.apiCost
  if (view === 'scarcity') return priced.scarcityCost
  return priced.effectiveCost
}

export function pricingSummary(state, catalog = bundledPricing) {
  const activePools = new Set(Object.keys(state.quotas ?? {}))
  for (const k of Object.keys(state.config?.pricing?.pools ?? {})) activePools.add(k)
  const pools = {}
  for (const pool of activePools) {
    if (pool === 'unknown' || pool === 'disabled' || pool.includes(':opus') || pool.includes(':sonnet') || pool.includes(':fable'))
      continue
    pools[pool] = resolvePoolPricing(pool, state, catalog)
  }
  return {
    date: catalog.date,
    source: catalog.source,
    defaultView: state.config?.pricing?.defaultView ?? 'effective',
    pools,
    catalog: Object.fromEntries(
      Object.entries(catalog.plans).map(([pool, def]) => [
        pool,
        {
          label: def.label,
          defaultTier: def.defaultTier,
          tiers: Object.entries(def.tiers).map(([id, t]) => ({
            id,
            label: t.label,
            monthlyUSD: t.monthlyUSD,
            weeklyApiEquivUSD: t.weeklyApiEquivUSD
          }))
        }
      ])
    )
  }
}
