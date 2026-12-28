import { bench } from '../lib/local.mjs'
import { catalogFromOrca, summary } from '../lib/catalog.mjs'
import { combineQuotas } from '../lib/quota.mjs'
import { bundledPricing } from '../lib/pricing.mjs'

export const now = Date.parse('2026-12-26T02:00:00Z')
export function model(id, efforts = ['low', 'medium', 'high', 'xhigh', 'max'], other = {}) {
  return { id, efforts: efforts.map((value) => ({ value })), ...other }
}
export const groups = [
  {
    agent: 'codex',
    models: [
      model('gpt-6.3-astra', ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'], {
        isDefault: true,
        defaultEffort: 'ultra'
      }),
      model('gpt-6.2-sol'),
      model('gpt-6.1-terra'),
      model('gpt-6-luna')
    ]
  },
  {
    agent: 'pi',
    models: [
      model('gateway/MiniMax-M4'),
      model('gateway/vendor/deepseek-v4.1-flash', ['low', 'high', 'max'], {
        isDefault: true,
        defaultEffort: 'high'
      })
    ]
  },
  {
    agent: 'antigravity',
    models: [
      model('gemini-4-neon', ['low', 'medium', 'high', 'xhigh'], {
        isDefault: true,
        defaultEffort: 'high'
      }),
      model('gemini-4-carbon', ['low', 'medium', 'high']),
      model('gemini-helium', ['low', 'medium', 'high', 'xhigh']),
      model('gemini-4-hydrogen', ['low', 'medium', 'high', 'xhigh']),
      model('claude-opus-5-5', ['low', 'medium', 'high'])
    ]
  }
]
export function row(id, remaining, kind = 'weekly', ts = now) {
  return {
    id,
    updatedAt: new Date(ts).toISOString(),
    windows: [{ kind, remainingPercent: remaining, resetAt: new Date(ts + 48 * 3600e3).toISOString() }]
  }
}
export function snapshot(c = 85, a = 77, ts = now) {
  return {
    providers: [
      row('codex', c, 'weekly', ts),
      row('antigravity', a, 'antigravity-quota-summary-gemini-weekly', ts),
      row('deepseek', 0, 'session', ts),
      row('minimax', 0, 'weekly', ts)
    ]
  }
}
export const custom = {
  bindings: { pi: 'unlimited' },
  fallback: { routine: true, hard: false },
  preferences: {
    routine: [{ agent: 'pi', model: 'gateway/MiniMax-M4', effort: 'max' }],
    hard: [
      { agent: 'codex', inherit: true },
      { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' }
    ]
  }
}
export function fixture({ catalog = groups, dashboard = snapshot(), config = {}, at = now } = {}) {
  const agents = catalogFromOrca(
    { agents: catalog.map((g) => ({ id: g.agent })) },
    catalog,
    bench,
    config.aliases
  )
  const quotas = combineQuotas(null, dashboard, at)
  for (const key of Object.keys(quotas))
    if (key.startsWith('claude:') && !quotas[key].observed) delete quotas[key]
  return {
    at,
    agents,
    counts: summary(agents),
    quotas,
    detectedPlans: {},
    calibration: {},
    calibrationStatus: 'prior',
    calibrationHint: null,
    pricingCatalog: bundledPricing,
    project: null,
    issues: [],
    config,
    revision: 'test'
  }
}
