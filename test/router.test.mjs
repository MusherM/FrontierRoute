import test from 'node:test'
import assert from 'node:assert/strict'
import { bench, validateConfig } from '../lib/local.mjs'
import {
  classify,
  inventory,
  pareto,
  plan,
  batch,
  normalize,
  modes,
  levels,
  routeId
} from '../lib/router.mjs'
import { identify } from '../lib/catalog.mjs'
import { fixture, custom, model, now, snapshot, row } from './fixtures.mjs'

const state = fixture({ config: custom })
const run = (request, s = state) => plan(s, bench, request, now)

test('严格的版本匹配与多层网关 ID', () => {
  const lookup = (id) => identify('pi', id, bench).canonical
  assert.equal(lookup('some/sub/MiniMax-M4'), 'MiniMax-M4')
  assert.equal(lookup('Gateway/gpt-6.3-astra'), 'GPT-6.3 Astra')
  assert.equal(lookup('claude-opus-5-6'), 'Claude Opus 5.6')
  for (const id of [
    'gpt-6.30-astra',
    'gpt-6.3-astra-latest',
    'gpt-6-3',
    'clone-gpt-6.3-astra',
    'gemini-pro-orchestrator-neon',
    'deepseek-v4.1-flash',
    'claude-opus-5-5'
  ]) {
    assert.equal(lookup(id), null)
  }
  const alias = { 'pi/gateway/vendor/deepseek-v4.1-flash': 'DeepSeek V4.1 Flash 1214' }
  const confirmed = fixture({ config: { aliases: alias } })
  assert.equal(inventory(confirmed, bench, 'general', now).points.length, 39)
  assert.equal(inventory(confirmed, bench, 'code', now, {}, 'api').local.length, 6)
})

test('快照复算 4 个可比前沿，缺测与整套费用分开，支持 API 与折算双视角', () => {
  for (const [key, measured, apiFront] of [
    ['general', 37, 19],
    ['code', 8, 5],
    ['terminal', 8, 4],
    ['reasoning', 8, 5]
  ]) {
    const invApi = inventory(state, bench, key, now, {}, 'api')
    assert.equal(invApi.points.length, measured)
    assert.equal(invApi.local.length, apiFront)
    assert.ok(!invApi.points.some((r) => r.effort === 'ultra' || r.effort === 'persistent'))
    assert.ok(!invApi.local.some((r) => r.model.includes('MiniMax') && key === 'general'))

    // 套餐折算视角下，无限额度的 MiniMax-M4 价格归零并进入本机前沿
    const invEff = inventory(state, bench, key, now, {}, 'effective')
    assert.equal(invEff.points.length, measured)
    assert.ok(invEff.local.some((r) => r.model.includes('MiniMax') && r.cost === 0))
  }
  assert.equal(run({ level: 'hard', bench: 'code', costView: 'api' }, fixture()).route.cost, 1027.13)
  assert.equal(run({ level: 'hard', bench: 'general', costView: 'api' }, fixture()).route.cost, 8.0647)
  // 默认折算视角下，Codex Pro 折算价远低于原 API 标价
  const hardCode = run({ level: 'hard', bench: 'code' }, fixture()).route
  assert.equal(hardCode.apiCost, 1027.13)
  assert.ok(hardCode.cost > 0 && hardCode.cost < hardCode.apiCost * 0.05)
})

test('三维部分序保留 $0、并列及以时间换价格的点，剔除负值与缺测值', () => {
  const a = { score: 4, cost: 2, time: 4 },
    b = { score: 4, cost: 1, time: 7 },
    z = { score: 2, cost: 0, time: 1 }
  const rows = [
    a,
    b,
    { ...a },
    { score: 3, cost: 2, time: 4 },
    z,
    { score: 5, cost: -1, time: 1 },
    { score: 4, cost: null, time: 1 },
    { score: 5, cost: 3, time: NaN }
  ]
  assert.deepEqual(pareto(rows), [a, b, a, z])
})

