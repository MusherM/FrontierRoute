import {
  $,
  html,
  ask,
  cost,
  levels,
  tierShort,
  tierOrder,
  suites,
  viewNames,
  pricingSourceLabel,
  label,
  billing,
  agentName,
  summary,
  notice,
  canAssignTier,
  tierOrderError
} from './common.mjs'
import { chartSVG } from './chart.mjs'
import { setupBindings } from './quota.mjs'

let job = { level: 'medium', bench: 'general', mode: 'auto', costView: 'effective' }
let activeTier = 'medium'
let tab = 'plan',
  data = null,
  zoom = true,
  turn = 0,
  busy = false,
  initializedView = false,
  snapshotKey = '',
  renderedQuotaKey = '',
  renderedInventoryKey = ''

// 同快照与同项目修订号内缓存结果，切换 综合/代码/终端/推理 实现 0ms 零闪烁响应。
const viewCache = new Map()
let cacheEpoch = ''

const unit = () => (job.bench === 'general' ? '题' : '套')
const setText = (id, value) => {
  $(id).textContent = value
}
const jobKey = (j) => [j.bench, j.mode, j.costView].join('|')
const bindView = setupBindings((full = true) => load(full, !full))
const bridge = window.orca?.plugin

function reportLog(level, event, data = null, ms = null) {
  if (!bridge) return
  ask('log', {
    level,
    event,
    ...(ms != null && Number.isFinite(ms) ? { ms: Math.round(ms) } : {}),
    ...(data && typeof data === 'object' ? { data } : {})
  }).catch(() => {})
}

function formatLogEntry(e) {
  const t = typeof e.ts === 'string' && e.ts.length >= 23 ? e.ts.slice(11, 23) : ''
  const lvl = String(e.level ?? 'info').toUpperCase()
  const ms = e.ms != null ? ` ${e.ms}ms` : ''
  const extra =
    e.data && typeof e.data === 'object'
      ? Object.entries(e.data)
          .filter(([, v]) => v !== undefined && v !== null && v !== '')
          .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
          .join(' ')
      : ''
  return `[${t}] ${lvl} ${e.scope ?? ''} ${e.event ?? ''}${ms}${extra ? ' ' + extra : ''}`.trim()
}

const viewMeta = [
  { id: 'effective', short: '套餐折算', badge: '默认', desc: '固定用户前沿：无限=$0，订阅按套餐与校准折算' },
  { id: 'api', short: 'API 原价', badge: '', desc: '官方评测任务总成本，便于原图对照' }
]
const checkSvg =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 8.5 3 3 6-6.5"/></svg>'
const shiftSvg =
  '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.5 4.5 14 7l-2.5 2.5M2 7h12M4.5 11.5 2 9l2.5-2.5"/></svg>'

function closeViewMenu() {
  $('viewMenu').hidden = true
  $('viewMenuBtn').setAttribute('aria-expanded', 'false')
  $('pricingHelpBtn')?.parentElement?.classList.remove('open')
}

function renderViewMenu() {
  const current = (data?.result?.costView ?? job.costView) === 'api' ? 'api' : 'effective'
  const meta = viewMeta.find((v) => v.id === current) ?? viewMeta[0]
  setText('viewMenuLabel', meta.short)
  $('viewOptions').innerHTML = viewMeta
    .map(
      (v) => `<button class="menu-item" type="button" role="menuitemradio" data-view-opt="${v.id}" aria-checked="${v.id === current}">
      <span class="menu-check">${v.id === current ? checkSvg : ''}</span>
      <span class="menu-copy"><strong>${html(v.short)}${v.badge ? '<span class="pill-mini">' + html(v.badge) + '</span>' : ''}</strong><small>${html(v.desc)}</small></span>
    </button>`
    )
    .join('')
  const pools = Object.values(data?.pricing?.pools ?? {})
  const poolHtml = pools.length
    ? '<div class="tip-pools">' +
      pools
        .map(
          (p) =>
            `<p><strong>${html(label(p.pool))}</strong>：${(p.factor * 100).toFixed(2)}%${p.weeklyApiEquivUSD ? '（周等效 $' + Math.round(p.weeklyApiEquivUSD) + '）' : ''} · ${html(pricingSourceLabel(p.source, p.observedPct))}</p>`
        )
        .join('') +
      '</div>'
    : ''
  $('pricingTooltip').innerHTML =
    `<p><strong>套餐折算（默认）</strong>：无限额度计 <strong>$0</strong>；订阅 = 任务 API 成本 × (套餐周费 ÷ 周等效 API 容量) × 模型倍率（有 CodexBar 时按本机实测自动校准，否则回退 pricing.json）；按量 API 计 100% 标价。点位坐标稳定不变。</p>` +
    `<p><strong>API 原价</strong>：官方评测单任务/整套任务总成本（含思考 token 与多轮调用），便于对照官方图。</p>` +
    `<p><strong>周期余量调度</strong>：独立于图坐标在派发层生效，仅对自动档按周限额余量与重置周期借调（5h 限额仅 &lt;5% 时触发），不改动前沿图。</p>` +
    poolHtml
}

