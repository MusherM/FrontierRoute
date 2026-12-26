import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const SNAPSHOT_VERSION = 1
const MAX_SNAPSHOT_AGE_MS = 30 * 60_000

export const snapshotPath = (home = homedir()) =>
  join(home, '.config', 'frontier-route', 'snapshot.json')

/**
 * 持久化脱敏快照（不含 config / project / 账号敏感字段），
 * 用于 Orca 空闲回收 worker 进程后再次点击基准页时实现 <10ms SWR 秒开。
 */
export async function readSnapshot({ home = homedir(), now = Date.now(), maxAgeMs = MAX_SNAPSHOT_AGE_MS } = {}) {
  try {
    const raw = JSON.parse(await readFile(snapshotPath(home), 'utf8'))
    if (
      !raw ||
      raw.version !== SNAPSHOT_VERSION ||
      !Number.isFinite(raw.at) ||
      Math.abs(now - raw.at) > maxAgeMs ||
      !Array.isArray(raw.agents) ||
      !raw.agents.length ||
      !raw.quotas ||
      typeof raw.quotas !== 'object'
    )
      return null
    return {
      at: raw.at,
      agents: raw.agents,
      counts: raw.counts ?? { agents: raw.agents.length, models: 0, efforts: 0, matched: 0 },
      quotas: raw.quotas,
      detectedPlans: raw.detectedPlans ?? {},
      calibration: raw.calibration ?? {},
      calibrationStatus: raw.calibrationStatus ?? 'prior',
      calibrationHint: raw.calibrationHint ?? null,
      issues: Array.isArray(raw.issues) ? raw.issues : []
    }
  } catch {
    return null
  }
}

export async function writeSnapshot(state, { home = homedir() } = {}) {
  if (!state || !Array.isArray(state.agents) || !state.agents.length) return
  const file = snapshotPath(home)
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const payload = {
    version: SNAPSHOT_VERSION,
    at: state.at,
    agents: state.agents,
    counts: state.counts,
    quotas: state.quotas,
    detectedPlans: state.detectedPlans ?? {},
    calibration: state.calibration ?? {},
    calibrationStatus: state.calibrationStatus ?? 'prior',
    calibrationHint: state.calibrationHint ?? null,
    issues: Array.isArray(state.issues) ? state.issues : []
  }
  const data = JSON.stringify(payload)
  if (Buffer.byteLength(data) > 512 * 1024) return
  const tmp = file + '.' + randomUUID()
  try {
    const dest = await open(tmp, 'wx', 0o600)
    try {
      await dest.writeFile(data)
    } finally {
      await dest.close()
    }
    await rename(tmp, file)
  } catch {
    await unlink(tmp).catch(() => {})
  }
}
