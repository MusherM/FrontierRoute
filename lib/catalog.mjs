// 模型目录只信任 Orca 返回的启动 ID。展示名、描述和相似版本不参与自动配对。
const SUPPORTED = new Set([
  'codex',
  'claude',
  'claudecode',
  'claude-code',
  'dsh',
  'deepseek-harness',
  'deepseekharness',
  'antigravity',
  'agy',
  'pi',
  'opencode',
  'opencode2',
  'omp',
  'copilot',
  'cursor',
  'grok',
  'muse'
])
const EFFORTS = new Set([
  'off',
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
  'ultra',
  'persistent',
  'default'
])
export const validId = (s) => typeof s === 'string' && /^[a-z0-9][a-z0-9._+:/@-]{0,255}$/i.test(s)
const array = (a) => (Array.isArray(a) ? a : [])
const families = [
  ['gpt', /^gpt[-._ ]?\d/i, ['codex']],
  ['claude', /^claude(?:[-._ ]|$)/i, ['claude', 'claude-code', 'claudecode']],
  ['deepseek', /^deepseek(?:[-._ ]|$)/i, ['dsh', 'deepseek-harness', 'deepseekharness']],
  ['gemini', /^gemini(?:[-._ ]|$)/i, ['antigravity', 'agy']],
  ['minimax', /^minimax(?:[-._ ]|$)/i, ['minimax', 'minimax-code']],
  ['grok', /^grok(?:[-._ ]|$)/i, ['grok']],
  ['muse', /^muse(?:[-._ ]|$)/i, ['muse']]
]
const matchers = new WeakMap()
function index(bench) {
  if (!matchers.has(bench)) {
    const names = [...new Set(Object.values(bench.suites).flatMap((s) => s.rows.map((r) => r[0])))]
    const compiled = names.map((name) => {
      const pieces = name.split(/[ ._-]+/).map((s) => s.replace(/[.*+?^$()|[\]\\]/g, '\\$&'))
      return [name, new RegExp('^' + pieces.join('[ ._-]+') + '$', 'i')]
    })
    matchers.set(bench, compiled)
  }
  return matchers.get(bench)
}

export function identify(agent, id, bench, aliases = {}) {
  const leaf = id.split('/').at(-1)
  const alias = Object.hasOwn(aliases, agent + '/' + id) ? aliases[agent + '/' + id] : null
  const matches = index(bench).filter(([name, pattern]) => (alias ? name === alias : pattern.test(leaf)))
  const canonical = matches.length === 1 ? matches[0][0] : null
  const [family, , preferred] = families.find(([, pattern]) => pattern.test(canonical || leaf)) ?? [
    'other',
    null,
    []
  ]
  const reason = canonical
    ? null
    : /^deepseek[-._]v4[.-]1[-._]flash$/i.test(leaf)
      ? '网关未注明 1214 版本'
      : '快照缺少同版模型'
  return { canonical, family, native: preferred.includes(agent), reason, alias: !!alias }
}

export function catalogFromOrca(installed, groups, bench, aliases = {}) {
  const agents = []
  const seen = new Set()
  for (const a of array(installed?.agents)) {
    if (!validId(a?.id) || seen.has(a.id)) continue
    seen.add(a.id)
    const group = array(groups).find((g) => g?.agent === a.id)
    const ids = new Set(),
      models = []
    let invalid = 0
    for (const raw of array(group?.models)) {
      if (!validId(raw?.id) || ids.has(raw.id)) {
        invalid++
        continue
      }
      ids.add(raw.id)
      const efforts = [
        ...new Set(
          array(raw.efforts)
            .map((v) => (typeof v === 'string' ? v : v?.value))
            .filter((v) => EFFORTS.has(v))
        )
      ]
      const defaultEffort = efforts.includes(raw.defaultEffort) ? raw.defaultEffort : null
      const facts = identify(a.id, raw.id, bench, aliases)
      const requiresBinding =
        facts.alias ||
        group.origin === 'configured' ||
        raw.customProvider === true ||
        (typeof raw.provider === 'string' &&
          raw.provider !== a.id &&
          !(a.id === 'codex' && raw.provider === 'openai') &&
          !(['claude', 'claudecode', 'claude-code'].includes(a.id) && raw.provider === 'anthropic') &&
          !(['agy', 'antigravity'].includes(a.id) && raw.provider === 'google')) ||
        ['api', 'api-key', 'api_key', 'custom'].includes(raw.authType)
      models.push({
        id: raw.id,
        isDefault: raw.isDefault === true,
        defaultEffort,
        efforts,
        requiresBinding,
        ...facts
      })
    }
    agents.push({
      id: a.id,
      supported: SUPPORTED.has(a.id),
      default: a.default === true,
      origin: ['probe', 'live-session', 'cache', 'static', 'fallback', 'configured'].includes(group?.origin)
        ? group.origin
        : 'other',
      fetchedAt: Number.isSafeInteger(group?.fetchedAt) ? group.fetchedAt : null,
      invalid,
      models
    })
  }
  return agents
}

export function summary(agents) {
  const models = agents.flatMap((a) => a.models)
  return {
    agents: agents.length,
    models: models.length,
    matched: models.filter((m) => m.canonical).length,
    efforts: models.reduce((n, m) => n + m.efforts.length, 0)
  }
}
