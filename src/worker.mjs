import {
  profile,
  readProjectConfig,
  updateBinding,
  updatePick,
  updatePricing,
  updateProjectTiers
} from '../lib/policy.mjs'
import { clearCalibration } from '../lib/calibration.mjs'
import { bindingKeys } from '../lib/quota.mjs'
import { compare, discover } from '../lib/service.mjs'
import { canAssignTier, normalize, routeId, tierOrderError } from '../lib/router.mjs'
import { connection, setConnection } from '../lib/connection.mjs'
import { clearLogs, createLogger, logPath, readRecentLogs } from '../lib/logger.mjs'
import { readSnapshot, writeSnapshot } from '../lib/snapshot.mjs'
import { bundledPricing } from '../lib/pricing.mjs'

const DISK_SWR_MAX_AGE_MS = 9 * 60_000
const PANEL_LOG_WINDOW_MS = 60_000
const PANEL_LOG_LIMIT = 60

async function resolveLocalWorkspace(orca) {
  try {
    if (!orca?.host?.has?.('workspace.readContext') || !orca?.host?.has?.('workspace.list')) return null
    const ctx = await orca.host.call('workspace.readContext')
    if (!ctx?.workspaceId) return null
    const listed = await orca.host.call('workspace.list')
    const match = Array.isArray(listed?.workspaces)
      ? listed.workspaces.find((w) => w?.id === ctx.workspaceId)
      : null
    if (!match || typeof match.path !== 'string' || !match.path) return null
    if (match.hostId && match.hostId !== 'local') return null
    return {
      dir: match.path,
      name: match.project || match.name || ctx.displayName || null
    }
  } catch {
    return null
  }
}

