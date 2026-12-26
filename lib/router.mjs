import { availability, quotaPool, bindingKeys } from './quota.mjs'
import { bundledPricing, costForView, costViews, poolCycleState, priceRoute } from './pricing.mjs'

// 数值为调度门槛，首位为该基准的统一质量下限，次位保留兼容旧配置。
export const defaults = {
  general: [40, 54],
  code: [32, 40],
  terminal: [55, 60],
  reasoning: [40, 63]
}
export const tierKeys = ['easy', 'medium', 'hard']
export const tierLabels = { easy: '简单', medium: '中等', hard: '困难' }
export const levels = {
  direct: '自己完成',
  easy: '简单任务',
  medium: '中等任务',
  routine: '中等任务',
  hard: '困难任务'
}
export const modes = {
  auto: '自动选择',
  rules: '本机偏好',
  quality: '质量优先',
  economy: '成本优先',
  speed: '速度优先'
}
export { costViews }

export const canonicalTier = (level) =>
  level === 'easy' ? 'easy' : level === 'hard' ? 'hard' : 'medium'

export function classify(text = '') {
  const hard =
    /跨(?:模块|系统|服务|仓库)|疑难|架构|根因|复杂|审查|审计|迁移|竞态|死锁|回归排查|security review|architect|root cause|cross.module|migration|deadlock|code review/i.test(
      text
    )
  const direct =
    /(?:改|修|纠|更正|校正)[^\n。；，,]{0,26}错别字|错别字.{0,8}(?:改|纠|修)|仅改文案|单行修改|改个名字|\btypos?\b|one.line change/i.test(
      text
    )
  const easy =
    /简单|样板|补测试|补充测试|小改动|小功能|格式整理|脚本化|simple|boilerplate|minor|unit tests?\b/i.test(
      text
    )
  const topic = /终端|shell|命令行|构建脚本|\bcli\b|\bbash\b|容器|docker/i.test(text)
    ? 'terminal'
    : /代码|测试|开发|编程|实现|重构|接口|组件|修复|仓库|模块审查|代码审查|debug|refactor|code|implement|fix\b|\btests?\b/i.test(
          text
        )
      ? 'code'
      : /推理|数学|证明|定理|逻辑题|theorem|proof\b/i.test(text)
        ? 'reasoning'
        : 'general'
  return { level: direct ? 'direct' : hard ? 'hard' : easy ? 'easy' : 'medium', bench: topic }
}

export function normalize(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('每项任务必须为对象')
  const allowed = [
    'level',
    'bench',
    'mode',
    'costView',
    'cycleBalance',
    'agent',
    'model',
    'effort',
    'minScore',
    'exclude'
  ]
  if (Object.keys(input).some((k) => !allowed.includes(k))) throw new Error('未知任务字段')
  const req = { level: 'medium', bench: 'general', mode: 'auto', ...input }
  for (const [k, values] of [
    ['level', levels],
    ['bench', defaults],
    ['mode', modes]
  ]) {
    if (typeof req[k] !== 'string' || !Object.hasOwn(values, req[k])) throw new Error('无效选项 ' + k)
  }
  if ('costView' in req && (typeof req.costView !== 'string' || !Object.hasOwn(costViews, req.costView)))
    throw new Error('无效选项 costView')
  if ('cycleBalance' in req && typeof req.cycleBalance !== 'boolean')
    throw new Error('无效选项 cycleBalance')
  for (const k of ['agent', 'model', 'effort']) {
    if (k in req && (typeof req[k] !== 'string' || !/^[a-z0-9][a-z0-9.+_:/@-]{0,255}$/i.test(req[k])))
      throw new Error('无效指定项 ' + k)
  }
  if (
    'exclude' in req &&
    (!Array.isArray(req.exclude) ||
      req.exclude.length > 64 ||
      req.exclude.some((x) => typeof x !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(x)))
  )
    throw new Error('exclude 需要 agent ID 数组')
  if ('minScore' in req && (!Number.isFinite(req.minScore) || req.minScore < 0 || req.minScore > 100))
    throw new Error('minScore 范围为 0 到 100')
  return req
}

const metrics = (s, c, t) =>
  Number.isFinite(s) && s >= 0 && Number.isFinite(c) && c >= 0 && Number.isFinite(t) && t > 0
export const dominates = (a, b) =>
  a.score >= b.score &&
  a.cost <= b.cost &&
  a.time <= b.time &&
  (a.score > b.score || a.cost < b.cost || a.time < b.time)

