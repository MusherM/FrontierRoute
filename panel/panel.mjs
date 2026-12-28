import { englishReason, englishUsage } from '../lib/messages.mjs'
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
import { t, isZh, locale, translateMessage, onLocaleChange } from './i18n.mjs'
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

const unit = () => (job.bench === 'general' ? t('题', 'task') : t('套', 'suite'))
const effort = (value) => value ?? t('默认', 'default')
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
  const time = typeof e.ts === 'string' && e.ts.length >= 23 ? e.ts.slice(11, 23) : ''
  const lvl = String(e.level ?? 'info').toUpperCase()
  const ms = e.ms != null ? ` ${e.ms}ms` : ''
  const extra =
    e.data && typeof e.data === 'object'
      ? Object.entries(e.data)
          .filter(([, v]) => v !== undefined && v !== null && v !== '')
          .map(([k, v]) => `${k}=${typeof v === 'object' ? JSON.stringify(v) : translateMessage(String(v))}`)
          .join(' ')
      : ''
  return `[${time}] ${lvl} ${e.scope ?? ''} ${e.event ?? ''}${ms}${extra ? ' ' + extra : ''}`.trim()
}

const checkSvg =
  '<svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3.5 8.5 3 3 6-6.5"/></svg>'
const shiftSvg =
  '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11.5 4.5 14 7l-2.5 2.5M2 7h12M4.5 11.5 2 9l2.5-2.5"/></svg>'

function closeViewMenu() {
  $('viewMenu').hidden = true
  $('viewMenuBtn').setAttribute('aria-expanded', 'false')
  $('pricingHelpBtn')?.parentElement?.classList.remove('open')
}

function priceFactor(p) {
  const rate = (p.factor * 100).toFixed(2) + '%'
  if (!p.weeklyApiEquivUSD) return rate
  const amount = '$' + Math.round(p.weeklyApiEquivUSD)
  return rate + t('（周等效 ' + amount + '）', ' (' + amount + '/week equivalent)')
}

