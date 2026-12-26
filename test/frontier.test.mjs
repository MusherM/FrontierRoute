import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bench, profile, updatePick, validateConfig } from '../lib/policy.mjs'
import { plan, routeId, frontier2D, representatives, anchorFor } from '../lib/router.mjs'
import { brief, compare, planMany } from '../lib/service.mjs'
import { custom, fixture, model, now, snapshot } from './fixtures.mjs'
import { chartSVG, geometry } from '../panel/chart.mjs'

const levels = ['routine', 'hard']
const keys = ['general', 'code', 'terminal', 'reasoning']
const views = ['effective', 'scarcity', 'api']
const job = { level: 'routine', bench: 'code', mode: 'auto' }
const pickOf = (r) => ({ agent: r.agent, model: r.model, effort: r.effort })
const key = 'code/routine'
const config = structuredClone(custom)
const state = fixture({ config })

test('四项评测在三种费用口径下均生成真实前沿，简单/中等/困难直接映射三档代表点', () => {
  assert.deepEqual(
    keys.map((k) => anchorFor(bench.suites[k]).cost),
    [0.9747, 60.34, 82.99, 43.07]
  )
  for (const costView of views)
    for (const benchKey of keys) {
      const p = compare(state, { level: 'medium', bench: benchKey, mode: 'auto', costView }, now)
      assert.equal(p.result.costView, costView)
      assert.equal(p.plot.length, benchKey === 'general' ? 37 : 8)
      assert.ok(p.options.length >= 1 && p.options.length <= 3)
      assert.equal(p.plot.filter((q) => q.choice >= 0).length, p.options.length)
      // 折算/稀缺视图下，简单档自动指向 $0 无限经济点，中等指向均衡，困难指向高分
      if (costView !== 'api') {
        assert.equal(p.tiers.easy.route.agent, 'pi')
        assert.equal(p.tiers.easy.route.cost, 0)
        assert.equal(p.tiers.easy.source, 'auto')
        assert.equal(p.tiers.medium.route.name, p.options[1].name)
        assert.equal(p.tiers.hard.route.name, p.options.at(-1).name)
      }
      for (const [i, r] of p.options.entries()) {
        const point = p.plot.find((q) => q.choice === i)
        assert.equal(point.effort, r.effort)
        assert.equal(point.name, r.name)
        assert.ok(point.onCurve)
        assert.equal(r.args.at(-1), r.effort)
        assert.ok(point.score >= p.result.floor)
      }
    }
})

test('取消费用截断后只按质量门槛筛选，维护同一组候选，切目标不扩大选项', () => {
  for (const k of keys)
    for (const level of levels)
      for (const c of [0, 6, 85])
        for (const a of [0, 90]) {
          const local = fixture({ dashboard: snapshot(c, a), config })
          const request = { bench: k, level }
          const auto = plan(local, bench, request, now)
          assert.ok(auto.frontier.length <= 3)
          for (const mode of ['auto', 'economy', 'quality', 'speed']) {
            const p = plan(local, bench, { ...request, mode }, now)
            assert.deepEqual(p.frontier.map(routeId), auto.frontier.map(routeId))
            const anchor = p.baseRoute ?? p.route
            if (anchor) assert.ok(p.frontier.map(routeId).includes(routeId(anchor)))
            if (p.route && !p.cycleShift) assert.ok(p.frontier.map(routeId).includes(routeId(p.route)))
            for (const point of p.frontier) {
              assert.ok(p.curve.includes(routeId(point)))
              assert.ok(point.score >= p.floor)
            }
          }
        }
  assert.equal(
    plan(state, bench, { ...job, model: 'gpt-6.3-astra', effort: 'ultra' }, now).route.effort,
    'ultra'
  )
})

