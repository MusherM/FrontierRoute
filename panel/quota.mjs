import { $, html, ask, label, notice, agentName, pricingSourceLabel } from './common.mjs'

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
    auto: '自动识别或沿用上层绑定',
    create: '新建 API 预算',
    unknown: '未知，等待绑定',
    disabled: '暂停使用',
    unlimited: '不限额 / 无用量监控（可自定义价格）'
  })[p] ?? label(p)
const sources = {
  manual: '手动更新',
  file: '本地 balances.json',
  'orca:deepseek': 'Orca · DeepSeek',
  codexbar: 'CodexBar · 余额'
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
  const units = ['USD', 'CNY', 'credits', 'requests', 'tokens']
  $('budgetForm').innerHTML =
    input('budgetKey', '预算名称', id, 'team-api', !!id) +
    select('feed', '余额来源', Object.entries(sources), kind) +
    '<div id="providerField">' +
    input('provider', 'CodexBar 供应商 ID', kind === 'codexbar' ? budget.feed.split(':')[1] : '') +
    '</div>' +
    '<div class="pair">' +
    select(
      'unit',
      '单位',
      units.map((u) => [u, u]),
      budget.unit ?? 'USD'
    ) +
    input('limit', '预算总额', budget.limit, '100') +
    '</div>' +
    '<div class="pair">' +
    input('perJob', '每项预留', budget.perJob, '2') +
    input('ttl', '有效分钟数', budget.ttlMinutes ?? 60) +
    '</div>' +
    '<div id="remainingField">' +
    input('remaining', '当前余额', budget.remaining, '25') +
    '</div><p id="feedNote" class="tiny"></p>' +
    '<p class="tiny">同名预算跨模型共享，每项预留只用于同一批试排。余额由所选来源更新。</p>'
  function setSource() {
    const kind = val('feed')
    $('providerField').hidden = kind !== 'codexbar'
    $('remainingField').hidden = kind !== 'manual'
    $('feedNote').textContent =
      kind === 'file'
        ? '从 ~/.config/frontier-route/balances.json 读取同名余额与时间。'
        : kind === 'manual'
          ? '保存时记录更新时间。'
          : '仅绑定同一账号和币种。供应商读数最多使用 10 分钟。'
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
      throw new Error('实付价格比例须为 0 到 10000 之间的百分数（0 = $0 免费，100 = API 原价）。')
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
    throw new Error('预算名称须唯一，可用 1 至 40 个字母、数字、下划线和连字符。')
  let feed = val('feed')
  if (feed === 'codexbar') {
    if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(val('provider'))) throw new Error('请填写有效的供应商 ID。')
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
    throw new Error('请检查预算、每项预留、余额和有效分钟数。任务数与 token 需为整数。')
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
      root.innerHTML = '<p class="minor">没有可用模型，请刷新后重试。</p>'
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
      addScope(a.id, `${agentName(a.id)} (${a.id}) · 全部模型`)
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
    for (const s of Object.keys(scopeOverrides)) addScope(s, s + '（已保存覆写）')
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
      .map(
        ([s, def]) =>
          `<div class="scope-row"><div><code>${html(s)}</code><div class="tiny">${def.factor === 0 ? '$0（免费 / 0%）' : Math.abs(def.factor - 1) < 1e-6 ? '100%（官方 API 原价）' : Number((def.factor * 100).toFixed(2)) + '% 折算'}</div></div><button type="button" class="reset-tier" data-clear-scope="${html(s)}">清除</button></div>`
      )
      .join('')

    root.innerHTML =
      '<h2>额度绑定</h2><p class="minor">优先使用完整模型 ID，其次是最长网关路径，最后是整个 harness。没有自动查用量接口的 API 可选「不限额 / 无用量监控」并自定义实付价格比例；未知额度会暂停自动使用。</p>' +
      select(
        'agent',
        'Harness',
        agents.map((a) => [a.id, agentName(a.id)]),
        current.id
      ) +
      '<div id="paths"></div><div id="poolPicker"></div><div id="budget"></div><div id="bindError" class="warn" hidden></div>' +
      '<button id="bind" class="btn primary">保存绑定并重新试排</button><p class="tiny">只更新 ~/.config/frontier-route/policy.json。选择自动识别可清除本范围的覆盖。绑定前请确认实际计费账号。</p>' +
      '<div class="section-sep"><h2>订阅套餐与价格校准</h2>' +
      (data.calibrationHint ? `<div class="note">${html(data.calibrationHint)}</div>` : '') +
      '<p class="minor">不同订阅档位与本机用量会影响实际折算价。未装 CodexBar 时自动使用内置先验（pricing.json），也可在此手动指定套餐等级或折算比例。</p>' +
      (configurablePools.length
        ? select(
            'pricingPool',
            '订阅池 / 预算池',
            configurablePools.map((p) => [p, label(p)]),
            selectedPricingPool
          ) +
          '<div id="pricingForm"></div><div id="pricingError" class="warn" hidden></div>' +
          '<div class="actions"><button id="savePricing" class="btn primary">保存价格设置</button><button id="resetPricing" class="btn">恢复默认</button></div>' +
          '<div id="calActions"></div>'
        : '<p class="tiny">当前未检测到可配置折算价的付费池。</p>') +
      '</div>' +
      '<div class="section-sep"><h3>按路径 / 单模型自定义价格</h3>' +
      '<p class="minor">适用于无用量查询 API（如 Pi 网关、OpenRouter、折扣中转站）或单模型单独调价：填 0 为 $0 免费，填 100 为官方 API 原价，填 30 为 3 折。按比例配置可自动同时适配单题与整套基准。</p>' +
      select('priceScope', '模型或路径范围', allScopes, selectedPriceScope) +
      '<div class="chips" id="scopeChips"><button type="button" class="chip" data-pct="0">0% 免费 $0</button><button type="button" class="chip" data-pct="30">30% 三折</button><button type="button" class="chip" data-pct="50">50% 五折</button><button type="button" class="chip" data-pct="100">100% API 原价</button></div>' +
      input('scopeFactorPct', '实付价格比例（相对官方 API 标价 %）', '', '留空表示清除自定义，继承额度池') +
      '<p id="scopePriceHint" class="tiny"></p>' +
      '<div id="scopeError" class="warn" hidden></div>' +
      '<div class="actions"><button id="saveScopePrice" class="btn primary">保存路径价格</button><button id="clearScopePrice" class="btn">清除此项</button></div>' +
      (activeScopeRows ? `<div id="scopeList"><p class="tiny list-title" style="margin-top:10px">已生效的自定义路径价格</p>${activeScopeRows}</div>` : '') +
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
        '绑定范围',
        all.map((path) => [path, path === a.id ? path + ' · 全部模型' : path]),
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
          (key.endsWith('/*')
            ? (a.id + '/' + m.id).startsWith(key.slice(0, -1))
            : a.id + '/' + m.id === key)
      )
      const names = [...new Set(affected.map((m) => label(m.pool)))]
      const offered = [
        ...pools.slice(0, 4),
        ...Object.keys(budgets).map((k) => 'budget:' + k),
        ...pools.slice(4)
      ]
      $('poolPicker').innerHTML =
        `<p class="tiny">${affected.length} 个模型 · 当前使用 ${html(names.join('、'))}</p>` +
        select(
          'pool',
          '额度池',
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
          ? '<div class="chips" id="unlimitedChips"><button type="button" class="chip" data-upct="0">0% 免费 $0</button><button type="button" class="chip" data-upct="50">50% 五折</button><button type="button" class="chip" data-upct="100">100% API 原价</button></div>' +
            input('unlimitedFactorPct', '实付价格比例（相对官方 API 标价 %）', String(initialPct), '0 = $0 免费，100 = API 原价') +
            '<p class="tiny">免费/无限包月填 0（在前沿图左侧计 $0）；无用量查询接口的按量/折扣 API 填 100 或实际折扣比例，不因 TTL 过期停用并按真实折算价排布前沿。</p>'
          : '') +
        (budget ? '<label><input id="editBudget" type="checkbox">更新这个共享预算</label>' : '') +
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
        if ($('bind')) notice('本机绑定已保存。', 'ok')
      } catch {
        fail('保存失败。请检查策略、写入权限并刷新。')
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
          ? `当前折算 ${(resolved.factor * 100).toFixed(2)}%${resolved.weeklyApiEquivUSD != null ? ' · 周等效 $' + Math.round(resolved.weeklyApiEquivUSD) : ''} · ${pricingSourceLabel(resolved.source, resolved.observedPct)}${resolved.tierDetected ? '（已自动识别等级）' : ''}`
          : '未在当前目录启用，保存后将在下次命中时生效。'
        if (cat) {
          const tierOpts = [
            ['auto', '自动识别 / 默认 (' + cat.tiers.find((t) => t.id === cat.defaultTier)?.label + ')'],
            ...cat.tiers.map((t) => [t.id, t.label])
          ]
          $('pricingForm').innerHTML =
            `<p class="tiny">${html(statusText)}</p>` +
            select('tierSelect', '订阅等级', tierOpts, saved.tier ?? 'auto') +
            '<div class="pair">' +
            input(
              'monthlyUSD',
              '自定义月费 (USD)',
              saved.monthlyUSD != null ? String(saved.monthlyUSD) : '',
              resolved?.monthlyUSD != null ? String(resolved.monthlyUSD) : '留空按档位'
            ) +
            input(
              'factorPct',
              '自定义折算比例 (%)',
              saved.factor != null ? String(Number((saved.factor * 100).toFixed(2))) : '',
              '留空自动计算'
            ) +
            '</div><p class="tiny">例如公司报销的有限订阅可填 0（保留有限额度保护，仅将实付单价设为 $0）。留空则按套餐费 ÷ 周等效容量自动折算。</p>'
        } else {
          $('pricingForm').innerHTML =
            `<p class="tiny">${html(statusText)}</p>` +
            input(
              'factorPct',
              'API 折扣比例 (%)',
              saved.factor != null ? String(Number((saved.factor * 100).toFixed(2))) : '',
              '100（原价）'
            ) +
            '<p class="tiny">默认 100% 即 API 标价；若使用折扣网关或企业合约价，可填如 30 表示 0.3× API 价。</p>'
        }
        $('calActions').innerHTML =
          resolved?.observedPct > 0
            ? `<button id="clearCal" class="btn">清除 ${html(label(pool))} 本机校准样本 (${resolved.observedPct}%)</button>`
            : ''
        if ($('clearCal')) {
          $('clearCal').onclick = async () => {
            $('clearCal').disabled = true
            try {
              await ask('clearCalibration', { pool })
              await refresh()
              notice('已清除该池的本机校准缓存。', 'ok')
            } catch {
              notice('清除校准缓存失败。', 'warn')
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
              feedback.textContent = '月费须为 0 到 100000 的数字。'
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
            feedback.textContent = '折算比例须为 0 到 10000 之间的百分数。'
            return
          }
          payload.factor = Number((pct / 100).toPrecision(6))
        }
        $('savePricing').disabled = true
        try {
          await ask('pricing', payload)
          await refresh()
          notice('套餐与价格折算已保存。', 'ok')
        } catch {
          $('savePricing').disabled = false
          feedback.hidden = false
          feedback.textContent = '保存失败，请刷新后重试。'
        }
      }

      $('resetPricing').onclick = async () => {
        $('resetPricing').disabled = true
        try {
          await ask('pricing', { revision: data.policy.revision, pool: selectedPricingPool, clear: true })
          await refresh(true)
          notice('已恢复该池的默认折算配置。', 'ok')
        } catch {
          $('resetPricing').disabled = false
          notice('恢复失败，请刷新后重试。', 'warn')
        }
      }
    }

    function loadScopePrice() {
      selectedPriceScope = val('priceScope')
      const saved = scopeOverrides[selectedPriceScope]
      const parent = ancestorScopeFactor(selectedPriceScope, scopeOverrides)
      $('scopeError').hidden = true
      $('scopeFactorPct').value = saved?.factor != null ? String(Number((saved.factor * 100).toFixed(2))) : ''
      $('clearScopePrice').disabled = saved == null
      $('scopePriceHint').textContent =
        saved?.factor != null
          ? `当前已自定义：${Number((saved.factor * 100).toFixed(2))}%（直接覆盖所属池默认折算价）。`
          : parent != null
            ? `当前继承上层自定义：${Number((parent * 100).toFixed(2))}%。填写新比例可单独覆盖此路径。`
            : '当前未单独覆写，继承所属额度池折算价（不限额池默认为 0% / $0）。'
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
          feedback.textContent = '比例须为 0 到 10000 之间的百分数（0 = $0，100 = API 原价）。'
          return
        }
        factor = Number((pct / 100).toPrecision(6))
      }
      $('saveScopePrice').disabled = true
      try {
        await ask('pricing', { revision: data.policy.revision, scope: selectedPriceScope, factor })
        await refresh(false)
        notice(
          factor == null
            ? `已清除 ${selectedPriceScope} 的自定义价格。`
            : `已将 ${selectedPriceScope} 设为 ${Number((factor * 100).toFixed(2))}% 折算价。`,
          'ok'
        )
      } catch (err) {
        $('saveScopePrice').disabled = false
        feedback.hidden = false
        feedback.textContent = err?.message || '保存路径价格失败，请刷新后重试。'
      }
    }

    $('clearScopePrice').onclick = async () => {
      $('clearScopePrice').disabled = true
      try {
        await ask('pricing', { revision: data.policy.revision, scope: selectedPriceScope, factor: null })
        await refresh(false)
        notice(`已清除 ${selectedPriceScope} 的自定义价格。`, 'ok')
      } catch {
        $('clearScopePrice').disabled = false
        notice('清除失败，请刷新后重试。', 'warn')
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
          notice(`已清除 ${targetScope} 的自定义价格。`, 'ok')
        } catch {
          btn.disabled = false
          notice('清除失败，请刷新后重试。', 'warn')
        }
      }
    }
  }
}
