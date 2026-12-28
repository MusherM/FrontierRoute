import { html as esc, levels, tierShort } from './common.mjs'
import { isZh, t } from './i18n.mjs'

// 数据坐标与标签分开布局。支持左侧 $0 无限断轴区 + 右侧对数美元轴，以及三档（简/中/难）可点击标注。
const formatAxisPrice = (price) => {
  if (price === 0) return '$0'
  if (price >= 100) return '$' + Math.round(price)
  if (price >= 1) return '$' + Number(price.toPrecision(2))
  if (price >= 0.01) return '$' + Number(price.toFixed(2))
  return '$' + Number(price.toPrecision(2))
}

const TIER_ORDER = { easy: 0, medium: 1, hard: 2 }

function badgeLabel(dot) {
  if (Array.isArray(dot.tiers) && dot.tiers.length) {
    const sorted = [...dot.tiers].sort((a, b) => (TIER_ORDER[a] ?? 9) - (TIER_ORDER[b] ?? 9))
    if (sorted.length === 3) return t('全', 'All')
    return sorted.map((tier) => tierShort[tier] ?? tier).join(t('', '/'))
  }
  return String((dot.choice ?? 0) + 1)
}

function badgeDescription(mark) {
  if (isZh) return mark.label + '档'
  if (!mark.tiers.length) return `Tier ${mark.label}`
  if (mark.tiers.length === 3) return 'All tiers'
  return mark.tiers.map((key) => levels[key] ?? key).join(' and ')
}