function renderViewMenu() {
  const viewMeta = [
    {
      id: 'effective',
      short: t('套餐折算', 'Effective cost'),
      badge: t('默认', 'Default'),
      desc: t('无限额度默认按 $0 计，订阅按套餐与本机用量折算', 'Uses plan fees and local usage. Unlimited routes start at $0.')
    },
    {
      id: 'api',
      short: t('API 原价', 'API price'),
      badge: '',
      desc: t('官方评测任务总成本，便于对照原图', 'Compare published benchmark costs.')
    }
  ]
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
            `<p><strong>${html(label(p.pool))}</strong> · ${priceFactor(p)} · ${html(pricingSourceLabel(p.source, p.observedPct))}</p>`
        )
        .join('') +
      '</div>'
    : ''
  $('pricingTooltip').innerHTML =
    t(
      `<p><strong>套餐折算（默认）</strong>按 <strong>$0</strong> 计算无限额度。订阅费用 = 任务 API 成本 × (套餐周费 ÷ 周等效 API 容量) × 模型倍率。有 CodexBar 时按本机实测自动校准，否则使用 pricing.json。按量 API 默认计 100% 标价。</p>
       <p><strong>API 原价</strong>显示官方评测单项或整套任务的总成本，包含思考 token 与多轮调用。</p>
       <p>开启<strong>周期余量调度</strong>后，自动档可以临时改用其他订阅。图上保留原推荐。「API 原价」视图暂停这项调度。</p>`,
      `<p><strong>Effective cost (default)</strong> starts unlimited routes at <strong>$0</strong>. Subscription cost = API cost × (weekly fee ÷ weekly API capacity) × model multiplier. CodexBar calibrates the estimate using local usage. Otherwise, pricing.json supplies the estimates. Metered APIs default to full price.</p>
       <p><strong>API price</strong> shows the published cost per task or suite, including reasoning tokens and multiple calls.</p>
       <p><strong>Quota balancing</strong> can switch subscriptions for an automatic tier while keeping the chart unchanged. API price mode pauses balancing.</p>`
    ) + poolHtml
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
  setText('zoom', zoom ? t('显示全图', 'Show all') : t('聚焦达标', 'Focus'))
  const hasFree = data.plot.some((p) => p.cost === 0) && costView !== 'api'
  const axis = hasFree ? t('$0+对数轴', '$0 + log') : t('对数轴', 'log scale')
  setText('label', data.result.suite + ' · ' + t('美元', 'USD') + '/' + unit() + ' · ' + axis)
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
  tip.textContent = `${p.name} · ${effort(p.effort)}`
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
    notice(t('该点低于质量门槛或额度不可用，无法分配给路由档位。', 'This model falls below the score threshold or lacks quota.'), 'warn')
    return
  }
  if (!canAssignTier(point, activeTier, data.tiers)) {
    notice(tierOrderError(activeTier), 'warn')
    return
  }
  if (!data.project?.dir) {
    notice(t('当前未聚焦本地项目目录，无法写入 .frontier-route.json。', 'Open a local project to save .frontier-route.json.'), 'warn')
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
    const model = point.name + ' ' + effort(point.effort)
    notice(
      t(
        `已将「${levels[tier]}${suites[benchKey]}」设为 ${model}，并写入项目 .frontier-route.json。`,
        `Pinned ${model} for ${suites[benchKey]} · ${levels[tier]} in .frontier-route.json.`
      ),
      'ok'
    )
  } catch (err) {
    notice(err?.message ? translateMessage(err.message) : t('保存项目路由失败，请刷新后重试。', 'Could not save this tier. Refresh and try again.'), 'warn')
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
      tier
        ? t(
            `已将「${levels[tier]}${suites[job.bench]}」恢复为自动前沿。`,
            `Reset ${suites[job.bench]} · ${levels[tier]} to automatic selection.`
          )
        : t(
            `已将${suites[job.bench]}全部三档恢复为自动前沿。`,
            `Reset all three ${suites[job.bench]} tiers to automatic selection.`
          ),
      'ok'
    )
  } catch {
    notice(t('恢复自动前沿失败，请刷新后重试。', 'Could not reset the tier. Refresh and try again.'), 'warn')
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
  if (data?.project?.error) hints.push(translateMessage(data.project.error))
  if (data?.calibrationHint && (data?.result?.costView ?? job.costView) !== 'api')
    hints.push(translateMessage(data.calibrationHint))
  $('calHint').hidden = !hints.length
  if (!hints.length) return
  $('calHint').innerHTML =
    `${html(hints.join(' '))} <button type="button" class="link-btn" id="jumpPricing">${t('调整套餐/折算', 'Edit pricing')}</button>`
  $('jumpPricing').onclick = () => {
    tab = 'quota'
    paintTab()
  }
}

function cycleUsage(pool) {
  if (!isZh) return englishUsage(pool)
  const amount = pool.spotlightRemaining ?? pool.remaining
  return pool.windowKind + '额度剩 ' + amount + '%' + (pool.countdown ? '，' + pool.countdown + '后重置' : '')
}

function shiftExplanation(shift) {
  return isZh ? shift.reason : englishReason({ cycleShift: shift }, label)
}

function renderCycle() {
  const enabled = data.cycleBalance !== false
  $('cycleToggle').setAttribute('aria-checked', String(enabled))
  const shifted = tierOrder.filter((tier) => data.tiers[tier]?.cycleShift)
  let status = t('本次试排保留图上的推荐。', 'This preview follows the chart.')
  let explanation = ''
  if (!enabled) {
    status = t('已关闭。各档按原推荐试排，仍会检查可用额度。', 'Off. Quota checks still apply to the chart picks.')
  } else if (data.result.costView === 'api') {
    status = t('当前按 API 原价试排。切回「套餐折算」后生效。', 'Paused in API price mode. Select Effective cost to resume.')
  } else if (shifted.length) {
    const names = shifted.map((tier) => levels[tier]).join(t('、', ', '))
    status = t(`本次试排，${names}档改用其他订阅。`, `Using another subscription for ${names} in this preview.`)
    explanation = shifted.map((tier) =>
      levels[tier] + t('档 · ', ' · ') + shiftExplanation(data.tiers[tier].cycleShift)
    ).join('\n')
  } else {
    const entries = Object.values(data.tiers).filter((e) => e.route)
    if (!entries.length) status = t('暂无可用模型，请先检查额度。', 'No models available. Check your quotas.')
    else if (entries.every((e) => e.source === 'project'))
      status = t('可用档位均由项目指定，本次保留指定模型。', 'All available tiers use project pins.')
    else {
      const pools = Object.values(data.cyclePools ?? {}).filter((p) => ['surplus', 'tight'].includes(p.status))
      if (pools.length) {
        explanation = pools.map((p) =>
          label(p.pool) + t(' 的', ' · ') + cycleUsage(p) +
          (p.status === 'surplus' ? t('，余量充足。', ' · Plenty left.') : t('，余量偏紧。', ' · Running low.'))
        ).join('\n') + '\n' + t(
          '本次没有同时满足额度和评分要求的替换方案。',
          'No alternative met both the quota and score requirements.'
        )
      }
    }
  }
  setText('cycleDesc', status)
  setText('cycleWhy', explanation)
}

