import { readFileSync } from 'node:fs'
import { mkdir, open, readFile, rename, unlink, lstat, access } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { subscriptions } from './quota.mjs'
import { validId } from './catalog.mjs'
import { budgetId, checkBudget, record } from './budget.mjs'
import { bundledPricing, costViews, validatePricingData } from './pricing.mjs'

export const bench = JSON.parse(readFileSync(new URL('../data/bench.json', import.meta.url), 'utf8'))
export const PROJECT_CONFIG_FILE = '.frontier-route.json'
const base = JSON.parse(readFileSync(new URL('../data/policy.json', import.meta.url), 'utf8'))
const privatePath = (home) => join(home, '.config', 'frontier-route', 'policy.json')
const pricingOverridePath = (home) => join(home, '.config', 'frontier-route', 'pricing-override.json')
const revision = (s) => createHash('sha256').update(s).digest('hex')
const pct = (x) => Number.isFinite(x) && x >= 0 && x <= 100
const agentId = (s) =>
  typeof s === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/i.test(s) && !Object.hasOwn(Object.prototype, s)
const scope = (s) => {
  const [a, ...parts] = s.split('/')
  if (!agentId(a)) return false
  if (parts.length >= 2 && parts.at(-1) === '*') parts.pop()
  return !parts.length || (parts.every((p) => p && p !== '.' && p !== '..') && validId(parts.join('/')))
}

const VALID_BENCHES = ['general', 'code', 'terminal', 'reasoning']
const VALID_TIERS = ['easy', 'medium', 'hard']

function validateRouteRef(pick) {
  return (
    record(pick) &&
    !Object.keys(pick).some((k) => !['agent', 'model', 'effort'].includes(k)) &&
    agentId(pick.agent) &&
    validId(pick.model) &&
    (pick.effort === null || pick.effort === undefined || validId(pick.effort))
  )
}

export function validateProjectConfig(input = {}) {
  if (!record(input)) throw new Error('项目路由配置必须为对象')
  const allowed = ['version', 'costView', 'tiers']
  if (Object.keys(input).some((k) => !allowed.includes(k))) throw new Error('项目路由配置字段不匹配')
  if (input.version !== undefined && input.version !== 1) throw new Error('项目路由配置仅支持 version: 1')
  if (input.costView !== undefined && !Object.hasOwn(costViews, input.costView))
    throw new Error('项目 costView 须为 effective、scarcity 或 api')
  if (input.tiers !== undefined) {
    if (!record(input.tiers)) throw new Error('项目 tiers 必须为对象')
    for (const [b, group] of Object.entries(input.tiers)) {
      if (!VALID_BENCHES.includes(b) || !record(group)) throw new Error('无效项目基准分组: ' + b)
      for (const [tier, ref] of Object.entries(group)) {
        if (!VALID_TIERS.includes(tier) || !validateRouteRef(ref))
          throw new Error('无效项目档位模型配置: ' + b + '/' + tier)
      }
    }
  }
  return input
}

async function exists(p) {
  try {
    await access(p)
    return true
  } catch {
    return false
  }
}

