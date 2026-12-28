// Translate human-readable fields at display time. Keep wire values, model IDs and amounts intact.
const messages = {
  '额度来源不支持': 'Unsupported quota source.',
  '--config 和 --generic 请选择其一': 'Choose either --config or --generic.',
  '每项任务必须为对象': 'Each job must be an object.',
  '未知任务字段': 'Unknown job field.',
  'exclude 需要 agent ID 数组': 'exclude must be an array of agent IDs.',
  'minScore 范围为 0 到 100': 'minScore must be between 0 and 100.',
  '每批需要 1 至 32 项任务': 'Each batch must contain 1 to 32 jobs.',
  '本次决策不启动 worker': 'This decision does not start a worker.',
  '任务文件应非空且不超过 256 KiB': 'Provide a nonempty task of at most 256 KiB.',
  '无法启动 Orca CLI，请检查本机路径': 'Cannot start the Orca CLI. Check its path.',
  '指定范围': 'Requested models',
  '用户指定': 'User selection',
  '本机偏好': 'Local preferences',
  '用户折算前沿': 'Effective cost frontier',
  '稀缺加权前沿': 'Scarcity-weighted frontier',
  'API 标价前沿': 'API price frontier',
  '改动简单或任务不宜拆分，由协调器完成。': 'The coordinator can handle this task directly.',
  '应用本机保存的首选组合。': 'Using the locally saved preference.',
  '保留指定模型及可用档位，本次组合缺少同档评测。': 'Keeping your model and effort. No matching benchmark is available.',
  '保留指定条件，在本机偏好中按可用额度排序。该档缺少评测。': 'Ranked matching preferences by quota. No matching benchmark is available.',
  '保留指定条件，在本机偏好中按可用额度排序。该组合在偏好范围的前沿。': 'Ranked matching preferences by quota. The choice is on the local frontier.',
  '保留指定条件，在本机偏好中按可用额度排序。本机偏好指定该组合。': 'Ranked matching preferences by quota and applied your local pick.',
  '在候选中选择得分最高的组合。': 'Selected the highest benchmark score.',
  '在候选中选择单题耗时最短的组合。': 'Selected the fastest model per task.',
  '在候选中选择用户折算费用最低的组合。': 'Selected the lowest effective cost.',
  '在候选中选择稀缺加权成本最低的组合。': 'Selected the lowest scarcity-weighted cost.',
  '在候选中选择API 标价最低的组合。': 'Selected the lowest API list price.',
  '周': 'weekly',
  '月': 'monthly',
  '周期': 'cycle',
  '本机声明': 'Local declaration',
  '本机配置': 'Local settings',
  '本机': 'Local',
  'Orca 额度': 'Orca quota',
  '未安装': 'Not installed',
  '超时': 'Timed out',
  '查询失败': 'Query failed',
  '响应格式错误': 'Invalid response format',
  '未报告模型': 'No models reported',
  '未确认逐次指定模型的能力': 'Per-task model selection is unconfirmed',
  '无法核实 Orca 账号，暂停使用订阅池': 'Could not verify the Orca account. Subscription routing is paused.',
  '无法读取本机 Orca 清单，请检查 Orca 运行状态与 ORCA_CLI_COMMAND': 'Check that Orca is running and ORCA_CLI_COMMAND is correct.',
  '当前使用内置套餐先验（pricing.json）。': 'Using the bundled plan estimates from pricing.json.',
  '已沿用本地历史校准缓存（仅 Orca 模式下不刷新日志）。': 'Using cached calibration. Orca-only mode skips log updates.',
  '仅使用 Orca 数据源，订阅折算价采用内置套餐先验（pricing.json）。': 'Orca-only mode uses the bundled plan estimates from pricing.json.',
  '未检测到 CodexBar，订阅折算价已回退到内置套餐先验（pricing.json）。安装 CodexBar 可自动按本机用量校准，也可在「额度」页手调套餐等级或系数。': 'Using bundled plan estimates. Install CodexBar to calibrate from local usage or adjust the plan and cost factor under Quota.',
  'CodexBar 暂不可用，当前使用内置套餐先验（pricing.json）。': 'CodexBar is unavailable. Using the bundled plan estimates from pricing.json.',
  '已连接 CodexBar，积累本机窗口用量后将自动校准折算系数，当前先用内置先验（pricing.json）。': 'CodexBar is connected. Bundled estimates apply until enough local usage data is available for calibration.',
  '无限额度': 'Unlimited',
  '已停用': 'Disabled',
  '待绑定': 'Unlinked',
  '按量 API 预算': 'Metered API budget',
  '不限额': 'Unlimited',
  'API 原价': 'API price',
  'Antigravity · 第三方': 'Antigravity · Third party',
  '手动预算': 'Manual budget',
  '余额文件': 'Balance file',
  '余额缺失、格式错误或单位不匹配': 'Missing balance, invalid format or wrong unit',
  '余额已过期或已到重置时间': 'The balance is stale or has reset',
  '窗口异常或已到重置时间': 'The quota window is invalid or has reset',
  '额度时间无效或超过 10 分钟': 'The quota timestamp is invalid or more than 10 minutes old',
  '缺少适用窗口': 'No applicable quota window',
  '供应商数据不可用': 'Provider data unavailable',
  '本机未报告有效窗口': 'No valid local window reported',
  '订阅账号信息不一致，请确认当前计费账号': 'Account mismatch. Check the active billing account.',
  '额度属于另一运行环境': 'Quota belongs to another environment',
  '未绑定额度池': 'No quota source assigned',
  '额度已过期，请刷新': 'Quota data expired. Refresh to update.',
  '额度不完整': 'Incomplete quota data',
  '窗口已重置，需刷新': 'Quota reset. Refresh to update.',
  '本批已预留': 'Reserved for this batch',
  '额度已耗尽': 'Quota exhausted',
  '扣除本项预算后将低于预留线': 'This task would use the reserved quota',
  '触及预留线': 'Reserve threshold reached',
  '网关未注明 1214 版本': 'The gateway did not specify version 1214',
  '快照缺少同版模型': 'No matching version in the snapshot',
  '暂不支持逐次指定模型': 'Per-task model selection unavailable',
  '该评测缺少同档数据': 'No matching effort in this benchmark',
  '已按本批要求排除': 'Excluded for this batch',
  '额度不可用': 'Quota unavailable',
  '符合要求的 harness 均已排除。': 'All matching agents are excluded.',
  '目录没有符合指定条件的组合，保留原要求。': 'No available route matches your requirements.',
  '本机没有可用模型。': 'No local models are available.',
  '可选额度不足、已停用、未知或无法指定模型，请检查额度绑定。': 'No models with usable quota. Check quota assignments and model access.',
  '该难度尚未配置本机偏好。': 'No local preferences for this difficulty.',
  '本机偏好的组合不可用，请检查目录、预检排除项与额度。': 'Local preferences are unavailable. Check models, exclusions and quota.',
  '满足本机偏好与用户约束的组合没有可用额度。': 'No remaining quota matches your preferences and requirements.',
  '可用范围缺少同档评测或未达到质量门槛。': 'No matching benchmark results meet the score threshold.',
  '当前质量门槛与额度条件下暂无可用前沿组合。': 'No model meets both the score and quota requirements.',
  '项目 .frontier-route.json 格式无效，已暂用自动前沿': 'Invalid .frontier-route.json. Using automatic routing for now.',
  '无法读取项目 .frontier-route.json，请检查文件权限和大小': 'Cannot read .frontier-route.json. Check its permissions and size.',
  '项目 .frontier-route.json 需要有效 JSON': 'Use valid JSON in .frontier-route.json.',
  '项目路由配置必须为对象': 'Project routing settings must be a JSON object.',
  '项目路由配置字段不匹配': 'Unexpected field in project settings.',
  '项目路由配置仅支持 version: 1': 'Project settings require version 1.',
  '项目 costView 须为 effective、scarcity 或 api': 'Use effective, scarcity or api for costView.',
  '项目 tiers 必须为对象': 'The tiers field must be an object.',
  '项目档位更新参数无效': 'Invalid tier update.',
  '无效基准类型': 'Invalid benchmark.',
  '无效难度档位': 'Invalid difficulty.',
  '无效模型组合': 'Invalid model selection.',
  '项目配置正在保存，请稍后重试': 'Saving project settings. Try again shortly.',
  '项目配置已被修改，请刷新后重试': 'Project settings changed. Refresh and try again.',
  '项目配置文件过大': 'The project settings file is too large.',
  '项目目录不存在': 'Project directory not found.',
  '策略已更新': 'Policy updated.',
  '请先加载本机模型目录': 'Load the local models first.',
  '当前未聚焦本地项目目录，无法落盘到项目': 'Select a local project to save its routing settings.',
  '当前未聚焦本地项目目录，无法保存项目路由': 'Select a local project to save its routing settings.',
  '所选模型组合不在当前目录中': 'The selected model and effort are no longer available.',
  '所选模型组合低于质量门槛或当前额度不可用': 'This selection falls below the score threshold or has no usable quota.',
  '目录或策略已变更，请刷新': 'Models or policy changed. Refresh to update.',
  '所选路径不在当前目录中': 'The selected route is no longer available.',
  '价格配置无效': 'Invalid pricing settings.',
  '需要刷新当前试排': 'Refresh the current preview.',
  '请在当前候选中选择': 'Choose one of the current candidates.',
  '策略正在保存，请刷新后重试': 'Saving settings. Refresh and try again.',
  '策略已更新，请刷新后重试': 'Settings changed. Refresh and try again.',
  '策略文件过大': 'The policy file is too large.',
  '无法读取本机策略文件，请检查路径和大小': 'Cannot read the local policy file. Check its path and size.',
  '本机策略需要有效 JSON': 'Use valid JSON in the local policy file.',
  '策略字段不匹配': 'Unexpected policy field.',
  '额度绑定需要有效范围和已定义的额度池': 'Choose a valid scope and an existing quota source.',
  '质量门槛需要 [下限, 高难下限]，范围 0 到 100': 'Set thresholds to [minimum, hard minimum] between 0 and 100.',
  'qualityRatio 需要 [均衡, 高难] 的百分比': 'Enter medium and hard percentages for qualityRatio.',
  '偏好应按 easy、medium、routine 或 hard 分组': 'Group preferences by easy, medium, routine or hard.',
  '偏好需要 agent，可选完整模型 ID 和档位，或单独设置 inherit': 'Specify an agent and optionally a full model ID and effort, or use inherit.',
  '请选择绑定范围与额度池': 'Choose a scope and a quota source.',
  '请输入有效的预算名称': 'Enter a valid budget name.',
  '首选条件无效': 'Invalid preferences.',
  '请选择要配置的额度池': 'Choose a quota source to configure.',
  '请检查预算单位、总额、单次预留与有效分钟数': 'Check the unit, total, per-task reserve and validity period.',
  '预算需要有效配置': 'Invalid budget settings.',
  '未知的余额来源或货币单位': 'Unknown balance source or currency.',
  '此余额来源不接受附加字段': 'Extra fields are not supported by this balance source.',
  '请检查手动余额和时间戳': 'Check the manual balance and timestamp.',
  'pricing.scopes 需要有效范围与 [0, 100] 的 factor': 'Each pricing scope needs a valid path and a factor from 0 to 100.',
  '困难档须 ≥ 中等档（不能选在中等档左侧或更低分）；如需下移请先调整中等档。': 'Hard must match or exceed Medium in cost and score. Adjust Medium first.',
  '简单档须 ≤ 中等档（不能选在中等档右侧或更高分）；如需上移请先调整中等档。': 'Easy must stay at or below Medium in cost and score. Adjust Medium first.',
  '中等档须介于简单档与困难档之间（费用与得分均须满足 简单 ≤ 中等 ≤ 困难）。': 'Medium must be between Easy and Hard in cost and score.'
}

