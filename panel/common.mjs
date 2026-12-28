import { localized, t } from './i18n.mjs'

export const $ = (id) => document.getElementById(id)
export const html = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  )
export const ask = (name, input) => window.orca.plugin.request('route.' + name, input, { timeoutMs: 45000 })
export const cost = (n) => {
  if (n == null) return t('缺测', 'N/A')
  if (n === 0) return '$0'
  if (n >= 100) return '$' + Number(n.toFixed(1))
  if (n >= 1) return '$' + Number(n.toFixed(2))
  if (n >= 0.01) return '$' + Number(n.toFixed(3))
  return '$' + Number(n.toPrecision(2))
}
export const levels = localized(
  { easy: '简单', medium: '中等', routine: '中等', hard: '困难' },
  { easy: 'Easy', medium: 'Medium', routine: 'Medium', hard: 'Hard' }
)
export const tierShort = localized(
  { easy: '简', medium: '中', hard: '难' },
  { easy: 'E', medium: 'M', hard: 'H' }
)
export const tierOrder = ['easy', 'medium', 'hard']
export const suites = localized(
  { general: '综合', code: '代码', terminal: '终端', reasoning: '推理' },
  { general: 'General', code: 'Code', terminal: 'Terminal', reasoning: 'Reasoning' }
)
export const roles = localized(
  { economy: '经济', balanced: '均衡', quality: '高分', only: '可用' },
  { economy: 'Economy', balanced: 'Balanced', quality: 'Top score', only: 'Available' }
)
export const viewNames = localized(
  { effective: '套餐折算价', scarcity: '套餐折算价', api: 'API 原价' },
  { effective: 'Effective cost', scarcity: 'Effective cost', api: 'API price' }
)
export const routeKey = (p) => [p?.agent, p?.model, p?.effort || 'default'].join('|')
export function tierOrderOk(low, high) {
  if (!low || !high) return true
  if (low.agent && high.agent && routeKey(low) === routeKey(high)) return true
  if (low.cost == null || high.cost == null || low.score == null || high.score == null) return true
  return low.cost <= high.cost + 1e-9 && low.score <= high.score + 1e-9
}
export function canAssignTier(point, tier, tiers) {
  if (!point || !point.eligible) return false
  const easy = tiers?.easy?.route ?? null
  const medium = tiers?.medium?.route ?? null
  const hard = tiers?.hard?.route ?? null
  if (tier === 'easy') return tierOrderOk(point, medium) && tierOrderOk(point, hard)
  if (tier === 'hard') return tierOrderOk(easy, point) && tierOrderOk(medium, point)
  return tierOrderOk(easy, point) && tierOrderOk(point, hard)
}
export function tierOrderError(tier) {
  if (tier === 'hard')
    return t(
      '困难档须 ≥ 中等档（不能选在中等档左侧或更低分）；如需下移请先调整中等档。',
      'Hard must match or exceed Medium in both cost and score. To go lower, adjust Medium first.'
    )
  if (tier === 'easy')
    return t(
      '简单档须 ≤ 中等档（不能选在中等档右侧或更高分）；如需上移请先调整中等档。',
      'Easy must stay at or below Medium in both cost and score. To go higher, adjust Medium first.'
    )
  return t(
    '中等档须介于简单档与困难档之间（费用与得分均须满足 简单 ≤ 中等 ≤ 困难）。',
    'Keep Medium between Easy and Hard in both cost and score. Tiers can share a model.'
  )
}
export const pricingSourceLabel = (source, observedPct = 0) =>
  ({
    unlimited: t('无限 $0', '$0 unlimited'),
    calibrated: observedPct
      ? t(`本机校准 ${observedPct}%`, `Calibrated (${observedPct}%)`)
      : t('本机校准', 'Calibrated'),
    override: t('自定义折算', 'Custom rate'),
    prior: t('套餐先验', 'Plan estimate'),
    api: t('API 原价', 'API price')
  })[source] ?? ''
export const label = (pool) =>
  ({
    codex: 'Codex',
    claude: 'Claude Code',
    minimax: 'MiniMax',
    'antigravity:gemini': 'Antigravity · Gemini',
    'antigravity:3p': t('Antigravity · 第三方', 'Antigravity · Third party'),
    unlimited: t('不限额 / 无用量监控', 'Unlimited / unmetered'),
    disabled: t('已停用', 'Disabled'),
    unknown: t('待绑定', 'Unlinked')
  })[pool] ?? pool.replace(/^budget:/, t('预算 · ', 'Budget · '))
export const billing = (key) =>
  ({
    inferred: t('原生推断', 'Auto-detected'),
    explicit: t('显式绑定', 'Linked'),
    unbound: t('待绑定', 'Unlinked')
  })[key] ?? ''
export const agentName = (k) =>
  ({
    pi: 'Pi',
    antigravity: 'Antigravity',
    codex: 'Codex',
    claude: 'Claude Code',
    dsh: 'DeepSeek Harness'
  })[k] ?? k
export const summary = (name, body) =>
  `<details><summary>${html(name)}<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><path d="m3 6 5 5 5-5"/></svg></summary>${body}</details>`
export function notice(text = '', kind = '') {
  $('notice').textContent = text
  $('notice').className = kind
  $('notice').hidden = !text
}
