import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { availability, codexBarQuotas, combineQuotas, quotaPool, windowScore } from '../lib/quota.mjs'
import { now, row, snapshot } from './fixtures.mjs'

const cases = JSON.parse(readFileSync(new URL('./quota-cases.json', import.meta.url), 'utf8'))
for (const c of cases.rows)
  test('quota.py 窗口 · ' + c.name, () => {
    const pool = c.agent === 'antigravity' ? 'antigravity:gemini' : c.agent
    const q = codexBarQuotas({ providers: c.providers }, Date.parse(cases.now))[pool]
    assert.equal(q.status, c.status)
    assert.equal(q.score == null ? null : Number(q.score.toFixed(2)), c.score)
  })

test('未绑定的网关保留未知状态，个人声明只影响明确的范围', () => {
  const bindings = { pi: 'unlimited', 'pi/a/*': 'codex', 'pi/a/b/*': 'unknown', 'pi/a/b/c': 'disabled' }
  assert.equal(quotaPool('pi', 'gpt-6.3-astra', 'gpt'), 'unknown')
  assert.equal(quotaPool('codex', 'custom/gpt-6.3-astra', 'gpt'), 'unknown')
  assert.equal(quotaPool('pi', 'new/model', 'gpt', bindings), 'unlimited')
  assert.equal(quotaPool('pi', 'a/m', 'gpt', bindings), 'codex')
  assert.equal(quotaPool('pi', 'a/b/d', 'gpt', bindings), 'unknown')
  assert.equal(quotaPool('pi', 'a/b/c', 'gpt', bindings), 'disabled')
  assert.equal(availability('unlimited', {}, now, 100, 100).status, 'unlimited')
  assert.equal(availability('pi', {}, now).status, 'unknown')
})

test('订阅按 harness 与模型家族绑定，第三方和 Gemini 互相独立', () => {
  const bar = snapshot(50, 0)
  bar.providers[1].windows.push({
    kind: 'antigravity-quota-summary-3p-5h',
    remainingPercent: 84,
    resetAt: null
  })
  const q = combineQuotas(null, bar, now)
  assert.equal(q['antigravity:gemini'].status, 'empty')
  assert.equal(q['antigravity:3p'].remaining, 84)
  assert.equal(quotaPool('antigravity', 'claude-opus-5-5', 'claude'), 'antigravity:3p')
  assert.equal(quotaPool('opencode', 'org/gpt-6.3-astra', 'gpt'), 'unknown')
  assert.equal(
    quotaPool('opencode', 'org/gpt-6.3-astra', 'gpt', { 'opencode/org/gpt-6.3-astra': 'codex' }),
    'codex'
  )
  assert.equal(quotaPool('dsh', 'custom/deepseek-v4', 'deepseek'), 'unknown')
})

test('默认账号两源取更紧窗口，受管账号遵循 Orca', () => {
  const managed = {
    rateLimits: {
      codex: { updatedAt: now, status: 'ok', session: { usedPercent: 32, resetsAt: now + 6e6 } },
      antigravity: {
        updatedAt: now,
        status: 'ok',
        buckets: [
          { id: '3p-5h', usedPercent: 89, resetsAt: null },
          { id: 'gemini-weekly', usedPercent: 25, resetsAt: now + 3e6 }
        ]
      }
    }
  }
  const merged = combineQuotas(managed, snapshot(0, 90), now)
  assert.equal(merged.codex.status, 'empty')
  assert.equal(merged['antigravity:gemini'].remaining, 75)
  assert.equal(merged['antigravity:3p'].remaining, 11)
  managed.codex = { activeAccountId: 'managed-a' }
  assert.equal(combineQuotas(managed, snapshot(0, 90), now).codex.remaining, 68)
  managed.rateLimits.codex.status = 'unavailable'
  assert.equal(combineQuotas(managed, snapshot(), now).codex.status, 'unknown')
})

test('刷新、判空和虚拟预留在边界上保持一致', () => {
  const q = combineQuotas(null, snapshot(10, 91), now)
  assert.equal(availability('codex', q, now, 4, 5).status, 'ok')
  assert.equal(availability('codex', q, now, 5, 5).status, 'reserve')
  assert.equal(availability('codex', q, now, 10).status, 'empty')
  assert.equal(availability('codex', q, now + 600001).status, 'unknown')
  q.codex.windows[0].resetAt = now + 300
  assert.equal(availability('codex', q, now + 300).status, 'unknown')
  assert.equal(windowScore(0, now + 10, now), 0)
  assert.equal(windowScore(10, null, now), 8.5)
  assert.ok(windowScore(10, now + 1, now) < 19)
})

test('格式损坏与不可信读数仅影响对应池', () => {
  for (const providers of [
    null,
    {},
    [{ id: 'codex', windows: 'bad' }],
    [false, { id: 'codex', updatedAt: now, windows: [null, { kind: [] }, false] }],
    [row('codex', 60), row('codex', 50)],
    [row('codex', true)],
    [row('codex', 101)],
    [row('codex', -1)],
    [row('codex', 50, 'weekly', now + 601000)],
    [{ ...row('codex', 90), updatedAt: '2026-12-26T02:00:00' }]
  ]) {
    assert.equal(codexBarQuotas({ providers }, now).codex.status, 'unknown')
  }
  const good = row('codex', 50)
  assert.equal(
    codexBarQuotas({ providers: [null, good, { id: 'claude', error: 'private' }] }, now).codex.remaining,
    50
  )
})