export function pareto(rows) {
  const points = rows.filter((p) => metrics(p.score, p.cost, p.time))
  return points.filter((p) => !points.some((other) => dominates(other, p)))
}

const order = (a, b) =>
  b.score - a.score ||
  a.cost - b.cost ||
  a.time - b.time ||
  Number(b.native) - Number(a.native) ||
  a.model.localeCompare(b.model) ||
  a.agent.localeCompare(b.agent)
const headroom = (row) => (row.quota.status === 'unlimited' ? 100 : (row.quota.score ?? -1))
const poolOrder = (a, b) => headroom(b) - headroom(a) || order(a, b)
export const routeId = (p) => [p.agent, p.model, p.effort || 'default'].join('|')
export function launchArgs(route) {
  if (!route) return []
  return [
    '--agent',
    route.agent,
    ...(route.inherit ? [] : ['--model', route.model, ...(route.effort ? ['--effort', route.effort] : [])])
  ]
}

export function inventory(state, bench, key = 'general', now = Date.now(), held = {}, costView) {
  const { agents, quotas, config = {} } = state
  const activeView =
    costView ?? state.project?.config?.costView ?? config.pricing?.defaultView ?? 'effective'
  const pricingCatalog = state.pricingCatalog ?? bundledPricing
  const suite = bench.suites[key]
  const points = [],
    catalog = []
  for (const a of agents)
    for (const m of a.models) {
      const pool = quotaPool(a.id, m.id, m.family, config.bindings, m.requiresBinding)
      const matchedBinding = bindingKeys(a.id, m.id).some((k) =>
        Object.hasOwn(config.bindings ?? {}, k)
      )
      const billing = matchedBinding ? 'explicit' : pool === 'unknown' ? 'unbound' : 'inferred'
      const limits = [pool]
      if (pool === 'claude') {
        const variant = /(?:^|[-_. ])(fable|opus|sonnet)(?:[-_. ]|$)/i.exec(
          m.canonical ?? m.id.split('/').at(-1)
        )
        const scoped = variant && 'claude:' + variant[1].toLowerCase()
        if (scoped && Object.hasOwn(quotas, scoped)) limits.push(scoped)
      }
      const checks = limits.map((k) => availability(k, quotas, now, held[k] ?? 0, config.reserve ?? 5))
      let quota = checks.find((q) => !['ok', 'unlimited'].includes(q.status)) ?? checks[0]
      if (checks.length > 1 && quota.status === 'ok')
        quota = {
          ...quota,
          remaining: Math.min(...checks.map((q) => q.remaining)),
          score: Math.min(...checks.map((q) => q.score)),
          windows: checks.flatMap((q) => q.windows)
        }
      const info = {
        agent: a.id,
        model: m.id,
        name: m.canonical ?? m.id.split('/').at(-1),
        native: m.native,
        billing,
        pool,
        quota,
        limits,
        canonical: m.canonical,
        isDefault: m.isDefault,
        defaultEffort: m.defaultEffort,
        efforts: m.efforts,
        supported: a.supported,
        alias: m.alias
      }
      const measured = []
      if (a.supported && m.canonical) {
        for (const [name, effort, score, apiCost, time] of suite.rows) {
          if (
            name !== m.canonical ||
            (effort && !m.efforts.includes(effort)) ||
            !metrics(score, apiCost, time)
          )
            continue
          if (effort === null && m.efforts.length) continue
          const priced = priceRoute(info, apiCost, state, now, pricingCatalog)
          const cost = costForView(priced, activeView)
          if (!metrics(score, cost, time)) continue
          measured.push(effort)
          points.push({
            ...info,
            effort,
            score,
            cost,
            apiCost: priced.apiCost,
            effectiveCost: priced.effectiveCost,
            scarcityCost: priced.scarcityCost,
            pricing: priced.pricing,
            costView: activeView,
            time
          })
        }
      }
      const basePriced = priceRoute(info, null, state, now, pricingCatalog)
      catalog.push({
        ...info,
        pricing: basePriced.pricing,
        measured,
        reason: !a.supported
          ? '暂不支持逐次指定模型'
          : m.reason || (!measured.length ? '该评测缺少同档数据' : null)
      })
    }
  return { catalog, points, local: pareto(points).sort(order), costView: activeView }
}

/**
 * 同模型同档位优先专用 harness：
 * - 当原生路线走订阅或无限额度、或者原生折算价不高于非原生路线 5% 以上时，直接优先专用 harness；
 * - 仅当原生路线走按量付费 API 预算且非原生路线明显更便宜（如免费无限或订阅）时，保留非原生路线参与比较。
 */
