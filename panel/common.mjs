export const $ = (id) => document.getElementById(id)
export const html = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
  )
export const ask = (name, input) => window.orca.plugin.request('route.' + name, input, { timeoutMs: 45000 })
export const cost = (n) => {
  if (n == null) return '缺测'
  if (n === 0) return '$0'
  if (n >= 100) return '$' + Number(n.toFixed(1))
  if (n >= 1) return '$' + Number(n.toFixed(2))
  if (n >= 0.01) return '$' + Number(n.toFixed(3))
  return '$' + Number(n.toPrecision(2))
}
export const levels = { easy: '简单', medium: '中等', routine: '中等', hard: '困难' }
export const tierShort = { easy: '简', medium: '中', hard: '难' }
export const tierOrder = ['easy', 'medium', 'hard']
export const suites = { general: '综合', code: '代码', terminal: '终端', reasoning: '推理' }
export const roles = { economy: '经济', balanced: '均衡', quality: '高分', only: '可用' }
export const viewNames = { effective: '套餐折算价', scarcity: '套餐折算价', api: 'API 原价' }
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
  if (tier === 'hard') return '困难档须 ≥ 中等档（不能选在中等档左侧或更低分）；如需下移请先调整中等档。'
  if (tier === 'easy') return '简单档须 ≤ 中等档（不能选在中等档右侧或更高分）；如需上移请先调整中等档。'
  return '中等档须介于简单档与困难档之间（费用与得分均须满足 简单 ≤ 中等 ≤ 困难）。'
}
export const pricingSourceLabel = (source, observedPct = 0) =>
  ({
    unlimited: '无限 $0',
    calibrated: observedPct ? '本机校准 ' + observedPct + '%' : '本机校准',
    override: '自定义折算',
    prior: '套餐先验',
    api: 'API 原价'
  })[source] ?? ''
export const label = (pool) =>
  ({
    codex: 'Codex',
    claude: 'Claude Code',
    minimax: 'MiniMax',
    'antigravity:gemini': 'Antigravity · Gemini',
    'antigravity:3p': 'Antigravity · 第三方',
    unlimited: '不限额 / 无用量监控',
    disabled: '已停用',
    unknown: '待绑定'
  })[pool] ?? pool.replace(/^budget:/, '预算 · ')
export const billing = (key) =>
  ({ inferred: '原生推断', explicit: '显式绑定', unbound: '待绑定' })[key] ?? ''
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