function tierCost(route, view) {
  if (route.cost === 0) return t('$0 无限', '$0 unlimited')
  const amount = cost(route.cost) + '/' + unit()
  if (view === 'api' || route.apiCost == null || Math.abs(route.cost - route.apiCost) <= 1e-5) return amount
  return amount + t(' · 原', ' · API ') + cost(route.apiCost)
}

function tierCard(tier, entry, hasProject, view) {
  const { route, cycleShift, override, source } = entry
  const active = tier === activeTier
  const pinned = source === 'project'
  const badge = pinned
    ? t('项目指定', 'Pinned')
    : source === 'auto-fallback'
      ? t('自动回退', 'Fallback')
      : t('自动前沿', 'Auto')
  const shifted = cycleShift?.to
  const shiftLine = shifted
    ? `<span class="cycle-shift">${shiftSvg}<span>${t('本次改用', 'This job uses')} <strong>${html(shifted.name)} ${html(effort(shifted.effort))}</strong><br>${html(agentName(shifted.agent))} · ${shifted.score.toFixed(1)} ${t('分', 'pts')} · ${cost(shifted.cost)}/${unit()}<br>${html(cycleUsage(cycleShift.toPool))}</span></span>`
    : ''
  const body = route
    ? `<span class="info"><span class="name">${html(route.name)}<span class="tag">${html(effort(route.effort))}</span><span class="pill-mini${pinned ? '' : ' muted'}">${badge}</span></span>
         <span class="stats">${html(agentName(route.agent))} · ${html(tierCost(route, view))} · ${route.time.toFixed(1)}&nbsp;${t('分钟/题', 'min/task')}</span>${shiftLine}</span>`
    : `<span class="info"><span class="name">${t('暂缓 · 无可用组合', 'On hold · No route available')}</span><span class="stats">${html(translateMessage(entry.reason))}</span></span>`
  const resetTitle = t(`恢复${levels[tier]}档为自动前沿`, `Reset ${levels[tier]} to automatic selection`)
  const reset = override && hasProject
    ? `<button class="reset-tier" type="button" data-reset-tier="${tier}" title="${html(resetTitle)}">${t('重置', 'Reset')}</button>`
    : ''
  return `<div class="tier-row">
    <button class="candidate" type="button" data-tier="${tier}" aria-pressed="${active}">
      <span class="ordinal">${tierShort[tier]}</span>
      ${body}
      <span class="score"><b>${route ? route.score.toFixed(1) : '--'}</b><small class="${active ? 'accent' : ''}">${levels[tier]}</small></span>
    </button>
    ${reset}
  </div>`
}

