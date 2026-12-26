import { spawn } from 'node:child_process'
import { orcaBinary } from './local.mjs'
import { launchArgs } from './router.mjs'
import { validId } from './catalog.mjs'

// 仅输出状态、恢复 ID 和配置。任务文本、账号、工作区路径与子进程诊断留在子进程边界。
const id = (value) => (typeof value === 'string' && /^[a-z0-9_.:-]{1,256}$/i.test(value) ? value : null)
export function resolution(route, receipt, code) {
  const actual = receipt?.result
  const info = {
    dispatchId: id(actual?.dispatchId),
    taskId: id(actual?.taskId),
    runId: id(actual?.runId),
    state: id(actual?.state),
    agent: id(actual?.agent),
    model: validId(actual?.model) ? actual.model : null,
    effort: id(actual?.effort),
    failedStage: id(actual?.failedStage)
  }
  const created = !!info.dispatchId
  const ready =
    created && !!info.runId && !!info.taskId && info.state === 'ready' && actual?.failedStage == null
  const keys = ['agent', 'model', 'effort'].filter((k) => route[k] != null)
  const mismatch = created && keys.some((k) => info[k] != null && info[k] !== route[k])
  const configurationMatches = created && keys.every((k) => info[k] != null && info[k] === route[k])
  const ok = code === 0 && receipt?.ok === true && ready && configurationMatches
  return {
    ok,
    exit: code,
    created,
    ready,
    configurationMatches,
    mismatch,
    receipt: { result: info },
    ...(!ok
      ? {
          next: created
            ? '请按派发 ID 核实状态和实际配置，保留原任务。'
            : '派发状态待核实。请先查看 Orca 任务列表，避免重复启动。'
        }
      : {})
  }
}

// 唯一的 worker 启动入口。参数逐项传入，说明文件通过 stdin 发送。
export async function dispatch(plan, spec, { binary = orcaBinary(), run = spawn } = {}) {
  if (plan.decision !== 'worker' || !plan.route) throw new Error('本次决策不启动 worker')
  if (typeof spec !== 'string' || !spec.trim() || Buffer.byteLength(spec) > 256 * 1024)
    throw new Error('任务文件应非空且不超过 256 KiB')
  const args = [
    'orchestration',
    'worker-start',
    '--environment',
    'local',
    '--worktree',
    'current',
    '--spec-file',
    '-',
    ...launchArgs(plan.route),
    '--json'
  ]
  return new Promise((resolve, reject) => {
    const child = run(binary, args, { shell: false, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let stdout = ''
    child.stdout.setEncoding('utf8').on('data', (s) => {
      if (stdout.length <= 1024 * 1024) stdout += s
    })
    child.stderr.resume()
    child.stdin.on('error', () => {})
    child.on('error', () => reject(new Error('无法启动 Orca CLI，请检查本机路径')))
    child.on('close', (code) => {
      let receipt
      try {
        receipt = JSON.parse(stdout)
      } catch {
        receipt = null
      }
      resolve(resolution(plan.route, receipt, code))
    })
    child.stdin.end(spec)
  })
}
