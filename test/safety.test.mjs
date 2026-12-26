import test from 'node:test'
import assert from 'node:assert/strict'
import { bench, scan } from '../lib/local.mjs'
import { plan, batch, classify, normalize } from '../lib/router.mjs'
import { availability, combineQuotas, quotaPool } from '../lib/quota.mjs'
import { resolution } from '../lib/dispatch.mjs'
import { now, fixture, model, custom, groups, snapshot, row } from './fixtures.mjs'

test('自动模式默认保留已配置的继承、部分指定的模型或档位', () => {
  const state = fixture({ config: custom })
  for (const mode of ['auto', 'rules']) {
    const run = (req) => plan(state, bench, { level: 'hard', mode, ...req }, now)
    assert.deepEqual(run({ agent: 'codex' }).args, ['--agent', 'codex'])
    for (const constraint of [{ model: 'gpt-6.3-astra' }, { effort: 'ultra' }]) {
      const r = run({ agent: 'codex', ...constraint })
      assert.equal(r.route.model, 'gpt-6.3-astra')
      assert.equal(r.route.effort, 'ultra')
      assert.equal(r.route.score, null)
    }
    assert.equal(run({ agent: 'antigravity', model: 'gemini-4-neon' }).route.effort, 'high')
    assert.equal(run({ agent: 'antigravity', effort: 'high' }).route.model, 'gemini-4-neon')
    assert.equal(run({ agent: 'codex', minScore: 1 }).decision, 'hold')
    assert.equal(run({ exclude: ['codex'] }).route.agent, 'antigravity')
    assert.equal(run({ exclude: ['codex'], agent: 'codex' }).decision, 'hold')
    assert.equal(run({ exclude: ['codex', 'antigravity'] }).decision, 'hold')
  }
  const first = { level: 'hard', mode: 'rules' }
  const b = batch(
    fixture({ config: custom, dashboard: snapshot(87, 86) }),
    bench,
    [first, { ...first, agent: 'codex' }, first],
    now
  )
  assert.deepEqual(
    b.plans.map((p) => p.route.agent),
    ['codex', 'codex', 'antigravity']
  )
  for (const exclude of ['pi', ['--a'], new Array(65).fill('a')])
    assert.throws(() => normalize({ exclude }))
})

test('多网关下保留偏好中的完整 ID，同名模型按原始路径启动', () => {
  const catalog = structuredClone(groups)
  catalog[1].models.push(model('aaa/MiniMax-M4'))
  const state = fixture({ catalog, config: custom })
  assert.equal(plan(state, bench, { mode: 'rules' }, now).route.model, 'gateway/MiniMax-M4')
  assert.equal(plan(state, bench, { model: 'aaa/MiniMax-M4' }, now).route.model, 'aaa/MiniMax-M4')
})

test('三档难度自动映射到前沿代表点，授权不同的预算会切换可用候选', () => {
  const job = { bench: 'code' }
  const planFor = (req, config = {}) => plan(fixture({ config }), bench, { ...job, ...req }, now)
  assert.equal(planFor({ level: 'easy' }).route.model, 'gpt-6.1-terra')
  assert.equal(planFor({ level: 'medium' }).route.model, 'gpt-6.2-sol')
  assert.equal(planFor({ level: 'routine' }).route.model, 'gpt-6.2-sol')
  assert.equal(planFor({ level: 'hard' }).route.model, 'gpt-6.3-astra')
  assert.equal(planFor({ level: 'medium' }, { bindings: { codex: 'disabled' } }).route.model, 'gemini-helium')
  assert.equal(plan(fixture(), bench, { ...job, mode: 'rules' }, now).decision, 'hold')
  for (const text of [
    '修一个错别字',
    '把 README 里一个错别字改掉',
    '修正架构图中的一个错别字',
    'fix one typo'
  ])
    assert.equal(classify(text).level, 'direct')
  assert.equal(classify('对支付与结算模块做一次跨模块审查').bench, 'code')
})