function preferNative(rows) {
  const key = (r) => (r.canonical || r.model.split('/').at(-1).toLowerCase()) + '|' + r.effort
  const natives = new Map()
  for (const r of rows) {
    if (!r.native) continue
    const k = key(r)
    const list = natives.get(k) ?? []
    list.push(r)
    natives.set(k, list)
  }
  return rows.filter((r) => {
    if (r.native) return true
    const list = natives.get(key(r))
    if (!list?.length) return true
    const keepForPrice = list.every(
      (n) =>
        (n.pool.startsWith('budget:') || (n.pool === 'unlimited' && n.cost > 0)) &&
        r.cost != null &&
        n.cost != null &&
        r.cost < n.cost * 0.95 - 1e-9
    )
    return keepForPrice
  })
}

function fits(r, req) {
  return (
    (!req.agent || r.agent === req.agent) &&
    (!req.model || r.model === req.model || r.model.split('/').at(-1) === req.model) &&
    (!req.effort || (r.effort !== undefined ? r.effort === req.effort : r.efforts.includes(req.effort)))
  )
}

const usable = (r) => r.quota.status === 'ok' || r.quota.status === 'unlimited'
const fallbackRoute = (item, effort, points, costView) =>
  points.find((p) => p.agent === item.agent && p.model === item.model && p.effort === effort) || {
    ...item,
    effort,
    score: null,
    cost: null,
    apiCost: null,
    effectiveCost: null,
    scarcityCost: null,
    costView,
    time: null
  }

// DeepSeek Flash max 作为视觉参照点，不再作为费用截断门槛，避免过滤 $0 无限与低价高分模型。
export function anchorFor(suite) {
  const rows = suite.rows.filter(
    ([name, effort]) => name === 'DeepSeek V4.1 Flash 1214' && effort === 'max'
  )
  if (rows.length !== 1) return null
  const [name, effort, score, cost, time] = rows[0]
  return metrics(score, cost, time) ? { name, effort, score, cost, apiCost: cost, time } : null
}

export function frontier2D(rows) {
  const sorted = rows
    .filter((r) => metrics(r.score, r.cost, r.time))
    .sort(
      (a, b) =>
        a.cost - b.cost ||
        b.score - a.score ||
        a.time - b.time ||
        Number(b.native) - Number(a.native) ||
        poolOrder(a, b) ||
        routeId(a).localeCompare(routeId(b))
    )
  let best = -Infinity
  return sorted.filter((p) => {
    if (p.score <= best) return false
    best = p.score
    return true
  })
}

// 从前沿曲线抽取至多 3 个代表点：经济（简单）、均衡（中等）、高分（困难）。
export function representatives(curve, ratio = 90) {
  const low = curve[0],
    high = curve.at(-1)
  const tag = (row, role) => ({ ...row, role })
  if (!low) return []
  if (low === high) return [tag(low, 'only')]
  const result = [tag(low, 'economy')]
  if (curve.length > 2) {
    const pos = curve.filter((p) => p.cost > 0)
    const scale = low.cost > 0 ? null : pos.length ? pos[0].cost / 2 : 1
    const costX = (c) => (scale == null ? Math.log(c / low.cost) : Math.log1p(c / scale))
    const span = costX(high.cost) - costX(low.cost)
    const scoreSpan = high.score - low.score
    const lift = (p) =>
      (scoreSpan > 0 ? (p.score - low.score) / scoreSpan : 0) -
      (span > 0 ? (costX(p.cost) - costX(low.cost)) / span : 0)
    const target = curve.find((p) => p.score >= (high.score * ratio) / 100)
    const middle =
      target && target !== low && target !== high
        ? target
        : curve.slice(1, -1).sort((a, b) => lift(b) - lift(a) || a.time - b.time || poolOrder(a, b))[0]
    result.push(tag(middle, 'balanced'))
  }
  result.push(tag(high, 'quality'))
  return result
}

/** 将前沿至多 3 个代表点一对一映射到 简单(easy) / 中等(medium) / 困难(hard)。 */
export function tierDefaults(front) {
  if (!front.length) return { easy: null, medium: null, hard: null }
  if (front.length === 1) return { easy: front[0], medium: front[0], hard: front[0] }
  if (front.length === 2) {
    const mid = front[0].score >= front[1].score * 0.88 ? front[0] : front[1]
    return { easy: front[0], medium: mid, hard: front[1] }
  }
  return { easy: front[0], medium: front[1], hard: front[2] }
}

