import { access, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import { makeWorker } from './worker.mjs'
import { fixture, now } from '../test/fixtures.mjs'
import { writeSnapshot } from '../lib/snapshot.mjs'
import type { LogEntry, Preview } from './protocol'

test('接入页直接提供同一安装目录下的 CLI 和技能路径，无需扫描模型', async () => {
  let scans = 0
  const activate = makeWorker(async () => {
    scans++
    return fixture()
  })
  const worker = await mountWorker({ default: activate }, { host: mockHost() })
  const { cliPath, skillDir } = await worker.request('route.guide')
  assert.equal(cliPath, join(skillDir, '..', '..', 'cli.mjs'))
  await access(cliPath)
  await access(join(skillDir, 'SKILL.md'))
  assert.equal(scans, 0)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('面板请求复用 60 秒快照，手动刷新和过期重新发现', async () => {
  let scans = 0
  let clock = now
  const activate = makeWorker(
    async () => {
      scans++
      return fixture({ at: clock })
    },
    () => clock
  )
  const worker = await mountWorker({ default: activate }, { host: mockHost() })
  const job = { level: 'routine', bench: 'code', mode: 'auto' }
  const r = (await worker.request('route.preview', { job })) as unknown as Preview
  assert.equal(r.result.route?.agent, 'codex')
  assert.equal(r.result.costView, 'effective')
  await worker.request('route.preview', { job: { ...job, costView: 'api' } })
  assert.equal(scans, 1)
  await worker.request('route.preview', { job, refresh: true })
  assert.equal(scans, 2)
  clock += 61000
  const stale = (await worker.request('route.preview', { job, staleOk: true })) as unknown as Preview
  assert.equal(stale.stale, true)
  const fresh = (await worker.request('route.preview', { job })) as unknown as Preview
  assert.equal(fresh.stale, false)
  assert.equal(scans, 3)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('仅允许为已扫描的目录范围写入，并在保存后使缓存失效', async () => {
  let scans = 0,
    saves = 0
  const activate = makeWorker(
    async () => {
      scans++
      return fixture()
    },
    () => now,
    async () => {
      saves++
      return { revision: 'next' }
    }
  )
  const worker = await mountWorker({ default: activate }, { host: mockHost() })
  const job = { level: 'routine', bench: 'general', mode: 'auto' }
  await worker.request('route.preview', { job })
  const request = { scope: 'pi/gateway/*', pool: 'unlimited', revision: 'test' }
  await worker.request('route.bind', request)
  assert.equal(saves, 1)
  await worker.request('route.preview', { job })
  assert.equal(scans, 2)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('面板保存编号对应的完整路由，重新读取后按组合首选', async () => {
  let saved: unknown = null
  const activate = makeWorker(
    async () => fixture(),
    () => now,
    undefined,
    async (input: unknown) => {
      saved = input
      return { revision: 'next' }
    }
  )
  const worker = await mountWorker({ default: activate }, { host: mockHost() })
  const job = { level: 'routine', bench: 'code', mode: 'auto', costView: 'effective' as const }
  const answer = (await worker.request('route.preview', { job })) as unknown as Preview
  assert.equal(answer.options.length, 3)
  const { agent, model, effort } = answer.options[0]
  const pick = { agent, model, effort }
  await worker.request('route.pick', { job, pick, revision: 'test' })
  assert.deepEqual(JSON.parse(JSON.stringify(saved)), { key: 'code/routine', pick, revision: 'test' })
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('面板保存套餐价格设置与清除校准缓存，操作后刷新快照', async () => {
  let scans = 0,
    pricingSaved: unknown = null,
    clearedPool: string | null = 'unset'
  const activate = makeWorker(
    async () => {
      scans++
      return fixture()
    },
    () => now,
    undefined,
    undefined,
    async (input: unknown) => {
      pricingSaved = input
      return { revision: 'next' }
    },
    async (pool: string | null = null) => {
      clearedPool = pool
      return { ok: true }
    }
  )
  const worker = await mountWorker({ default: activate }, { host: mockHost() })
  const job = { level: 'routine', bench: 'code', mode: 'auto' }
  await worker.request('route.preview', { job })
  await worker.request('route.pricing', { revision: 'test', pool: 'antigravity:gemini', tier: 'ai-ultra' })
  assert.deepEqual(JSON.parse(JSON.stringify(pricingSaved)), {
    revision: 'test',
    pool: 'antigravity:gemini',
    tier: 'ai-ultra'
  })
  await worker.request('route.preview', { job })
  assert.equal(scans, 2)
  await worker.request('route.clearCalibration', { pool: 'codex' })
  assert.equal(clearedPool, 'codex')
  await worker.request('route.preview', { job })
  assert.equal(scans, 3)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('面板通过 Orca 工作区接口将三档点选落盘到项目目录且不触发全量重扫', async () => {
  let scans = 0
  let savedArgs: unknown = null
  let projectTiers: Record<string, Record<string, { agent: string; model: string; effort: string | null }>> = {}
  const host = mockHost({
    capabilities: ['workspace:read'],
    results: {
      'workspace.readContext': { workspaceId: 'ws-1', branch: 'main', displayName: 'demo', terminals: [] },
      'workspace.list': {
        workspaces: [{ id: 'ws-1', kind: 'folder', name: 'demo', project: 'DemoProj', path: '/tmp/demo-proj', branch: null, hostId: 'local' }],
        truncated: false
      }
    }
  })
  const activate = makeWorker(
    async () => {
      scans++
      return fixture()
    },
    () => now,
    undefined,
    undefined,
    undefined,
    undefined,
    async (input: { bench: string; tier: string; route: { agent: string; model: string; effort: string | null } | null }, dir: string) => {
      savedArgs = { input, dir }
      projectTiers = input.route ? { [input.bench]: { [input.tier]: input.route } } : {}
      return { revision: 'proj-rev-2', file: dir + '/.frontier-route.json', removed: !input.route }
    },
    async (dir: string) => ({
      dir,
      file: dir + '/.frontier-route.json',
      config: { version: 1, tiers: projectTiers },
      revision: Object.keys(projectTiers).length ? 'proj-rev-2' : 'proj-rev-1'
    })
  )
  const worker = await mountWorker({ default: activate }, { host })
  const job = { level: 'medium', bench: 'code', mode: 'auto' }
  const first = (await worker.request('route.preview', { job })) as unknown as Preview
  assert.equal(first.project.dir, '/tmp/demo-proj')
  assert.equal(first.project.name, 'DemoProj')
  assert.equal(first.tiers.medium.source, 'auto')

  await worker.request('route.projectTier', {
    revision: 'proj-rev-1',
    bench: 'code',
    tier: 'medium',
    route: { agent: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' }
  })
  assert.equal((savedArgs as { dir: string }).dir, '/tmp/demo-proj')
  const second = (await worker.request('route.preview', { job })) as unknown as Preview
  assert.equal(second.tiers.medium.source, 'project')
  assert.equal(second.tiers.medium.route?.model, 'gemini-4-neon')
  assert.equal(scans, 1)

  // 拒绝将困难档选在中等档左侧/更低分（gpt-6.1-terra max 低于 gemini-4-neon xhigh）
  await assert.rejects(
    worker.request('route.projectTier', {
      revision: 'proj-rev-2',
      bench: 'code',
      tier: 'hard',
      route: { agent: 'codex', model: 'gpt-6.1-terra', effort: 'max' }
    }),
    /困难档须 ≥ 中等档/
  )
  // 允许困难档与中等档重合在同一点
  await worker.request('route.projectTier', {
    revision: 'proj-rev-2',
    bench: 'code',
    tier: 'hard',
    route: { agent: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' }
  })
  assert.equal(scans, 1)
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('切换周期余量调度开关原地生效，不触发全量重扫', async () => {
  let scans = 0
  let savedPricing: unknown = null
  const activate = makeWorker(
    async () => {
      scans++
      return fixture()
    },
    () => now,
    undefined,
    undefined,
    async (input: unknown) => {
      savedPricing = input
      return { revision: 'rev-2' }
    }
  )
  const worker = await mountWorker({ default: activate }, { host: mockHost() })
  const job = { level: 'medium', bench: 'code', mode: 'auto' }
  const first = (await worker.request('route.preview', { job })) as unknown as Preview
  assert.equal(first.cycleBalance, true)
  await worker.request('route.pricing', { revision: 'test', cycleBalance: false })
  assert.deepEqual(JSON.parse(JSON.stringify(savedPricing)), { revision: 'test', cycleBalance: false })
  const second = (await worker.request('route.preview', { job })) as unknown as Preview
  assert.equal(second.cycleBalance, false)
  assert.equal(scans, 1)

  // 按路径自定义价格同样原地生效，不触发全量重扫，并校验目录存在性
  await worker.request('route.pricing', {
    revision: 'rev-2',
    scope: 'pi/gateway/MiniMax-M4',
    factor: 0.5
  })
  const third = (await worker.request('route.preview', { job: { level: 'easy', bench: 'general', mode: 'auto' } })) as unknown as Preview
  assert.equal(
    (third.policy.pricing as { scopes?: Record<string, { factor: number }> }).scopes?.['pi/gateway/MiniMax-M4']?.factor,
    0.5
  )
  assert.equal(scans, 1)
  await assert.rejects(
    worker.request('route.pricing', { revision: 'rev-2', scope: 'nonexistent/foo', factor: 0.5 }),
    /不在当前目录中/
  )
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})

test('空闲回收重启后通过磁盘 SWR 与两阶段刷新秒响应，并记录脱敏运行日志', async () => {
  const home = await mkdtemp(join(tmpdir(), 'frontier-worker-swr-'))
  try {
    const baseState = fixture({ at: now - 120_000 })
    await writeSnapshot(baseState, { home })

    const sources: string[] = []
    let releasePhase2!: () => void
    const phase2Gate = new Promise<void>((r) => {
      releasePhase2 = r
    })
    const activate = makeWorker(
      async (opts?: { source?: string }) => {
        const src = opts?.source ?? 'both'
        sources.push(src)
        if (src === 'both') await phase2Gate
        return fixture({ at: now + (src === 'both' ? 100 : 0) })
      },
      () => now,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        home,
        persistLogs: true,
        useDiskSnapshot: true,
        twoPhase: true,
        loadProfile: async () => ({ config: {}, revision: 'rev-disk' })
      }
    )
    const worker = await mountWorker({ default: activate }, { host: mockHost() })
    const job = { level: 'medium', bench: 'code', mode: 'auto' }

    // 1. 首次请求直接命中磁盘 SWR，秒返回 stale=true，不阻塞等待慢速 CodexBar 阶段二
    const swr = (await worker.request('route.preview', { job, staleOk: true })) as unknown as Preview
    assert.equal(swr.stale, true)
    assert.equal(swr.result.suite, 'FrontierCode-AA 2.0')

    // 2. 跟随请求仅等待第一阶段快速 Orca 扫描（source='orca'），无需等第二阶段完成
    const fresh = (await worker.request('route.preview', { job, staleOk: false })) as unknown as Preview
    assert.equal(fresh.stale, false)
    assert.equal(sources[0], 'orca')

    // 3. 面板上报慢操作与查询/清空日志均正常工作
    await worker.request('route.log', { level: 'warn', event: 'ui.slowPreview', ms: 480, data: { bench: 'code' } })
    releasePhase2()
    await new Promise((r) => setTimeout(r, 20))
    const logRes = (await worker.request('route.logs', { limit: 50 })) as unknown as {
      file: string
      entries: LogEntry[]
    }
    assert.ok(logRes.entries.some((e) => e.event === 'snapshot.diskHit'))
    assert.ok(logRes.entries.some((e) => e.event === 'refresh.phase1'))
    assert.ok(logRes.entries.some((e) => e.event === 'ui.slowPreview' && e.scope === 'panel'))

    await worker.request('route.clearLogs', {})
    const afterClear = (await worker.request('route.logs', { limit: 50 })) as unknown as {
      entries: LogEntry[]
    }
    assert.equal(afterClear.entries.length, 1)
    assert.equal(afterClear.entries[0].event, 'logs.cleared')
    assert.deepEqual(worker.refusals, [])
    await worker.deactivate()
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