test('低价高分与 $0 无限模型不再被 Flash 费用分界误杀，质量低于门槛仍拒绝', () => {
  const catalog = [{ agent: 'codex', models: [model('gpt-6.2-sol', ['max'])] }]
  const s = fixture({ catalog })
  for (const [price, score, minScore, expected] of [
    [0.5, 95, 50, 'worker'],
    [0, 60, 50, 'worker'],
    [2, 45, 50, 'hold'],
    [2, 50, 50, 'worker']
  ]) {
    const b = structuredClone(bench)
    const suite = b.suites.code
    suite.rows = [
      ['DeepSeek V4.1 Flash 1214', 'max', 50, 1, 1],
      ['GPT-6.2 Sol', 'max', score, price, 1]
    ]
    assert.equal(plan(s, b, { ...job, minScore }, now).decision, expected)
    // 移除 Flash 参照行后仍可正常分派
    suite.rows.shift()
    assert.equal(plan(s, b, { ...job, minScore }, now).decision, expected)
  }
})

test('费用得分曲线处理 $0、同坐标与弱支配，代表点按经济、均衡、高分排列', () => {
  const points = [
    [0, 38, 12],
    [0, 32, 5],
    [1, 35, 2],
    [1, 40, 2],
    [1, 40, 3],
    [2, 44, 5],
    [3, 44, 1],
    [4, 52, 6],
    [7, 53, 1],
    [8, 56, 3]
  ].map(([cost, score, time], i) => ({
    cost,
    score,
    time,
    agent: 'agent',
    model: String(i),
    quota: { status: cost === 0 ? 'unlimited' : 'ok', score: 76 }
  }))
  const curve = frontier2D(points)
  // $0 38分支配了 $0 32分 和 $1 35分
  assert.deepEqual(
    curve.map((p) => p.cost),
    [0, 1, 2, 4, 7, 8]
  )
  assert.equal(curve[0].score, 38)
  assert.equal(curve[1].time, 2)
  assert.deepEqual(
    representatives(curve).map((p) => p.cost),
    [0, 4, 8]
  )
  assert.deepEqual(
    representatives(curve, 99).map((p) => p.role),
    ['economy', 'balanced', 'quality']
  )
  for (const n of [0, 1, 2, 3]) assert.equal(representatives(curve.slice(0, n)).length, n)
})

test('MCP、面板和 CLI 共享最多三组组合，候选耗尽后重新求前沿', () => {
  const job = { bench: 'general', level: 'routine' }
  const first = plan(state, bench, job, now)
  const p = brief(first)
  assert.ok(p.curveCount > 3)
  assert.ok(!('curve' in p))
  assert.equal(p.frontierCount, 3)
  assert.deepEqual(planMany(state, [job], now).plans[0].frontier, p.frontier)
  assert.deepEqual(compare(state, job, now).options.map(routeId), first.frontier.map(routeId))
  const limited = fixture({ config, dashboard: snapshot(0, 85) })
  const second = plan(limited, bench, job, now)
  assert.ok(second.route && second.frontier.every((r) => r.agent !== 'codex'))
  const onlyPi = plan(fixture({ config, dashboard: snapshot(0, 0) }), bench, job, now)
  assert.equal(onlyPi.route.agent, 'pi')
  assert.equal(onlyPi.route.cost, 0)
  const held = plan(fixture({ dashboard: snapshot(0, 0) }), bench, job, now)
  assert.equal(held.decision, 'hold')
  assert.deepEqual(held.frontier, [])
})