/**
 * 校验三档单调顺序（费用与得分均须满足 low ≤ high，允许同一路线合点）。
 * 禁止困难档出现在中等档左侧或更低分，也禁止简单档出现在中等档右侧或更高分。
 */
export function tierOrderOk(low, high) {
  if (!low || !high) return true
  if (low.agent && high.agent && routeId(low) === routeId(high)) return true
  if (low.cost == null || high.cost == null || low.score == null || high.score == null) return true
  return low.cost <= high.cost + 1e-9 && low.score <= high.score + 1e-9
}

export function canAssignTier(point, tier, tiers) {
  if (!point || !point.eligible) return false
  const easy = tiers?.easy?.route ?? null
  const medium = tiers?.medium?.route ?? null
  const hard = tiers?.hard?.route ?? null
  if (tier === 'easy') return tierOrderOk(point, medium) && tierOrderOk(point, hard)
  if (tier === 'hard') return tierOrderOk(easy, point) && tierOrderOk(medium, point)
  return tierOrderOk(easy, point) && tierOrderOk(point, hard)
}

export function tierOrderError(tier) {
  if (tier === 'hard') return '困难档须 ≥ 中等档（不能选在中等档左侧或更低分）；如需下移请先调整中等档。'
  if (tier === 'easy') return '简单档须 ≤ 中等档（不能选在中等档右侧或更高分）；如需上移请先调整中等档。'
  return '中等档须介于简单档与困难档之间（费用与得分均须满足 简单 ≤ 中等 ≤ 困难）。'
}

const tierRoleDesc = {
  easy: '前沿经济档（优先 $0 无限与低折算成本）',
  medium: '前沿均衡档（高性价比拐点）',
  hard: '前沿高分档（可用最高能力）'
}

/**
 * 统一解析某基准的三档固定基准路线（Layer 1），严格保证 简单 ≤ 中等 ≤ 困难：
 * 1. 先匹配项目 .frontier-route.json 中有效且互相有序的指定档；
 * 2. 若外部手动改写导致两档倒挂，保护高难档并将冲突档位回退为自动约束重选；
 * 3. 所有自动档（含单档重置或额度耗尽回退）均在相邻已锁定档位边界内选取，绝不出现倒挂。
 */