function costNote(p) {
  if (!p) return ''
  const v = data?.result?.costView ?? job.costView
  const active = p.cost === 0 ? '$0 无限' : cost(p.cost) + '/' + unit()
  if (v === 'api' || p.apiCost == null) return active
  const src = pricingSourceLabel(p.pricing?.source, p.pricing?.observedPct)
  const scarcity =
    v === 'scarcity' && p.pricing?.scarcityMultiplier != null && p.cost > 0
      ? ' · 稀缺×' + p.pricing.scarcityMultiplier
      : ''
  return `${active}（原API ${cost(p.apiCost)}${src ? ' · ' + src : ''}${scarcity}）`
}

function renderChart() {
  if (!data || tab !== 'plan' || $('ready').hidden) return
  const ref = data.result.reference
  const costView = (data.result.costView ?? job.costView) === 'api' ? 'api' : 'effective'
  const width = $('chart').clientWidth
  if (!width) return
  const annotatedPlot = data.plot.map((p) => ({
    ...p,
    assignable: canAssignTier(p, activeTier, data.tiers)
  }))
  $('chart').innerHTML = chartSVG(annotatedPlot, ref, width, zoom, activeTier, {
    floor: data.result.floor,
    costView
  })
  $('zoom').setAttribute('aria-pressed', String(zoom))
  setText('zoom', zoom ? '显示全图' : '聚焦达标')
  const axisSuffix = data.plot.some((p) => p.cost === 0) && costView !== 'api' ? '$0+对数轴' : '对数轴'
  setText('label', data.result.suite + ' · 美元/' + unit() + ' · ' + axisSuffix)
  hideTip()
}

function hideTip() {
  const tip = $('chartTip')
  if (tip) tip.hidden = true
}

function showTip(point, eventOrEl) {
  if (!data) return
  const tip = $('chartTip')
  const wrap = $('chartWrap')
  const ref = data.result.reference
  const p = point === -1 ? ref : data.plot[point]
  if (!p || !tip || !wrap) return hideTip()
  tip.textContent = `${p.name} · ${p.effort ?? '默认'}`
  tip.hidden = false
  const box = wrap.getBoundingClientRect()
  let x, y
  if (eventOrEl && Number.isFinite(eventOrEl.clientX)) {
    x = eventOrEl.clientX - box.left
    y = eventOrEl.clientY - box.top
  } else if (eventOrEl?.getBoundingClientRect) {
    const r = eventOrEl.getBoundingClientRect()
    x = r.left + r.width / 2 - box.left
    y = r.top - box.top
  } else {
    return hideTip()
  }
  const tw = tip.offsetWidth
  const th = tip.offsetHeight
  const left = Math.max(4, Math.min(box.width - tw - 4, x - tw / 2))
  const top = y - th - 12 >= 2 ? y - th - 12 : Math.min(box.height - th - 2, y + 14)
  tip.style.left = Math.round(left) + 'px'
  tip.style.top = Math.round(top) + 'px'
}