/** 从起始目录向上查找最近的 .frontier-route.json 或 .git 项目根目录。 */
export async function findProjectDir(startDir = process.cwd()) {
  if (!startDir || typeof startDir !== 'string') return null
  let dir = resolve(startDir)
  let gitRoot = null
  const home = resolve(homedir())
  for (let depth = 0; depth < 16; depth++) {
    if (await exists(join(dir, PROJECT_CONFIG_FILE))) return dir
    if (!gitRoot && (await exists(join(dir, '.git')))) gitRoot = dir
    if (dir === home) break
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return gitRoot ?? resolve(startDir)
}

export async function readProjectConfig(projectDir) {
  if (!projectDir) return { dir: null, file: null, config: { version: 1, tiers: {} }, revision: revision('') }
  const dir = resolve(projectDir)
  const file = join(dir, PROJECT_CONFIG_FILE)
  let content = ''
  try {
    const stat = await lstat(file)
    if (!stat.isFile() || stat.size > 128 * 1024) throw new Error()
    content = await readFile(file, 'utf8')
  } catch (err) {
    if (err.code === 'ENOENT') return { dir, file, config: { version: 1, tiers: {} }, revision: revision('') }
    throw new Error('无法读取项目 .frontier-route.json，请检查文件权限和大小')
  }
  let raw
  try {
    raw = JSON.parse(content)
  } catch {
    throw new Error('项目 .frontier-route.json 需要有效 JSON')
  }
  const validated = validateProjectConfig(raw)
  return {
    dir,
    file,
    config: { version: 1, ...validated, tiers: validated.tiers ?? {} },
    revision: revision(content)
  }
}

/** 原子写入项目目录下的 .frontier-route.json（支持单档设置、单档清除、整基准清除或清空）。 */
export async function updateProjectTiers(input, projectDir) {
  if (!projectDir || typeof projectDir !== 'string') throw new Error('当前未聚焦本地项目目录，无法保存项目路由')
  if (!record(input) || typeof input.revision !== 'string') throw new Error('项目档位更新参数无效')
  if (input.bench !== undefined && !VALID_BENCHES.includes(input.bench)) throw new Error('无效基准类型')
  if (input.tier !== undefined && !VALID_TIERS.includes(input.tier)) throw new Error('无效难度档位')
  if (input.route !== undefined && input.route !== null && !validateRouteRef(input.route))
    throw new Error('无效模型组合')

  const dir = resolve(projectDir)
  const dirStat = await lstat(dir).catch(() => null)
  if (!dirStat?.isDirectory()) throw new Error('项目目录不存在')
  const file = join(dir, PROJECT_CONFIG_FILE)
  const lockPath = file + '.lock'
  const lock = await open(lockPath, 'wx', 0o600).catch(() => {
    throw new Error('项目配置正在保存，请稍后重试')
  })
  const tmp = file + '.' + randomUUID()
  try {
    const current = await readProjectConfig(dir)
    if (current.revision !== input.revision) throw new Error('项目配置已被修改，请刷新后重试')
    const next = {
      version: 1,
      ...(current.config.costView ? { costView: current.config.costView } : {}),
      tiers: structuredClone(current.config.tiers ?? {})
    }
    if (input.costView !== undefined) {
      if (input.costView === null) delete next.costView
      else next.costView = input.costView
    }
    if (input.resetAll) {
      if (input.bench) delete next.tiers[input.bench]
      else next.tiers = {}
    } else if (input.bench && input.tier) {
      if (input.route === null) {
        if (next.tiers[input.bench]) {
          delete next.tiers[input.bench][input.tier]
          if (!Object.keys(next.tiers[input.bench]).length) delete next.tiers[input.bench]
        }
      } else if (input.route) {
        next.tiers[input.bench] ??= {}
        next.tiers[input.bench][input.tier] = {
          agent: input.route.agent,
          model: input.route.model,
          effort: input.route.effort ?? null
        }
      }
    }
    if (!Object.keys(next.tiers).length) delete next.tiers
    validateProjectConfig(next)
    const empty = !next.tiers && !next.costView
    if (empty) {
      await unlink(file).catch((e) => {
        if (e.code !== 'ENOENT') throw e
      })
      return { revision: revision(''), file, removed: true }
    }
    const data = JSON.stringify(next, null, 2) + '\n'
    if (Buffer.byteLength(data) > 128 * 1024) throw new Error('项目配置文件过大')
    const dest = await open(tmp, 'wx', 0o644)
    try {
      await dest.writeFile(data)
      await dest.sync()
    } finally {
      await dest.close()
    }
    if ((await readProjectConfig(dir)).revision !== current.revision)
      throw new Error('项目配置已被修改，请刷新后重试')
    await rename(tmp, file)
    return { revision: revision(data), file, removed: false }
  } finally {
    await lock.close()
    await unlink(tmp).catch(() => {})
    await unlink(lockPath).catch(() => {})
  }
}

function validatePricingConfig(pricing, budgetKeys, modelNames) {
  if (!record(pricing)) throw new Error('pricing 必须为对象')
  const allowedKeys = ['defaultView', 'cycleBalance', 'feedUrl', 'pools', 'scopes', 'models']
  if (Object.keys(pricing).some((k) => !allowedKeys.includes(k))) throw new Error('pricing 字段不匹配')
  if (pricing.defaultView !== undefined && !Object.hasOwn(costViews, pricing.defaultView))
    throw new Error('pricing.defaultView 须为 effective、scarcity 或 api')
  if (pricing.cycleBalance !== undefined && typeof pricing.cycleBalance !== 'boolean')
    throw new Error('pricing.cycleBalance 必须为布尔值')
  if (pricing.feedUrl !== undefined && pricing.feedUrl !== null) {
    if (typeof pricing.feedUrl !== 'string' || pricing.feedUrl.length > 512)
      throw new Error('pricing.feedUrl 须为有效 HTTPS 地址')
    let url
    try {
      url = new URL(pricing.feedUrl)
    } catch {
      throw new Error('pricing.feedUrl 须为有效 HTTPS 地址')
    }
    if (url.protocol !== 'https:') throw new Error('pricing.feedUrl 仅支持 https 协议')
  }
  const validPools = new Set([...subscriptions, ...budgetKeys.map((k) => 'budget:' + k)])
  if (pricing.pools !== undefined) {
    if (!record(pricing.pools)) throw new Error('pricing.pools 必须为对象')
    for (const [pool, def] of Object.entries(pricing.pools)) {
      if (!validPools.has(pool) || !record(def)) throw new Error('pricing.pools 包含无效池或配置: ' + pool)
      const fields = ['tier', 'monthlyUSD', 'weeklyApiEquivUSD', 'factor']
      if (Object.keys(def).some((k) => !fields.includes(k)))
        throw new Error('pricing.pools 字段不匹配: ' + pool)
      if (def.tier !== undefined) {
        const plan = bundledPricing.plans[pool]
        if (!plan || typeof def.tier !== 'string' || !Object.hasOwn(plan.tiers, def.tier))
          throw new Error('未知套餐档位: ' + pool + '/' + def.tier)
      }
      if (def.monthlyUSD !== undefined && (!Number.isFinite(def.monthlyUSD) || def.monthlyUSD < 0 || def.monthlyUSD > 100_000))
        throw new Error('monthlyUSD 应在 0 到 100000 之间')
      if (
        def.weeklyApiEquivUSD !== undefined &&
        (!Number.isFinite(def.weeklyApiEquivUSD) || def.weeklyApiEquivUSD <= 0 || def.weeklyApiEquivUSD > 1_000_000)
      )
        throw new Error('weeklyApiEquivUSD 应大于 0')
      if (def.factor !== undefined && (!Number.isFinite(def.factor) || def.factor < 0 || def.factor > 100))
        throw new Error('折算系数 factor 应在 0 到 100 之间')
    }
  }
  if (pricing.scopes !== undefined) {
    if (!record(pricing.scopes)) throw new Error('pricing.scopes 必须为对象')
    for (const [key, def] of Object.entries(pricing.scopes)) {
      if (
        !scope(key) ||
        !record(def) ||
        Object.keys(def).some((k) => k !== 'factor') ||
        !Number.isFinite(def.factor) ||
        def.factor < 0 ||
        def.factor > 100
      )
        throw new Error('pricing.scopes 需要有效范围与 [0, 100] 的 factor')
    }
  }
  if (pricing.models !== undefined) {
    if (!record(pricing.models)) throw new Error('pricing.models 必须为对象')
    for (const [key, mul] of Object.entries(pricing.models)) {
      const idx = key.indexOf('|')
      const pool = idx > 0 ? key.slice(0, idx) : ''
      const model = idx > 0 ? key.slice(idx + 1) : ''
      if (!validPools.has(pool) || !modelNames.has(model) || !Number.isFinite(mul) || mul <= 0 || mul > 100)
        throw new Error('pricing.models 需要有效的 pool|模型名 与正倍率')
    }
  }
}

export function validateConfig(input = {}) {
  const maps = ['aliases', 'bindings', 'thresholds', 'preferences', 'budgets', 'fallback', 'picks', 'pricing']
  const keys = [...maps, 'reserve', 'workerBuffer', 'qualityRatio']
  if (!record(input) || Object.keys(input).some((k) => !keys.includes(k))) throw new Error('策略字段不匹配')
  for (const k of ['reserve', 'workerBuffer']) {
    if (input[k] !== undefined && !pct(input[k])) throw new Error(k + ' 应在 0 到 100 之间')
  }
  for (const k of maps) {
    if (input[k] !== undefined && !record(input[k])) throw new Error(k + ' 必须为对象')
  }
  if (
    Object.entries(input.fallback ?? {}).some(
      ([k, v]) => !['easy', 'medium', 'routine', 'hard'].includes(k) || typeof v !== 'boolean'
    )
  )
    throw new Error('fallback 按难度指定是否允许回退')
  for (const [key, pick] of Object.entries(input.picks ?? {})) {
    if (!/^(general|code|terminal|reasoning)\/(easy|medium|routine|hard)$/.test(key) || !validateRouteRef(pick))
      throw new Error('请重新选择模型和档位组合')
  }
  const names = new Set(Object.values(bench.suites).flatMap((s) => s.rows.map((r) => r[0])))
  for (const [key, value] of Object.entries(input.aliases ?? {})) {
    if (!scope(key) || !key.includes('/') || key.includes('*') || !names.has(value))
      throw new Error('模型别名需要完整 agent/ID 和已收录的评测名')
  }
  for (const [key, def] of Object.entries(input.budgets ?? {})) {
    if (!budgetId(key)) throw new Error('预算名称使用 1 到 40 个字母、数字、下划线和连字符')
    checkBudget(def)
  }
  const allowed = new Set([
    ...subscriptions,
    'unlimited',
    'unknown',
    'disabled',
    ...Object.keys(input.budgets ?? {}).map((k) => 'budget:' + k)
  ])
  for (const [key, value] of Object.entries(input.bindings ?? {})) {
    if (!scope(key) || !allowed.has(value)) throw new Error('额度绑定需要有效范围和已定义的额度池')
  }
  const pair = (v) => Array.isArray(v) && v.length === 2 && v.every(pct) && v[0] <= v[1]
  for (const [k, v] of Object.entries(input.thresholds ?? {})) {
    if (!Object.hasOwn(bench.suites, k) || !pair(v))
      throw new Error('质量门槛需要 [下限, 高难下限]，范围 0 到 100')
  }
  if (input.qualityRatio !== undefined && !pair(input.qualityRatio))
    throw new Error('qualityRatio 需要 [均衡, 高难] 的百分比')
  for (const [key, entries] of Object.entries(input.preferences ?? {})) {
    if (!['easy', 'medium', 'routine', 'hard'].includes(key) || !Array.isArray(entries) || entries.length > 32)
      throw new Error('偏好应按 easy、medium、routine 或 hard 分组')
    for (const p of entries) {
      if (
        !record(p) ||
        !agentId(p.agent) ||
        Object.keys(p).some((k) => !['agent', 'model', 'effort', 'inherit'].includes(k)) ||
        (p.inherit !== undefined && typeof p.inherit !== 'boolean') ||
        (p.inherit && (p.model !== undefined || p.effort !== undefined)) ||
        (p.model !== undefined && !validId(p.model)) ||
        (p.effort !== undefined && !validId(p.effort))
      ) {
        throw new Error('偏好需要 agent，可选完整模型 ID 和档位，或单独设置 inherit')
      }
    }
  }
  if (input.pricing !== undefined) {
    validatePricingConfig(input.pricing, Object.keys(input.budgets ?? {}), names)
  }
  return input
}

async function readProfile(path, optional) {
  let content = ''
  try {
    const stat = await lstat(path)
    if (!stat.isFile() || stat.size > 512 * 1024) throw new Error()
    content = await readFile(path, 'utf8')
  } catch (err) {
    if (optional && err.code === 'ENOENT') return { raw: {}, revision: revision('') }
    throw new Error('无法读取本机策略文件，请检查路径和大小')
  }
  let raw
  try {
    raw = JSON.parse(content)
  } catch {
    throw new Error('本机策略需要有效 JSON')
  }
  return { raw: validateConfig(raw), revision: revision(content) }
}

async function readPricingCatalog(home, generic) {
  if (generic) return bundledPricing
  try {
    const file = pricingOverridePath(home)
    const stat = await lstat(file)
    if (!stat.isFile() || stat.size > 256 * 1024) return bundledPricing
    const parsed = validatePricingData(JSON.parse(await readFile(file, 'utf8')))
    return {
      ...bundledPricing,
      ...parsed,
      plans: { ...bundledPricing.plans, ...parsed.plans }
    }
  } catch {
    return bundledPricing
  }
}

export async function profile({ path, generic = false, home = homedir(), projectDir } = {}) {
  if (path != null && generic) throw new Error('--config 和 --generic 请选择其一')
  const file = path ?? privatePath(home)
  const { raw, revision: version } = generic
    ? { raw: {}, revision: null }
    : await readProfile(file, path == null)
  const config = validateConfig({ ...base, ...raw, thresholds: { ...base.thresholds, ...raw.thresholds } })
  let fileData = null
  if (Object.values(config.budgets ?? {}).some((b) => b.feed === 'file')) {
    try {
      const ledger = join(dirname(file), 'balances.json')
      const stat = await lstat(ledger)
      if (stat.isFile() && stat.size <= 512 * 1024) fileData = JSON.parse(await readFile(ledger, 'utf8'))
    } catch {
      /* 缺少文件时仅暂停使用所关联的额度池。 */
    }
  }
  const pricingCatalog = await readPricingCatalog(home, generic)
  let project = { dir: null, file: null, config: { version: 1, tiers: {} }, revision: revision('') }
  if (!generic && projectDir) {
    try {
      project = await readProjectConfig(projectDir)
    } catch {
      /* 项目文件损坏时不阻塞全局额度与默认前沿 */
      project = {
        dir: resolve(projectDir),
        file: join(resolve(projectDir), PROJECT_CONFIG_FILE),
        config: { version: 1, tiers: {} },
        revision: revision(''),
        error: '项目 .frontier-route.json 格式无效，已暂用自动前沿'
      }
    }
  }
  return { config, fileData, pricingCatalog, project, revision: version }
}

// 只有侧栏中的显式保存动作写入策略。版本检测和互斥写入避免旧面板覆盖新配置。
export async function updateBinding(input, home = homedir(), now = Date.now()) {
  if (
    !record(input) ||
    typeof input.scope !== 'string' ||
    !scope(input.scope) ||
    typeof input.pool !== 'string' ||
    !input.pool ||
    typeof input.revision !== 'string'
  )
    throw new Error('请选择绑定范围与额度池')
  return mutate(input.revision, home, (raw) => {
    raw.bindings ??= {}
    if (input.pool === 'auto') delete raw.bindings[input.scope]
    else raw.bindings[input.scope] = input.pool
    if (input.budget !== undefined) {
      const id = input.pool.slice(7)
      if (!input.pool.startsWith('budget:') || !budgetId(id) || !record(input.budget))
        throw new Error('请输入有效的预算名称')
      const budget = { ...input.budget }
      if (budget.feed === 'manual') budget.updatedAt = new Date(now).toISOString()
      raw.budgets ??= {}
      raw.budgets[id] = budget
    }
    if (input.factor !== undefined) {
      raw.pricing ??= {}
      raw.pricing.scopes ??= {}
      if (input.factor === null) delete raw.pricing.scopes[input.scope]
      else raw.pricing.scopes[input.scope] = { factor: input.factor }
      if (!Object.keys(raw.pricing.scopes).length) delete raw.pricing.scopes
      if (!Object.keys(raw.pricing).length) delete raw.pricing
    }
  })
}

export async function updatePick(input, home = homedir()) {
  if (
    !record(input) ||
    typeof input.revision !== 'string' ||
    !/^(general|code|terminal|reasoning)\/(easy|medium|routine|hard)$/.test(input.key)
  )
    throw new Error('首选条件无效')
  return mutate(input.revision, home, (raw) => {
    raw.picks ??= {}
    if (input.pick === null) delete raw.picks[input.key]
    else raw.picks[input.key] = input.pick
    if (!Object.keys(raw.picks).length) delete raw.picks
  })
}

export async function updatePricing(input, home = homedir()) {
  if (!record(input) || typeof input.revision !== 'string') throw new Error('价格配置无效')
  return mutate(input.revision, home, (raw) => {
    raw.pricing ??= {}
    if (input.defaultView !== undefined) {
      if (input.defaultView === null) delete raw.pricing.defaultView
      else raw.pricing.defaultView = input.defaultView
    }
    if (input.cycleBalance !== undefined) {
      if (input.cycleBalance === null) delete raw.pricing.cycleBalance
      else raw.pricing.cycleBalance = Boolean(input.cycleBalance)
    }
    if (input.pool !== undefined) {
      if (typeof input.pool !== 'string' || !input.pool) throw new Error('请选择要配置的额度池')
      raw.pricing.pools ??= {}
      if (input.clear) {
        delete raw.pricing.pools[input.pool]
      } else {
        const entry = {}
        if (input.tier && input.tier !== 'auto') entry.tier = input.tier
        if (input.monthlyUSD != null) entry.monthlyUSD = input.monthlyUSD
        if (input.weeklyApiEquivUSD != null) entry.weeklyApiEquivUSD = input.weeklyApiEquivUSD
        if (input.factor != null) entry.factor = input.factor
        if (Object.keys(entry).length) raw.pricing.pools[input.pool] = entry
        else delete raw.pricing.pools[input.pool]
      }
      if (!Object.keys(raw.pricing.pools).length) delete raw.pricing.pools
    }
    if (input.scope !== undefined) {
      raw.pricing.scopes ??= {}
      if (input.factor == null) delete raw.pricing.scopes[input.scope]
      else raw.pricing.scopes[input.scope] = { factor: input.factor }
      if (!Object.keys(raw.pricing.scopes).length) delete raw.pricing.scopes
    }
    if (!Object.keys(raw.pricing).length) delete raw.pricing
  })
}

async function mutate(expected, home, change) {
  const file = privatePath(home)
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const lockPath = file + '.lock'
  const lock = await open(lockPath, 'wx', 0o600).catch(() => {
    throw new Error('策略正在保存，请刷新后重试')
  })
  const tmp = file + '.' + randomUUID()
  try {
    const current = await readProfile(file, true)
    if (current.revision !== expected) throw new Error('策略已更新，请刷新后重试')
    const raw = current.raw
    change(raw)
    const data = JSON.stringify(validateConfig(raw), null, 2) + '\n'
    if (Buffer.byteLength(data) > 512 * 1024) throw new Error('策略文件过大')
    const dest = await open(tmp, 'wx', 0o600)
    try {
      await dest.writeFile(data)
      await dest.sync()
    } finally {
      await dest.close()
    }
    if ((await readProfile(file, true)).revision !== current.revision)
      throw new Error('策略已更新，请刷新后重试')
    await rename(tmp, file)
    return { revision: revision(data) }
  } finally {
    await lock.close()
    await unlink(tmp).catch(() => {})
    await unlink(lockPath).catch(() => {})
  }
}
