import { profile } from './policy.mjs'
import { bench, scan } from './local.mjs'
import {
  batch,
  canonicalTier,
  defaults,
  frontier2D,
  inventory,
  launchArgs,
  normalize,
  plan,
  representatives,
  routeId,
  tierDefaults,
  tierKeys,
  tierLabels
} from './router.mjs'
import { bundledPricing, poolCycleState, pricingSummary } from './pricing.mjs'

export async function discover(options = {}) {
  const resolved = options.config ? options : await profile(options)
  return scan({ ...options, ...resolved })
}

function compactPricing(pricing) {
  if (!pricing) return null
  return {
    factor: pricing.factor,
    modelMultiplier: pricing.modelMultiplier,
    scarcityMultiplier: pricing.scarcityMultiplier,
    source: pricing.source,
    tier: pricing.tier,
    tierLabel: pricing.tierLabel,
    observedPct: pricing.observedPct
  }
}

export function compactRoute(route) {
  if (!route) return null
  const {
    agent,
    model,
    effort,
    name,
    native,
    pool,
    quota,
    score,
    cost,
    apiCost,
    effectiveCost,
    scarcityCost,
    costView,
    pricing,
    time,
    inherit,
    onLocalFront
  } = route
  return {
    agent,
    model,
    effort,
    name,
    native,
    pool,
    quota: quota.status,
    remaining: quota.remaining,
    role: route.role ?? null,
    source: quota.source,
    billing: route.billing,
    limits: route.limits,
    quotaScore: quota.score == null ? null : Number(quota.score.toFixed(2)),
    score,
    cost,
    apiCost: apiCost ?? null,
    effectiveCost: effectiveCost ?? null,
    scarcityCost: scarcityCost ?? null,
    costView: costView ?? 'effective',
    pricing: compactPricing(pricing),
    time,
    inherit: !!inherit,
    ...(onLocalFront == null ? {} : { onLocalFront })
  }
}

function compactCycleShift(shift) {
  if (!shift) return null
  return {
    trigger: shift.trigger,
    reason: shift.reason,
    from: compactRoute(shift.from),
    to: compactRoute(shift.to),
    fromPool: shift.fromPool,
    toPool: shift.toPool
  }
}

export function brief(result, limit = 3) {
  const { frontier, route, baseRoute, cycleShift, curve = [], ...rest } = result
  return {
    ...rest,
    route: compactRoute(route),
    ...(baseRoute && (!route || routeId(baseRoute) !== routeId(route))
      ? { baseRoute: compactRoute(baseRoute) }
      : {}),
    ...(cycleShift ? { cycleShift: compactCycleShift(cycleShift) } : {}),
    curveCount: curve.length,
    frontierCount: frontier.length,
    frontier: frontier.slice(0, Math.min(3, limit)).map(compactRoute)
  }
}

function overviewFrom(state, key, inv, pricing) {
  const { catalog, points, local } = inv
  return {
    at: state.at,
    snapshot: bench.date,
    costView: inv.costView,
    counts: state.counts,
    suite: bench.suites[key].name,
    unit: bench.suites[key].unit,
    measured: points.length,
    frontier: local.map(compactRoute),
    agents: state.agents.map(({ models, ...a }) => ({
      ...a,
      models: catalog
        .filter((m) => m.agent === a.id)
        .map((m) => ({
          id: m.model,
          name: m.canonical,
          native: m.native,
          pool: m.pool,
          billing: m.billing,
          status: m.quota.status,
          efforts: m.efforts,
          defaultEffort: m.defaultEffort,
          measured: m.measured,
          pricing: compactPricing(m.pricing),
          reason: m.reason,
          alias: m.alias
        }))
    })),
    quotas: state.quotas,
    pricing,
    calibrationStatus: state.calibrationStatus ?? 'prior',
    calibrationHint: state.calibrationHint ?? null,
    issues: state.issues
  }
}

export function overview(state, key, now = Date.now(), costView) {
  const inv = inventory(state, bench, key, now, {}, costView)
  const pricing = pricingSummary(state, state.pricingCatalog ?? bundledPricing)
  return overviewFrom(state, key, inv, pricing)
}