async function assignTierPoint(point) {
  if (busy || !data || !point) return
  if (!point.eligible) {
    notice('该点低于质量门槛或额度不可用，无法分配给路由档位。', 'warn')
    return
  }
  if (!canAssignTier(point, activeTier, data.tiers)) {
    notice(tierOrderError(activeTier), 'warn')
    return
  }
  if (!data.project?.dir) {
    notice('当前未聚焦本地项目目录，无法写入 .frontier-route.json。', 'warn')
    return
  }
  const tier = activeTier
  const benchKey = job.bench
  const costView = (data.result.costView ?? job.costView) === 'api' ? 'api' : 'effective'
  busy = true
  try {
    await ask('projectTier', {
      revision: data.project.revision,
      bench: benchKey,
      tier,
      costView,
      route: { agent: point.agent, model: point.model, effort: point.effort }
    })
    viewCache.clear()
    await load(false, true)
    notice(`已将「${levels[tier]}${suites[benchKey]}」设为 ${point.name} ${point.effort ?? '默认'}，并写入项目 .frontier-route.json。`, 'ok')
  } catch (err) {
    notice(err?.message || '保存项目路由失败，请刷新后重试。', 'warn')
  } finally {
    busy = false
  }
}

async function resetTierOverride(tier = null) {
  if (busy || !data?.project?.dir) return
  busy = true
  try {
    await ask(
      'projectTier',
      tier
        ? { revision: data.project.revision, bench: job.bench, tier, route: null }
        : { revision: data.project.revision, bench: job.bench, resetAll: true }
    )
    viewCache.clear()
    await load(false, true)
    notice(
      tier ? `已将「${levels[tier]}${suites[job.bench]}」恢复为自动前沿。` : `已将${suites[job.bench]}全部三档恢复为自动前沿。`,
      'ok'
    )
  } catch {
    notice('恢复自动前沿失败，请刷新后重试。', 'warn')
  } finally {
    busy = false
  }
}

function pointInfo(e) {
  const a = e.target.closest('[data-point]')
  if (a && data) showTip(Number(a.dataset.point), e.type === 'focusin' ? a : e)
  else hideTip()
}

function pointSelect(e) {
  const mark = e.target.closest('[data-point]')
  if (!mark || !data) return
  if (e.type === 'keydown' && !['Enter', ' '].includes(e.key)) return
  e.preventDefault()
  const index = Number(mark.dataset.point)
  if (index < 0) return showTip(-1, mark)
  const p = data.plot[index]
  if (!p) return
  // 如果点的是档位徽章（如点「难」徽章），先切到对应档位；如果点的是图上普通圆点，则将其分配给当前激活档位！
  const badgeTiers = mark.dataset.markTiers ? mark.dataset.markTiers.split(',').filter(Boolean) : []
  if (badgeTiers.length && !badgeTiers.includes(activeTier)) {
    activeTier = badgeTiers[0]
    renderChart()
    renderChoices()
    return
  }
  if (p.tiers?.includes(activeTier)) {
    showTip(index, mark)
    return
  }
  if (p.eligible) {
    if (!canAssignTier(p, activeTier, data.tiers)) {
      notice(tierOrderError(activeTier), 'warn')
      return
    }
    void assignTierPoint(p)
  } else showTip(index, mark)
}

$('chart').addEventListener('pointerover', pointInfo)
$('chart').addEventListener('pointermove', pointInfo)
$('chart').addEventListener('focusin', pointInfo)
$('chart').addEventListener('pointerleave', hideTip)
$('chart').addEventListener('focusout', hideTip)
$('chart').addEventListener('click', pointSelect)
$('chart').addEventListener('keydown', pointSelect)
$('zoom').onclick = () => {
  zoom = !zoom
  renderChart()
}

function renderCalHint() {
  const hints = []
  if (data?.project?.error) hints.push(data.project.error)
  if (data?.calibrationHint && (data?.result?.costView ?? job.costView) !== 'api')
    hints.push(data.calibrationHint)
  $('calHint').hidden = !hints.length
  if (!hints.length) return
  $('calHint').innerHTML =
    `${html(hints.join(' '))} <button type="button" class="link-btn" id="jumpPricing">调整套餐/折算</button>`
  $('jumpPricing').onclick = () => {
    tab = 'quota'
    paintTab()
  }
}