function renderChoices() {
  const { tiers, result, pricing, project } = data
  const hasProject = !!project?.dir
  const badge = $('projectBadge')
  if (hasProject) {
    badge.textContent = (project.name || project.dir.split('/').at(-1)) + '/.frontier-route.json'
    badge.title = project.file || project.dir
  } else {
    badge.textContent = t('未聚焦本地项目', 'No local project')
    badge.title = t('打开本地 Orca 项目后可将点选结果落盘到 .frontier-route.json', 'Open a local Orca project to save picks to .frontier-route.json.')
  }

  const hasCustom = tierOrder.some((tier) => !!tiers[tier]?.override)
  $('resetSuite').hidden = !hasCustom || !hasProject
  setText('bounds', t(`门槛 ${result.floor} 分`, `Min score ${result.floor}`))
  const rangeTip = {
    easy: t('点选「中等」档及左侧（费用与得分均 ≤ 中等）的可用点', 'Choose a point at or below Medium in cost and score.'),
    medium: t('点选「简单」与「困难」档之间的可用点', 'Choose a point between Easy and Hard.'),
    hard: t('点选「中等」档及右侧（费用与得分均 ≥ 中等）的可用点', 'Choose a point at or above Medium in cost and score.')
  }[activeTier]
  setText(
    'pickGuide',
    hasProject
      ? t(
          `当前编辑「${levels[activeTier]}」档。${rangeTip}，自动保存到 .frontier-route.json。`,
          `Editing ${levels[activeTier]}. ${rangeTip} Changes save automatically.`
        )
      : t(
          '费用与评分均满足简单 ≤ 中等 ≤ 困难。打开本地项目后可在图上点选并保存。',
          'Cost and score follow Easy ≤ Medium ≤ Hard. Open a local project to save picks.'
        )
  )

  $('choices').innerHTML = tierOrder
    .map((tier) => tierCard(tier, tiers[tier], hasProject, result.costView))
    .join('')
  renderCycle()

  const argsBlocks = tierOrder
    .map((tier) => {
      const entry = tiers[tier]
      const cmd = entry.args?.length
        ? entry.args.join(' ')
        : t('(暂缓 · ', '(On hold · ') + (translateMessage(entry.reason) || t('无可用路线', 'No route available')) + ')'
      const heading = isZh ? `${levels[tier]} (${tier})` : levels[tier]
      return heading + (entry.cycleShift ? t(' [本次改用]', ' [switched]') : '') + '  ' + cmd
    })
    .join('\n')

  const poolLines = Object.values(pricing?.pools ?? {})
    .map(
      (p) =>
        `<p class="minor">${html(label(p.pool))} · ${html(translateMessage(p.tierLabel))} · ${t('系数', 'Rate')} ${priceFactor(p)} · ${html(pricingSourceLabel(p.source, p.observedPct))}</p>`
    )
    .join('')

  const view = html(viewNames[result.costView] ?? viewNames.effective)
  const snapshot = html(result.snapshot)
  const date = html(pricing?.date ?? '')
  const explanation = t(
    `<p class="minor">图上的帕累托前沿按所选价格口径（默认套餐折算）绘制，点位固定。三档费用与得分均满足 <strong>简单 ≤ 中等 ≤ 困难</strong>。</p>
     <p class="minor">手动点选后写入当前项目根目录的 <code>.frontier-route.json</code>。指定模型可用时，周期余量调度会保留该选择。若额度不足，路由器仍会在相邻档位范围内寻找可用模型。</p>
     <p class="minor">当前口径为「${view}」，评测快照 ${snapshot}，套餐先验 ${date}。</p>`,
    `<p class="minor">The chart uses the selected price view. Cost and score both follow <strong>Easy ≤ Medium ≤ Hard</strong>.</p>
     <p class="minor">Project pins are saved in <code>.frontier-route.json</code>. Quota balancing respects these picks. If quota runs out, the planner looks for a model within the neighboring tier limits.</p>
     <p class="minor">${view} · Benchmarks ${snapshot} · Plan estimates ${date}</p>`
  )

  $('evidence').innerHTML =
    summary(t('三档启动参数（供 Orca 编排调用）', 'Orca launch arguments by tier'), `<pre>${html(argsBlocks)}</pre>`) +
    (poolLines ? summary(t('当前价格折算明细', 'Pricing details'), poolLines) : '') +
    (result.blocked.length
      ? summary(
          t('额度限制', 'Quota limits'),
          result.blocked
            .map((b) => `<p class="minor">${html(label(b.pool))} · ${html(translateMessage(b.reason))}</p>`)
            .join('')
        )
      : '') +
    summary(t('路由规则与项目落盘说明', 'Routing rules and project settings'), explanation)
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
    notice(
      next
        ? t('已开启周期余量调度，自动档会在派发前比较各订阅的余量。', 'Quota balancing is on. Automatic tiers compare plans before dispatch.')
        : t('已关闭周期余量调度，按图上的推荐试排。', 'Quota balancing is off. The preview uses the chart picks.'),
      'ok'
    )
  } catch {
    notice(t('切换周期余量调度失败，请刷新后重试。', 'Could not change quota balancing. Refresh and try again.'), 'warn')
  } finally {
    busy = false
  }
}

