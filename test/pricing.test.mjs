import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  bench,
  findProjectDir,
  profile,
  PROJECT_CONFIG_FILE,
  readProjectConfig,
  updatePricing,
  updateProjectTiers,
  validateConfig,
  validateProjectConfig
} from '../lib/policy.mjs'
import { compare, planMany } from '../lib/service.mjs'
import { scan } from '../lib/local.mjs'
import {
  bundledPricing,
  detectPlanTiers,
  normalizePlanTier,
  poolCycleState,
  priceRoute,
  resolvePoolPricing,
  scarcityMultiplier,
  validatePricingData
} from '../lib/pricing.mjs'
import {
  clearCalibration,
  mergeObservations,
  readCalibration,
  sanitizeCostLog,
  summarizeCalibration,
  writeCalibration
} from '../lib/calibration.mjs'
import { plan, inventory, frontier2D } from '../lib/router.mjs'
import { budgets } from '../lib/budget.mjs'
import { mapArtificialAnalysisPayload } from '../scripts/sync-bench.mjs'
import { custom, fixture, groups, model, now, row, snapshot } from './fixtures.mjs'

test('套餐折算重塑帕累托前沿：无限=$0，订阅远低于按量API，不同订阅等级改变模型排序', () => {
  // 1) 同一个模型：API 预算 (100% 标价) vs 订阅 (~2% 标价) vs 无限 ($0)
  const config = {
    bindings: { pi: 'unlimited', 'codex/gpt-6.1-terra': 'budget:payg' },
    budgets: {
      payg: { feed: 'manual', unit: 'USD', limit: 100, perJob: 2, ttlMinutes: 60, remaining: 80, updatedAt: new Date(now).toISOString() }
    },
    pricing: {
      pools: {
        codex: { tier: 'pro' },
        'antigravity:gemini': { tier: 'ai-pro' }
      }
    }
  }
  const s = fixture({ config })
  Object.assign(s.quotas, budgets(config, {}, now))

  const inv = inventory(s, bench, 'general', now, {}, 'effective')
  const minimax = inv.points.find((p) => p.agent === 'pi' && p.effort === 'max')
  const astraHigh = inv.points.find((p) => p.model === 'gpt-6.3-astra' && p.effort === 'high')
  const terraMax = inv.points.find((p) => p.model === 'gpt-6.1-terra' && p.effort === 'max')
  const neonHigh = inv.points.find((p) => p.model === 'gemini-4-neon' && p.effort === 'high')

  assert.equal(minimax.cost, 0)
  assert.equal(minimax.pricing.source, 'unlimited')
  // 按量 API 的 GPT-6.1 Terra max ($1.08) 远贵于订阅内的 GPT-6.3 Astra high (~$0.05)
  assert.equal(terraMax.cost, terraMax.apiCost)
  assert.ok(astraHigh.cost < terraMax.cost * 0.1)
  // Google AI Pro ($20, ~1.53%) 下，Gemini 4 Neon high 与 Codex Pro ($200, ~2.07%) 处于同一数量级
  assert.ok(neonHigh.cost < neonHigh.apiCost * 0.02)

  // 2) 在终端基准中，原 API 标价下 Neon ($442, 65.2) 被 Astra ($350, 66.2) 支配；
  // 当用户 Codex 是 Pro ($200) 且 Antigravity 折算更低（如 AI Pro $20 或公司报销）时，Neon 重回前沿！
  const term = plan(
    fixture({
      config: {
        pricing: {
          pools: {
            codex: { tier: 'pro', monthlyUSD: 200 },
            'antigravity:gemini': { tier: 'ai-pro', monthlyUSD: 19.99 }
          }
        }
      }
    }),
    bench,
    { bench: 'terminal', level: 'hard' },
    now
  )
  assert.ok(term.curve.some((id) => id.includes('gemini-4-neon')))
})