export function englishMessage(text) {
  if (typeof text !== 'string' || !/[\u3400-\u9fff]/.test(text)) return text
  if (Object.hasOwn(messages, text)) return messages[text]
  if (text.startsWith('无效选项 ')) return text.replace('无效选项 ', 'Invalid option: ')
  if (text.startsWith('无效指定项 ')) return text.replace('无效指定项 ', 'Invalid constraint: ')
  if (text.startsWith('无效项目基准分组: ')) return text.replace('无效项目基准分组: ', 'Invalid benchmark group: ')
  if (text.startsWith('无效项目档位模型配置: ')) return text.replace('无效项目档位模型配置: ', 'Invalid tier selection: ')
  const duration = /^([\d.]+) (分钟|小时|天)$/.exec(text)
  if (duration) {
    const unit = { 分钟: 'minute', 小时: 'hour', 天: 'day' }[duration[2]]
    return duration[1] + ' ' + unit + (Number(duration[1]) === 1 ? '' : 's')
  }
  const issue = /^(.+) · (.+)$/.exec(text)
  if (issue) {
    const source = Object.hasOwn(messages, issue[1]) ? messages[issue[1]] : issue[1]
    const ignored = /^已忽略 (\d+) 条无效或重复 ID$/.exec(issue[2])
    const detail = ignored ? 'Invalid or duplicate IDs skipped: ' + ignored[1] : englishMessage(issue[2])
    return source + ' · ' + detail
  }
  return text
}

