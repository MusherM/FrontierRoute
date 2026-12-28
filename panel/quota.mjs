import { $, html, ask, label, notice, agentName, pricingSourceLabel } from './common.mjs'
import { t, isZh, locale, translateMessage } from './i18n.mjs'

const pools = [
  'auto',
  'unknown',
  'disabled',
  'create',
  'codex',
  'claude',
  'antigravity:gemini',
  'antigravity:3p',
  'minimax',
  'unlimited'
]
const poolName = (p) =>
  ({
    auto: t('自动识别或沿用上层绑定', 'Auto or inherit'),
    create: t('新建 API 预算', 'New API budget'),
    unknown: t('未知，等待绑定', 'Unlinked'),
    disabled: t('暂停使用', 'Disabled'),
    unlimited: t('不限额 / 无用量监控（可自定义价格）', 'Unlimited / unmetered')
  })[p] ?? label(p)

const priceLabel = () => t('实付价格比例（相对官方 API 标价 %）', 'Rate (% of API price)')
const clearPriceNotice = (scope) => t(`已清除 ${scope} 的自定义价格。`, `Cleared the price for ${scope}.`)
const clearPriceError = () =>
  t('清除失败，请刷新后重试。', 'Could not clear the price. Refresh and try again.')

function priceChips(id, key, values) {
  const labels = {
    0: t('0% 免费 $0', 'Free ($0)'),
    30: t('30% 三折', '30%'),
    50: t('50% 五折', '50%'),
    100: t('100% API 原价', 'Full price')
  }
  const buttons = values.map(
    (pct) => `<button type="button" class="chip" data-${key}="${pct}">${labels[pct]}</button>`
  )
  return `<div class="chips" id="${id}">${buttons.join('')}</div>`
}
function options(pairs, current) {
  return pairs
    .map(
      ([key, text]) =>
        `<option value="${html(key)}" ${key === current ? 'selected' : ''}>${html(text)}</option>`
    )
    .join('')
}
function select(id, title, opts, current) {
  return `<label>${html(title)}<select id="${id}">${options(opts, current)}</select></label>`
}
function input(id, title, value = '', placeholder = '', disabled = false) {
  return `<label>${html(title)}<input id="${id}" value="${html(value)}" placeholder="${html(placeholder)}" ${disabled ? 'disabled' : ''} maxlength="64"></label>`
}
const val = (id) => $(id).value.trim()
const numeric = (id) => (/^\d+(?:\.\d+)?$/.test(val(id)) ? Number(val(id)) : NaN)