test('稀缺加权视角：临近重置且余量充足降价，远离重置且余量紧张涨价，无限池恒为 $0', () => {
  const highPressure = {
    status: 'ok',
    remaining: 10,
    windows: [{ kind: 'weekly', remaining: 10, resetAt: now + 6 * 24 * 3600e3 }]
  }
  const expiringSurplus = {
    status: 'ok',
    remaining: 90,
    windows: [{ kind: 'weekly', remaining: 90, resetAt: now + 6 * 3600e3 }]
  }
  const mTight = scarcityMultiplier('codex', highPressure, now)
  const mLoose = scarcityMultiplier('codex', expiringSurplus, now)
  assert.ok(mTight > 5)
  assert.ok(mLoose < 0.25)
  assert.equal(scarcityMultiplier('unlimited', { status: 'unlimited', windows: [] }, now), 0)

  const tightPriced = priceRoute({ agent: 'codex', model: 'gpt-6.3-astra', canonical: 'GPT-6.3 Astra', pool: 'codex', quota: highPressure }, 8.0, {}, now)
  const loosePriced = priceRoute({ agent: 'codex', model: 'gpt-6.3-astra', canonical: 'GPT-6.3 Astra', pool: 'codex', quota: expiringSurplus }, 8.0, {}, now)
  assert.ok(tightPriced.scarcityCost > loosePriced.scarcityCost * 10)
  assert.ok(tightPriced.scarcityCost <= 8.0)
})

test('原生路线走按量 API 预算时，更便宜的无限通用网关不会被粗暴删掉', () => {
  const config = {
    bindings: { pi: 'unlimited', codex: 'budget:api' },
    budgets: {
      api: { feed: 'manual', unit: 'USD', limit: 100, perJob: 5, ttlMinutes: 60, remaining: 50, updatedAt: new Date(now).toISOString() }
    }
  }
  const catalog = [
    { agent: 'codex', models: [model('gpt-6.3-astra', ['high'])] },
    { agent: 'pi', models: [model('gateway/gpt-6.3-astra', ['high'])] }
  ]
  const s = fixture({ catalog, config })
  Object.assign(s.quotas, budgets(config, {}, now))
  const res = plan(s, bench, { bench: 'general', level: 'hard' }, now)
  assert.equal(res.route.agent, 'pi')
  assert.equal(res.route.cost, 0)
})

