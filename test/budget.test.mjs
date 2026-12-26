import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile, stat, rm, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { profile, updateBinding, bench, validateConfig } from '../lib/policy.mjs'
import { budgets } from '../lib/budget.mjs'
import { availability } from '../lib/quota.mjs'
import { batch, plan } from '../lib/router.mjs'
import { custom, fixture, now } from './fixtures.mjs'

const schema = { unit: 'USD', limit: 100, perJob: 4, ttlMinutes: 30 }
const manual = { ...schema, feed: 'manual', remaining: 15, updatedAt: new Date(now).toISOString() }
const cfg = (def) =>
  validateConfig({
    bindings: { 'pi/gateway/*': 'budget:team', 'codex/gpt-6.2-sol': 'budget:team' },
    budgets: { team: def },
    reserve: 5
  })
const pool = 'budget:team'
const read = (def, feeds = {}, t = now) => budgets(cfg(def), feeds, t)[pool]
const file = { ...schema, feed: 'file' }
const data = (balance) => ({ file: { version: 1, balances: { team: balance } } })
const money = { remaining: 12, unit: 'USD', updatedAt: now }

test('默认 API 未知不会试用同名订阅，即使指定型号也需要明确额度来源', () => {
  const job = { agent: 'pi', model: 'gateway/MiniMax-M4', effort: 'max' }
  const result = plan(fixture(), bench, job, now)
  assert.equal(result.decision, 'hold')
  assert.equal(result.blocked[0].pool, 'unknown')
  assert.equal(plan(fixture({ config: custom }), bench, job, now).route.quota.status, 'unlimited')
})

test('两个 harness 共享同一 API 预算，以原始账本单位为每个任务预留', () => {
  const config = cfg(manual)
  const state = fixture({ config })
  Object.assign(state.quotas, budgets(config, {}, now))
  const jobs = [
    { model: 'gateway/MiniMax-M4', effort: 'max' },
    { model: 'gpt-6.2-sol', effort: 'max' },
    { agent: 'pi' }
  ]
  const b = batch(state, bench, jobs, now)
  assert.deepEqual(
    b.plans.map((p) => p.decision),
    ['worker', 'worker', 'hold']
  )
  assert.equal(b.plans[1].route.quota.remaining, 11)
  assert.equal(b.held[pool], 8)
  assert.equal(b.plans[2].blocked[0].reason, '扣除本项预算后将低于预留线')
  assert.equal(state.quotas[pool].remaining, 15)
  assert.equal(availability(pool, state.quotas, now + 30 * 60_000 + 1).status, 'unknown')
})

test('余额源要求时间、数值和单位匹配，已重置和损坏的读数只暂停相应池', () => {
  for (const bad of [
    null,
    {},
    { ...money, unit: 'CNY' },
    { ...money, remaining: '0' },
    { ...money, remaining: -1 },
    { ...money, updatedAt: now - 1800001 },
    { ...money, updatedAt: now + 60001 },
    { ...money, resetAt: now },
    { ...money, resetAt: 'invalid' }
  ])
    assert.equal(read(file, data(bad)).status, 'unknown')
  assert.equal(read(file, data({ ...money, remaining: 0 })).status, 'empty')
  assert.equal(read(file, data(money)).remaining, 12)
  assert.equal(read(file, data({ ...money, remaining: 180 })).remaining, 100)
  assert.equal(read(file).status, 'unknown')
  assert.equal(read(manual, {}, now + 31 * 60000).status, 'unknown')
})

test('用户显式绑定的 DeepSeek 预付余额只读指定币种，不把充值和赠送重复相加', () => {
  const feed = { ...schema, feed: 'orca:deepseek' }
  const entries = [
    { currencyCode: 'USD', total: 16, granted: 2, toppedUp: 14 },
    { currencyCode: 'CNY', total: 70 }
  ]
  const prepaidBalance = { available: true, entries }
  const account = { rateLimits: { deepseek: { updatedAt: now, status: 'ok', prepaidBalance } } }
  assert.equal(read(feed, { account }).remaining, 16)
  assert.equal(read({ ...feed, unit: 'CNY' }, { account }).remaining, 70)
  assert.equal(read(feed, { account }, now + 601000).status, 'unknown')
  prepaidBalance.available = false
  assert.equal(read(feed, { account }).status, 'empty')
  prepaidBalance.available = true
  entries.push(entries[0])
  assert.equal(read(feed, { account }).status, 'unknown')
})

