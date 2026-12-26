import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { Readable, Writable, PassThrough } from 'node:stream'
import { EventEmitter } from 'node:events'
import { bench, scan, readJSON } from '../lib/local.mjs'
import { dispatch } from '../lib/dispatch.mjs'
import { connection, setConnection } from '../lib/connection.mjs'
import { handler, serve } from '../mcp.mjs'
import { plan } from '../lib/router.mjs'
import { groups, now, fixture, snapshot, custom } from './fixtures.mjs'

test('扫描仅接受已安装的模型，并清除账号、原始诊断和冗余字段', async () => {
  const secret = 'sensitive-private-value'
  const calls = []
  const state = await scan({
    now: () => now,
    query: async (bin, args) => {
      calls.push(args)
      if (bin === 'codexbar') return { ...snapshot(), identity: secret }
      if (args[0] === 'account') return { ok: true, result: { identity: secret } }
      const result =
        args[1] === 'installed'
          ? { agents: [{ id: 'codex' }, { id: 'pi' }], credentials: secret }
          : [...groups, { agent: 'unknown', description: secret, models: [{ id: 'gpt-6.3-astra' }] }]
      return { ok: true, result }
    }
  })
  assert.equal(state.counts.agents, 2)
  assert.equal(state.counts.models, 6)
  assert.ok(!JSON.stringify(state).includes(secret))
  assert.ok(calls.filter((a) => a[0] === 'agent').every((a) => a.includes('local') && a.includes('--json')))
  assert.deepEqual(
    calls.find((x) => x[0] === 'dashboard'),
    ['dashboard', '--no-cost', '--identity', 'redacted', '--timeout', '15']
  )
})

test('全局目录失败后逐个读取，单个供应商失败不影响 Pi', async () => {
  const state = await scan({
    config: custom,
    query: async (bin, args) => {
      if (args[1] === 'installed')
        return { ok: true, result: { agents: groups.map((g) => ({ id: g.agent })) } }
      if (args.includes('--agent') && args.includes('pi')) return { ok: true, result: groups[1] }
      throw new Error('private-diagnostic')
    }
  })
  assert.ok(!JSON.stringify(state).includes('private-diagnostic'))
  assert.equal(state.counts.models, 2)
  assert.equal(plan(state, bench).route.agent, 'pi')
  assert.ok(state.issues.length >= 2)
})

test('子进程输出损坏或超时只报告标准错误', async () => {
  await assert.rejects(readJSON(process.execPath, ['-e', 'console.log("secret")'], 3000), /响应格式错误/)
  await assert.rejects(readJSON(process.execPath, ['-e', 'setTimeout(()=>{},8000)'], 80), /超时/)
  await assert.rejects(scan({ query: async () => null }), /本机 Orca 清单/)
})

test('worker 任务经过 stdin 原样传输，未知回执不重发，拒绝非 worker', async () => {
  const result = plan(fixture(), bench, { bench: 'code' }, now)
  const spec = '任务\n$HOME "quoted" \x60text\x60 ; $(false)\n'
  let calls = 0,
    received = '',
    invoked,
    reply = 'broken'
  function run(bin, args, options) {
    calls++
    invoked = { bin, args, options }
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough()
    })
    child.stdin.on('data', (c) => {
      received += c
    })
    child.stdin.on('end', () => {
      child.stdout.end(reply)
      child.stderr.end()
      child.emit('close', 0)
    })
    return child
  }
  const outcome = await dispatch(result, spec, { run, binary: 'fake' })
  assert.equal(invoked.options.shell, false)
  assert.deepEqual(invoked.args, [
    'orchestration',
    'worker-start',
    '--environment',
    'local',
    '--worktree',
    'current',
    '--spec-file',
    '-',
    ...result.args,
    '--json'
  ])
  assert.equal(received, spec)
  assert.equal(outcome.ok, false)
  assert.equal(calls, 1)
  await assert.rejects(dispatch({ decision: 'hold' }, spec, { run }))
  await assert.rejects(dispatch(result, '', { run }))
  assert.equal(calls, 1)
  reply = JSON.stringify({
    ok: true,
    result: { state: 'ready', dispatchId: 'ctx_test', agent: 'pi', model: 'different', effort: 'max' }
  })
  assert.equal((await dispatch(result, spec, { run })).mismatch, true)
  assert.equal(calls, 2)
})