test('本机首选仅在同类型同难度入围时生效，额度耗尽、改基准和清除后恢复自动', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'frontier-pick-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const before = await profile({ home })
  const first = plan(fixture(), bench, job, now)
  const pick = pickOf(first.frontier[0])
  assert.notEqual(routeId(pick), routeId(first.route))
  await updatePick({ key, pick, revision: before.revision }, home)
  const after = await profile({ home })
  const choice = plan(fixture({ config: after.config }), bench, job, now)
  assert.equal(routeId(choice.route), routeId(pick))
  assert.equal(
    plan(fixture({ config: after.config }), bench, { ...job, level: 'hard' }, now).route.name,
    'GPT-6.3 Astra'
  )
  assert.equal(
    plan(fixture({ config: after.config, dashboard: snapshot(0, 80) }), bench, job, now).route.agent,
    'antigravity'
  )
  // $0 无限模型入选常规代码前沿后，设为首选生效；而在未绑定（不可用）时自动回退
  const piPick = { agent: 'pi', model: 'gateway/MiniMax-M4', effort: 'max' }
  assert.equal(
    plan(fixture({ config: { picks: { [key]: piPick }, bindings: { pi: 'unlimited' } } }), bench, job, now)
      .route.agent,
    'pi'
  )
  assert.equal(
    plan(fixture({ config: { picks: { [key]: piPick } } }), bench, job, now).route.model,
    first.route.model
  )
  await assert.rejects(updatePick({ key, pick: null, revision: before.revision }, home))
  await updatePick({ key, pick: null, revision: after.revision }, home)
  assert.equal((await profile({ home })).config.picks?.[key], undefined)
  assert.throws(() => validateConfig({ picks: { bad: pick } }))
  assert.throws(() => validateConfig({ picks: { [key]: { ...pick, effort: '--x' } } }))
})

test('侧栏图在多种宽度与三种口径下均保留独立可点击编号，且无 NaN/Infinity', () => {
  for (const costView of views)
    for (const benchKey of keys)
      for (const level of levels) {
        const p = compare(state, { level, bench: benchKey, mode: 'auto', costView }, now)
        const opts = { floor: p.result.floor, costView }
        for (const w of [210, 240, 280, 304, 370, 520, 780])
          for (const focus of [true, false]) {
            const g = geometry(p.plot, p.result.reference, w, focus, p.selected, opts)
            assert.equal(g.marks.length, p.options.length)
            if (focus) assert.ok(g.dots.every((d) => d.score >= p.result.floor || d.choice >= 0 || d.onCurve))
            else assert.equal(g.dots.length, p.plot.length)
            for (const m of g.marks) {
              assert.ok(m.x > 9 && m.x < w - 9 && m.y > 9 && m.y < g.h - 9)
              for (const n of g.marks) if (n !== m) assert.ok(Math.hypot(n.x - m.x, n.y - m.y) >= 20)
            }
            const svg = chartSVG(p.plot, p.result.reference, w, focus, p.selected, opts)
            assert.doesNotMatch(svg, /NaN|undefined|Infinity/)
            assert.equal((svg.match(/<g class="mark/g) ?? []).length, p.options.length)
            if (costView !== 'api' && level === 'routine') {
              assert.match(svg, /zero-lane/)
            }
          }
      }
  // 全 $0 场景也不出现 NaN
  const onlyZero = compare(fixture({ config, dashboard: snapshot(0, 0) }), { bench: 'code', level: 'routine' }, now)
  const svg = chartSVG(onlyZero.plot, onlyZero.result.reference, 260, true, onlyZero.selected, {
    floor: onlyZero.result.floor,
    costView: 'effective'
  })
  assert.doesNotMatch(svg, /NaN|undefined|Infinity/)

  // 超出当前档位有序范围的点标记为 out-range 与 blocked，合法点标记为 choose
  const gen = compare(state, { bench: 'general', level: 'hard', costView: 'effective' }, now)
  const hardPlot = gen.plot.map((pt) => ({
    ...pt,
    assignable:
      pt.eligible &&
      pt.cost >= gen.tiers.medium.route.cost - 1e-9 &&
      pt.score >= gen.tiers.medium.route.score - 1e-9
  }))
  const hardSvg = chartSVG(hardPlot, gen.result.reference, 360, true, 'hard', {
    floor: gen.result.floor,
    costView: 'effective'
  })
  assert.match(hardSvg, /class="point[^"]*out-range"/)
  assert.match(hardSvg, /class="hit blocked"/)
  assert.match(hardSvg, /class="hit choose"/)
})