function quotaWindow(kind) {
  return {
    session: t('会话', 'Session'),
    weekly: t('每周', 'Weekly'),
    monthly: t('每月', 'Monthly'),
    'gemini-5h': 'Gemini · 5h',
    'gemini-weekly': t('Gemini · 每周', 'Gemini · Weekly'),
    '3p-5h': t('第三方 · 5h', 'Third party · 5h'),
    '3p-weekly': t('第三方 · 每周', 'Third party · Weekly'),
    fableWeekly: t('Fable · 每周', 'Fable · Weekly'),
    opusWeekly: t('Opus · 每周', 'Opus · Weekly'),
    sonnetWeekly: t('Sonnet · 每周', 'Sonnet · Weekly'),
    budget: t('预算', 'Budget')
  }[kind] ?? translateMessage(kind)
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
            ? t('无限', 'Unlimited')
            : q.status === 'disabled'
              ? t('停用', 'Disabled')
              : t('未知', 'Unknown')
      const pInfo = pricing?.pools?.[name]
      const pricingLine = pInfo
        ? `<div class="tiny">${html(translateMessage(pInfo.tierLabel))} · ${t('折算', 'Rate')} ${priceFactor(pInfo)} · ${html(pricingSourceLabel(pInfo.source, pInfo.observedPct))}</div>`
        : ''
      const windows = q.windows
        .map(
          (w) =>
            `<div class="tiny">${html(translateMessage(w.source))} · ${html(quotaWindow(w.kind))} · ${w.remaining.toFixed(1)}%${w.resetAt ? ' · ' + html(new Date(w.resetAt).toLocaleString(locale)) : ''}</div>`
        )
        .join('')
      return `<div class="entry"><div class="line"><strong>${html(label(name))}</strong><b>${html(value)}</b></div><div class="tiny">${html(translateMessage(q.source))}${q.reason ? ' · ' + html(translateMessage(q.reason)) : ''}</div>${pricingLine}${windows}</div>`
    })
    .join('')
  $('inventory').innerHTML =
    `<h2>${t('额度与折算', 'Quotas and pricing')}</h2>${pools}<h2>${t('模型清单', 'Models')} · ${html(counts.models)}</h2>
      <p class="minor">${html(t(
        `${counts.agents} 个 harness · ${counts.efforts} 个档位 · ${counts.matched} 个同版模型`,
        `Agents ${counts.agents} · Effort levels ${counts.efforts} · Matched models ${counts.matched}`
      ))}</p>` +
    agents
      .map((a) =>
        summary(
          agentName(a.id) + ' · ' + a.models.length,
          a.models
            .map(
              (m) =>
                `<div class="entry"><strong>${html(m.id)}</strong><div class="tiny">${html(billing(m.billing))} · ${html(label(m.pool))}${m.native ? t(' · 原生适配', ' · Native') : ''}${m.pricing ? t(' · 折算 ', ' · Rate ') + (m.pricing.factor * 100).toFixed(2) + '%' : ''}</div><p class="tiny">${html(m.reason ? translateMessage(m.reason) : t('同档 ', 'Measured · ') + m.measured.map(effort).join(' / '))}</p></div>`
            )
            .join('')
        )
      )
      .join('') +
    `<details id="logDetails"><summary>${t('运行日志（耗时与错误追踪）', 'Logs · Timing and errors')}<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="m3 6 5 5 5-5"/></svg></summary>
      <div class="actions"><button id="refreshLogs" class="btn" type="button">${t('刷新日志', 'Refresh logs')}</button><button id="clearLogs" class="btn" type="button">${t('清空日志', 'Clear logs')}</button></div>
      <p id="logFile" class="tiny"></p>
      <pre id="logOutput" class="log-pre">${t('展开后自动读取最近日志…', 'Open to load recent logs…')}</pre>
    </details>`
  renderedInventoryKey = snapshotKey

  async function loadLogsView() {
    const out = $('logOutput')
    if (!out) return
    out.textContent = t('读取中…', 'Loading…')
    try {
      const res = await ask('logs', { limit: 80 })
      if ($('logFile')) $('logFile').textContent = res.file || ''
      out.textContent = res.entries?.length
        ? res.entries.map(formatLogEntry).reverse().join('\n')
        : t('暂无运行日志。', 'No logs yet.')
    } catch {
      out.textContent = t('读取运行日志失败。', 'Could not load logs.')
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
  $('issues').hidden = !data?.inventory.issues.length || tab === 'guide'
  if (tab === 'plan') renderChart()
  else if (tab === 'guide') void loadGuide()
  else ensureSecondaryTab()
}

async function loadGuide() {
  const quote = (path) => "'" + path.replaceAll("'", "'\\''") + "'"
  try {
    const { cliPath, skillDir } = await ask('guide')
    setText('linkSkill', `mkdir -p "$HOME/.agents/skills" &&\nln -s ${quote(skillDir)} "$HOME/.agents/skills/"`)
    setText('batchExample', `printf '%s\\n' '[{"level":"medium","bench":"code"}]' |\nnode ${quote(cliPath)} batch`)
  } catch {
    setText('linkSkill', t('请刷新以读取插件安装路径。', 'Refresh to load the installation path.'))
    setText('batchExample', t('请刷新以读取 CLI 路径。', 'Refresh to load the CLI path.'))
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
  renderAnswer()
}

function renderAnswer() {
  $('loading').hidden = true
  $('ready').hidden = false
  renderViewMenu()
  renderCalHint()
  renderChart()
  renderChoices()
  ensureSecondaryTab()
  setText('issues', data.inventory.issues.map((issue) => translateMessage(issue)).join(t('。', ' · ')))
  $('issues').hidden = !data.inventory.issues.length || tab === 'guide'
  setText(
    'stamp',
    new Date(data.inventory.at).toLocaleTimeString(locale, {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    })
  )
}

function showLoading() {
  $('quota').innerHTML = $('inventory').innerHTML = `<p class="minor">${t('正在读取本机数据', 'Loading local data…')}</p>`
}

function showLoadError() {
  notice(t('读取失败，请检查 Orca、本机策略和 CLI 后刷新。', 'Could not load data. Check Orca, your local policy and the CLI, then refresh.'), 'warn')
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
    showLoading()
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
    showLoadError()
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
  if (tab === 'guide') void loadGuide()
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

function showMissingHost() {
  notice(t('请在 Orca 侧栏打开 Frontier Route。', 'Open Frontier Route in the Orca sidebar.'), 'warn')
}

// The quota form has dependent selects. Restore them in document order before
// restoring the amount fields they create. No save action runs during a redraw.
function relocalizeQuota() {
  const controls = Array.from($('quota').querySelectorAll('select[id], input[id]'))
  bindView(data)
  for (const old of controls) {
    const field = $(old.id)
    if (!field) continue
    const key = old.type === 'checkbox' ? 'checked' : 'value'
    if (field[key] === old[key]) continue
    field[key] = old[key]
    field.dispatchEvent(new Event(field.onchange ? 'change' : 'input'))
  }
}

onLocaleChange(() => {
  if (data && renderedQuotaKey && renderedQuotaKey === snapshotKey) relocalizeQuota()
  else renderedQuotaKey = ''
  renderedInventoryKey = ''
  hideTip()
  notice()
  if (!bridge) return showMissingHost()
  if (data) renderAnswer()
  else if (!$('loading').hidden) showLoading()
  else if (tab !== 'guide') showLoadError()
  if (tab === 'guide') void loadGuide()
})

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
} else showMissingHost()
