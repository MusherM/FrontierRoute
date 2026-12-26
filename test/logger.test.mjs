import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { clearLogs, createLogger, formatLogLine, logPath, readRecentLogs } from '../lib/logger.mjs'
import { readSnapshot, snapshotPath, writeSnapshot } from '../lib/snapshot.mjs'
import { fixture, now } from './fixtures.mjs'

test('日志系统脱敏敏感字段、写入 0600 滚动文件并支持读取与清空', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'frontier-log-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const sinkLines = []
  const logger = createLogger({
    scope: 'worker',
    home,
    persist: true,
    now: () => now,
    sink: (line) => sinkLines.push(line)
  })
  logger.info(
    'preview.done',
    {
      bench: 'code',
      token: 'secret-token-should-drop',
      email: 'user@example.com',
      accountId: 'acc-123',
      mode: 'disk-swr'
    },
    12.4
  )
  logger.child('panel').warn('ui.slowPreview', { bench: 'terminal' }, 510)
  await logger.flush()

  assert.equal(sinkLines.length, 2)
  assert.match(sinkLines[0], /INFO worker preview\.done 12ms/)
  assert.doesNotMatch(sinkLines[0], /secret-token|example\.com|acc-123/)
  assert.match(sinkLines[1], /WARN panel ui\.slowPreview 510ms/)

  const file = logPath(home)
  if (process.platform !== 'win32') {
    assert.equal((await stat(file)).mode & 0o077, 0)
  }
  const read = await readRecentLogs({ home, limit: 10 })
  assert.equal(read.entries.length, 2)
  assert.equal(read.entries[0].data.token, undefined)
  assert.equal(read.entries[0].data.email, undefined)
  assert.equal(read.entries[0].data.accountId, undefined)
  assert.equal(read.entries[0].data.bench, 'code')
  assert.match(formatLogLine(read.entries[1]), /WARN panel ui\.slowPreview 510ms bench=terminal/)

  await clearLogs({ home })
  const after = await readRecentLogs({ home, limit: 10 })
  assert.equal(after.entries.length, 0)
})

test('脱敏磁盘快照支持 0600 原子落盘、过期淘汰且不含 config/project', async (t) => {
  const home = await mkdtemp(join(tmpdir(), 'frontier-snap-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const state = fixture({ at: now, config: { bindings: { pi: 'unlimited' } } })
  await writeSnapshot(state, { home })
  const file = snapshotPath(home)
  if (process.platform !== 'win32') {
    assert.equal((await stat(file)).mode & 0o077, 0)
  }
  const hit = await readSnapshot({ home, now: now + 60_000, maxAgeMs: 9 * 60_000 })
  assert.ok(hit)
  assert.equal(hit.at, now)
  assert.equal(hit.agents.length, state.agents.length)
  assert.equal('config' in hit, false)
  assert.equal('project' in hit, false)
  // 超出最大有效期返回 null
  const expired = await readSnapshot({ home, now: now + 10 * 60_000, maxAgeMs: 9 * 60_000 })
  assert.equal(expired, null)
})
