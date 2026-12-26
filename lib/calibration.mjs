import { mkdir, open, readFile, rename, unlink, lstat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const DAY_MS = 86_400_000
const WEEK_MS = 7 * DAY_MS
const MAX_WINDOWS = 8
const MAX_SAMPLES = 24
const calibrationPath = (home) => join(home, '.config', 'frontier-route', 'calibration.json')
const record = (x) => !!x && typeof x === 'object' && !Array.isArray(x)

/** 从 codexbar cost JSON 仅提取按日期汇总的脱敏 API 等值花费，丢弃项目路径与会话。 */
export function sanitizeCostLog(raw) {
  const row = Array.isArray(raw) ? raw[0] : raw
  if (!record(row) || !Array.isArray(row.daily)) return null
  const daily = []
  for (const d of row.daily) {
    if (!record(d) || typeof d.date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(d.date)) continue
    if (!Number.isFinite(d.totalCost) || d.totalCost < 0) continue
    const models = {}
    for (const m of Array.isArray(d.modelBreakdowns) ? d.modelBreakdowns : []) {
      if (typeof m?.modelName === 'string' && Number.isFinite(m?.cost) && m.cost >= 0) {
        models[m.modelName] = Number(m.cost.toFixed(4))
      }
    }
    daily.push({ date: d.date, cost: Number(d.totalCost.toFixed(4)), models })
  }
  return { daily }
}

const isoDate = (ms) => new Date(ms).toISOString().slice(0, 10)

/** 计算落在当前周窗口内的本地 API 等值花费（UTC 日期粗对齐，用于冷启动及窗口内增量）。 */
export function spendInWeeklyWindow(costLog, resetAt, now) {
  if (!costLog?.daily?.length || !Number.isFinite(resetAt) || resetAt <= now) return null
  const startMs = resetAt - WEEK_MS
  const startDate = isoDate(startMs)
  const endDate = isoDate(now)
  let total = 0
  let matched = 0
  for (const d of costLog.daily) {
    if (d.date < startDate || d.date > endDate) continue
    // 重置当天若早于当天零点，按当天已过比例折算，降低跨窗口重叠误差；跨天增量计算仍为主力。
    let weight = 1
    if (d.date === startDate && d.date !== endDate) {
      const nextMidnight = Date.parse(startDate + 'T00:00:00Z') + DAY_MS
      weight = Math.max(0.1, Math.min(1, (nextMidnight - startMs) / DAY_MS))
    }
    total += d.cost * weight
    matched++
  }
  return matched ? Number(total.toFixed(4)) : 0
}

function weeklyWindowOf(quota) {
  const windows = Array.isArray(quota?.windows) ? quota.windows : []
  const weekly = windows.filter(
    (w) => /weekly/i.test(w?.kind ?? '') && Number.isFinite(w?.remaining) && Number.isFinite(w?.resetAt)
  )
  if (!weekly.length) return null
  // 多源时取最紧的周窗口
  return weekly.sort((a, b) => a.remaining - b.remaining)[0]
}

/**
 * 合并当前观测到历史校准状态（纯函数，无副作用），返回更新后的文档与每池摘要。
 * 优先级：同 resetAt 窗口内两点增量（不受重置日边界污染） > 单次窗口累计观测。
 */
export function mergeObservations(doc, quotas, costLogs, now = Date.now()) {
  const next = {
    version: 1,
    updatedAt: new Date(now).toISOString(),
    pools: structuredClone(record(doc?.pools) ? doc.pools : {})
  }
  const tracked = [
    ['codex', 'codex'],
    ['claude', 'claude'],
    ['antigravity:gemini', 'antigravity']
  ]
  for (const [pool, provider] of tracked) {
    const q = quotas?.[pool]
    const log = costLogs?.[provider]
    if (!q || !['ok', 'empty'].includes(q.status) || !log) continue
    const w = weeklyWindowOf(q)
    if (!w) continue
    const usedPercent = Number(Math.max(0, Math.min(100, 100 - w.remaining)).toFixed(2))
    const spend = spendInWeeklyWindow(log, w.resetAt, now)
    if (spend == null || spend <= 0 || usedPercent <= 0) continue

    const bucketKey = String(Math.round(w.resetAt / 60_000) * 60_000)
    next.pools[pool] ??= { windows: {} }
    next.pools[pool].windows ??= {}
    const entry = (next.pools[pool].windows[bucketKey] ??= {
      resetAt: w.resetAt,
      samples: []
    })
    const last = entry.samples.at(-1)
    const changed =
      !last ||
      Math.abs(usedPercent - last.usedPercent) >= 0.5 ||
      Math.abs(spend - last.spend) >= 1 ||
      now - last.at >= 30 * 60_000
    if (changed) {
      entry.samples.push({ at: now, usedPercent, spend })
      if (entry.samples.length > MAX_SAMPLES) {
        // 保留首条和最近若干条，确保跨度最大
        entry.samples = [entry.samples[0], ...entry.samples.slice(-(MAX_SAMPLES - 1))]
      }
    }
    const keys = Object.keys(next.pools[pool].windows).sort((a, b) => Number(b) - Number(a))
    for (const stale of keys.slice(MAX_WINDOWS)) delete next.pools[pool].windows[stale]
  }
  return { doc: next, summary: summarizeCalibration(next, now) }
}

export function summarizeCalibration(doc, now = Date.now()) {
  const out = {}
  if (!record(doc?.pools)) return out
  for (const [pool, poolData] of Object.entries(doc.pools)) {
    const windows = Object.values(record(poolData?.windows) ? poolData.windows : {}).sort(
      (a, b) => (b?.resetAt ?? 0) - (a?.resetAt ?? 0)
    )
    let weightedSum = 0
    let weightTotal = 0
    let observedPct = 0
    let sampleWindows = 0
    for (let i = 0; i < windows.length; i++) {
      const w = windows[i]
      const samples = Array.isArray(w?.samples) ? w.samples : []
      if (!samples.length) continue
      const first = samples[0]
      const last = samples.at(-1)
      let dPct = 0
      let dSpend = 0
      // 若同窗口有显著增量，用增量避开重置日误差；否则用当前窗口累计值（低置信度）
      if (samples.length >= 2 && last.usedPercent - first.usedPercent >= 2 && last.spend > first.spend) {
        dPct = last.usedPercent - first.usedPercent
        dSpend = last.spend - first.spend
      } else if (last.usedPercent >= 1 && last.spend > 0) {
        dPct = last.usedPercent
        dSpend = last.spend
      } else {
        continue
      }
      const impliedWeekly = dSpend / (dPct / 100)
      if (!Number.isFinite(impliedWeekly) || impliedWeekly <= 0) continue
      // 近期窗口权重更高（指数衰减，半衰期约 3 周）
      const ageWeeks = Math.max(0, (now - (w.resetAt ?? now)) / WEEK_MS)
      const decay = 0.78 ** ageWeeks
      const weight = dPct * decay
      weightedSum += impliedWeekly * weight
      weightTotal += weight
      observedPct += dPct * decay
      sampleWindows++
    }
    if (weightTotal > 0) {
      out[pool] = {
        weeklyApiEquivUSD: Number((weightedSum / weightTotal).toFixed(2)),
        observedPct: Number(observedPct.toFixed(1)),
        windows: sampleWindows,
        updatedAt: doc.updatedAt ?? null
      }
    }
  }
  return out
}

export async function readCalibration(home = homedir()) {
  const file = calibrationPath(home)
  try {
    const stat = await lstat(file)
    if (!stat.isFile() || stat.size > 256 * 1024) return { version: 1, pools: {} }
    const parsed = JSON.parse(await readFile(file, 'utf8'))
    return record(parsed) && parsed.version === 1 ? parsed : { version: 1, pools: {} }
  } catch {
    return { version: 1, pools: {} }
  }
}

export async function writeCalibration(doc, home = homedir()) {
  const file = calibrationPath(home)
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const tmp = file + '.' + randomUUID()
  const payload = JSON.stringify(doc, null, 2) + '\n'
  if (Buffer.byteLength(payload) > 256 * 1024) return
  try {
    const dest = await open(tmp, 'wx', 0o600)
    try {
      await dest.writeFile(payload)
      await dest.sync()
    } finally {
      await dest.close()
    }
    await rename(tmp, file)
  } finally {
    await unlink(tmp).catch(() => {})
  }
}

export async function clearCalibration(pool = null, home = homedir()) {
  const current = await readCalibration(home)
  if (pool) {
    if (current.pools) delete current.pools[pool]
    await writeCalibration(current, home)
  } else {
    await unlink(calibrationPath(home)).catch(() => {})
  }
  return { ok: true }
}