const init = {
  jsonrpc: '2.0',
  id: 1,
  method: 'initialize',
  params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } }
}
const ready = { jsonrpc: '2.0', method: 'notifications/initialized' }
const list = { jsonrpc: '2.0', id: 2, method: 'tools/list' }
const invoke = (jobs) => ({
  jsonrpc: '2.0',
  id: 3,
  method: 'tools/call',
  params: { name: 'frontier_plan', arguments: { jobs } }
})
test('MCP 只暴露一个只读批量路由工具，拒绝任意额外参数', async () => {
  let scans = 0
  const handle = handler(async () => {
    scans++
    return fixture({ config: custom, at: Date.now(), dashboard: snapshot(90, 80, Date.now()) })
  })
  assert.equal((await handle(list)).error.code, -32002)
  assert.equal((await handle(init)).result.protocolVersion, '2025-11-25')
  assert.equal(await handle(ready), null)
  const tools = (await handle(list)).result.tools
  assert.deepEqual(
    tools.map((t) => t.name),
    ['frontier_plan']
  )
  assert.equal(tools[0].annotations.readOnlyHint, true)
  const job = { level: 'routine', bench: 'code', mode: 'rules' }
  for (const invalid of [
    [],
    [{}],
    [{ ...job, spec: 'secret' }],
    [{ ...job, command: 'no' }],
    Array(33).fill(job)
  ]) {
    assert.equal((await handle(invoke(invalid))).error.code, -32602)
  }
  assert.equal(scans, 0)
  const answer = await handle(
    invoke([job, { level: 'hard', bench: 'code' }, { level: 'direct', bench: 'general' }])
  )
  assert.equal(scans, 1)
  assert.deepEqual(
    answer.result.structuredContent.plans.map((p) => p.decision),
    ['worker', 'worker', 'direct']
  )
  assert.equal(answer.result.structuredContent.plans[0].route.pool, 'unlimited')
  assert.equal(answer.result.structuredContent.plans[1].route.pool, 'codex')
})

test('MCP 错误响应中不携带供应商响应或凭证', async () => {
  const handle = handler(async () => {
    throw new Error('secret')
  })
  await handle(init)
  const resp = await handle(invoke([{ level: 'hard', bench: 'code' }]))
  assert.equal(resp.result.isError, true)
  assert.ok(!JSON.stringify(resp).includes('secret'))
})

test('stdio 可从无效 JSON 恢复，每次请求只有一行结果', async () => {
  let output = ''
  const input = Readable.from([
    'bad\n',
    JSON.stringify(init) + '\n',
    JSON.stringify(ready) + '\n',
    JSON.stringify(list) + '\n'
  ])
  await serve(
    input,
    new Writable({
      write(chunk, encoding, callback) {
        output += chunk
        callback()
      }
    })
  )
  const replies = output
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s))
  assert.equal(replies.length, 3)
  assert.equal(replies[0].error.code, -32700)
  assert.equal(replies[2].id, 2)
})

test('使用临时 HOME 从无关 cwd 启动 manifest 中的 MCP，断开时保护其他安装', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'frontier-test-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const manifest = JSON.parse(await readFile(new URL('../orca-plugin.json', import.meta.url), 'utf8'))
  const server = manifest.contributes.mcpServers[0]
  assert.equal(await connection(dir), 'offline')
  await setConnection(true, dir)
  assert.equal(await connection(dir), 'connected')
  const file = join(dir, '.config', 'frontier-route', 'active.json')
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o077, 0)
  const proc = spawnSync(process.execPath, server.args, {
    env: { ...process.env, HOME: dir, USERPROFILE: dir },
    cwd: dir,
    input: [init, ready, list].map((v) => JSON.stringify(v)).join('\n') + '\n',
    encoding: 'utf8',
    timeout: 5000
  })
  assert.equal(proc.status, 0, proc.stderr)
  const results = proc.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  assert.equal(results.length, 2)
  assert.equal(results[1].result.tools[0].name, 'frontier_plan')
  await setConnection(false, dir)
  assert.equal(await connection(dir), 'offline')
  await writeFile(file, '{}')
  await assert.rejects(setConnection(false, dir))
  await assert.rejects(setConnection(true, dir))
  assert.equal(await readFile(file, 'utf8'), '{}')
})