function fields(budget = {}, id = '') {
  const kind = budget.feed?.startsWith('codexbar:') ? 'codexbar' : (budget.feed ?? 'manual')
  const sources = [
    ['manual', t('手动更新', 'Manual')],
    ['file', t('本地 balances.json', 'Local balances.json')],
    ['orca:deepseek', 'Orca · DeepSeek'],
    ['codexbar', t('CodexBar · 余额', 'CodexBar balance')]
  ]
  const units = [
    ['USD', t('美元 (USD)', 'USD ($)')],
    ['CNY', t('人民币 (CNY)', 'CNY (¥)')],
    ['credits', t('积分', 'Credits')],
    ['requests', t('请求次数', 'Requests')],
    ['tokens', t('Token 数', 'Tokens')]
  ]
  $('budgetForm').innerHTML =
    input('budgetKey', t('预算名称', 'Budget name'), id, 'team-api', !!id) +
    select('feed', t('余额来源', 'Balance source'), sources, kind) +
    '<div id="providerField">' +
    input(
      'provider',
      t('CodexBar 供应商 ID', 'CodexBar provider ID'),
      kind === 'codexbar' ? budget.feed.split(':')[1] : ''
    ) +
    '</div>' +
    '<div class="pair">' +
    select('unit', t('单位', 'Unit'), units, budget.unit ?? 'USD') +
    input('limit', t('预算总额', 'Budget limit'), budget.limit, '100') +
    '</div>' +
    '<div class="pair">' +
    input('perJob', t('每项预留', 'Reserve per task'), budget.perJob, '2') +
    input('ttl', t('有效分钟数', 'Valid for (min)'), budget.ttlMinutes ?? 60) +
    '</div>' +
    '<div id="remainingField">' +
    input('remaining', t('当前余额', 'Current balance'), budget.remaining, '25') +
    '</div><p id="feedNote" class="tiny"></p>' +
    `<p class="tiny">${t('同名预算跨模型共享，每项预留只用于同一批试排。余额由所选来源更新。', 'Models share budgets by name. The reserve applies only within a batch. The selected source updates the balance.')}</p>`
  function setSource() {
    const kind = val('feed')
    $('providerField').hidden = kind !== 'codexbar'
    $('remainingField').hidden = kind !== 'manual'
    $('feedNote').textContent =
      kind === 'file'
        ? t(
            '从 ~/.config/frontier-route/balances.json 读取同名余额与时间。',
            'Reads the balance and timestamp for this budget from ~/.config/frontier-route/balances.json.'
          )
        : kind === 'manual'
          ? t('保存时记录更新时间。', 'Saving records the update time.')
          : t(
              '仅绑定同一账号和币种。供应商读数最多使用 10 分钟。',
              'Match the billing account and currency. Provider balances expire after 10 minutes.'
            )
    for (const opt of $('unit').options)
      opt.disabled = kind === 'orca:deepseek' && !['USD', 'CNY'].includes(opt.value)
    if ($('unit').selectedOptions[0]?.disabled) $('unit').value = 'USD'
  }
  $('feed').onchange = setSource
  setSource()
}

function ancestorScopeFactor(scopeKey, scopes = {}) {
  const parts = scopeKey.split('/')
  const agent = parts[0]
  const candidates = []
  const rest = parts.slice(1)
  if (rest.at(-1) === '*') rest.pop()
  while (rest.length > 1) {
    rest.pop()
    candidates.push(agent + '/' + rest.join('/') + '/*')
  }
  if (scopeKey !== agent) candidates.push(agent)
  for (const k of candidates) {
    if (Object.hasOwn(scopes, k) && Number.isFinite(scopes[k]?.factor)) return scopes[k].factor
  }
  return null
}

function request(data, key, selected) {
  const change = { scope: key, pool: selected, revision: data.policy.revision }
  if (selected === 'unlimited' && $('unlimitedFactorPct')) {
    const rawPct = val('unlimitedFactorPct')
    const pct = rawPct === '' ? 0 : Number(rawPct)
    if (!Number.isFinite(pct) || pct < 0 || pct > 10000)
      throw new Error(
        t(
          '实付价格比例须为 0 到 10000 之间的百分数（0 = $0 免费，100 = API 原价）。',
          'Enter a percentage from 0 to 10,000. Use 0 for free or 100 for the full API price.'
        )
      )
    const factor = Number((pct / 100).toPrecision(6))
    const parentFactor = ancestorScopeFactor(key, data.policy.pricing?.scopes ?? {})
    change.factor = factor === 0 && (parentFactor == null || parentFactor === 0) ? null : factor
    return change
  }
  if (selected !== 'create' && !$('editBudget')?.checked) return change
  const name = val('budgetKey')
  if (
    !/^[a-z0-9][a-z0-9_-]{0,39}$/i.test(name) ||
    (selected === 'create' && Object.hasOwn(data.policy.budgets, name))
  )
    throw new Error(
      t(
        '预算名称须唯一，可用 1 至 40 个字母、数字、下划线和连字符。',
        'Use a unique name of 1–40 letters, digits, underscores or hyphens. Start with a letter or digit.'
      )
    )
  let feed = val('feed')
  if (feed === 'codexbar') {
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(val('provider')))
      throw new Error(t('请填写有效的供应商 ID。', 'Enter a valid provider ID.'))
    feed += ':' + val('provider')
  }
  const limit = numeric('limit'),
    perJob = numeric('perJob'),
    ttlMinutes = numeric('ttl'),
    unit = val('unit'),
    remaining = numeric('remaining')
  const values = [limit, perJob, ...(feed === 'manual' ? [remaining] : [])]
  if (
    !values.every((v) => Number.isFinite(v) && v >= 0) ||
    !limit ||
    !perJob ||
    perJob > limit ||
    !Number.isSafeInteger(ttlMinutes) ||
    ttlMinutes < 1 ||
    ttlMinutes > 43200 ||
    (feed === 'manual' && remaining > limit) ||
    (['tokens', 'requests'].includes(unit) && !values.every(Number.isSafeInteger))
  )
    throw new Error(
      t(
        '请检查预算、每项预留、余额和有效分钟数。请求次数与 token 需为整数。',
        'Check the budget, reserve, balance and expiry time. Use whole numbers for requests and tokens.'
      )
    )
  const budget = { feed, unit, limit, perJob, ttlMinutes }
  if (feed === 'manual') {
    budget.remaining = remaining
    const old = data.policy.budgets[name]?.resetAt
    if (old && new Date(old).getTime() > Date.now()) budget.resetAt = old
  }
  return { ...change, pool: 'budget:' + name, budget }
}