function renderChoices() {
  const { tiers, result, pricing, project } = data
  const hasProject = !!project?.dir
  const badge = $('projectBadge')
  if (hasProject) {
    badge.textContent = (project.name || project.dir.split('/').at(-1)) + '/.frontier-route.json'
    badge.title = project.file || project.dir
  } else {
    badge.textContent = '未聚焦本地项目'
    badge.title = '打开本地 Orca 项目后可将点选结果落盘到 .frontier-route.json'
  }

  const hasCustom = tierOrder.some((t) => !!tiers[t]?.override)
  $('resetSuite').hidden = !hasCustom || !hasProject
  setText('bounds', '门槛 ' + result.floor + ' 分')
  const rangeTip = {
    easy: '点选「中等」档及左侧（费用与得分均 ≤ 中等）的可用点',
    medium: '点选「简单」与「困难」档之间的可用点',
    hard: '点选「中等」档及右侧（费用与得分均 ≥ 中等）的可用点'
  }[activeTier]
  setText(
    'pickGuide',
    hasProject
      ? `当前编辑「${levels[activeTier]}」档：${rangeTip}，自动落盘到 .frontier-route.json。`
      : '简单 ≤ 中等 ≤ 困难严格有序映射固定前沿；打开本地项目后可在图上点选并落盘。'
  )

  $('choices').innerHTML = tierOrder
    .map((t) => {
      const entry = tiers[t]
      const r = entry?.route
      const shift = entry?.cycleShift
      const isActive = t === activeTier
      const sourceBadge =
        entry.source === 'project'
          ? '<span class="pill-mini">项目指定</span>'
          : entry.source === 'auto-fallback'
            ? '<span class="pill-mini muted">自动回退</span>'
            : '<span class="pill-mini muted">自动前沿</span>'
      let shiftLine = ''
      if (shift?.to) {
        const tp = shift.toPool
        const winText = [
          tp?.windowKind ? `${tp.windowKind}剩 ${tp.spotlightRemaining ?? tp.remaining}%` : `剩 ${tp?.remaining}%`,
          tp?.countdown ? `${tp.countdown}后重置` : ''
        ]
          .filter(Boolean)
          .join('，')
        shiftLine = `<span class="cycle-shift">${shiftSvg}<span>周期借调 → <strong>${html(shift.to.name)} ${html(shift.to.effort ?? '默认')}</strong>（${html(label(shift.to.pool))} ${html(winText)}）</span></span>`
      }
      const body = r
        ? `<span class="info"><span class="name">${html(r.name)}<span class="tag">${html(r.effort ?? '默认')}</span>${sourceBadge}</span>
           <span class="stats">${html(agentName(r.agent))} · ${r.cost === 0 ? '$0 无限' : cost(r.cost) + '/' + unit() + (result.costView !== 'api' && r.apiCost != null && Math.abs(r.cost - r.apiCost) > 1e-5 ? ' · 原' + cost(r.apiCost) : '')} · ${r.time.toFixed(1)} 分钟/题</span>${shiftLine}</span>
           <span class="score"><b>${r.score.toFixed(1)}</b><small class="${isActive ? 'accent' : ''}">${levels[t]}</small></span>`
        : `<span class="info"><span class="name">暂缓 · 无可用组合</span><span class="stats">${html(entry.reason)}</span></span>
           <span class="score"><b>--</b><small>${levels[t]}</small></span>`
      const resetBtn =
        entry.override && hasProject
          ? `<button class="reset-tier" type="button" data-reset-tier="${t}" title="恢复${levels[t]}档为自动前沿">重置</button>`
          : ''
      return `<div class="tier-row">
        <button class="candidate" type="button" data-tier="${t}" aria-pressed="${isActive}">
          <span class="ordinal">${tierShort[t]}</span>
          ${body}
        </button>
        ${resetBtn}
      </div>`
    })
    .join('')

  const cycleOn = data.cycleBalance !== false
  $('cycleToggle').setAttribute('aria-checked', String(cycleOn))
  const poolStates = Object.values(data.cyclePools ?? {})
  const surplus = poolStates.filter((p) => p.status === 'surplus')
  const tight = poolStates.filter((p) => p.status === 'tight')
  const cycleDescText = !cycleOn
    ? '已关闭：派发严格按上方固定三档基准执行。'
    : surplus.length
      ? `仅自动档参与，项目指定严格锁定 · 检测到 ${surplus.map((p) => label(p.pool) + ' ' + (p.windowKind ? p.windowKind + '剩 ' : '剩 ') + (p.spotlightRemaining ?? p.remaining) + '%' + (p.countdown ? '（' + p.countdown + '重置）' : '')).join('、')} 富余。`
      : tight.length
        ? `仅自动档参与，项目指定严格锁定 · ${tight.map((p) => label(p.pool) + ' 剩 ' + p.remaining + '%').join('、')} 偏紧。`
        : '仅自动档参与，项目指定严格锁定；各订阅池周期均衡，不改动前沿图。'
  setText('cycleDesc', cycleDescText)

  const argsBlocks = tierOrder
    .map((t) => {
      const e = tiers[t]
      const cmd = e?.args?.length ? e.args.join(' ') : '(暂缓: ' + (e?.reason ?? '无可用路线') + ')'
      return `${levels[t]} (${t})${e?.cycleShift ? ' [周期借调]' : ''}: ${cmd}`
    })
    .join('\n')

  const poolLines = Object.values(pricing?.pools ?? {})
    .map(
      (p) =>
        `<p class="minor">${html(label(p.pool))} · ${html(p.tierLabel)} · 系数 ${(p.factor * 100).toFixed(2)}%${p.weeklyApiEquivUSD ? '（周等效 $' + Math.round(p.weeklyApiEquivUSD) + '）' : ''} · ${html(pricingSourceLabel(p.source, p.observedPct))}</p>`
    )
    .join('')

  const explanation = `<p class="minor">上方帕累托前沿按静态价格口径（默认套餐折算）绘制，点位固定不变。三档严格满足 <strong>简单 ≤ 中等 ≤ 困难</strong>（费用与得分同步单调）。</p>
    <p class="minor">手动点选后写入当前项目根目录的 <code>.frontier-route.json</code>，<strong>项目指定档严格锁定</strong>（仅在额度耗尽时回退）。开启「周期余量调度」时，未手动锁定的自动档只参考周限额（5h 限额仅 &lt;5% 时触发）在派发阶段借调同水平订阅池，但不改变前沿图坐标。</p>
    <p class="minor">当前口径为「${html(viewNames[result.costView] ?? '套餐折算价')}」，评测快照 ${result.snapshot}，套餐先验 ${html(pricing?.date ?? '')}。</p>`

  $('evidence').innerHTML =
    summary('三档启动参数（供 Orca 编排调用）', `<pre>${html(argsBlocks)}</pre>`) +
    (poolLines ? summary('当前价格折算明细', poolLines) : '') +
    (result.blocked.length
      ? summary(
          '额度限制',
          result.blocked
            .map((b) => `<p class="minor">${html(label(b.pool))} · ${html(b.reason)}</p>`)
            .join('')
        )
      : '') +
    summary('路由规则与项目落盘说明', explanation)
}