test('另一来源补齐过期周窗口时仍保留 3% 的会话窗口', () => {
  const account = {
    rateLimits: {
      codex: {
        status: 'ok',
        updatedAt: now,
        session: { usedPercent: 97 },
        weekly: { usedPercent: 10, resetsAt: now - 1 }
      }
    }
  }
  const q = combineQuotas(account, snapshot(85, 0), now)
  assert.equal(q.codex.remaining, 3)
  assert.equal(availability('codex', q, now, 0, 5).status, 'reserve')
  const partial = combineQuotas(account, { providers: [row('codex', 90, 'session')] }, now)
  assert.equal(partial.codex.status, 'unknown')
})

test('同类窗口预留后取更紧的分数和重置点', () => {
  const account = {
    rateLimits: {
      codex: { status: 'ok', updatedAt: now, weekly: { usedPercent: 89, resetsAt: now + 10_000 } }
    }
  }
  const quotas = combineQuotas(account, snapshot(20, 14), now)
  const state = { ...fixture({ config: custom }), quotas }
  assert.equal(quotas.codex.windows.length, 2)
  const b = batch(
    state,
    bench,
    [
      { level: 'hard', mode: 'rules' },
      { level: 'hard', mode: 'rules' }
    ],
    now
  )
  assert.deepEqual(
    b.plans.map((p) => p.route.agent),
    ['codex', 'antigravity']
  )
  assert.equal(availability('codex', quotas, now + 15_000).status, 'unknown')
})

test('Claude 共用会话与周窗口，模型专属额度只限制对应家族', () => {
  const provider = row('claude', 80)
  provider.windows.push({ kind: 'claude-weekly-scoped-opus', remainingPercent: 7, resetAt: null })
  const catalog = [{ agent: 'claude', models: [model('claude-opus-5-6'), model('claude-sonnet-5-6')] }]
  const state = fixture({ catalog, dashboard: { providers: [provider] } })
  const opus = { agent: 'claude', model: 'claude-opus-5-6', effort: 'max' }
  const sonnet = { ...opus, model: 'claude-sonnet-5-6' }
  const result = batch(state, bench, [opus, opus, sonnet], now)
  assert.deepEqual(
    result.plans.map((p) => p.decision),
    ['worker', 'hold', 'worker']
  )
  assert.equal(result.held.claude, 10)
  assert.equal(result.held['claude:opus'], 5)
  assert.equal(result.plans[0].route.quota.remaining, 7)
  assert.equal(result.plans[2].route.quota.remaining, 75)
  assert.equal(quotaPool('agy', 'gemini-4-neon', 'gemini'), 'antigravity:gemini')
  const fable = combineQuotas(
    {
      rateLimits: {
        claude: {
          status: 'ok',
          updatedAt: now,
          weekly: { usedPercent: 2 },
          fableWeekly: { usedPercent: 100 }
        }
      }
    },
    null,
    now
  )
  assert.equal(fable['claude:fable'].status, 'empty')
})

test('账号状态未知时不跨账号借用订阅，显式单源与本机独立预算仍可用', async () => {
  const query = async (bin, args) => {
    if (bin === 'codexbar') return snapshot()
    if (args[0] === 'account') throw new Error()
    return {
      ok: true,
      result: args[1] === 'installed' ? { agents: groups.map((g) => ({ id: g.agent })) } : groups
    }
  }
  const options = { query, now: () => now, config: custom }
  const state = await scan(options)
  assert.equal(state.quotas.codex.status, 'unknown')
  assert.equal(plan(state, bench, { level: 'hard' }, now).decision, 'hold')
  assert.equal(plan(state, bench, {}, now).route.agent, 'pi')
  assert.equal((await scan({ ...options, source: 'codexbar' })).quotas.codex.remaining, 85)
})

test('继承配置的派发也核验实际档位、状态和恢复 ID，隐藏原始回执', () => {
  const route = plan(fixture({ config: custom }), bench, { level: 'hard', mode: 'rules' }, now).route
  assert.ok(route.inherit)
  const base = {
    agent: 'codex',
    model: route.model,
    effort: 'ultra',
    dispatchId: 'ctx_test',
    taskId: 'task_test',
    runId: 'run_test',
    state: 'ready',
    workspace: 'private'
  }
  const resolve = (patch) =>
    resolution(route, { ok: true, result: { ...base, ...patch }, other: 'private' }, 0)
  assert.equal(resolve({}).ok, true)
  assert.ok(!JSON.stringify(resolve({})).includes('private'))
  assert.equal(resolve({ effort: 'low' }).mismatch, true)
  assert.equal(resolve({ model: 'different' }).mismatch, true)
  assert.equal(resolve({ state: 'failed' }).created, true)
  for (const patch of [
    { state: 'failed' },
    { failedStage: 'readiness' },
    { taskId: null },
    { runId: null },
    { effort: null },
    { dispatchId: null },
    { state: 'pending' }
  ])
    assert.equal(resolve(patch).ok, false)
})