export function resolveSuiteTiers(curve, measured, config = {}, projectBenchTiers = null, benchKey = 'general') {
  const balancedRatio = (config.qualityRatio ?? [90, 98])[0]
  const front = representatives(curve, balancedRatio)
  const autoMap = tierDefaults(front)

  const overrides = {}
  const matched = {}
  const orderConflict = {}
  for (const t of tierKeys) {
    const ov = projectBenchTiers?.[t] ?? null
    overrides[t] = ov
    matched[t] = ov ? (measured.find((r) => routeId(r) === routeId(ov)) ?? null) : null
  }
  if (matched.easy && matched.hard && !tierOrderOk(matched.easy, matched.hard)) {
    matched.easy = null
    orderConflict.easy = true
  }
  if (matched.medium && matched.hard && !tierOrderOk(matched.medium, matched.hard)) {
    matched.medium = null
    orderConflict.medium = true
  }
  if (matched.easy && matched.medium && !tierOrderOk(matched.easy, matched.medium)) {
    matched.easy = null
    orderConflict.easy = true
  }

  const resolved = { easy: null, medium: null, hard: null }
  const sources = { easy: 'auto', medium: 'auto', hard: 'auto' }
  const reasons = { easy: '', medium: '', hard: '' }

  const legacyPickFor = (t) => {
    if (overrides[t]) return null
    const lp =
      config.picks?.[benchKey + '/' + t] ?? (t === 'medium' ? config.picks?.[benchKey + '/routine'] : null)
    return lp ? (front.find((r) => routeId(r) === routeId(lp)) ?? null) : null
  }

  // 1) hard
  if (matched.hard) {
    resolved.hard = matched.hard
    sources.hard = 'project'
    reasons.hard = '采用项目 .frontier-route.json 指定的「困难」档模型。'
  } else {
    const lowH = matched.medium ?? matched.easy ?? null
    const legacyH = legacyPickFor('hard')
    if (legacyH && tierOrderOk(lowH, legacyH)) {
      resolved.hard = legacyH
      sources.hard = 'pick'
      reasons.hard = '应用本机保存的首选组合。'
    } else if (autoMap.hard && tierOrderOk(lowH, autoMap.hard)) {
      resolved.hard = autoMap.hard
    } else {
      resolved.hard = curve.filter((p) => tierOrderOk(lowH, p)).at(-1) ?? lowH ?? autoMap.hard
    }
  }

  // 2) easy
  if (matched.easy) {
    resolved.easy = matched.easy
    sources.easy = 'project'
    reasons.easy = '采用项目 .frontier-route.json 指定的「简单」档模型。'
  } else {
    const highE = matched.medium ?? resolved.hard ?? null
    const legacyE = legacyPickFor('easy')
    if (legacyE && tierOrderOk(legacyE, highE)) {
      resolved.easy = legacyE
      sources.easy = 'pick'
      reasons.easy = '应用本机保存的首选组合。'
    } else if (autoMap.easy && tierOrderOk(autoMap.easy, highE)) {
      resolved.easy = autoMap.easy
    } else {
      resolved.easy = curve.filter((p) => tierOrderOk(p, highE))[0] ?? highE ?? autoMap.easy
    }
  }

  // 3) medium（夹在已确定的 easy 与 hard 之间，严格满足 easy <= medium <= hard）
  if (matched.medium) {
    resolved.medium = matched.medium
    sources.medium = 'project'
    reasons.medium = '采用项目 .frontier-route.json 指定的「中等」档模型。'
  } else {
    const lowM = resolved.easy
    const highM = resolved.hard
    const legacyM = legacyPickFor('medium')
    if (legacyM && tierOrderOk(lowM, legacyM) && tierOrderOk(legacyM, highM)) {
      resolved.medium = legacyM
      sources.medium = 'pick'
      reasons.medium = '应用本机保存的首选组合。'
    } else if (autoMap.medium && tierOrderOk(lowM, autoMap.medium) && tierOrderOk(autoMap.medium, highM)) {
      resolved.medium = autoMap.medium
    } else {
      const between = curve.filter((p) => tierOrderOk(lowM, p) && tierOrderOk(p, highM))
      resolved.medium = between.length
        ? tierDefaults(representatives(between, balancedRatio)).medium
        : (highM ?? lowM ?? autoMap.medium)
    }
  }

  for (const t of tierKeys) {
    if (reasons[t]) continue
    if (orderConflict[t]) {
      sources[t] = 'auto-fallback'
      reasons[t] = `项目指定的「${tierLabels[t]}」档与其他档位顺序冲突，已按 简单 ≤ 中等 ≤ 困难 自动调整。`
    } else if (overrides[t]) {
      sources[t] = 'auto-fallback'
      reasons[t] = `项目指定的「${tierLabels[t]}」档当前不可用，已自动回退到${tierRoleDesc[t]}。`
    } else {
      reasons[t] = `${tierLabels[t]}任务自动路由到${tierRoleDesc[t]}。`
    }
  }

  return {
    front,
    autoMap,
    tiers: Object.fromEntries(
      tierKeys.map((t) => [t, { route: resolved[t], source: sources[t], reason: reasons[t] }])
    )
  }
}

function routeCycleState(route, quotas, now, held = {}) {
  if (!route) return null
  const limits = Array.isArray(route.limits) && route.limits.length ? route.limits : [route.pool]
  let worst = null
  for (const p of limits) {
    const st = poolCycleState(p, quotas?.[p], now, held[p] ?? 0)
    if (!worst || st.pressure > worst.pressure) worst = st
  }
  return worst
}

const isFiniteSub = (route) =>
  !!route &&
  route.pool &&
  route.pool !== 'unlimited' &&
  route.pool !== 'unknown' &&
  route.pool !== 'disabled' &&
  !route.pool.startsWith('budget:') &&
  route.quota?.status === 'ok'

/**
 * Layer 2：周期余量调度（独立于静态帕累托图，仅对非项目锁定的自动档生效）。
 * 优先消耗「临近重置且本周期余量富余」或避开「本周期消耗过快」的有限订阅池，
 * 同时严守质量底线（困难 ≥ 97% 且不低于中等，中等 ≥ 95% 且不低于简单，绝不替代 $0 无限）。
 */