$('choices').onclick = (e) => {
  const reset = e.target.closest('[data-reset-tier]')
  if (reset) {
    void resetTierOverride(reset.dataset.resetTier)
    return
  }
  const card = e.target.closest('[data-tier]')
  if (card) {
    activeTier = card.dataset.tier
    job.level = activeTier
    renderChart()
    renderChoices()
  }
}
$('resetSuite').onclick = () => void resetTierOverride(null)
$('cycleToggle').onclick = async () => {
  if (busy || !data) return
  const next = data.cycleBalance === false
  busy = true
  try {
    await ask('pricing', { revision: data.policy.revision, cycleBalance: next })
    viewCache.clear()
    await load(false, true)
    notice(next ? '已开启周期余量调度（仅作用于自动档，前沿图保持固定）。' : '已关闭周期余量调度，派发严格按固定三档执行。', 'ok')
  } catch {
    notice('切换周期余量调度失败，请刷新后重试。', 'warn')
  } finally {
    busy = false
  }
}

function renderInventory() {
  if (!data) return
  const { agents, counts, quotas, pricing } = data.inventory
  const pools = Object.entries(quotas)
    .map(([name, q]) => {
      const value = q.budget
        ? q.budget.balance + ' ' + q.budget.unit
        : q.remaining != null
          ? q.remaining.toFixed(1) + '%'
          : q.status === 'unlimited'
            ? '无限'
            : q.status === 'disabled'
              ? '停用'
              : '未知'
      const pInfo = pricing?.pools?.[name]
      const pricingLine = pInfo
        ? `<div class="tiny">${html(pInfo.tierLabel)} · 折算 ${(pInfo.factor * 100).toFixed(2)}%${pInfo.weeklyApiEquivUSD ? ' · 周等效 $' + Math.round(pInfo.weeklyApiEquivUSD) : ''} · ${html(pricingSourceLabel(pInfo.source, pInfo.observedPct))}</div>`
        : ''
      const windows = q.windows
        .map(
          (w) =>
            `<div class="tiny">${html(w.source)} · ${html(w.kind)} · ${w.remaining.toFixed(1)}%${w.resetAt ? ' · ' + html(new Date(w.resetAt).toLocaleString()) : ''}</div>`
        )
        .join('')
      return `<div class="entry"><div class="line"><strong>${html(label(name))}</strong><b>${html(value)}</b></div><div class="tiny">${html(q.source)}${q.reason ? ' · ' + html(q.reason) : ''}</div>${pricingLine}${windows}</div>`
    })
    .join('')
  $('inventory').innerHTML =
    `<h2>额度与折算</h2>${pools}<h2>模型清单 · ${counts.models}</h2><p class="minor">${counts.agents} 个 harness · ${counts.efforts} 个档位 · ${counts.matched} 个同版模型</p>` +
    agents
      .map((a) =>
        summary(
          agentName(a.id) + ' · ' + a.models.length,
          a.models
            .map(
              (m) =>
                `<div class="entry"><strong>${html(m.id)}</strong><div class="tiny">${html(billing(m.billing))} · ${html(label(m.pool))}${m.native ? ' · 原生适配' : ''}${m.pricing ? ' · 折算 ' + (m.pricing.factor * 100).toFixed(2) + '%' : ''}</div><p class="tiny">${html(m.reason ?? '同档 ' + m.measured.map((e) => e ?? '默认').join(' / '))}</p></div>`
            )
            .join('')
        )
      )
      .join('') +
    `<details id="logDetails"><summary>运行日志（耗时与错误追踪）<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="m3 6 5 5 5-5"/></svg></summary>
      <div class="actions"><button id="refreshLogs" class="btn" type="button">刷新日志</button><button id="clearLogs" class="btn" type="button">清空日志</button></div>
      <p id="logFile" class="tiny"></p>
      <pre id="logOutput" class="log-pre">展开后自动读取最近日志…</pre>
    </details>`
  renderedInventoryKey = snapshotKey

  async function loadLogsView() {
    const out = $('logOutput')
    if (!out) return
    out.textContent = '读取中…'
    try {
      const res = await ask('logs', { limit: 80 })
      if ($('logFile')) $('logFile').textContent = res.file || ''
      out.textContent = res.entries?.length
        ? res.entries.map(formatLogEntry).reverse().join('\n')
        : '暂无运行日志。'
    } catch {
      out.textContent = '读取运行日志失败。'
    }
  }

  $('logDetails').addEventListener('toggle', () => {
    if ($('logDetails')?.open) void loadLogsView()
  })
  $('refreshLogs').onclick = () => void loadLogsView()
  $('clearLogs').onclick = async () => {
    $('clearLogs').disabled = true
    try {
      await ask('clearLogs', {})
      await loadLogsView()
    } finally {
      if ($('clearLogs')) $('clearLogs').disabled = false
    }
  }
}