test('本地用量校准：脱敏解析、同窗口增量计算、Bayesian 向先验收敛与清理', async (t) => {
  const dirty = [
    {
      projects: [{ path: '/Users/secret/private-repo' }],
      daily: [
        { date: '2026-12-26', totalCost: 40, modelBreakdowns: [{ modelName: 'gpt-6.3-astra', cost: 40 }] },
        { date: 'bad-date', totalCost: 999 }
      ]
    }
  ]
  const clean = sanitizeCostLog(dirty)
  assert.ok(!JSON.stringify(clean).includes('private-repo'))
  assert.equal(clean.daily.length, 1)
  assert.equal(clean.daily[0].cost, 40)

  const resetAt = now + 5 * 24 * 3600e3
  const q1 = { codex: { status: 'ok', remaining: 95, windows: [{ kind: 'weekly', remaining: 95, resetAt }] } }
  const q2 = { codex: { status: 'ok', remaining: 75, windows: [{ kind: 'weekly', remaining: 75, resetAt }] } }
  // 消耗从 5% 增至 25%（Δ20%），本地 API 花费从 $40 增至 $240（Δ$200）→ 隐含周等效容量 $1000
  const m1 = mergeObservations({ version: 1, pools: {} }, q1, { codex: { daily: [{ date: '2026-12-26', cost: 40, models: {} }] } }, now)
  const m2 = mergeObservations(m1.doc, q2, { codex: { daily: [{ date: '2026-12-26', cost: 240, models: {} }] } }, now + 3600e3)
  assert.equal(m2.summary.codex.weeklyApiEquivUSD, 1000)
  assert.equal(m2.summary.codex.observedPct, 20)

  // Bayesian 融合：先验 $2227 (w=15) 与实测 $1000 (w=20) 平滑融合 -> ~$1525.86
  const resolved = resolvePoolPricing('codex', { calibration: m2.summary, detectedPlans: { codex: 'pro' } })
  assert.equal(resolved.source, 'calibrated')
  assert.ok(resolved.weeklyApiEquivUSD > 1400 && resolved.weeklyApiEquivUSD < 1650)

  const home = await mkdtemp(join(tmpdir(), 'frontier-cal-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  await writeCalibration(m2.doc, home)
  const loaded = await readCalibration(home)
  assert.equal(summarizeCalibration(loaded, now + 3600e3).codex.weeklyApiEquivUSD, 1000)
  await clearCalibration('codex', home)
  assert.deepEqual(summarizeCalibration(await readCalibration(home), now + 3600e3), {})
})

test('缺失 CodexBar 时优雅回退到 pricing.json 先验并给出清晰提示，同时仍从 Orca 识别套餐等级', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'frontier-nocb-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const state = await scan({
    home,
    now: () => now,
    config: custom,
    query: async (bin, args) => {
      if (bin === 'codexbar') throw new Error('未安装')
      if (args[0] === 'account') {
        return {
          ok: true,
          result: {
            codex: { activeAccountId: null, systemDefault: { workspaceLabel: 'Personal (Plus)' } },
            rateLimits: {
              codex: { status: 'ok', planType: 'plus', updatedAt: now, weekly: { usedPercent: 10, resetsAt: now + 86400e3 } },
              antigravity: {
                status: 'ok',
                updatedAt: now,
                buckets: [{ id: 'gemini-weekly', usedPercent: 5, resetsAt: now + 86400e3 }]
              }
            }
          }
        }
      }
      return {
        ok: true,
        result: args[1] === 'installed' ? { agents: groups.map((g) => ({ id: g.agent })) } : groups
      }
    }
  })
  assert.equal(state.calibrationStatus, 'no-codexbar')
  assert.match(state.calibrationHint, /CodexBar/)
  assert.match(state.calibrationHint, /pricing\.json/)
  assert.equal(state.detectedPlans.codex, 'plus')
  const codexPricing = resolvePoolPricing('codex', state)
  assert.equal(codexPricing.tier, 'plus')
  assert.equal(codexPricing.monthlyUSD, 20)
  assert.equal(codexPricing.source, 'prior')
  // 规划完全正常执行，不受缺失 CodexBar 阻塞
  const res = plan(state, bench, { bench: 'code', level: 'routine' }, now)
  assert.equal(res.decision, 'worker')
  assert.equal(res.frontier[0].cost, 0)
})