function applyCycleBalance(tier, baseEntry, resolvedTiers, candidates, state, now, held = {}) {
  const baseRoute = baseEntry?.route
  if (!baseRoute || baseEntry.source === 'project') return null
  if (!isFiniteSub(baseRoute)) return null
  const src = routeCycleState(baseRoute, state.quotas, now, held)
  if (!src || !src.finite) return null

  const minRatio = tier === 'hard' ? 0.97 : 0.95
  const lowerFloor =
    tier === 'hard'
      ? (resolvedTiers.medium?.route?.score ?? 0)
      : tier === 'medium'
        ? (resolvedTiers.easy?.route?.score ?? 0)
        : 0
  const scoreFloor = Math.max(baseRoute.score * minRatio, lowerFloor)

  const alts = []
  for (const c of candidates) {
    if (!isFiniteSub(c) || c.pool === baseRoute.pool) continue
    if (c.score == null || c.score < scoreFloor - 1e-9) continue
    const dst = routeCycleState(c, state.quotas, now, held)
    if (!dst || !dst.finite) continue
    const surplusTrigger =
      dst.hasCountdown && dst.pressure <= 0.65 && dst.remaining >= 25 && dst.pressure <= src.pressure * 0.72
    const scarcityTrigger =
      (src.pressure >= 1.4 || src.remaining <= 25) && dst.remaining >= 35 && dst.pressure <= src.pressure * 0.75
    if (!surplusTrigger && !scarcityTrigger) continue
    alts.push({
      route: c,
      dst,
      trigger: surplusTrigger ? 'surplus' : 'scarcity',
      upgrade: c.score >= baseRoute.score - 1e-9
    })
  }
  if (!alts.length) return null

  alts.sort((a, b) => {
    const pDiff = Math.round(a.dst.pressure * 20) - Math.round(b.dst.pressure * 20)
    if (pDiff !== 0) return pDiff
    if (a.upgrade !== b.upgrade) return Number(b.upgrade) - Number(a.upgrade)
    if (a.upgrade) {
      return (
        a.route.effectiveCost - b.route.effectiveCost ||
        b.route.score - a.route.score ||
        a.route.time - b.route.time ||
        poolOrder(a.route, b.route)
      )
    }
    return (
      b.route.score - a.route.score ||
      a.route.effectiveCost - b.route.effectiveCost ||
      a.route.time - b.route.time ||
      poolOrder(a.route, b.route)
    )
  })

  const best = alts[0]
  const winInfo = [
    best.dst.windowKind ? `${best.dst.windowKind}剩 ${best.dst.spotlightRemaining ?? best.dst.remaining}%` : `剩 ${best.dst.remaining}%`,
    best.dst.countdown ? `${best.dst.countdown}后重置` : ''
  ]
    .filter(Boolean)
    .join('，')
  const srcTag = src.windowKind ? `${src.windowKind}余量` : '余量'
  const reason =
    best.trigger === 'surplus'
      ? `周期余量调度：优先消耗周余量富余且临近重置的订阅（${winInfo}），基准 ${baseRoute.name} ${baseRoute.effort ?? '默认'} 临时借调至 ${best.route.name} ${best.route.effort ?? '默认'}。`
      : `周期余量调度：当前池${srcTag}偏紧（剩 ${src.remaining}%），借调至更宽裕订阅（${winInfo}）执行 ${best.route.name} ${best.route.effort ?? '默认'}。`

  return {
    route: best.route,
    cycleShift: {
      trigger: best.trigger,
      reason,
      fromPool: src,
      toPool: best.dst
    }
  }
}

function objective(mode) {
  if (mode === 'economy') return (a, b) => a.cost - b.cost || a.time - b.time || poolOrder(a, b)
  if (mode === 'speed') return (a, b) => a.time - b.time || a.cost - b.cost || poolOrder(a, b)
  return (a, b) => b.score - a.score || poolOrder(a, b)
}

function prefsFor(config, level) {
  const tier = canonicalTier(level)
  const p = config.preferences ?? {}
  if (p[level]?.length) return p[level]
  if (tier === 'medium' && p.routine?.length) return p.routine
  if (tier === 'easy' && p.routine?.length) return p.routine
  return p[tier] ?? []
}

function fallbackAllowed(config, level) {
  const tier = canonicalTier(level)
  const fb = config.fallback ?? {}
  if (Object.hasOwn(fb, level)) return fb[level]
  if (tier !== 'hard' && Object.hasOwn(fb, 'routine')) return fb.routine
  if (Object.hasOwn(fb, tier)) return fb[tier]
  return true
}