export function geometry(points, ref, width, focus = false, selected = 'medium', options = {}) {
  const { floor = 0, costView = 'effective' } = options
  const w = Math.max(200, Math.round(width)),
    h = Math.min(248, Math.max(178, Math.round(w * 0.62)))
  const ml = isZh ? 25 : 34,
    mr = 12,
    mt = 25,
    mb = 26
  const plotWidth = w - ml - mr,
    plotHeight = h - mt - mb

  const indexed = (Array.isArray(points) ? points : []).map((p, index) => ({ ...p, index }))
  const hasTierData = indexed.some((p) => Array.isArray(p.tiers))
  const isMarked = (p) => (hasTierData ? Array.isArray(p.tiers) && p.tiers.length > 0 : p.choice >= 0)
  const filtered = focus ? indexed.filter((p) => p.score >= floor || isMarked(p) || p.onCurve) : indexed
  const visible = filtered.length ? filtered : indexed
  const showRefOnX = costView === 'api' && !!ref && Number.isFinite(ref.cost) && ref.cost > 0
  const zeroPoints = visible.filter((p) => p.cost === 0)
  const posPoints = visible.filter((p) => p.cost > 0)
  const hasZero = zeroPoints.length > 0

  let zeroWidth = 0,
    zeroX = ml,
    breakX = ml,
    logLeft = ml,
    logWidth = plotWidth
  if (hasZero && (posPoints.length || showRefOnX)) {
    // 英文标题 Score 和 Unlimited 共用顶栏，为两者预留独立空间。
    zeroWidth = isZh ? Math.min(34, Math.max(24, Math.round(plotWidth * 0.14))) : 50
    zeroX = ml + zeroWidth / 2
    breakX = ml + zeroWidth
    logLeft = breakX + 10
    logWidth = Math.max(40, w - mr - logLeft)
  } else if (hasZero) {
    zeroWidth = plotWidth
    zeroX = ml + plotWidth / 2
    breakX = ml + plotWidth
    logLeft = breakX
    logWidth = 0
  }

  const posForScale = [...posPoints, ...(showRefOnX ? [ref] : [])]
  let xmin = 0,
    xmax = 1
  if (posForScale.length) {
    const xs = posForScale.map((p) => Math.log10(p.cost))
    const lo = Math.min(...xs),
      hi = Math.max(...xs)
    const delta = Math.max(0.18, hi - lo)
    xmin = lo - delta * (focus ? 0.08 : 0.05)
    xmax = Math.max(hi, lo + delta) + delta * 0.08
  }

  const ys = [
    ...visible.map((p) => p.score),
    ...(showRefOnX && ref ? [ref.score] : []),
    ...(floor > 0 && visible.length ? [floor] : [])
  ]
  const yMinRaw = ys.length ? Math.min(...ys) : 0
  const yMaxRaw = ys.length ? Math.max(...ys) : 100
  const ymin = Math.max(0, Math.floor((yMinRaw - 1.5) / 4) * 4)
  const ymax = Math.min(100, Math.max(ymin + 8, Math.ceil((yMaxRaw + 1.5) / 4) * 4))

  const xOf = (cost) => {
    if (cost === 0) return zeroX
    if (!posForScale.length || logWidth <= 0) return zeroX
    return logLeft + (logWidth * (Math.log10(cost) - xmin)) / (xmax - xmin)
  }
  const yOf = (score) => mt + (plotHeight * (ymax - score)) / (ymax - ymin)
  const xy = (p) => ({ ...p, x: xOf(p.cost), y: yOf(p.score) })

  const dots = visible.map(xy)
  const reference = showRefOnX && ref ? xy(ref) : null
  const floorY = floor > 0 && floor >= ymin && floor <= ymax ? yOf(floor) : null
  const curve = dots.filter((p) => p.onCurve).sort((a, b) => a.cost - b.cost || a.score - b.score)

  const markedDots = dots.filter(isMarked).sort((a, b) => {
    if (hasTierData) {
      const aMin = Math.min(...a.tiers.map((t) => TIER_ORDER[t] ?? 9))
      const bMin = Math.min(...b.tiers.map((t) => TIER_ORDER[t] ?? 9))
      return aMin - bMin
    }
    return a.choice - b.choice
  })

  const marks = []
  for (const p of markedDots) {
    const label = badgeLabel(p)
    const halfW = label.length > 1 ? 13.5 : 9.5
    const positions = []
    for (const dist of [19, 28, 38, 50])
      for (const [rx, ry] of [
        [0, -1],
        [0.84, -0.65],
        [-0.84, -0.65],
        [1, 0],
        [-1, 0],
        [0.7, 0.8],
        [-0.7, 0.8],
        [0, 1]
      ]) {
        const x = p.x + rx * dist,
          y = p.y + ry * dist
        if (x < ml + halfW || x > w - halfW - 2 || y < 14 || y > h - mb - 7) continue
        if (hasZero && zeroWidth < plotWidth && y < 27 && x - halfW < breakX + 2) continue
        if (reference) {
          const refLabel = Math.max(ml + 2, Math.min(w - 66, reference.x + 4))
          if (y < 27 && x > refLabel - 12 && x < refLabel + 64) continue
        }
        const near = (q, r) => Math.hypot(q.x - x, q.y - y) < r
        const score =
          dist +
          (hasZero && p.cost > 0 && x < breakX + halfW ? 220 : 0) +
          (hasZero && p.cost === 0 && x < ml + halfW ? 120 : 0) +
          marks.filter((m) => near(m, 26)).length * 2000 +
          markedDots.filter((q) => near(q, 15)).length * 300 +
          (reference && near(reference, 17) ? 130 : 0) +
          dots.filter((q) => near(q, 12)).length * 16 +
          (reference && Math.abs(reference.x - x) < 12 ? 18 : 0) +
          (hasZero && Math.abs(breakX - x) < 10 ? 25 : 0) +
          markedDots.filter(
            (q) => q !== p && Math.hypot(q.x - (x + p.x) / 2, q.y - (y + p.y) / 2) < 6
          ).length *
            90
        positions.push({ x, y, score })
      }
    const loc = positions.sort((a, b) => a.score - b.score)[0] ?? {
      x: Math.max(ml + halfW, Math.min(w - halfW - 2, p.x)),
      y: Math.max(14, Math.min(h - mb - 7, p.y - 18))
    }
    const isSelected = hasTierData
      ? typeof selected === 'string' && p.tiers.includes(selected)
      : p.choice === selected
    marks.push({
      ...loc,
      label,
      halfW,
      tiers: p.tiers ?? [],
      choice: p.choice,
      index: p.index,
      target: p,
      selected: isSelected
    })
  }

  const ax = []
  if (hasZero) ax.push({ x: zeroX, label: '$0', isZero: true })
  if (posForScale.length && logWidth > 0) {
    const ticks = hasZero ? (w < 270 ? 2 : 3) : w < 270 ? 3 : 4
    const tickStart = hasZero ? Math.max(logLeft + 20, zeroX + 38) : logLeft
    const tickEnd = w - mr - 10
    const tickSpan = Math.max(0, tickEnd - tickStart)
    for (let i = 0; i < ticks; i++) {
      const x =
        ticks === 1 || tickSpan === 0 ? (tickStart + tickEnd) / 2 : tickStart + (tickSpan * i) / (ticks - 1)
      const price = 10 ** (xmin + ((x - logLeft) * (xmax - xmin)) / logWidth)
      ax.push({ x, label: formatAxisPrice(price), isZero: false })
    }
  }
  const ay = Array.from({ length: 5 }, (_, i) => ({
    y: mt + (plotHeight * i) / 4,
    value: Math.round(ymax - (i * (ymax - ymin)) / 4)
  }))

  return {
    w,
    h,
    ml,
    mt,
    mb,
    mr,
    plotWidth,
    plotHeight,
    hasZero,
    zeroWidth,
    zeroX,
    breakX,
    logLeft,
    dots,
    curve,
    marks,
    reference,
    floorY,
    floor,
    ax,
    ay
  }
}