// 预览采用「磁盘脱敏 SWR (<10ms) + Orca 快速刷新 (~150ms) + CodexBar 后台异步增强」三层架构，
// 避免 Orca 空闲回收 worker 后再次切换基准卡死，并向 orca plugin logs 与本地滚动日志写入脱敏诊断事件。
export function makeWorker(
  collect = discover,
  getConnection = connection,
  change = setConnection,
  now = Date.now,
  save = updateBinding,
  savePick = updatePick,
  savePricing = updatePricing,
  resetCal = clearCalibration,
  saveProject = updateProjectTiers,
  loadProject = readProjectConfig,
  runtimeOpts = null
) {
  return function activate(orca) {
    const isRealRuntime = collect === discover
    const persistLogs = runtimeOpts?.persistLogs ?? isRealRuntime
    const useDiskSnapshot = runtimeOpts?.useDiskSnapshot ?? isRealRuntime
    const twoPhase = runtimeOpts?.twoPhase ?? isRealRuntime
    const logHome = runtimeOpts?.home
    const loadProfile = runtimeOpts?.loadProfile ?? profile

    const logger = createLogger({
      scope: 'worker',
      sink: (line) => orca?.log?.(line),
      home: logHome,
      persist: persistLogs,
      now
    })
    const scanLog = logger.child('scan')
    const panelLog = logger.child('panel')

    let cached,
      inflight = null,
      enrichInflight = null,
      version = 0,
      lastWorkspaceDir = null,
      panelLogWindowStart = 0,
      panelLogCount = 0

    logger.info('worker.start', { twoPhase, useDiskSnapshot, persistLogs })

    async function loadWorkspaceProject() {
      const ws = await resolveLocalWorkspace(orca)
      if (!ws?.dir) return null
      try {
        const proj = await loadProject(ws.dir)
        return { ...proj, name: ws.name }
      } catch {
        return {
          dir: ws.dir,
          name: ws.name,
          file: ws.dir + '/.frontier-route.json',
          config: { version: 1, tiers: {} },
          revision: '',
          error: '项目 .frontier-route.json 格式无效，已暂用自动前沿'
        }
      }
    }

    async function syncCachedProject() {
      const proj = await loadWorkspaceProject()
      lastWorkspaceDir = proj?.dir ?? null
      if (cached) {
        cached = { ...cached, project: proj }
      }
      return proj
    }

    async function hydrateFromDisk() {
      if (cached || !useDiskSnapshot) return false
      const t0 = now()
      const disk = await readSnapshot({ home: logHome, now: now(), maxAgeMs: DISK_SWR_MAX_AGE_MS })
      if (!disk) return false
      try {
        const [prof, proj] = await Promise.all([
          loadProfile({ home: logHome }),
          loadWorkspaceProject()
        ])
        lastWorkspaceDir = proj?.dir ?? null
        cached = {
          ...disk,
          config: prof.config,
          revision: prof.revision,
          pricingCatalog: prof.pricingCatalog ?? bundledPricing,
          project: proj
        }
        logger.info('snapshot.diskHit', { ageMs: Math.max(0, now() - disk.at) }, Math.max(0, now() - t0))
        return true
      } catch (err) {
        logger.warn('snapshot.diskErr', { reason: err?.message || 'load_failed' }, Math.max(0, now() - t0))
        return false
      }
    }

    function attachWorkspace(next, ws) {
      if (!ws?.dir) return next
      if (!next.project) return next
      if (ws.name && !next.project.name) {
        next.project = { ...next.project, name: ws.name }
      }
      return next
    }

    function backgroundEnrich() {
      if (!twoPhase || enrichInflight) return enrichInflight
      const prior = version
      const t0 = now()
      const task = Promise.resolve()
        .then(async () => {
          const ws = await resolveLocalWorkspace(orca)
          const next = await collect({
            projectDir: ws?.dir ?? undefined,
            source: 'both',
            logger: scanLog
          })
          if (ws?.dir && !next.project) {
            const proj = await loadProject(ws.dir).catch(() => null)
            if (proj) next.project = { ...proj, name: ws.name }
          } else {
            attachWorkspace(next, ws)
          }
          return next
        })
        .then((next) => {
          if (prior !== version) return null
          // 保留用户可能在后台扫描期间写入的最新项目配置
          if (cached?.project && next.project?.dir === cached.project.dir) {
            next.project = cached.project
          }
          if (!cached || next.at >= cached.at) cached = next
          if (useDiskSnapshot) writeSnapshot(cached, { home: logHome }).catch(() => {})
          logger.info(
            'refresh.phase2',
            { cal: cached.calibrationStatus ?? 'prior', issues: cached.issues?.length ?? 0 },
            Math.max(0, now() - t0)
          )
          try {
            orca.panels?.post?.('route.snapshotUpdated', {
              at: cached.at,
              calibrationStatus: cached.calibrationStatus ?? 'prior'
            })
          } catch {
            /* 面板关闭时忽略推送失败 */
          }
          return cached
        })
        .catch((err) => {
          logger.warn('refresh.phase2Err', { reason: err?.message || 'enrich_failed' }, Math.max(0, now() - t0))
          return null
        })
        .finally(() => {
          if (enrichInflight === task) enrichInflight = null
        })
      enrichInflight = task
      return task
    }

    function refreshSnapshot(signal) {
      if (inflight) return inflight
      const prior = version
      const t0 = now()
      const task = Promise.resolve()
        .then(async () => {
          const ws = await resolveLocalWorkspace(orca)
          lastWorkspaceDir = ws?.dir ?? null
          const opts = {
            signal,
            projectDir: ws?.dir ?? undefined,
            ...(twoPhase ? { source: 'orca' } : {}),
            ...(isRealRuntime || runtimeOpts?.passLogger ? { logger: scanLog } : {})
          }
          const next = await collect(opts)
          if (ws?.dir && !next.project) {
            const proj = await loadProject(ws.dir).catch(() => null)
            if (proj) next.project = { ...proj, name: ws.name }
          } else {
            attachWorkspace(next, ws)
          }
          return next
        })
        .then((next) => {
          if (prior !== version) throw new Error('策略已更新')
          if (twoPhase && next.calibrationStatus === 'cached') next.calibrationHint = null
          if (!cached || next.at >= cached.at) cached = next
          if (useDiskSnapshot) writeSnapshot(cached, { home: logHome }).catch(() => {})
          logger.info(
            twoPhase ? 'refresh.phase1' : 'refresh.done',
            {
              source: twoPhase ? 'orca' : 'default',
              agents: cached.agents?.length ?? 0,
              cal: cached.calibrationStatus ?? 'prior'
            },
            Math.max(0, now() - t0)
          )
          if (twoPhase) backgroundEnrich()
          return cached
        })
        .catch((err) => {
          logger.error('refresh.err', { reason: err?.message || 'refresh_failed' }, Math.max(0, now() - t0))
          throw err
        })
        .finally(() => {
          if (inflight === task) inflight = null
        })
      inflight = task
      return task
    }

    try {
      orca.events?.on?.('workspace.changed', async () => {
        const prev = lastWorkspaceDir
        const proj = await syncCachedProject()
        if ((proj?.dir ?? null) !== prev) {
          logger.info('workspace.changed', { hasProject: !!proj?.dir })
          orca.panels?.post?.('route.workspaceChanged', {
            dir: proj?.dir ?? null,
            name: proj?.name ?? null
          })
        }
      })
    } catch {
      /* 宿主未订阅事件时仍会在每次预览校验当前工作区 */
    }

    orca.panels.handle('route.preview', async (input, { signal }) => {
      const t0 = now()
      const req = normalize(input?.job)
      let mode = 'mem-hit'
      try {
        if (!cached && input?.staleOk && !input?.refresh) {
          const hit = await hydrateFromDisk()
          if (hit) {
            refreshSnapshot().catch(() => {})
            const out = { ...compare(cached, req, now()), stale: true }
            logger.info(
              'preview.done',
              { bench: req.bench, view: out.result.costView, stale: true, mode: 'disk-swr' },
              Math.max(0, now() - t0)
            )
            return out
          }
        }
        if (!cached || input?.refresh) {
          mode = input?.refresh ? 'manual-refresh' : twoPhase ? 'cold-fast' : 'cold'
          await refreshSnapshot(signal)
          const out = { ...compare(cached, req, now()), stale: false }
          logger.info(
            'preview.done',
            { bench: req.bench, view: out.result.costView, stale: false, mode },
            Math.max(0, now() - t0)
          )
          return out
        }
        // 同步项目目录切换或外部手动编辑的 .frontier-route.json（极快，不触发外部 CLI 重扫）
        await syncCachedProject()
        const expired = !cached || Math.abs(now() - cached.at) > 60_000
        if (expired) {
          if (input?.staleOk) {
            mode = 'mem-swr'
            refreshSnapshot().catch(() => {})
            const out = { ...compare(cached, req, now()), stale: true }
            logger.info(
              'preview.done',
              { bench: req.bench, view: out.result.costView, stale: true, mode },
              Math.max(0, now() - t0)
            )
            return out
          }
          mode = 'expired-refresh'
          await refreshSnapshot(signal)
        } else if (inflight && !input?.staleOk) {
          mode = 'await-inflight'
          await inflight
        }
        const out = { ...compare(cached, req, now()), stale: false }
        logger.debug(
          'preview.done',
          { bench: req.bench, view: out.result.costView, stale: false, mode },
          Math.max(0, now() - t0)
        )
        return out
      } catch (err) {
        logger.error(
          'preview.err',
          { bench: req.bench, mode, reason: err?.message || 'error' },
          Math.max(0, now() - t0)
        )
        throw err
      }
    })

    orca.panels.handle('route.projectTier', async (input) => {
      const t0 = now()
      if (!cached) throw new Error('请先加载本机模型目录')
      const ws = await resolveLocalWorkspace(orca)
      const targetDir = ws?.dir ?? cached.project?.dir
      if (!targetDir) throw new Error('当前未聚焦本地项目目录，无法落盘到项目')
      if (input?.route) {
        const valid = cached.agents.some(
          (a) =>
            a.id === input.route.agent &&
            a.models.some(
              (m) =>
                m.id === input.route.model &&
                (input.route.effort == null || m.efforts.includes(input.route.effort))
            )
        )
        if (!valid) throw new Error('所选模型组合不在当前目录中')
        const benchKey = input.bench ?? 'general'
        const tierKey = input.tier ?? 'medium'
        const costView = input.costView === 'api' ? 'api' : 'effective'
        const current = compare(cached, { bench: benchKey, level: tierKey, mode: 'auto', costView }, now())
        const targetPoint = current.plot.find((p) => routeId(p) === routeId(input.route))
        if (!targetPoint || !targetPoint.eligible) {
          logger.warn('projectTier.reject', { bench: benchKey, tier: tierKey, reason: 'ineligible' })
          throw new Error('所选模型组合低于质量门槛或当前额度不可用')
        }
        if (!canAssignTier(targetPoint, tierKey, current.tiers)) {
          logger.warn('projectTier.reject', { bench: benchKey, tier: tierKey, reason: 'order' })
          throw new Error(tierOrderError(tierKey))
        }
      }
      const res = await saveProject(input, targetDir)
      const proj = await loadProject(targetDir)
      cached = { ...cached, project: { ...proj, name: ws?.name ?? cached.project?.name ?? null } }
      logger.info(
        'projectTier.save',
        { bench: input?.bench ?? 'all', tier: input?.tier ?? 'all', reset: !input?.route },
        Math.max(0, now() - t0)
      )
      return res
    })

    orca.panels.handle('route.bind', async (input) => {
      const t0 = now()
      const active = cached?.agents.some((a) =>
        a.models.some((m) => bindingKeys(a.id, m.id).includes(input?.scope))
      )
      if (!active || !cached.revision || input.revision !== cached.revision)
        throw new Error('目录或策略已变更，请刷新')
      const result = await save(input)
      version++
      cached = null
      inflight = null
      enrichInflight = null
      logger.info('bind.save', { scope: input.scope, pool: input.pool }, Math.max(0, now() - t0))
      return result
    })

    orca.panels.handle('route.pricing', async (input) => {
      const t0 = now()
      if (!cached?.revision || input?.revision !== cached.revision)
        throw new Error('目录或策略已变更，请刷新')
      if (input.scope !== undefined) {
        const knownScope =
          cached.agents.some((a) =>
            a.models.some((m) => bindingKeys(a.id, m.id).includes(input.scope))
          ) || Object.hasOwn(cached.config?.pricing?.scopes ?? {}, input.scope)
        if (!knownScope) throw new Error('所选路径不在当前目录中')
      }
      const result = await savePricing(input)
      const inPlace =
        input.pool === undefined &&
        input.defaultView === undefined &&
        (input.cycleBalance !== undefined || input.scope !== undefined)
      if (inPlace) {
        const nextPricing = { ...(cached.config?.pricing ?? {}) }
        if (input.cycleBalance !== undefined) {
          if (input.cycleBalance === null) delete nextPricing.cycleBalance
          else nextPricing.cycleBalance = Boolean(input.cycleBalance)
        }
        if (input.scope !== undefined) {
          const nextScopes = { ...(nextPricing.scopes ?? {}) }
          if (input.factor == null) delete nextScopes[input.scope]
          else nextScopes[input.scope] = { factor: input.factor }
          if (Object.keys(nextScopes).length) nextPricing.scopes = nextScopes
          else delete nextPricing.scopes
        }
        cached = {
          ...cached,
          revision: result.revision,
          config: { ...(cached.config ?? {}), pricing: nextPricing }
        }
        logger.info(
          'pricing.save',
          { inPlace: true, cycleBalance: input.cycleBalance, scope: input.scope },
          Math.max(0, now() - t0)
        )
        return result
      }
      version++
      cached = null
      inflight = null
      enrichInflight = null
      logger.info('pricing.save', { inPlace: false, pool: input.pool }, Math.max(0, now() - t0))
      return result
    })

    orca.panels.handle('route.clearCalibration', async (input) => {
      const pool = typeof input?.pool === 'string' && input.pool ? input.pool : null
      const result = await resetCal(pool)
      version++
      cached = null
      inflight = null
      enrichInflight = null
      logger.info('calibration.clear', { pool: pool ?? 'all' })
      return result
    })

    orca.panels.handle('route.pick', async (input) => {
      const req = normalize(input?.job)
      const allowedKeys = Object.keys(req).every((k) => ['level', 'bench', 'mode', 'costView'].includes(k))
      if (
        !cached?.revision ||
        input?.revision !== cached.revision ||
        req.mode !== 'auto' ||
        req.level === 'direct' ||
        !allowedKeys
      )
        throw new Error('需要刷新当前试排')
      const current = compare(cached, req, now())
      const selected = current.options.find(
        (r) =>
          r.agent === input.pick?.agent && r.model === input.pick?.model && r.effort === input.pick?.effort
      )
      if (input.pick !== null && !selected) throw new Error('请在当前候选中选择')
      const pick = selected
        ? { agent: selected.agent, model: selected.model, effort: selected.effort }
        : null
      const result = await savePick({ revision: cached.revision, key: req.bench + '/' + req.level, pick })
      version++
      cached = null
      inflight = null
      enrichInflight = null
      logger.info('pick.save', { key: req.bench + '/' + req.level })
      return result
    })

    orca.panels.handle('route.log', async (input) => {
      const ts = now()
      if (ts - panelLogWindowStart > PANEL_LOG_WINDOW_MS) {
        panelLogWindowStart = ts
        panelLogCount = 0
      }
      if (panelLogCount >= PANEL_LOG_LIMIT) return { ok: false }
      panelLogCount++
      const level = ['debug', 'info', 'warn', 'error'].includes(input?.level) ? input.level : 'info'
      const event = typeof input?.event === 'string' && input.event.trim() ? input.event.trim() : 'ui.event'
      const ms = Number.isFinite(input?.ms) ? input.ms : null
      panelLog[level](event, input?.data && typeof input.data === 'object' ? input.data : null, ms)
      return { ok: true }
    })

    orca.panels.handle('route.logs', async (input) => {
      const limit = Math.max(1, Math.min(200, Number(input?.limit) || 80))
      if (persistLogs) {
        await logger.flush()
        const disk = await readRecentLogs({ home: logHome, limit })
        if (disk.entries.length) return disk
      }
      return { file: logPath(logHome), entries: logger.recent(limit) }
    })

    orca.panels.handle('route.clearLogs', async () => {
      logger.clearRing()
      if (persistLogs) await clearLogs({ home: logHome })
      logger.info('logs.cleared')
      return { ok: true }
    })

    orca.panels.handle('route.connection', async () => ({ status: await getConnection() }))
    orca.panels.handle('route.connect', async (input) => {
      if (typeof input?.enable !== 'boolean') throw new Error('请选择连接或断开')
      logger.info('mcp.connect', { enable: input.enable })
      return change(input.enable)
    })
  }
}
export default makeWorker()
