import { createInterface } from 'node:readline'
import { discover, planMany } from './lib/service.mjs'
import { findProjectDir } from './lib/policy.mjs'
import { normalize } from './lib/router.mjs'
import { createLogger } from './lib/logger.mjs'

const properties = {
  level: {
    type: 'string',
    enum: ['direct', 'easy', 'medium', 'hard', 'routine'],
    description:
      '任务难度：极小改动 direct 自己做；简单任务 easy 路由至前沿经济档；中等任务 medium（兼容 routine）路由至前沿均衡档；困难任务 hard 路由至前沿高分档。'
  },
  bench: { type: 'string', enum: ['general', 'code', 'terminal', 'reasoning'] },
  mode: { type: 'string', enum: ['auto', 'rules', 'quality', 'economy', 'speed'], default: 'auto' },
  costView: {
    type: 'string',
    enum: ['effective', 'scarcity', 'api'],
    description: '费用口径：默认 effective（固定用户侧套餐折算前沿，无限额度为 $0），可选 api（官方 API 原价）。'
  },
  cycleBalance: {
    type: 'boolean',
    description: '是否启用周期余量调度（默认读取本机设置，默认开启；仅对非项目锁定的自动档生效，优先消耗临近重置且余量富余的订阅）。'
  },
  agent: { type: 'string', description: '仅填写用户指定的 Orca agent ID。' },
  model: { type: 'string', description: '仅填写用户指定的原始模型 ID。' },
  effort: { type: 'string', description: '仅填写用户指定的推理档。' },
  exclude: {
    type: 'array',
    items: { type: 'string' },
    maxItems: 64,
    description: '本批预检要求跳过的 agent ID。'
  },
  minScore: { type: 'number', minimum: 0, maximum: 100 }
}
const tool = {
  name: 'frontier_plan',
  description:
    'Orca 本地协调器在 worker-start 前调用。把独立任务按优先顺序一次送入，仅传难度（direct/easy/medium/hard）、基准类型和显式约束。自动按用户侧真实折算价（无限额度=$0、订阅按套餐与本机校准折算）将 easy/medium/hard 映射到帕累托前沿三档代表点，优先遵守当前项目目录 .frontier-route.json 中的档位配置。只读试排。',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['jobs'],
    properties: {
      jobs: {
        type: 'array',
        minItems: 1,
        maxItems: 32,
        items: { type: 'object', additionalProperties: false, required: ['level', 'bench'], properties }
      }
    }
  },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true }
}
const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const defaultCollect = async () => discover({ projectDir: await findProjectDir(process.cwd()) })

export function handler(collect = defaultCollect, { logger = null } = {}) {
  let initialized = false
  return async function handle(msg) {
    const id = typeof msg?.id === 'string' || Number.isSafeInteger(msg?.id) ? msg.id : null
    const reply = (result) => ({ jsonrpc: '2.0', id, result })
    const error = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } })
    if (msg?.jsonrpc !== '2.0' || typeof msg.method !== 'string') return error(-32600, '无效请求')
    if (!Object.hasOwn(msg, 'id')) return null
    if (id == null) return error(-32600, '无效请求 ID')
    if (msg.method === 'initialize') {
      const v = msg.params?.protocolVersion
      if (typeof v !== 'string') return error(-32602, '缺少协议版本')
      initialized = true
      return reply({
        protocolVersion: versions.includes(v) ? v : versions[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'frontier-route', version: '0.4.4' },
        instructions:
          '本机 Orca 分派前，将独立任务按优先级一次交给 frontier_plan。按难度传 easy（简单→经济档）、medium（中等→均衡档）、hard（困难→高分档）或 direct（自己做），优先严格遵守项目 .frontier-route.json 中的三档配置，未指定时按固定用户侧帕累托前沿分配并默认结合订阅周期余量调度。用户指定的 agent、model、effort 逐个传入，预检跳过项传给 exclude。worker 将 args 交给原生 orchestration worker-start。'
      })
    }
    if (msg.method === 'ping') return reply({})
    if (!initialized) return error(-32002, '需要初始化')
    if (msg.method === 'tools/list') return reply({ tools: [tool] })
    if (msg.method !== 'tools/call') return error(-32601, '未知方法')
    if (msg.params?.name !== tool.name) return error(-32602, '未知工具')
    const args = msg.params?.arguments
    if (
      !Array.isArray(args?.jobs) ||
      Object.keys(args).length !== 1 ||
      !args.jobs.length ||
      args.jobs.length > 32
    )
      return error(-32602, '需要 1 至 32 项任务')
    try {
      for (const job of args.jobs) {
        if (!job?.level || !job.bench) throw new Error()
        normalize(job)
      }
    } catch {
      return error(-32602, '请检查 level、bench 与指定项，工具仅接受结构化参数')
    }
    const t0 = Date.now()
    try {
      const output = planMany(await collect(), args.jobs)
      logger?.info(
        'mcp.plan',
        {
          jobs: args.jobs.length,
          decisions: output.plans.map((p) => p.decision).join(','),
          shifts: output.plans.filter((p) => p.cycleShift).length
        },
        Date.now() - t0
      )
      return reply({ content: [{ type: 'text', text: JSON.stringify(output) }], structuredContent: output })
    } catch (err) {
      logger?.error('mcp.planErr', { jobs: args.jobs.length, reason: err?.message || 'error' }, Date.now() - t0)
      return reply({
        isError: true,
        content: [{ type: 'text', text: '请检查本机 Orca 运行状态和插件策略，再刷新目录。' }]
      })
    }
  }
}

export async function serve(input = process.stdin, output = process.stdout) {
  const logger = createLogger({ scope: 'mcp', persist: true })
  const handle = handler(defaultCollect, { logger })
  const reader = createInterface({ input, crlfDelay: Infinity })
  for await (const line of reader) {
    if (!line.trim()) continue
    let response
    try {
      response =
        line.length > 128 * 1024
          ? { jsonrpc: '2.0', id: null, error: { code: -32600, message: '请求过长' } }
          : await handle(JSON.parse(line))
    } catch {
      response = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON 格式错误' } }
    }
    if (response) output.write(JSON.stringify(response) + '\n')
  }
}