export function chartSVG(points, ref, width, focus = false, selected = 'medium', options = {}) {
  const g = geometry(points, ref, width, focus, selected, options)
  const {
    w,
    h,
    ml,
    mt,
    mr,
    mb,
    plotWidth,
    plotHeight,
    hasZero,
    zeroWidth,
    zeroX,
    breakX,
    dots,
    curve,
    marks,
    reference: r,
    floorY,
    floor,
    ax,
    ay
  } = g
  const chartLabel = t(
    '得分与实际费用的固定帕累托前沿，点击合法范围内的可用点可分配到当前难度档位',
    'Pareto frontier of score versus cost. Select an available point to assign it to the current tier.'
  )
  const priceText = (c) => (c === 0 ? t('$0 无限', '$0 unlimited') : formatAxisPrice(c))
  const title = (p) => {
    const score = t(`${p.score} 分`, `Score ${p.score}`)
    return esc(`${p.name} ${p.effort ?? t('默认', 'default')} · ${score} · ${priceText(p.cost)}`)
  }
  const labelX = r ? Math.max(ml + 2, Math.min(w - 66, r.x + 4)) : 0
  const floorHeight = floorY != null ? Math.max(0, mt + plotHeight - floorY) : 0
  const isPicked = (p) => (Array.isArray(p.tiers) ? p.tiers.length > 0 : p.choice >= 0)
  const isClickable = (p) => (p.eligible !== undefined ? p.eligible : p.choice >= 0)
  const isAssignable = (p) => (p.assignable !== undefined ? Boolean(p.assignable) : isClickable(p))
  const dotClass = (p) => {
    if (isPicked(p)) return 'point pick'
    if (p.onCurve) return isAssignable(p) ? 'point on' : 'point on out-range'
    if (p.eligible) return isAssignable(p) ? 'point avail' : 'point out-range'
    return 'point left'
  }
  const hitClass = (p) =>
    isAssignable(p) ? 'hit choose' : isClickable(p) ? 'hit blocked' : 'hit'

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" role="group" aria-label="${esc(chartLabel)}">
  ${hasZero && zeroWidth < plotWidth ? `<rect x="${ml}" y="${mt}" class="zero-lane" width="${zeroWidth}" height="${plotHeight}" rx="4"/><line class="zero-break" x1="${breakX}" y1="${mt}" x2="${breakX}" y2="${h - mb}"/><text x="${zeroX}" y="13" text-anchor="middle" class="zero-tag">${t('无限', 'Unlimited')}</text>` : ''}
  ${floorY != null && floorHeight > 1 ? `<rect x="${ml}" y="${floorY}" class="shade" width="${plotWidth}" height="${floorHeight}"/>` : ''}
  <text x="1" y="13">${t('得分', 'Score')}</text>
  ${ay.map(({ y, value }) => `<path class="grid" d="M${ml} ${y} H${w - mr}"/><text x="${ml - 5}" y="${y + 3}" text-anchor="end">${value}</text>`).join('')}
  ${ax.map(({ x, label, isZero }) => `<text x="${x}" y="${h - 8}" text-anchor="middle" class="${isZero ? 'zero-tag' : ''}">${esc(label)}</text>`).join('')}
  ${hasZero && zeroWidth < plotWidth ? `<path class="axis-break" d="M${breakX - 2} ${h - mb + 4} l3 -8 M${breakX + 2} ${h - mb + 4} l3 -8"/>` : ''}
  ${floorY != null ? `<line class="divide" x1="${ml}" y1="${floorY}" x2="${w - mr}" y2="${floorY}"/><text x="${w - mr}" y="${Math.max(mt + 9, floorY - 3)}" text-anchor="end">${t('门槛', 'Min')} ${esc(floor)}</text>` : ''}
  ${r ? `<line class="divide" x1="${r.x}" y1="11" x2="${r.x}" y2="${h - mb}"/><text x="${labelX}" y="13">Flash max</text>` : ''}
  <polyline class="curve" points="${curve.map((p) => p.x + ',' + p.y).join(' ')}"/>
  ${[...dots]
    .sort((a, b) => Number(a.onCurve) - Number(b.onCurve) || Number(isPicked(a)) - Number(isPicked(b)))
    .map(
      (p) =>
        `<circle class="${dotClass(p)}" cx="${p.x}" cy="${p.y}" r="${isPicked(p) ? 4.3 : p.onCurve ? 3.5 : p.eligible ? 2.9 : 2.3}"/>`
    )
    .join('')}
  ${r ? `<circle class="reference" cx="${r.x}" cy="${r.y}" r="3.6"/>` : ''}
  ${marks.map((m) => `<path class="lead" d="M${m.target.x} ${m.target.y} L${m.x} ${m.y}"/>`).join('')}
  ${[...dots]
    .sort((a, b) => Number(isPicked(a)) - Number(isPicked(b)))
    .map(
      (p) =>
        `<circle class="${hitClass(p)}" data-point="${p.index}" cx="${p.x}" cy="${p.y}" r="${isPicked(p) ? 8 : isClickable(p) ? 7 : 5}" tabindex="0" role="${isClickable(p) ? 'button' : 'img'}" aria-label="${title(p)}"/>`
    )
    .join('')}
  ${r ? `<circle class="hit" data-point="-1" tabindex="0" role="img" aria-label="${title(r)}" cx="${r.x}" cy="${r.y}" r="5"/>` : ''}
  ${marks
    .map((m) => {
      const shape =
        m.label.length > 1
          ? `<rect class="num" x="${m.x - m.halfW}" y="${m.y - 9.25}" width="${m.halfW * 2}" height="18.5" rx="9.25"/>`
          : `<circle class="num" cx="${m.x}" cy="${m.y}" r="9.25"/>`
      return `<g class="mark ${m.selected ? 'selected' : ''}" data-point="${m.index}" data-mark-tiers="${esc(m.tiers.join(','))}" role="button" aria-label="${esc(badgeDescription(m))} · ${title(m.target)}" aria-pressed="${m.selected}" tabindex="0">${shape}<text x="${m.x}" y="${m.y + 3.7}" text-anchor="middle">${esc(m.label)}</text></g>`
    })
    .join('')}
  </svg>`
}