function ensureSecondaryTab() {
  if (!data) return
  if (tab === 'inventory' && renderedInventoryKey !== snapshotKey) renderInventory()
  if (tab === 'quota' && renderedQuotaKey !== snapshotKey) {
    bindView(data)
    renderedQuotaKey = snapshotKey
  }
}

function paintTab() {
  closeViewMenu()
  for (const b of document.querySelectorAll('[data-tab]')) {
    const current = b.dataset.tab === tab
    if (current) b.setAttribute('aria-current', 'page')
    else b.removeAttribute('aria-current')
    $(b.dataset.tab).hidden = !current
  }
  $('issues').hidden = !data?.inventory.issues.length || tab === 'connect'
  if (tab === 'plan') renderChart()
  else if (tab === 'connect') void connection()
  else ensureSecondaryTab()
}

async function connection(enable) {
  const root = $('connect')
  try {
    const { status } = await ask(
      enable === undefined ? 'connection' : 'connect',
      enable === undefined ? {} : { enable }
    )
    const on = status === 'connected'
    root.innerHTML = `<h2>协调器接入</h2><p class="minor">${on ? '本机 MCP 入口已登记。' : status === 'conflict' ? '已有其他安装登记，请先从原安装断开。' : '连接以使用只读选模工具。'}</p>
      <button class="btn ${on ? '' : 'primary'}" id="toggle" ${status === 'conflict' ? 'disabled' : ''}>${on ? '断开本机入口' : '连接本机 MCP'}</button>
      <p class="tiny">连接将当前插件路径写入 ~/.config/frontier-route/active.json，断开会移除这条记录。</p>
      <h3>协调器使用方式</h3><p class="minor">在 Orca 的 MCP 设置中确认已启用 frontier-route。新会话按难度传 easy / medium / hard（兼容 routine），自动读取项目 .frontier-route.json 或按用户侧前沿三档返回启动参数。</p>
      <pre>{"jobs":[{"level":"easy","bench":"code"},{"level":"hard","bench":"code"}]}</pre>
      <h3>项目编排指引</h3><p class="minor">简单改动直接完成，有依赖或冲突的任务串行。将每批独立任务按优先级传给 frontier_plan，带上用户指定项和预检排除项。仅将 worker 决策的 args 逐项交给 orchestration worker-start。hold 等待条件满足。</p>`
    $('toggle').onclick = () => {
      $('toggle').disabled = true
      void connection(!on)
    }
  } catch {
    root.innerHTML = '<p class="warn">无法更新 MCP 入口，请检查安装和权限。</p>'
  }
}