test('自定义常规偏好，切换到明确的预算或速度目标时比较全机', () => {
  const result = run({ bench: 'code', mode: 'rules' })
  assert.deepEqual(result.args, ['--agent', 'pi', '--model', 'gateway/MiniMax-M4', '--effort', 'max'])
  assert.equal(result.route.quota.status, 'unlimited')
  assert.equal(result.route.cost, 0)
  assert.equal(result.route.onLocalFront, true)
  // 折算视图下，economy 选择 $0 无限的 MiniMax-M4；API 原价视图下选 GPT-6.1 Terra
  assert.equal(run({ bench: 'code', mode: 'economy' }).route.name, 'MiniMax-M4')
  assert.equal(run({ bench: 'code', mode: 'economy', costView: 'api' }).route.name, 'GPT-6.1 Terra')
  assert.equal(run({ bench: 'code', mode: 'speed' }).route.name, 'GPT-6.2 Sol')
  assert.equal(run({ bench: 'code', mode: 'quality' }).route.name, 'GPT-6.3 Astra')
  assert.equal(run({ bench: 'general', level: 'direct' }).decision, 'direct')
  assert.equal(run({ bench: 'general', minScore: 99 }).decision, 'hold')
})

test('剩余额度改变后重新求前沿，拒绝已知耗尽和未达门槛的组合', () => {
  const limited = fixture({ dashboard: snapshot(0, 50) })
  const res = run({ level: 'hard', bench: 'code' }, limited)
  assert.equal(res.route.name, 'Gemini 4 Neon')
  assert.ok(res.frontier.map(routeId).includes(routeId(res.route)))
  assert.equal(run({ level: 'hard' }, limited).route.effort, 'xhigh')
  assert.equal(run({ level: 'hard' }, fixture({ dashboard: snapshot(0, 0) })).decision, 'hold')
  assert.equal(run({ level: 'hard' }, fixture({ dashboard: null })).decision, 'hold')
  assert.equal(run({ level: 'routine' }, fixture({ dashboard: null })).decision, 'hold')
  assert.equal(run({ agent: 'codex', model: 'gpt-6.3-astra', effort: 'ultra' }, limited).decision, 'hold')
})

test('用户显式要求可绕过缺测，不能绕过不支持或透支', () => {
  const model = 'gateway/vendor/deepseek-v4.1-flash'
  const pin = run({ model, effort: 'high' })
  assert.deepEqual(pin.args, ['--agent', 'pi', '--model', model, '--effort', 'high'])
  assert.equal(pin.route.score, null)
  assert.equal(run({ model, effort: 'xhigh' }).decision, 'hold')
  assert.equal(run({ model, effort: 'high', minScore: 35 }).decision, 'hold')
  assert.equal(run({ model: 'gpt-6.3-astra', effort: 'persistent' }).route.score, null)
  assert.equal(run({ model: 'unknown' }).decision, 'hold')
})

test('原规则保留 Codex 当前档及 Antigravity high，指定 agent 也保留', () => {
  for (const agent of [undefined, 'codex']) {
    const req = { level: 'hard', mode: 'rules', ...(agent ? { agent } : {}) }
    assert.deepEqual(run(req).args, ['--agent', 'codex'])
    assert.equal(run(req).route.score, null)
  }
  assert.deepEqual(run({ level: 'hard', mode: 'rules', agent: 'antigravity' }).args, [
    '--agent',
    'antigravity',
    '--model',
    'gemini-4-neon',
    '--effort',
    'high'
  ])
  assert.equal(run({ mode: 'rules', agent: 'pi' }).route.effort, 'max')
  assert.equal(
    run({ level: 'hard', mode: 'rules', agent: 'codex', model: 'gpt-6.3-astra', effort: 'high' }).route
      .effort,
    'high'
  )
})