// 每个偏好可限定一组候选，也可锁定准确组合或继承 harness 默认值。用户只覆盖明确指定的字段。
function preferred(req, preferences, active, points, floor, costView) {
  const choices = []
  for (const pref of preferences) {
    const items = active.filter((r) => r.agent === pref.agent && r.supported && usable(r))
    for (const item of items) {
      if (pref.inherit && !item.isDefault) continue
      if (pref.model && pref.model !== item.model) continue
      const effort = req.effort ?? pref.effort ?? (pref.inherit ? item.defaultEffort : null)
      if (effort && !item.efforts.includes(effort)) continue
      let matches = points.filter(
        (r) =>
          r.agent === item.agent &&
          r.model === item.model &&
          (!effort || r.effort === effort) &&
          r.score >= floor
      )
      if (pref.inherit || (pref.model && effort)) {
        const route = fallbackRoute(item, effort, points, costView)
        if (req.minScore != null && (route.score == null || route.score < req.minScore)) continue
        matches = [{ ...route, inherit: !!(pref.inherit && !req.model && !req.effort) }]
      }
      choices.push(...matches)
    }
  }
  return preferNative(choices).sort(poolOrder)
}

export function plan(state, bench, input = {}, now = Date.now(), held = {}, precomputedInv = null) {
  const req = normalize(input)
  const tier = canonicalTier(req.level)
  const pinned = !!(req.agent || req.model || req.effort)
  const config = state.config ?? {}
  const activeView =
    req.costView ?? state.project?.config?.costView ?? config.pricing?.defaultView ?? 'effective'
  const { catalog, points, local } =
    precomputedInv ?? inventory(state, bench, req.bench, now, held, activeView)
  const reference = anchorFor(bench.suites[req.bench])
  const manual = req.mode === 'rules' || !!req.model || !!(req.agent && req.effort)
  // 统一基准质量下限：确保简单 / 中等 / 困难共享同一条帕累托前沿曲线。
  const floor = req.minScore ?? (manual ? 0 : (config.thresholds?.[req.bench] ?? defaults[req.bench])[0])
  const excluded = new Set(req.exclude ?? [])
  const relevant = catalog.filter((r) => fits(r, req))
  let active = relevant.filter((r) => !excluded.has(r.agent))
  const diagnostics = new Map()
  for (const r of relevant) {
    if (excluded.has(r.agent)) diagnostics.set(r.agent, '已按本批要求排除')
    else if (!r.supported) diagnostics.set(r.agent, '暂不支持逐次指定模型')
    else if (!usable(r)) diagnostics.set(r.pool, r.quota.reason || '额度不可用')
  }
  const blocked = Array.from(diagnostics, ([pool, reason]) => ({ pool, reason }))
  const base = {
    request: req,
    tier,
    costView: activeView,
    suite: bench.suites[req.bench].name,
    unit: bench.suites[req.bench].unit,
    snapshot: bench.date,
    reference,
    curve: [],
    floor,
    measured: points.length,
    localCount: local.length,
    blocked
  }
  function answer(decision, reason, chosen = null, frontier = [], scope = '', extra = {}) {
    const route = chosen
      ? { ...chosen, onLocalFront: local.some((r) => routeId(r) === routeId(chosen)) }
      : null
    return { ...base, ...extra, decision, reason, route, args: launchArgs(route), scope, frontier }
  }
  if (req.level === 'direct') return answer('direct', '改动简单或任务不宜拆分，由协调器完成。')
  if (!active.length)
    return answer(
      'hold',
      relevant.length
        ? '符合要求的 harness 均已排除。'
        : pinned
          ? '目录没有符合指定条件的组合，保留原要求。'
          : '本机没有可用模型。'
    )
  if (!active.some((r) => r.supported && usable(r)))
    return answer('hold', '可选额度不足、已停用、未知或无法指定模型，请检查额度绑定。')
  const preferences = prefsFor(config, req.level)
  const allowFallback = fallbackAllowed(config, req.level)
  if (req.mode === 'rules' && !preferences.length && !pinned)
    return answer('hold', '该难度尚未配置本机偏好。')
  if ((req.mode === 'rules' || (req.mode === 'auto' && pinned)) && preferences.length) {
    const choices = preferred(req, preferences, active, points, floor, activeView)
    if (
      choices.length &&
      (manual || (req.agent && choices[0].inherit) || (choices[0].score != null && choices[0].score >= floor))
    ) {
      const chosen = choices[0]
      const pool = choices.filter((r) => r.pool === chosen.pool)
      const front = representatives(frontier2D(pool.filter((r) => r.score != null && r.score >= floor)))
      if (chosen.score == null || chosen.score < floor) base.floor = req.minScore ?? 0
      const note =
        chosen.score == null
          ? '该档缺少评测。'
          : front.some((r) => routeId(r) === routeId(chosen))
            ? '该组合在偏好范围的前沿。'
            : '本机偏好指定该组合。'
      return answer(
        'worker',
        '保留指定条件，在本机偏好中按可用额度排序。' + note,
        chosen,
        front,
        '本机偏好'
      )
    }
    if (req.mode === 'rules' || !allowFallback) {
      const allowed = (r) => preferences.some((p) => p.agent === r.agent)
      const outside =
        (req.agent && !preferences.some((p) => p.agent === req.agent)) ||
        (req.model && !relevant.some(allowed))
      if (!outside) {
        if (!req.model && !req.effort)
          return answer('hold', '本机偏好的组合不可用，请检查目录、预检排除项与额度。')
        active = active.filter(allowed)
        if (!active.some((r) => r.supported && usable(r)))
          return answer('hold', '满足本机偏好与用户约束的组合没有可用额度。')
      }
    }
  }
  const restrict = preferences.length && allowFallback === false && !pinned
  const allowedAgents = new Set(
    active.filter((r) => !restrict || preferences.some((p) => p.agent === r.agent)).map((r) => r.agent)
  )
  const measured = points.filter(
    (r) => fits(r, req) && allowedAgents.has(r.agent) && usable(r) && r.score >= floor
  )
  const candidates = preferNative(measured)
  // 确切模型可主动使用缺测档。不得用另一档的数字补齐或绕过显式质量下限。
  if (req.model && !candidates.length && req.minScore == null) {
    const exact = preferNative(
      active
        .filter((r) => r.supported && usable(r))
        .map((r) => fallbackRoute(r, req.effort ?? r.defaultEffort, points, activeView))
    ).sort(poolOrder)
    if (exact.length)
      return answer('worker', '保留指定模型及可用档位，本次组合缺少同档评测。', exact[0], [], '用户指定')
  }
  if (!candidates.length)
    return answer(
      'hold',
      manual ? '可用范围缺少同档评测或未达到质量门槛。' : '当前质量门槛与额度条件下暂无可用前沿组合。'
    )
  const curve = frontier2D(candidates)
  base.curve = curve.map(routeId)
  const resolved = resolveSuiteTiers(
    curve,
    measured,
    config,
    !pinned ? state.project?.config?.tiers?.[req.bench] : null,
    req.bench
  )
  const front = resolved.front
  const scope = pinned
    ? '指定范围'
    : { effective: '用户折算前沿', scarcity: '稀缺加权前沿', api: 'API 标价前沿' }[activeView]

  let why = ''
  let chosen
  let baseChosen = null
  let baseSource = 'auto'
  let cycleShift = null
  let selectionSource = 'auto'

  if (req.mode === 'auto' || req.mode === 'rules') {
    const entry = resolved.tiers[tier]
    chosen = entry.route
    baseChosen = entry.route
    baseSource = entry.source
    selectionSource = entry.source
    why = entry.reason

    const cycleEnabled = req.cycleBalance ?? config.pricing?.cycleBalance ?? true
    if (req.mode === 'auto' && !pinned && cycleEnabled && activeView !== 'api') {
      const shifted = applyCycleBalance(tier, entry, resolved.tiers, candidates, state, now, held)
      if (shifted) {
        chosen = shifted.route
        selectionSource = 'cycle'
        why = shifted.cycleShift.reason
        cycleShift = {
          ...shifted.cycleShift,
          from: baseChosen,
          to: chosen
        }
      }
    }
  } else {
    chosen = [...front].sort(objective(req.mode))[0]
    baseChosen = chosen
    why = {
      quality: '在候选中选择得分最高的组合。',
      speed: '在候选中选择单题耗时最短的组合。',
      economy:
        '在候选中选择' +
        ({ effective: '用户折算费用', scarcity: '稀缺加权成本', api: 'API 标价' }[activeView]) +
        '最低的组合。'
    }[req.mode]
  }
  return answer('worker', why, chosen, front, scope, {
    selectionSource,
    baseSource,
    baseRoute: baseChosen,
    cycleShift
  })
}

export function batch(state, bench, requests, now = Date.now()) {
  if (!Array.isArray(requests) || !requests.length || requests.length > 32)
    throw new Error('每批需要 1 至 32 项任务')
  const held = Object.create(null)
  const buffer = state.config?.workerBuffer ?? 5
  const plans = requests.map((input) => {
    const result = plan(state, bench, input, now, held)
    const route = result.route
    if (route && route.quota.status !== 'unlimited') {
      for (const pool of route.limits) {
        const step = state.quotas[pool]?.budget?.step ?? buffer
        held[pool] = (held[pool] ?? 0) + step
      }
    }
    return result
  })
  return { plans, held, buffer }
}