function applyAnswer(answer) {
  const epoch =
    answer.inventory.at +
    '|' +
    answer.policy.revision +
    '|' +
    String(answer.cycleBalance !== false) +
    '|' +
    (answer.project?.dir ?? '') +
    '|' +
    (answer.project?.revision ?? '')
  if (epoch !== cacheEpoch) {
    viewCache.clear()
    cacheEpoch = epoch
  }
  if (!initializedView) {
    job.costView = answer.result.costView === 'api' ? 'api' : 'effective'
    initializedView = true
  }
  viewCache.set(jobKey(job), answer)
  data = answer
  snapshotKey = epoch + '|' + job.bench + '|' + job.costView
  $('loading').hidden = true
  $('ready').hidden = false
  renderViewMenu()
  renderCalHint()
  renderChart()
  renderChoices()
  ensureSecondaryTab()
  setText('issues', data.inventory.issues.join('。'))
  $('issues').hidden = !data.inventory.issues.length || tab === 'connect'
  setText(
    'stamp',
    new Date(data.inventory.at).toLocaleTimeString('zh-CN', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    })
  )
}

function setSpinning(on) {
  $('refresh').disabled = on
  $('refresh').classList.toggle('spinning', on)
}

async function load(refresh = false, bypassClientCache = false) {
  const n = ++turn
  const t0 = performance.now()
  if (!refresh && !bypassClientCache && initializedView) {
    const cached = viewCache.get(jobKey(job))
    if (cached) {
      const age = Math.abs(Date.now() - cached.inventory.at)
      applyAnswer(cached)
      if (age <= 60_000) return
    }
  }
  if (refresh || bypassClientCache) viewCache.clear()
  const cold = !data
  let spinTimer = 0
  if (cold || refresh) {
    setSpinning(true)
  } else {
    spinTimer = setTimeout(() => {
      if (turn === n) setSpinning(true)
    }, 120)
  }
  if (cold) {
    $('ready').hidden = true
    $('loading').hidden = false
    $('issues').hidden = true
    $('calHint').hidden = true
    $('quota').innerHTML = $('inventory').innerHTML = '<p class="minor">正在读取本机数据</p>'
  }
  if (!bypassClientCache) notice()
  try {
    const reqJob = initializedView
      ? { ...job, level: activeTier }
      : { level: activeTier, bench: job.bench, mode: job.mode }
    const answer = await ask('preview', { job: reqJob, refresh, staleOk: !refresh })
    if (turn !== n) return
    const firstMs = performance.now() - t0
    if (firstMs >= 400) {
      reportLog('warn', 'ui.slowPreview', { bench: job.bench, stale: !!answer.stale, cold, refresh }, firstMs)
    }
    applyAnswer(answer)
    if (answer.stale) {
      setSpinning(true)
      const bgStart = performance.now()
      try {
        const fresh = await ask('preview', { job: { ...job, level: activeTier }, refresh: false, staleOk: false })
        if (turn === n) {
          const bgMs = performance.now() - bgStart
          if (bgMs >= 1000) reportLog('info', 'ui.bgRefresh', { bench: job.bench }, bgMs)
          applyAnswer(fresh)
        }
      } catch (err) {
        reportLog('warn', 'ui.bgRefreshErr', { bench: job.bench, name: err?.name ?? 'Error' }, performance.now() - bgStart)
      }
    }
  } catch (err) {
    if (turn !== n) return
    if (cold) {
      data = null
      $('ready').hidden = true
      $('quota').innerHTML = $('inventory').innerHTML = ''
    }
    notice('读取失败，请检查 Orca、本机策略和 CLI 后刷新。', 'warn')
    reportLog('error', 'ui.previewErr', { bench: job.bench, name: err?.name ?? 'Error' }, performance.now() - t0)
    console.error('Frontier Route preview', err?.name ?? 'Error')
  } finally {
    clearTimeout(spinTimer)
    if (turn === n) {
      setSpinning(false)
      $('loading').hidden = true
    }
  }
}