for (const [agent, id, provider] of [
  ['codex', 'gpt-6.3-astra', 'codex'],
  ['claude', 'claude-opus-5-6', 'claude'],
  ['dsh', 'deepseek-v4.1-flash-1214', 'deepseek'],
  ['antigravity', 'gemini-4-neon', 'antigravity']
]) {
  test('同版同档先用原生，失去额度才切到 Pi · ' + agent, () => {
    const make = (n) =>
      fixture({
        config: {
          bindings: { pi: 'unlimited', ...(agent === 'dsh' ? { dsh: n ? 'unlimited' : 'disabled' } : {}) }
        },
        catalog: [
          { agent: 'pi', models: [model('gateway/' + id, ['high'])] },
          { agent, models: [model(id, ['high'])] }
        ],
        dashboard: {
          providers: [
            row(provider, n, agent === 'antigravity' ? 'antigravity-quota-summary-gemini-5h' : 'weekly')
          ]
        }
      })
    assert.equal(run({ model: id, effort: 'high' }, make(87)).route.agent, agent)
    assert.equal(run({ model: id, effort: 'high' }, make(0)).route.agent, 'pi')
    assert.equal(run({ model: 'gateway/' + id, effort: 'high' }, make(87)).route.agent, 'pi')
  })
}

test('同一批订阅按顺序预留，Pi 并行不扣减，计划互相隔离', () => {
  const s = fixture({ config: custom, dashboard: snapshot(86, 85) })
  const jobs = [{ level: 'hard' }, { level: 'hard' }, ...Array(5).fill({ level: 'routine' })].map((j) => ({
    ...j,
    mode: 'rules'
  }))
  const result = batch(s, bench, jobs, now)
  assert.deepEqual(
    result.plans.map((p) => p.route.agent),
    ['codex', 'antigravity', 'pi', 'pi', 'pi', 'pi', 'pi']
  )
  assert.deepEqual({ ...result.held }, { codex: 5, 'antigravity:gemini': 5 })
  assert.equal(run(jobs[0], s).route.quota.remaining, 86)
  assert.throws(() => batch(s, bench, [], now))
})

test('所有自动选择均位于可行前沿，保持原始 ID 与受支持档位', () => {
  for (const c of [0, 4, 6, 100])
    for (const a of [0, 80]) {
      const s = fixture({ dashboard: snapshot(c, a) })
      for (const level of Object.keys(levels))
        for (const mode of Object.keys(modes))
          for (const suite of Object.keys(bench.suites)) {
            const p = run({ level, mode, bench: suite }, s)
            if (p.decision !== 'worker') {
              assert.deepEqual(p.args, [])
              continue
            }
            const r = p.route
            assert.ok(
              s.agents
                .find((x) => x.id === r.agent)
                .models.some((m) => m.id === r.model && m.efforts.includes(r.effort))
            )
            if (mode !== 'rules') {
              const baseR = p.baseRoute ?? r
              assert.ok(p.frontier.some((item) => routeId(item) === routeId(baseR)))
              if (!p.cycleShift) assert.ok(p.frontier.some((item) => routeId(item) === routeId(r)))
              assert.ok(r.score >= p.floor)
            }
            assert.ok(r.pool === 'unlimited' || r.quota.remaining > 5)
          }
    }
})

test('任务类型识别及配置校验', () => {
  assert.deepEqual(classify('跨模块修复缓存竞态'), { level: 'hard', bench: 'code' })
  assert.equal(classify('修正错别字').level, 'direct')
  assert.equal(classify('跑 shell 脚本').bench, 'terminal')
  assert.equal(classify('证明该定理').bench, 'reasoning')
  for (const obj of [
    { model: 'x;true' },
    { level: 'toString' },
    { costView: 'invalid' },
    { force: true },
    { minScore: NaN },
    { effort: '--bad' }
  ])
    assert.throws(() => normalize(obj))
  for (const obj of [
    { bindings: { pi: 'nonexistent' } },
    { aliases: { 'pi/other': 'unknown' } },
    { thresholds: { code: [50, 30] } },
    { reserve: -1 }
  ])
    assert.throws(() => validateConfig(obj))
})