test('套餐等级规范化、价格配置校验与持久化更新', async (t) => {
  assert.equal(normalizePlanTier('codex', 'Personal (Pro)'), 'pro')
  assert.equal(normalizePlanTier('codex', 'ChatGPT Plus'), 'plus')
  assert.equal(normalizePlanTier('claude', 'Max 20x'), 'ultra')
  assert.equal(normalizePlanTier('antigravity:gemini', 'Google AI Ultra'), 'ai-ultra')
  assert.deepEqual(
    detectPlanTiers(
      { rateLimits: { codex: { planType: 'pro' } } },
      { providers: [{ id: 'claude', identity: { plan: 'Max 5x' } }] }
    ),
    { codex: 'pro', claude: 'max-5x' }
  )
  validatePricingData(bundledPricing)

  for (const bad of [
    { pricing: { defaultView: 'unknown' } },
    { pricing: { feedUrl: 'http://insecure.example/pricing.json' } },
    { pricing: { pools: { codex: { tier: 'nonexistent' } } } },
    { pricing: { pools: { codex: { factor: -0.1 } } } },
    { pricing: { scopes: { 'pi/*': { factor: 0.5 } } } },
    { pricing: { models: { 'codex|Unknown Model': 2 } } }
  ]) {
    assert.throws(() => validateConfig(bad))
  }

  const home = await mkdtemp(join(tmpdir(), 'frontier-pricing-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const initial = await profile({ home })
  const saved = await updatePricing(
    { revision: initial.revision, pool: 'antigravity:gemini', tier: 'ai-ultra', monthlyUSD: 199.99 },
    home
  )
  const reloaded = await profile({ home })
  assert.equal(reloaded.config.pricing.pools['antigravity:gemini'].tier, 'ai-ultra')
  assert.equal(reloaded.config.pricing.pools['antigravity:gemini'].monthlyUSD, 199.99)
  if (process.platform !== 'win32') {
    assert.equal((await stat(join(home, '.config', 'frontier-route', 'policy.json'))).mode & 0o077, 0)
  }
  await updatePricing({ revision: saved.revision, pool: 'antigravity:gemini', clear: true }, home)
  assert.equal((await profile({ home })).config.pricing, undefined)
})

test('Artificial Analysis API v2 响应映射脚本只采用任务成本，不用 token 单价混充', () => {
  const mapped = mapArtificialAnalysisPayload(
    {
      data: [
        {
          name: 'GPT-6.3 Astra (max)',
          evaluations: { artificial_analysis_intelligence_index: 62.5, frontiercode: 50.1, frontiercode_cost: 980 },
          pricing: { cost_per_task: 8.1, price_1m_blended_3_to_1: 12.5 },
          median_output_tokens_per_second: 100
        },
        {
          name: 'Token-Only Model (high)',
          evaluations: { artificial_analysis_intelligence_index: 55 },
          pricing: { price_1m_blended_3_to_1: 3.0 }
        }
      ]
    },
    bench
  )
  assert.equal(mapped.suites.general.rows[0][0], 'GPT-6.3 Astra')
  assert.equal(mapped.suites.general.rows[0][1], 'max')
  assert.equal(mapped.suites.general.rows[0][2], 62.5)
  assert.equal(mapped.suites.general.rows[0][3], 8.1)
  assert.equal(mapped.suites.general.rows[1][0], 'Token-Only Model')
  assert.equal(mapped.suites.general.rows[1][3], null)
  assert.equal(mapped.suites.code.rows[0][2], 50.1)
  assert.equal(mapped.suites.code.rows[0][3], 980)
  // 未返回的套件保留原有快照，避免清空
  assert.ok(mapped.suites.terminal.rows.length > 0)
})

test('项目目录 .frontier-route.json 三档点选落盘、路由生效、缺额回退与清空删除', async (t) => {
  const projectDir = await mkdtemp(join(tmpdir(), 'frontier-proj-'))
  t.after(() => rm(projectDir, { recursive: true, force: true }))

  validateProjectConfig({ version: 1, tiers: { code: { medium: { agent: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' } } } })
  assert.throws(() => validateProjectConfig({ version: 2 }))
  assert.throws(() => validateProjectConfig({ tiers: { code: { invalid: { agent: 'codex', model: 'gpt-6.2-sol', effort: 'max' } } } }))

  const empty = await readProjectConfig(projectDir)
  assert.deepEqual(empty.config.tiers, {})

  // 在项目目录写入中等代码档指定为 antigravity / gemini-4-neon xhigh
  const saved = await updateProjectTiers(
    {
      revision: empty.revision,
      bench: 'code',
      tier: 'medium',
      route: { agent: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' }
    },
    projectDir
  )
  assert.equal(saved.removed, false)
  assert.equal(await findProjectDir(projectDir), projectDir)

  // 并发旧 revision 拒绝写入
  await assert.rejects(
    updateProjectTiers(
      { revision: empty.revision, bench: 'code', tier: 'easy', route: { agent: 'codex', model: 'gpt-6.2-sol', effort: 'max' } },
      projectDir
    )
  )

  const loaded = await readProjectConfig(projectDir)
  const s = { ...fixture({ config: custom }), project: loaded }
  const c = compare(s, { bench: 'code', level: 'medium' }, now)
  assert.equal(c.tiers.easy.route.agent, 'pi')
  assert.equal(c.tiers.easy.source, 'auto')
  assert.equal(c.tiers.medium.route.agent, 'antigravity')
  assert.equal(c.tiers.medium.route.model, 'gemini-4-neon')
  assert.equal(c.tiers.medium.source, 'project')
  assert.equal(c.tiers.hard.route.model, 'gpt-6.3-astra')
  assert.equal(c.tiers.hard.source, 'auto')

  // 当项目指定的 antigravity 额度耗尽时，优雅自动回退到前沿均衡档
  const exhausted = { ...fixture({ config: custom, dashboard: snapshot(85, 0) }), project: loaded }
  const fallback = plan(exhausted, bench, { bench: 'code', level: 'medium' }, now)
  assert.equal(fallback.route.agent, 'codex')
  assert.equal(fallback.route.model, 'gpt-6.2-sol')
  assert.equal(fallback.selectionSource, 'auto-fallback')

  // 清除该项后 .frontier-route.json 自动清理
  const cleared = await updateProjectTiers(
    { revision: saved.revision, bench: 'code', tier: 'medium', route: null },
    projectDir
  )
  assert.equal(cleared.removed, true)
  assert.deepEqual((await readProjectConfig(projectDir)).config.tiers, {})
  await assert.rejects(stat(join(projectDir, PROJECT_CONFIG_FILE)))
})

test('三档严格单调有序（简单 ≤ 中等 ≤ 困难），重置与外部倒挂配置均自动纠正', () => {
  // 1) 外部手改 .frontier-route.json 将困难档写到中等档左侧/更低分时，运行时自动按 简单 ≤ 中等 ≤ 困难 纠偏
  const invertedProject = {
    dir: '/tmp/inverted',
    file: '/tmp/inverted/.frontier-route.json',
    revision: 'r1',
    config: {
      version: 1,
      tiers: {
        general: {
          easy: { agent: 'codex', model: 'gpt-6.3-astra', effort: 'max' },
          medium: { agent: 'codex', model: 'gpt-6.3-astra', effort: 'high' },
          hard: { agent: 'codex', model: 'gpt-6.1-terra', effort: 'xhigh' }
        }
      }
    }
  }
  const c1 = compare({ ...fixture({ config: custom }), project: invertedProject }, { bench: 'general', level: 'medium' }, now)
  assert.ok(c1.tiers.easy.route.cost <= c1.tiers.medium.route.cost + 1e-9)
  assert.ok(c1.tiers.medium.route.cost <= c1.tiers.hard.route.cost + 1e-9)
  assert.ok(c1.tiers.easy.route.score <= c1.tiers.medium.route.score + 1e-9)
  assert.ok(c1.tiers.medium.route.score <= c1.tiers.hard.route.score + 1e-9)
  // 冲突项标记为自动回退
  assert.equal(c1.tiers.easy.source, 'auto-fallback')
  assert.equal(c1.tiers.medium.source, 'auto-fallback')
  assert.equal(c1.tiers.hard.source, 'project')

  // 2) 只锁定 hard 在默认 medium 左侧（如重置 medium 后），自动 medium 严格钳制在 [easy, hard] 之间
  const tightHardProject = {
    dir: '/tmp/tight',
    file: '/tmp/tight/.frontier-route.json',
    revision: 'r2',
    config: {
      version: 1,
      tiers: {
        general: {
          hard: { agent: 'codex', model: 'gpt-6.3-astra', effort: 'medium' }
        }
      }
    }
  }
  const c2 = compare({ ...fixture({ config: custom }), project: tightHardProject }, { bench: 'general', level: 'medium' }, now)
  assert.equal(c2.tiers.hard.route.model, 'gpt-6.3-astra')
  assert.equal(c2.tiers.hard.route.effort, 'medium')
  assert.ok(c2.tiers.medium.route.cost <= c2.tiers.hard.route.cost + 1e-9)
  assert.ok(c2.tiers.medium.route.score <= c2.tiers.hard.route.score + 1e-9)
  assert.ok(c2.tiers.easy.route.cost <= c2.tiers.medium.route.cost + 1e-9)
  assert.ok(c2.tiers.easy.route.score <= c2.tiers.medium.route.score + 1e-9)
})

test('周期余量调度：固定帕累托图不动，仅对自动档借调临近重置的富余订阅，项目指定严格锁定且永不替代 $0 无限', () => {
  // Codex 刚开新周（98% 余量、剩 6.7d，压力 ≈ 0.98）；Antigravity 临近重置（59% 5h 剩 40m + 86% 周剩 2d，压力 ≈ 0.34）
  const liveDash = {
    providers: [
      {
        id: 'codex',
        updatedAt: new Date(now).toISOString(),
        windows: [{ kind: 'weekly', remainingPercent: 98, resetAt: new Date(now + 160 * 3600e3).toISOString() }]
      },
      {
        id: 'antigravity',
        updatedAt: new Date(now).toISOString(),
        windows: [
          { kind: 'antigravity-quota-summary-gemini-5h', remainingPercent: 59, resetAt: new Date(now + 40 * 60e3).toISOString() },
          { kind: 'antigravity-quota-summary-gemini-weekly', remainingPercent: 86, resetAt: new Date(now + 48 * 3600e3).toISOString() }
        ]
      }
    ]
  }
  const st = fixture({ config: custom, dashboard: liveDash })
  assert.equal(poolCycleState('codex', st.quotas.codex, now).status, 'balanced')
  const agState = poolCycleState('antigravity:gemini', st.quotas['antigravity:gemini'], now)
  assert.equal(agState.status, 'surplus')
  // 周期借调只看周限额，不展示或受 5h（59% >= 5%）干扰
  assert.equal(agState.windowKind, '周')
  assert.equal(agState.spotlightRemaining, 86)

  // 5h 临近重置（54%，剩 16m）但周限额刚开新周（95%，剩 6.5d）时，不触发周期借调！
  const freshWeekShortReset = {
    status: 'ok',
    remaining: 54,
    windows: [
      { kind: 'gemini-5h', remaining: 54, resetAt: now + 16 * 60e3 },
      { kind: 'gemini-weekly', remaining: 95, resetAt: now + 156 * 3600e3 }
    ]
  }
  assert.equal(poolCycleState('antigravity:gemini', freshWeekShortReset, now).status, 'balanced')

  // 5h >= 5%（如 20%）即使偏低也不影响周限额富余判定
  const lowish5hRichWeek = {
    status: 'ok',
    remaining: 20,
    windows: [
      { kind: 'gemini-5h', remaining: 20, resetAt: now + 4 * 3600e3 },
      { kind: 'gemini-weekly', remaining: 86, resetAt: now + 48 * 3600e3 }
    ]
  }
  assert.equal(poolCycleState('antigravity:gemini', lowish5hRichWeek, now).status, 'surplus')

  // 5h < 5%（如 3%）立即进入紧急 tight，触发借出并禁止借入该池
  const critical5h = {
    status: 'ok',
    remaining: 3,
    windows: [
      { kind: 'gemini-5h', remaining: 3, resetAt: now + 2 * 3600e3 },
      { kind: 'gemini-weekly', remaining: 86, resetAt: now + 48 * 3600e3 }
    ]
  }
  const critState = poolCycleState('antigravity:gemini', critical5h, now)
  assert.equal(critState.status, 'tight')
  assert.equal(critState.windowKind, '5h')
  assert.equal(critState.pressure, 10)
  // 当 codex 5h < 5%（reserve: 0 允许 ok 状态）时触发紧急借调至 antigravity
  const codex5hLowDash = {
    providers: [
      {
        id: 'codex',
        updatedAt: new Date(now).toISOString(),
        windows: [
          { kind: 'session', remainingPercent: 3, resetAt: new Date(now + 2 * 3600e3).toISOString() },
          { kind: 'weekly', remainingPercent: 90, resetAt: new Date(now + 150 * 3600e3).toISOString() }
        ]
      },
      {
        id: 'antigravity',
        updatedAt: new Date(now).toISOString(),
        windows: [
          { kind: 'antigravity-quota-summary-gemini-5h', remainingPercent: 80, resetAt: new Date(now + 4 * 3600e3).toISOString() },
          { kind: 'antigravity-quota-summary-gemini-weekly', remainingPercent: 90, resetAt: new Date(now + 150 * 3600e3).toISOString() }
        ]
      }
    ]
  }
  const low5hRes = compare(
    fixture({ config: { ...custom, reserve: 0 }, dashboard: codex5hLowDash }),
    { bench: 'general', level: 'medium' },
    now
  )
  assert.ok(low5hRes.tiers.medium.cycleShift)
  assert.equal(low5hRes.tiers.medium.cycleShift.trigger, 'scarcity')
  assert.equal(low5hRes.tiers.medium.dispatchRoute.agent, 'antigravity')
  assert.match(low5hRes.tiers.medium.cycleShift.reason, /5h/)

  // 未计时窗口（resetAt=null）不误判为即将重置浪费
  assert.equal(
    poolCycleState('antigravity:3p', { status: 'ok', remaining: 100, windows: [{ kind: '3p-weekly', remaining: 100, resetAt: null }] }, now).status,
    'balanced'
  )

  // 开启周期余量调度（默认）
  const on = compare(st, { bench: 'general', level: 'medium' }, now)
  // 1. 简单档是 $0 无限，永不被有限订阅替代
  assert.equal(on.tiers.easy.route.agent, 'pi')
  assert.equal(on.tiers.easy.cycleShift, null)
  // 2. 中等档基准留在固定前沿 Codex（图坐标和徽章不动），实际派发借调至临近重置的 Antigravity 且不降分
  assert.equal(on.tiers.medium.route.agent, 'codex')
  assert.equal(on.tiers.medium.route.model, 'gpt-6.3-astra')
  assert.equal(on.tiers.medium.route.effort, 'high')
  assert.ok(on.tiers.medium.cycleShift)
  assert.equal(on.tiers.medium.dispatchRoute.agent, 'antigravity')
  assert.ok(on.tiers.medium.dispatchRoute.score >= on.tiers.medium.route.score * 0.95)
  assert.equal(on.tiers.medium.args[1], 'antigravity')
  // 3. 困难档严格守住 ≥97% 质量底线（59.1 / 61.5 = 96.1% < 97%，不降质借调）
  assert.equal(on.tiers.hard.route.model, 'gpt-6.3-astra')
  assert.equal(on.tiers.hard.route.effort, 'max')
  assert.equal(on.tiers.hard.cycleShift, null)

  // 4. 关闭周期余量调度后，派发回到固定基准，且帕累托图 plot 坐标与档位标注完全一致（纹丝不动）
  const offState = fixture({ config: { ...custom, pricing: { cycleBalance: false } }, dashboard: liveDash })
  const off = compare(offState, { bench: 'general', level: 'medium' }, now)
  assert.equal(off.cycleBalance, false)
  assert.equal(off.tiers.medium.cycleShift, null)
  assert.equal(off.tiers.medium.dispatchRoute.agent, 'codex')
  assert.deepEqual(
    on.plot.map((p) => [p.agent, p.model, p.effort, p.cost, p.score, p.tiers, p.onCurve]),
    off.plot.map((p) => [p.agent, p.model, p.effort, p.cost, p.score, p.tiers, p.onCurve])
  )

  // 5. 项目指定档严格锁定（A1）：即使 Antigravity 临近重置，手动锁定的 medium 也不被借调
  const pinnedMedium = {
    ...st,
    project: {
      dir: '/tmp/pinned',
      file: '/tmp/pinned/.frontier-route.json',
      revision: 'p1',
      config: {
        version: 1,
        tiers: { general: { medium: { agent: 'codex', model: 'gpt-6.3-astra', effort: 'high' } } }
      }
    }
  }
  const locked = compare(pinnedMedium, { bench: 'general', level: 'medium' }, now)
  assert.equal(locked.tiers.medium.source, 'project')
  assert.equal(locked.tiers.medium.cycleShift, null)
  assert.equal(locked.tiers.medium.dispatchRoute.agent, 'codex')
})

test('两份订阅同时重置时，批量试排能保护余量偏紧的一方，并保留原推荐供对照', () => {
  const providers = [
    row('codex', 20),
    row('antigravity', 70, 'antigravity-quota-summary-gemini-weekly')
  ]
  for (const p of providers) p.windows[0].resetAt = new Date(now + 4 * 86400e3).toISOString()
  const state = fixture({ config: custom, dashboard: { providers } })
  const job = { level: 'medium', bench: 'general' }
  const preview = (options) => planMany(state, [{ ...job, ...options }], now).plans[0]
  const shifted = preview()
  assert.equal(shifted.cycleShift.trigger, 'scarcity')
  assert.equal(shifted.cycleShift.fromPool.remaining, 20)
  assert.equal(shifted.cycleShift.toPool.remaining, 70)
  assert.equal(shifted.baseRoute.agent, 'codex')
  assert.equal(shifted.route.agent, 'antigravity')
  assert.equal(shifted.args[1], shifted.route.agent)
  assert.equal(shifted.reason, shifted.cycleShift.reason)
  for (const options of [{ cycleBalance: false }, { costView: 'api' }, { agent: 'codex' }]) {
    const original = preview(options)
    assert.equal(original.cycleShift, undefined)
    assert.equal(original.route.agent, 'codex')
  }
})

test('无用量监控 API（unlimited 池）与自定义路径/单模型价格解耦：支持 $0、折扣和 100% 原价', async (t) => {
  // 1. pi 绑定为 unlimited，但对 MiniMax-M4 单独设置 100% API 原价（factor = 1）
  const paidPi = fixture({
    config: {
      bindings: { pi: 'unlimited' },
      pricing: { scopes: { 'pi/gateway/MiniMax-M4': { factor: 1 } } }
    }
  })
  const cPaid = compare(paidPi, { bench: 'general', level: 'easy' }, now)
  const mmPaid = cPaid.plot.find((p) => p.model === 'gateway/MiniMax-M4' && p.effort === 'max')
  assert.ok(mmPaid)
  assert.equal(mmPaid.cost, mmPaid.apiCost)
  assert.ok(mmPaid.cost > 1)
  assert.equal(mmPaid.pricing.source, 'override')
  assert.equal(mmPaid.scarcityCost, mmPaid.effectiveCost)
  // 不再排在 $0 左侧抢占 easy，easy 回到最便宜的可达标点
  assert.notEqual(cPaid.tiers.easy.route.cost, 0)

  // 2. 上层 pi 设为 100% 原价，下层单模型覆盖回 0%（$0）或 30%（三折）
  const mixedPi = fixture({
    config: {
      bindings: { pi: 'unlimited' },
      pricing: {
        scopes: {
          pi: { factor: 1 },
          'pi/gateway/MiniMax-M4': { factor: 0.3 }
        }
      }
    }
  })
  const cMixed = compare(mixedPi, { bench: 'general', level: 'easy' }, now)
  const mmDiscount = cMixed.plot.find((p) => p.model === 'gateway/MiniMax-M4' && p.effort === 'max')
  assert.ok(Math.abs(mmDiscount.cost - mmDiscount.apiCost * 0.3) < 1e-4)

  // 3. updateBinding 原子保存 unlimited + factor，updatePricing 清除 scope 覆写
  const home = await mkdtemp(join(tmpdir(), 'frontier-scope-price-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const init = await profile({ home })
  const { updateBinding } = await import('../lib/policy.mjs')
  const r1 = await updateBinding(
    { revision: init.revision, scope: 'pi/gateway/MiniMax-M4', pool: 'unlimited', factor: 0.5 },
    home
  )
  const p1 = await profile({ home })
  assert.equal(p1.config.bindings['pi/gateway/MiniMax-M4'], 'unlimited')
  assert.equal(p1.config.pricing.scopes['pi/gateway/MiniMax-M4'].factor, 0.5)
  await updatePricing({ revision: r1.revision, scope: 'pi/gateway/MiniMax-M4', factor: null }, home)
  const p2 = await profile({ home })
  assert.equal(p2.config.pricing, undefined)
})