export function compare(state, input, now = Date.now()) {
  const req = normalize(input)
  const activeTier = canonicalTier(req.level)
  const { bindings = {}, budgets = {}, preferences = {}, picks = {}, pricing: pricingPolicy = {} } =
    state.config ?? {}
  const activeView =
    req.costView ?? state.project?.config?.costView ?? pricingPolicy.defaultView ?? 'effective'
  const inv = inventory(state, bench, req.bench, now, {}, activeView)
  const pricing = pricingSummary(state, state.pricingCatalog ?? bundledPricing)

  // 用同一份 inventory 一次性算出 简单 / 中等 / 困难 三档路由
  const tierPlans = {}
  for (const t of tierKeys) {
    tierPlans[t] = plan(state, bench, { ...req, level: t, costView: activeView }, now, {}, inv)
  }
  const result = tierPlans[activeTier]

  // 基准统一前沿曲线（用于画图、三档代表点与标注）
  const floor = (state.config?.thresholds?.[req.bench] ?? defaults[req.bench])[0]
  const usablePoints = inv.points.filter(
    (p) => ['ok', 'unlimited'].includes(p.quota.status) && p.score >= floor
  )
  const unifiedCurve = frontier2D(usablePoints)
  const curveSet = new Set(unifiedCurve.map(routeId))
  const unifiedFront = representatives(unifiedCurve, (state.config?.qualityRatio ?? [90, 98])[0])
  const autoDefaults = tierDefaults(unifiedFront)
  const short = new Map(unifiedFront.map((p, i) => [routeId(p), i]))

  const tiersByRoute = new Map()
  const tiers = {}
  for (const t of tierKeys) {
    const tp = tierPlans[t]
    const baseRoute = tp.baseRoute ?? tp.route
    const dispatchRoute = tp.route
    const id = baseRoute ? routeId(baseRoute) : null
    if (id) {
      const list = tiersByRoute.get(id) ?? []
      list.push(t)
      tiersByRoute.set(id, list)
    }
    const projectOverride = state.project?.config?.tiers?.[req.bench]?.[t] ?? null
    tiers[t] = {
      tier: t,
      label: tierLabels[t],
      decision: tp.decision,
      reason: tp.reason,
      source: tp.baseSource ?? tp.selectionSource ?? 'auto',
      override: projectOverride,
      route: compactRoute(baseRoute),
      dispatchRoute: compactRoute(dispatchRoute),
      cycleShift: compactCycleShift(tp.cycleShift),
      args: launchArgs(dispatchRoute),
      autoRoute: compactRoute(autoDefaults[t])
    }
  }

  const key = req.bench + '/' + activeTier
  const pick = picks[key] ?? (activeTier === 'medium' ? picks[req.bench + '/routine'] : null)

  const plot = inv.points.map((p) => {
    const id = routeId(p)
    const choice = short.get(id) ?? -1
    const assignedTiers = tiersByRoute.get(id) ?? []
    const eligible = ['ok', 'unlimited'].includes(p.quota.status) && p.score >= floor
    const reason = assignedTiers.length
      ? assignedTiers.map((t) => tierLabels[t] + '档').join(' / ')
      : curveSet.has(id)
        ? '前沿点（可点选分配）'
        : p.score < floor
          ? '低于得分门槛'
          : !['ok', 'unlimited'].includes(p.quota.status)
            ? (p.quota.reason ?? '额度不可用')
            : '可用点（可点选分配）'
    return {
      name: p.name,
      agent: p.agent,
      model: p.model,
      effort: p.effort,
      pool: p.pool,
      native: p.native,
      score: p.score,
      cost: p.cost,
      apiCost: p.apiCost,
      effectiveCost: p.effectiveCost,
      scarcityCost: p.scarcityCost,
      pricing: compactPricing(p.pricing),
      time: p.time,
      eligible,
      tiers: assignedTiers,
      choice,
      onCurve: curveSet.has(id),
      reason
    }
  })

  const projectInfo = {
    dir: state.project?.dir ?? null,
    name: state.project?.name ?? (state.project?.dir ? state.project.dir.split('/').at(-1) : null),
    file: state.project?.file ?? null,
    revision: state.project?.revision ?? '',
    tiers: state.project?.config?.tiers ?? {},
    error: state.project?.error ?? null
  }

  const cyclePools = {}
  for (const [pool, q] of Object.entries(state.quotas ?? {})) {
    const st = poolCycleState(pool, q, now)
    if (st.finite) cyclePools[pool] = st
  }

  return {
    policy: { revision: state.revision, bindings, budgets, pricing: pricingPolicy, pick: pick ?? null },
    project: projectInfo,
    cycleBalance: state.config?.pricing?.cycleBalance !== false,
    cyclePools,
    result: brief(result, 3),
    tiers,
    plot,
    selected: result.route ? (short.get(routeId(result.route)) ?? -1) : -1,
    options: unifiedFront.map((r) => ({ ...compactRoute(r), args: launchArgs(r) })),
    pricing,
    calibrationStatus: state.calibrationStatus ?? 'prior',
    calibrationHint: state.calibrationHint ?? null,
    inventory: overviewFrom(state, req.bench, inv, pricing)
  }
}

export function planMany(state, requests, now = Date.now()) {
  const { plans, ...rest } = batch(state, bench, requests, now)
  return {
    ...rest,
    at: state.at,
    project: state.project?.dir ? { dir: state.project.dir, file: state.project.file } : null,
    calibrationStatus: state.calibrationStatus ?? 'prior',
    calibrationHint: state.calibrationHint ?? null,
    issues: state.issues,
    plans: plans.map((r) => brief(r, 3))
  }
}