test('CodexBar credits 需要明确绑定、唯一供应商和一致的单位', () => {
  const def = { ...schema, unit: 'credits', feed: 'codexbar:vendor' }
  const provider = { id: 'vendor', updatedAt: now, credits: { remaining: 25, unit: 'credits' } }
  const feeds = { dashboard: { providers: [provider] } }
  assert.equal(read(def, feeds).remaining, 25)
  assert.equal(read({ ...def, unit: 'USD' }, feeds).status, 'unknown')
  feeds.dashboard.providers.push(provider)
  assert.equal(read(def, feeds).status, 'unknown')
})

test('异常策略在读取时拒绝，无效预算不能变成无限额度', () => {
  for (const bad of [
    { bindings: { pi: 'budget:unknown' } },
    { bindings: { 'pi/*': 'unlimited' } },
    { bindings: { 'pi//a': 'unlimited' } },
    { preferences: { hard: [{ agent: 'codex', inherit: true, effort: 'low' }] } },
    { preferences: { routine: [{ agent: 'a;$foo' }] } },
    { fallback: { hard: 'yes' } },
    { qualityRatio: [90, 80] },
    { budgets: { team: { ...manual, remaining: -1 } } },
    { budgets: { team: { ...manual, ttlMinutes: 0 } } },
    { budgets: { team: { ...manual, perJob: 0 } } },
    { budgets: { team: { ...file, feed: 'https://example.org' } } },
    { budgets: { team: { ...file, token: 'private' } } },
    { budgets: { team: { ...manual, unit: 'requests', perJob: 1.1 } } }
  ])
    assert.throws(() => validateConfig(bad))
})

async function temporary(t) {
  const home = await mkdtemp(join(tmpdir(), 'frontier-policy-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  return { home, dir: join(home, '.config', 'frontier-route') }
}

test('侧栏保存范围和手动预算，保留本地规则，拒绝较早版本的写入', async (t) => {
  const { home, dir } = await temporary(t)
  const empty = await profile({ home })
  assert.deepEqual(empty.config.bindings, {})
  const request = {
    revision: empty.revision,
    scope: 'pi/team/*',
    pool: 'budget:team',
    budget: { ...schema, feed: 'manual', remaining: 20 }
  }
  await updateBinding(request, home, now)
  const path = join(dir, 'policy.json')
  if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o077, 0)
  await assert.rejects(updateBinding(request, home, now), /更新/)
  const local = await profile({ home })
  assert.equal(local.config.budgets.team.updatedAt, new Date(now).toISOString())
  assert.equal(local.config.bindings['pi/team/*'], 'budget:team')
  assert.deepEqual((await profile({ home, generic: true })).config.bindings, {})
  await updateBinding({ revision: local.revision, scope: request.scope, pool: 'auto' }, home, now)
  assert.deepEqual((await profile({ home })).config.bindings, {})
  assert.equal(JSON.parse(await readFile(path, 'utf8')).budgets.team.remaining, 20)
  await writeFile(path, 'not-json')
  await assert.rejects(profile({ home }))
  await assert.rejects(updateBinding(request, home, now))
  assert.equal(await readFile(path, 'utf8'), 'not-json')
})

test('自选策略只使用同目录余额文件，文件过期或损坏不影响其他订阅', async (t) => {
  const { home, dir } = await temporary(t)
  await mkdir(dir, { recursive: true })
  const path = join(dir, 'override.json')
  await writeFile(path, JSON.stringify(cfg(file)))
  await writeFile(join(dir, 'balances.json'), JSON.stringify(data(money).file))
  const local = await profile({ path, home })
  assert.equal(read(file, { file: local.fileData }).remaining, 12)
  await writeFile(join(dir, 'balances.json'), '{')
  assert.equal((await profile({ path, home })).fileData, null)
  await assert.rejects(profile({ path, generic: true, home }))
})
