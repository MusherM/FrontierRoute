export type CostView = 'effective' | 'scarcity' | 'api'
export type TierKey = 'easy' | 'medium' | 'hard'
export type Job = { level: string; bench: string; mode: string; costView?: CostView }
export type LinkState = { status: 'connected' | 'offline' | 'conflict' }
export type PricingMeta = {
  factor: number
  modelMultiplier: number
  scarcityMultiplier: number
  source: 'unlimited' | 'override' | 'calibrated' | 'prior' | 'api'
  tier: string | null
  tierLabel: string
  observedPct: number
}
export type PoolPricing = {
  pool: string
  kind: string
  factor: number
  source: 'unlimited' | 'override' | 'calibrated' | 'prior' | 'api'
  tier: string | null
  tierLabel: string
  tierDetected?: boolean
  monthlyUSD: number | null
  weeklyApiEquivUSD: number | null
  priorWeeklyApiEquivUSD: number | null
  observedPct: number
}
export type PricingCatalogPlan = {
  label: string
  defaultTier: string
  tiers: { id: string; label: string; monthlyUSD: number; weeklyApiEquivUSD: number }[]
}
export type PricingSummary = {
  date: string
  source: string
  defaultView: CostView
  pools: Record<string, PoolPricing>
  catalog: Record<string, PricingCatalogPlan>
}
export type Route = {
  agent: string
  model: string
  name: string
  effort: string | null
  native: boolean
  billing: string
  pool: string
  quota: string
  remaining: number | null
  role: string | null
  source: string
  limits: string[]
  quotaScore: number | null
  score: number | null
  cost: number | null
  apiCost: number | null
  effectiveCost: number | null
  scarcityCost: number | null
  costView: CostView
  pricing: PricingMeta | null
  time: number | null
  inherit: boolean
  onLocalFront?: boolean
}
export type Result = {
  decision: 'worker' | 'direct' | 'hold'
  args: string[]
  reason: string
  route: Route | null
  scope: string
  tier?: TierKey
  selectionSource?: string
  costView: CostView
  request: Job
  floor: number
  cutoff?: number
  localCount: number
  frontierCount: number
  curveCount: number
  measured: number
  snapshot: string
  reference: { name: string; effort: string | null; score: number; cost: number; apiCost: number; time: number } | null
  frontier: Route[]
  unit: string
  suite: string
  blocked: { pool: string; reason: string }[]
}
export type CyclePoolState = {
  pool: string
  finite: boolean
  pressure: number
  remaining: number | null
  spotlightRemaining?: number
  resetAt: number | null
  windowKind: string
  countdown: string
  hasCountdown: boolean
  status: 'surplus' | 'balanced' | 'tight' | 'none'
}
export type CycleShift = {
  trigger: 'surplus' | 'scarcity'
  reason: string
  from: Route | null
  to: Route | null
  fromPool: CyclePoolState
  toPool: CyclePoolState
}
export type TierEntry = {
  tier: TierKey
  label: string
  decision: 'worker' | 'direct' | 'hold'
  reason: string
  source: 'auto' | 'project' | 'auto-fallback' | 'pick' | 'cycle'
  override: PickRoute | null
  route: Route | null
  dispatchRoute?: Route | null
  cycleShift?: CycleShift | null
  args: string[]
  autoRoute: Route | null
}
export type ProjectInfo = {
  dir: string | null
  name: string | null
  file: string | null
  revision: string
  tiers: Record<string, Partial<Record<TierKey, PickRoute>>>
  error: string | null
}
export type Quota = {
  status: string
  source: string
  reason?: string
  budget?: { unit: string; balance: number; perJob: number }
  remaining: number | null
  score: number | null
  windows: { kind: string; remaining: number; resetAt?: number | null; source?: string }[]
}
export type Model = {
  id: string
  name: string | null
  native: boolean
  billing: string
  pool: string
  status: string
  efforts: string[]
  defaultEffort: string | null
  measured: (string | null)[]
  pricing: PricingMeta | null
  reason: string | null
  alias: boolean
}
export type Budget = {
  feed: string
  unit: string
  limit: number
  perJob: number
  ttlMinutes: number
  remaining?: number
  updatedAt?: string | number
  resetAt?: string | number | null
}
export type Binding = { scope: string; pool: string; revision: string; budget?: Budget; factor?: number | null }
export type PricingUpdate = {
  revision: string
  defaultView?: CostView | null
  cycleBalance?: boolean | null
  pool?: string
  tier?: string
  monthlyUSD?: number | null
  weeklyApiEquivUSD?: number | null
  factor?: number | null
  clear?: boolean
  scope?: string
}
export type PickRoute = { agent: string; model: string; effort: string | null }
export type ProjectTierUpdate = {
  revision: string
  bench?: string
  tier?: TierKey
  route?: PickRoute | null
  costView?: CostView | null
  resetAll?: boolean
}
export type Preview = {
  policy: {
    bindings: Record<string, string>
    budgets: Record<string, Budget>
    pricing: Record<string, unknown>
    revision: string
    pick: PickRoute | null
  }
  project: ProjectInfo
  cycleBalance: boolean
  cyclePools: Record<string, CyclePoolState>
  stale?: boolean
  result: Result
  tiers: Record<TierKey, TierEntry>
  selected: number
  options: (Route & { args: string[] })[]
  pricing: PricingSummary
  calibrationStatus: string
  calibrationHint: string | null
  plot: {
    name: string
    agent: string
    model: string
    effort: string | null
    pool: string
    native: boolean
    cost: number
    apiCost: number
    effectiveCost: number
    scarcityCost: number
    pricing: PricingMeta | null
    time: number
    score: number
    eligible: boolean
    tiers: TierKey[]
    onCurve: boolean
    choice: number
    reason: string
  }[]
  inventory: {
    at: number
    costView: CostView
    counts: { agents: number; models: number; efforts: number; matched: number }
    agents: { id: string; models: Model[] }[]
    quotas: Record<string, Quota>
    pricing: PricingSummary
    calibrationStatus: string
    calibrationHint: string | null
    issues: string[]
    frontier: Route[]
  }
}
export type LogEntry = {
  ts: string
  level: 'debug' | 'info' | 'warn' | 'error'
  scope: string
  event: string
  ms?: number
  data?: Record<string, unknown>
}
export type LogReportInput = {
  level?: 'debug' | 'info' | 'warn' | 'error'
  event: string
  ms?: number
  data?: Record<string, unknown>
}
declare module 'orca' {
  interface PluginRequests {
    'route.preview': { input: { job: Job; refresh?: boolean; staleOk?: boolean }; output: Preview }
    'route.connection': { output: LinkState }
    'route.projectTier': {
      input: ProjectTierUpdate
      output: { revision: string; file: string; removed: boolean }
    }
    'route.pick': {
      input: { job: Job; revision: string; pick: PickRoute | null }
      output: { revision: string }
    }
    'route.bind': { input: Binding; output: { revision: string } }
    'route.pricing': { input: PricingUpdate; output: { revision: string } }
    'route.clearCalibration': { input: { pool?: string | null }; output: { ok: boolean } }
    'route.connect': { input: { enable: boolean }; output: LinkState }
    'route.log': { input: LogReportInput; output: { ok: boolean } }
    'route.logs': { input?: { limit?: number }; output: { file: string; entries: LogEntry[] } }
    'route.clearLogs': { input?: Record<string, never>; output: { ok: boolean } }
  }
  interface PluginPanelEvents {
    'route.workspaceChanged': { dir: string | null; name: string | null }
    'route.snapshotUpdated': { at: number; calibrationStatus: string }
  }
}
