import { appendFile, mkdir, readFile, rename, stat, unlink } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const MAX_LOG_BYTES = 256 * 1024
const RING_SIZE = 200
const SENSITIVE_KEY = /token|secret|password|authorization|cookie|apikey|api_key|email|accountid|account_id|credential/i

export const logPath = (home = homedir()) => join(home, '.config', 'frontier-route', 'frontier-route.log')

function sanitizeValue(value, depth = 0) {
  if (value == null) return value
  if (typeof value === 'boolean' || typeof value === 'number') {
    return Number.isFinite(value) || typeof value === 'boolean' ? value : null
  }
  if (typeof value === 'string') {
    return value.length > 180 ? value.slice(0, 177) + '...' : value
  }
  if (depth >= 2) return '[...]'
  if (Array.isArray(value)) {
    return value.slice(0, 16).map((v) => sanitizeValue(v, depth + 1))
  }
  if (typeof value === 'object') {
    const out = {}
    let count = 0
    for (const [k, v] of Object.entries(value)) {
      if (count >= 16) break
      if (SENSITIVE_KEY.test(k)) continue
      const clean = sanitizeValue(v, depth + 1)
      if (clean !== undefined) {
        out[k] = clean
        count++
      }
    }
    return out
  }
  return undefined
}

export function formatLogLine(entry) {
  const time = typeof entry.ts === 'string' && entry.ts.length >= 23 ? entry.ts.slice(11, 23) : ''
  const lvl = String(entry.level ?? 'info').toUpperCase()
  const ms = entry.ms != null && Number.isFinite(entry.ms) ? ` ${Math.round(entry.ms)}ms` : ''
  const fields = entry.data && typeof entry.data === 'object'
    ? Object.entries(entry.data)
        .filter(([, v]) => v !== undefined && v !== null && v !== '')
        .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
        .join(' ')
    : ''
  return `[${time}] ${lvl} ${entry.scope ?? 'app'} ${entry.event ?? ''}${ms}${fields ? ' ' + fields : ''}`.trim()
}

export function createLogger({
  scope = 'worker',
  sink = null,
  home = homedir(),
  persist = false,
  now = Date.now
} = {}) {
  const ring = []
  let writeChain = Promise.resolve()

  function persistLine(line) {
    if (!persist) return
    const file = logPath(home)
    writeChain = writeChain
      .then(async () => {
        await mkdir(dirname(file), { recursive: true, mode: 0o700 })
        const info = await stat(file).catch(() => null)
        if (info && info.size >= MAX_LOG_BYTES) {
          await rename(file, file + '.1').catch(() => {})
        }
        await appendFile(file, line + '\n', { encoding: 'utf8', mode: 0o600 })
      })
      .catch(() => {})
  }

  function emit(level, event, data = null, ms = null, entryScope = scope) {
    const entry = {
      ts: new Date(now()).toISOString(),
      level,
      scope: entryScope,
      event: String(event).slice(0, 80),
      ...(ms != null && Number.isFinite(ms) ? { ms: Math.round(ms) } : {}),
      ...(data && typeof data === 'object' ? { data: sanitizeValue(data) } : {})
    }
    ring.push(entry)
    if (ring.length > RING_SIZE) ring.splice(0, ring.length - RING_SIZE)
    const formatted = formatLogLine(entry)
    try {
      sink?.(formatted, entry)
    } catch {
      /* 日志下沉失败不阻塞主流程 */
    }
    persistLine(JSON.stringify(entry))
    return entry
  }

  return {
    debug: (event, data, ms) => emit('debug', event, data, ms),
    info: (event, data, ms) => emit('info', event, data, ms),
    warn: (event, data, ms) => emit('warn', event, data, ms),
    error: (event, data, ms) => emit('error', event, data, ms),
    child: (childScope) => ({
      debug: (event, data, ms) => emit('debug', event, data, ms, childScope),
      info: (event, data, ms) => emit('info', event, data, ms, childScope),
      warn: (event, data, ms) => emit('warn', event, data, ms, childScope),
      error: (event, data, ms) => emit('error', event, data, ms, childScope)
    }),
    recent: (limit = 100) => ring.slice(-Math.max(1, Math.min(RING_SIZE, limit))),
    clearRing: () => {
      ring.length = 0
    },
    flush: () => writeChain
  }
}

export async function readRecentLogs({ home = homedir(), limit = 100 } = {}) {
  const cap = Math.max(1, Math.min(500, Number(limit) || 100))
  const file = logPath(home)
  const files = [file + '.1', file]
  const lines = []
  for (const p of files) {
    try {
      const raw = await readFile(p, 'utf8')
      for (const line of raw.split('\n')) {
        if (line.trim()) lines.push(line)
      }
    } catch {
      /* 忽略不存在的日志文件 */
    }
  }
  const entries = []
  for (const line of lines.slice(-cap)) {
    try {
      const parsed = JSON.parse(line)
      if (parsed && typeof parsed === 'object' && typeof parsed.event === 'string') entries.push(parsed)
    } catch {
      /* 忽略损坏单行 */
    }
  }
  return { file, entries }
}

export async function clearLogs({ home = homedir() } = {}) {
  const file = logPath(home)
  await unlink(file).catch(() => {})
  await unlink(file + '.1').catch(() => {})
  return { ok: true, file }
}