export function setupBindings(refresh) {
  let selectedAgent = '',
    key = '',
    selectedPricingPool = '',
    selectedPriceScope = ''

  return (data) => {
    const root = $('quota')
    const agents = data.inventory.agents.filter((a) => a.models.length)
    if (!agents.length) {
      root.innerHTML = `<p class="minor">${t('没有可用模型，请刷新后重试。', 'No models available. Refresh and try again.')}</p>`
      return
    }
    const current =
      agents.find((a) => a.id === selectedAgent) ??
      agents.find((a) => a.models.some((m) => m.pool === 'unknown')) ??
      agents[0]
    const { bindings, budgets, pricing: pricingPolicy = {} } = data.policy
    const scopeOverrides = pricingPolicy.scopes ?? {}
    const pricingInfo = data.pricing ?? { pools: {}, catalog: {} }

    const allScopes = []
    const seenScopes = new Set()
    const addScope = (s, text) => {
      if (seenScopes.has(s)) return
      seenScopes.add(s)
      allScopes.push([s, text])
    }
    for (const a of agents) {
      addScope(a.id, `${agentName(a.id)} (${a.id}) · ${t('全部模型', 'All models')}`)
      const prefixes = new Set()
      for (const m of a.models) {
        const parts = m.id.split('/')
        while (parts.length > 1) {
          parts.pop()
          prefixes.add(a.id + '/' + parts.join('/') + '/*')
        }
      }
      for (const p of prefixes) addScope(p, p)
      for (const m of a.models) addScope(a.id + '/' + m.id, a.id + '/' + m.id)
    }
    for (const s of Object.keys(scopeOverrides)) addScope(s, s + t('（已保存覆写）', ' (saved rate)'))
    if (!seenScopes.has(selectedPriceScope)) {
      selectedPriceScope =
        Object.keys(scopeOverrides)[0] ??
        allScopes.find(([s]) => s.startsWith('pi/'))?.[0] ??
        allScopes[0]?.[0] ??
        ''
    }

    const configurablePools = [
      ...Object.keys(pricingInfo.pools).filter((p) => p !== 'unlimited'),
      ...Object.keys(pricingInfo.catalog).filter((p) => !Object.hasOwn(pricingInfo.pools, p))
    ]
    if (!configurablePools.includes(selectedPricingPool)) {
      selectedPricingPool =
        configurablePools.find((p) => Object.hasOwn(pricingInfo.pools, p)) ?? configurablePools[0] ?? ''
    }

    const activeScopeRows = Object.entries(scopeOverrides)
      .map(([s, def]) => {
        const rate =
          def.factor === 0
            ? t('$0（免费 / 0%）', '$0 (free)')
            : Math.abs(def.factor - 1) < 1e-6
              ? t('100%（官方 API 原价）', '100% (full API price)')
              : Number((def.factor * 100).toFixed(2)) + t('% 折算', '% of API price')
        return `<div class="scope-row"><div><code>${html(s)}</code><div class="tiny">${html(rate)}</div></div><button type="button" class="reset-tier" data-clear-scope="${html(s)}">${t('清除', 'Clear')}</button></div>`
      })
      .join('')

    root.innerHTML =
      `<h2>${t('额度绑定', 'Quota links')}</h2>` +
      `<p class="minor">${t(
        '优先使用完整模型 ID，其次是最长网关路径，最后是整个 harness。没有自动查用量接口的 API 可选「不限额 / 无用量监控」并自定义实付价格比例。未知额度会暂停自动使用。',
        'The model ID takes priority, followed by the longest gateway path and the harness. Auto routing skips unknown quotas. For unmetered APIs, choose Unlimited / unmetered and set a rate.'
      )}</p>` +
      select(
        'agent',
        'Harness',
        agents.map((a) => [a.id, agentName(a.id)]),
        current.id
      ) +
      '<div id="paths"></div><div id="poolPicker"></div><div id="budget"></div><div id="bindError" class="warn" hidden></div>' +
      `<button id="bind" class="btn primary">${t('保存绑定并重新试排', 'Save link and preview')}</button>` +
      `<p class="tiny">${t(
        '只更新 ~/.config/frontier-route/policy.json。选择自动识别可清除本范围的覆盖。绑定前请确认实际计费账号。',
        'Check the billing account before linking. Choose Auto to clear this link. Changes apply only to ~/.config/frontier-route/policy.json.'
      )}</p>` +
      `<div class="section-sep"><h2>${t('订阅套餐与价格校准', 'Plans and pricing')}</h2>` +
      (data.calibrationHint
        ? `<div class="note">${html(translateMessage(data.calibrationHint))}</div>`
        : '') +
      `<p class="minor">${t(
        '不同订阅档位与本机用量会影响实际折算价。未装 CodexBar 时自动使用内置先验（pricing.json），也可在此手动指定套餐等级或折算比例。',
        'Effective cost depends on your plan and local usage. Without CodexBar, estimates come from pricing.json. You can set your own plan or rate below.'
      )}</p>` +
      (configurablePools.length
        ? select(
            'pricingPool',
            t('订阅池 / 预算池', 'Subscription or budget'),
            configurablePools.map((p) => [p, label(p)]),
            selectedPricingPool
          ) +
          '<div id="pricingForm"></div><div id="pricingError" class="warn" hidden></div>' +
          `<div class="actions"><button id="savePricing" class="btn primary">${t('保存价格设置', 'Save pricing')}</button><button id="resetPricing" class="btn">${t('恢复默认', 'Reset')}</button></div>` +
          '<div id="calActions"></div>'
        : `<p class="tiny">${t('当前未检测到可配置折算价的付费池。', 'No paid pools available to configure.')}</p>`) +
      '</div>' +
      `<div class="section-sep"><h3>${t('按路径 / 单模型自定义价格', 'Custom rates by path or model')}</h3>` +
      `<p class="minor">${t(
        '可为 Pi 网关、OpenRouter、折扣中转站或单个模型设置价格。填 0 为 $0 免费，填 100 为官方 API 原价，填 30 为 3 折。比例同时适用于单题与整套基准。',
        'Set a rate for a gateway such as Pi or OpenRouter, or for one model. Enter 0 for free, 100 for the full API price or 30 to pay 30% of it. The rate applies to tasks and benchmark suites.'
      )}</p>` +
      select('priceScope', t('模型或路径范围', 'Model or path'), allScopes, selectedPriceScope) +
      priceChips('scopeChips', 'pct', [0, 30, 50, 100]) +
      input(
        'scopeFactorPct',
        priceLabel(),
        '',
        t('留空表示清除自定义，继承上层价格', 'Leave blank to inherit')
      ) +
      '<p id="scopePriceHint" class="tiny"></p>' +
      '<div id="scopeError" class="warn" hidden></div>' +
      `<div class="actions"><button id="saveScopePrice" class="btn primary">${t('保存路径价格', 'Save rate')}</button><button id="clearScopePrice" class="btn">${t('清除此项', 'Clear')}</button></div>` +
      (activeScopeRows
        ? `<div id="scopeList"><p class="tiny list-title" style="margin-top:10px">${t('已生效的自定义路径价格', 'Active custom rates')}</p>${activeScopeRows}</div>`
        : '') +
      '</div>'

    function loadPaths() {
      selectedAgent = val('agent')
      const a = agents.find((a) => a.id === selectedAgent)
      const paths = a.models.map((m) => a.id + '/' + m.id)
      const prefixes = new Set()
      for (const path of paths) {
        const parts = path.split('/')
        while (parts.length > 2) {
          parts.pop()
          prefixes.add(parts.join('/') + '/*')
        }
      }
      const all = [a.id, ...prefixes, ...paths]
      if (!all.includes(key)) key = a.id
      $('paths').innerHTML = select(
        'scope',
        t('绑定范围', 'Scope'),
        all.map((path) => [path, path === a.id ? path + t(' · 全部模型', ' · All models') : path]),
        key
      )
      $('scope').onchange = loadPools
      loadPools()
    }
    function loadPools() {
      key = val('scope')
      const a = agents.find((a) => a.id === selectedAgent)
      const affected = a.models.filter(
        (m) =>
          key === a.id ||
          (key.endsWith('/*') ? (a.id + '/' + m.id).startsWith(key.slice(0, -1)) : a.id + '/' + m.id === key)
      )
      const names = [...new Set(affected.map((m) => label(m.pool)))]
      const modelCount = t(
        `${affected.length} 个模型 · 当前使用 `,
        `${affected.length} ${affected.length === 1 ? 'model' : 'models'} · `
      )
      const offered = [
        ...pools.slice(0, 4),
        ...Object.keys(budgets).map((k) => 'budget:' + k),
        ...pools.slice(4)
      ]
      $('poolPicker').innerHTML =
        `<p class="tiny">${modelCount}${html(names.join(t('、', ', ')))}</p>` +
        select(
          'pool',
          t('额度池', 'Quota pool'),
          offered.map((p) => [p, poolName(p)]),
          bindings[key] ?? 'auto'
        )
      $('pool').onchange = loadBudget
      loadBudget()
    }
    function loadBudget() {
      const target = val('pool'),
        budget = target.startsWith('budget:') ? budgets[target.slice(7)] : null
      $('bindError').hidden = true
      const existingScope = scopeOverrides[key]
      const inheritedFactor = ancestorScopeFactor(key, scopeOverrides)
      const initialPct =
        existingScope?.factor != null
          ? Number((existingScope.factor * 100).toFixed(2))
          : inheritedFactor != null
            ? Number((inheritedFactor * 100).toFixed(2))
            : 0
      $('bind').disabled = target === (bindings[key] ?? 'auto')
      $('budget').innerHTML =
        (target === 'unlimited'
          ? priceChips('unlimitedChips', 'upct', [0, 50, 100]) +
            input(
              'unlimitedFactorPct',
              priceLabel(),
              String(initialPct),
              t('0 = $0 免费，100 = API 原价', '0 for free, 100 for full price')
            ) +
            `<p class="tiny">${t(
              '免费或无限包月填 0，图中计为 $0。按量或折扣 API 填 100 或实际支付比例。此绑定按填写的价格绘图，不会因余额读数过期而停用。',
              'Use 0 for free or unlimited plans. For paid APIs, enter 100 or the percentage you pay. The chart uses this rate even without recent balance data.'
            )}</p>`
          : '') +
        (budget
          ? `<label><input id="editBudget" type="checkbox">${t('更新这个共享预算', 'Edit this shared budget')}</label>`
          : '') +
        '<div id="budgetForm"></div>'
      if (target === 'unlimited') {
        const updateUnlimitedBtn = () => {
          const curStr = val('unlimitedFactorPct')
          const curNum = curStr === '' ? 0 : Number(curStr)
          const factorChanged = Number.isFinite(curNum) && Math.abs(curNum - initialPct) > 1e-6
          $('bind').disabled = target === (bindings[key] ?? 'auto') && !factorChanged
        }
        $('unlimitedFactorPct').oninput = updateUnlimitedBtn
        $('unlimitedChips').onclick = (e) => {
          const chip = e.target.closest('[data-upct]')
          if (!chip) return
          $('unlimitedFactorPct').value = chip.dataset.upct
          updateUnlimitedBtn()
        }
      }
      if (target === 'create') fields()
      if (budget)
        $('editBudget').onchange = () => {
          $('bind').disabled = !$('editBudget').checked && target === (bindings[key] ?? 'auto')
          if ($('editBudget').checked) fields(budget, target.slice(7))
          else $('budgetForm').innerHTML = ''
        }
    }
    $('agent').onchange = loadPaths
    loadPaths()

    $('bind').onclick = async () => {
      const submit = $('bind')
      const feedback = $('bindError')
      const fail = (text) => {
        submit.disabled = false
        feedback.hidden = false
        feedback.textContent = text
      }
      let inputData
      try {
        inputData = request(data, key, val('pool'))
      } catch (err) {
        fail(err.message)
        return
      }
      submit.disabled = true
      try {
        await ask('bind', inputData)
        await refresh()
        if ($('bind')) notice(t('本机绑定已保存。', 'Quota link saved.'), 'ok')
      } catch {
        fail(
          t(
            '保存失败。请检查策略、写入权限并刷新。',
            'Could not save. Check the policy and write permissions, then refresh.'
          )
        )
      }
    }

    if (configurablePools.length) {
      function loadPricingPool() {
        selectedPricingPool = val('pricingPool')
        const pool = selectedPricingPool
        const cat = pricingInfo.catalog[pool]
        const resolved = pricingInfo.pools[pool]
        const saved = pricingPolicy.pools?.[pool] ?? {}
        $('pricingError').hidden = true
        const statusText = resolved
          ? [
              t('当前折算 ', 'Rate ') + (resolved.factor * 100).toFixed(2) + '%',
              resolved.weeklyApiEquivUSD != null
                ? t('周等效 $', 'Weekly API capacity $') +
                  Math.round(resolved.weeklyApiEquivUSD).toLocaleString(locale)
                : '',
              pricingSourceLabel(resolved.source, resolved.observedPct),
              resolved.tierDetected ? t('已自动识别等级', 'Plan detected') : ''
            ]
              .filter(Boolean)
              .join(' · ')
          : t(
              '未在当前目录启用，保存后将在下次命中时生效。',
              'This pool is inactive. Saved rates apply the next time it is used.'
            )
        if (cat) {
          const defaultLabel = cat.tiers.find((tier) => tier.id === cat.defaultTier)?.label ?? cat.defaultTier
          const tierOpts = [
            ['auto', t('自动识别 / 默认', 'Auto / default') + ' (' + defaultLabel + ')'],
            ...cat.tiers.map((tier) => [tier.id, tier.label])
          ]
          $('pricingForm').innerHTML =
            `<p class="tiny">${html(statusText)}</p>` +
            select('tierSelect', t('订阅等级', 'Plan'), tierOpts, saved.tier ?? 'auto') +
            '<div class="pair">' +
            input(
              'monthlyUSD',
              t('自定义月费 (USD)', 'Monthly fee (USD)'),
              saved.monthlyUSD != null ? String(saved.monthlyUSD) : '',
              resolved?.monthlyUSD != null ? String(resolved.monthlyUSD) : t('留空按档位', 'Plan default')
            ) +
            input(
              'factorPct',
              t('自定义折算比例 (%)', 'Custom rate (%)'),
              saved.factor != null ? String(Number((saved.factor * 100).toFixed(2))) : '',
              t('留空自动计算', 'Auto')
            ) +
            `</div><p class="tiny">${t(
              '例如公司报销的有限订阅可填 0，实付单价为 $0，仍保留额度保护。折算比例留空则按套餐周费 ÷ 周等效 API 容量自动计算。',
              'For a reimbursed plan, enter 0 to show $0 while keeping quota limits. Leave the rate blank to divide the weekly fee by the weekly API capacity.'
            )}</p>`
        } else {
          $('pricingForm').innerHTML =
            `<p class="tiny">${html(statusText)}</p>` +
            input(
              'factorPct',
              t('API 折扣比例 (%)', 'Rate (% of API price)'),
              saved.factor != null ? String(Number((saved.factor * 100).toFixed(2))) : '',
              t('100（原价）', '100 (full price)')
            ) +
            `<p class="tiny">${t('默认 100% 即 API 标价。使用折扣网关或企业合约价时可填 30，表示实付 3 折。', 'The default is 100% of the API price. Enter 30 if your gateway or contract charges 30% of that price.')}</p>`
        }
        $('calActions').innerHTML =
          resolved?.observedPct > 0
            ? `<button id="clearCal" class="btn">${html(
                t(
                  `清除 ${label(pool)} 本机校准样本 (${resolved.observedPct}%)`,
                  `Clear ${label(pool)} samples (${resolved.observedPct}%)`
                )
              )}</button>`
            : ''
        if ($('clearCal')) {
          $('clearCal').onclick = async () => {
            $('clearCal').disabled = true
            try {
              await ask('clearCalibration', { pool })
              await refresh()
              notice(t('已清除该池的本机校准缓存。', 'Local calibration data cleared for this pool.'), 'ok')
            } catch {
              notice(t('清除校准缓存失败。', 'Could not clear calibration data.'), 'warn')
            }
          }
        }
      }

      $('pricingPool').onchange = loadPricingPool
      loadPricingPool()

      $('savePricing').onclick = async () => {
        const feedback = $('pricingError')
        feedback.hidden = true
        const pool = selectedPricingPool
        const cat = pricingInfo.catalog[pool]
        const payload = { revision: data.policy.revision, pool }
        if (cat) {
          const tier = val('tierSelect')
          if (tier !== 'auto') payload.tier = tier
          const mStr = val('monthlyUSD')
          if (mStr) {
            const m = Number(mStr)
            if (!Number.isFinite(m) || m < 0 || m > 100000) {
              feedback.hidden = false
              feedback.textContent = t(
                '月费须为 0 到 100000 的数字。',
                'Enter a monthly fee from $0 to $100,000.'
              )
              return
            }
            payload.monthlyUSD = m
          }
        }
        const fStr = val('factorPct')
        if (fStr) {
          const pct = Number(fStr)
          if (!Number.isFinite(pct) || pct < 0 || pct > 10000) {
            feedback.hidden = false
            feedback.textContent = t(
              '折算比例须为 0 到 10000 之间的百分数。',
              'Enter a rate from 0% to 10,000%.'
            )
            return
          }
          payload.factor = Number((pct / 100).toPrecision(6))
        }
        $('savePricing').disabled = true
        try {
          await ask('pricing', payload)
          await refresh()
          notice(t('套餐与价格折算已保存。', 'Plan and pricing saved.'), 'ok')
        } catch {
          $('savePricing').disabled = false
          feedback.hidden = false
          feedback.textContent = t('保存失败，请刷新后重试。', 'Could not save. Refresh and try again.')
        }
      }

      $('resetPricing').onclick = async () => {
        $('resetPricing').disabled = true
        try {
          await ask('pricing', { revision: data.policy.revision, pool: selectedPricingPool, clear: true })
          await refresh(true)
          notice(t('已恢复该池的默认折算配置。', 'Default pricing restored for this pool.'), 'ok')
        } catch {
          $('resetPricing').disabled = false
          notice(t('恢复失败，请刷新后重试。', 'Could not reset pricing. Refresh and try again.'), 'warn')
        }
      }
    }

    function loadScopePrice() {
      selectedPriceScope = val('priceScope')
      const saved = scopeOverrides[selectedPriceScope]
      const parent = ancestorScopeFactor(selectedPriceScope, scopeOverrides)
      $('scopeError').hidden = true
      const savedPct = saved?.factor != null ? String(Number((saved.factor * 100).toFixed(2))) : ''
      $('scopeFactorPct').value = savedPct
      $('clearScopePrice').disabled = saved == null
      const hint = $('scopePriceHint')
      if (saved?.factor != null) {
        hint.textContent = t(
          `当前自定义价格为 ${savedPct}%，覆盖所属池的默认折算价。`,
          `The custom rate of ${savedPct}% overrides the pool rate.`
        )
      } else if (parent != null) {
        const parentPct = Number((parent * 100).toFixed(2))
        hint.textContent = t(
          `当前继承上层自定义价格 ${parentPct}%。填写新比例可单独覆盖此路径。`,
          `This path inherits ${parentPct}% from its parent. Enter a rate to override it.`
        )
      } else {
        hint.textContent = t(
          '当前未单独覆写，继承所属额度池折算价（不限额池默认为 0% / $0）。',
          'Uses the pool rate. Unlimited pools default to 0% ($0).'
        )
      }
    }
    $('priceScope').onchange = loadScopePrice
    loadScopePrice()

    $('scopeChips').onclick = (e) => {
      const chip = e.target.closest('[data-pct]')
      if (!chip) return
      $('scopeFactorPct').value = chip.dataset.pct
      $('scopeError').hidden = true
    }

    $('saveScopePrice').onclick = async () => {
      const feedback = $('scopeError')
      feedback.hidden = true
      const rawStr = val('scopeFactorPct')
      let factor = null
      if (rawStr !== '') {
        const pct = Number(rawStr)
        if (!Number.isFinite(pct) || pct < 0 || pct > 10000) {
          feedback.hidden = false
          feedback.textContent = t(
            '比例须为 0 到 10000 之间的百分数（0 = $0，100 = API 原价）。',
            'Enter a percentage from 0 to 10,000. Use 0 for free or 100 for the full API price.'
          )
          return
        }
        factor = Number((pct / 100).toPrecision(6))
      }
      $('saveScopePrice').disabled = true
      try {
        await ask('pricing', { revision: data.policy.revision, scope: selectedPriceScope, factor })
        await refresh(false)
        if (factor == null) notice(clearPriceNotice(selectedPriceScope), 'ok')
        else {
          const pct = Number((factor * 100).toFixed(2))
          notice(
            t(
              `已将 ${selectedPriceScope} 设为 ${pct}% 折算价。`,
              `Set ${selectedPriceScope} to ${pct}% of the API price.`
            ),
            'ok'
          )
        }
      } catch (err) {
        $('saveScopePrice').disabled = false
        feedback.hidden = false
        const message = err?.message && translateMessage(err.message)
        feedback.textContent =
          message && (isZh || !/\p{Script=Han}/u.test(message))
            ? message
            : t('保存路径价格失败，请刷新后重试。', 'Could not save the rate. Refresh and try again.')
      }
    }

    $('clearScopePrice').onclick = async () => {
      $('clearScopePrice').disabled = true
      try {
        await ask('pricing', { revision: data.policy.revision, scope: selectedPriceScope, factor: null })
        await refresh(false)
        notice(clearPriceNotice(selectedPriceScope), 'ok')
      } catch {
        $('clearScopePrice').disabled = false
        notice(clearPriceError(), 'warn')
      }
    }

    if ($('scopeList')) {
      $('scopeList').onclick = async (e) => {
        const btn = e.target.closest('[data-clear-scope]')
        if (!btn) return
        const targetScope = btn.dataset.clearScope
        btn.disabled = true
        try {
          await ask('pricing', { revision: data.policy.revision, scope: targetScope, factor: null })
          await refresh(false)
          notice(clearPriceNotice(targetScope), 'ok')
        } catch {
          btn.disabled = false
          notice(clearPriceError(), 'warn')
        }
      }
    }
  }
}