test('仅指定思考档位时，额度不足仍遵守受限的 harness 范围', () => {
  const state = fixture({ config: custom, dashboard: snapshot(0, 0) })
  assert.equal(plan(state, bench, { level: 'hard', effort: 'max' }, now).decision, 'hold')
  assert.equal(plan(state, bench, { level: 'hard', agent: 'pi', effort: 'max' }, now).route.agent, 'pi')
})
test('Orca 返回残缺账号结构时不使用其他来源的系统订阅', async () => {
  const query = async (bin, args) => {
    if (bin === 'codexbar') return snapshot()
    if (args[0] === 'account') return { ok: true, result: { rateLimits: {}, codex: {} } }
    return {
      ok: true,
      result: args[1] === 'installed' ? { agents: groups.map((g) => ({ id: g.agent })) } : groups
    }
  }
  const state = await scan({ query, now: () => now })
  assert.equal(state.quotas.codex.status, 'unknown')
  assert.equal(plan(state, bench, { level: 'hard' }, now).decision, 'hold')
})

test('账号选择、目标和读数不一致时暂停，禁止混入其他环境的限额', () => {
  const shared = { status: 'ok', updatedAt: now, weekly: { usedPercent: 30 } }
  for (const [account, metadata, expected] of [
    [{ activeAccountId: 'A', activeAccountIdsByRuntime: { host: 'B' } }, {}, 'unknown'],
    [{ activeAccountId: 'A' }, { readingAccount: { accountId: null } }, 'unknown'],
    [{ activeAccountId: 'A' }, { readingAccount: { accountId: 'B' } }, 'unknown'],
    [{ activeAccountId: 'A' }, { attemptedAccount: { runtime: 'wsl' } }, 'unknown'],
    [{ activeAccountId: 'A' }, { readingAccount: { accountId: 'A', runtime: 'host' } }, 'ok']
  ]) {
    const result = {
      codex: account,
      rateLimits: {
        codexTarget: { runtime: 'host', accountId: 'A' },
        codex: { ...shared, usageMetadata: metadata }
      }
    }
    const q = combineQuotas(result, snapshot(99, 99), now)
    assert.equal(q.codex.status, expected)
    assert.ok(!JSON.stringify(q).includes('accountId'))
  }
})

test('自定义目录、计费方式及可疑别名需要显式绑定，指定模型仍需额度可用', () => {
  const dashboard = { providers: [row('claude', 80), row('codex', 80)] }
  for (const [agent, id, origin, extra] of [
    ['claude', 'claude-custom:vendor', 'probe', {}],
    ['claude', 'claude-custom', 'probe', {}],
    ['codex', 'gpt-6.3-astra', 'configured', {}],
    ['codex', 'gpt-6.3-astra', 'probe', { authType: 'api-key' }],
    ['claude', 'claude-opus-5-6', 'probe', { provider: 'gateway' }]
  ]) {
    const catalog = [{ agent, origin, models: [model(id, ['max'], extra)] }]
    const req = { model: id, effort: 'max' }
    assert.equal(plan(fixture({ catalog, dashboard }), bench, req, now).decision, 'hold')
    const config = { bindings: { [agent + '/' + id]: agent } }
    assert.equal(plan(fixture({ catalog, dashboard, config }), bench, req, now).decision, 'worker')
  }
})

test('面板和决策可分辨显式绑定、原生推断与待绑定', async () => {
  const { overview, brief } = await import('../lib/service.mjs')
  const raw = overview(fixture(), 'code', now)
  assert.equal(raw.agents.find((a) => a.id === 'pi').models[0].billing, 'unbound')
  assert.equal(brief(plan(fixture(), bench, { bench: 'code' }, now)).route.billing, 'inferred')
  assert.equal(
    brief(plan(fixture({ config: custom }), bench, { bench: 'code', mode: 'rules' }, now)).route.billing,
    'explicit'
  )
})