$('viewMenuBtn').onclick = (e) => {
  e.stopPropagation()
  const open = $('viewMenu').hidden
  $('viewMenu').hidden = !open
  $('viewMenuBtn').setAttribute('aria-expanded', String(open))
  if (open) renderViewMenu()
}
$('viewOptions').onclick = (e) => {
  const item = e.target.closest('[data-view-opt]')
  if (!item) return
  job.costView = item.dataset.viewOpt
  initializedView = true
  closeViewMenu()
  void load()
}
$('pricingHelpBtn').onclick = (e) => {
  e.stopPropagation()
  $('pricingHelpBtn').parentElement.classList.toggle('open')
}
$('menuOpenPricing').onclick = () => {
  closeViewMenu()
  tab = 'quota'
  paintTab()
}
document.addEventListener('click', (e) => {
  if (!$('viewMenu').hidden && !e.target.closest('.menu-wrap')) closeViewMenu()
})
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('viewMenu').hidden) {
    closeViewMenu()
    $('viewMenuBtn').focus()
  }
})

for (const b of document.querySelectorAll('[data-tab]'))
  b.onclick = () => {
    tab = b.dataset.tab
    notice()
    paintTab()
  }
for (const b of document.querySelectorAll('[data-suite]'))
  b.onclick = () => {
    for (const entry of document.querySelectorAll('[data-suite]'))
      entry.setAttribute('aria-pressed', String(entry === b))
    job.bench = b.dataset.suite
    void load()
  }
$('refresh').onclick = () => {
  if (tab === 'connect') void connection()
  else void load(true)
}
let prior = 0,
  resizeFrame = 0
new ResizeObserver(([entry]) => {
  const width = entry.contentRect.width
  if (!width || prior === width) return
  prior = width
  cancelAnimationFrame(resizeFrame)
  resizeFrame = requestAnimationFrame(renderChart)
}).observe($('chart'))

// 监听 Orca 工作区切换与后台第二阶段快照完成，自动平滑更新，并上报未捕获错误。
if (bridge) {
  window.addEventListener('error', (ev) => {
    reportLog('error', 'ui.error', { message: ev?.message || 'error' })
  })
  window.addEventListener('unhandledrejection', (ev) => {
    reportLog('error', 'ui.rejection', { message: String(ev?.reason?.message || ev?.reason || 'rejection') })
  })
  try {
    let lastWsSignal = 0
    const onWorkspaceSwitch = () => {
      const ts = Date.now()
      if (!data || ts - lastWsSignal < 300) return
      lastWsSignal = ts
      viewCache.clear()
      void load(false, true)
    }
    bridge.on?.('route.workspaceChanged', onWorkspaceSwitch)
    bridge.on?.('route.snapshotUpdated', () => {
      viewCache.clear()
      if (tab === 'plan' && !busy && data) void load(false, true)
    })
  } catch {
    /* 宿主未提供事件时由下次请求同步 */
  }
  void load()
} else notice('请在 Orca 侧栏打开 Frontier Route。', 'warn')