export function englishUsage(pool) {
  const amount = pool.spotlightRemaining ?? pool.remaining
  const window = englishMessage(pool.windowKind)
  const reset = pool.countdown ? ', resets in ' + englishMessage(pool.countdown) : ''
  return amount + '% of ' + window + ' quota left' + reset
}

export function englishReason({ reason, cycleShift: shift, tier, selectionSource, request }, label = (id) => id) {
  if (shift) {
    const describe = (r) => `${r.name} ${r.effort ?? 'default'} (${r.score})`
    const cause = shift.trigger === 'surplus' ? 'The second plan has spare quota.' : 'The first plan is running low.'
    return `${label(shift.fromPool.pool)} · ${englishUsage(shift.fromPool)}. ` +
      `${label(shift.toPool.pool)} · ${englishUsage(shift.toPool)}. ${cause} ` +
      `This job switches from ${describe(shift.from)} to ${describe(shift.to)}.`
  }
  if (['auto', 'rules'].includes(request?.mode) && ['auto', 'project', 'auto-fallback'].includes(selectionSource)) {
    const name = { easy: 'Easy', medium: 'Medium', hard: 'Hard' }[tier]
    if (selectionSource === 'project') return `Using the ${name} model pinned in .frontier-route.json.`
    if (selectionSource === 'auto-fallback' && reason.includes('顺序冲突'))
      return `Adjusted ${name} to keep cost and score in tier order.`
    const goal = {
      easy: 'prioritizes unlimited and low-cost models',
      medium: 'balances cost and benchmark score',
      hard: 'prioritizes the highest available score'
    }[tier]
    const fallback = selectionSource === 'auto-fallback' ? 'The project pick is unavailable. ' : ''
    return `${fallback}${name} routing ${goal}.`
  }
  return englishMessage(reason)
}
