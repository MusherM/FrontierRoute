import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { PassThrough } from 'node:stream'
import { EventEmitter } from 'node:events'
import { bench, scan, readJSON } from '../lib/local.mjs'
import { dispatch } from '../lib/dispatch.mjs'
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

const job = { level: 'medium', bench: 'code' }
const pick = { agent: 'pi', model: 'gateway/MiniMax-M4', effort: 'max' }

async function cliFixture(t, { skill = false } = {}) {
  const home = await mkdtemp(join(tmpdir(), 'frontier-cli-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const root = join(import.meta.dirname, '..')
  let cli = join(root, 'cli.mjs')
  if (skill) {
    const skills = join(home, '.agents', 'skills')
    await mkdir(skills, { recursive: true })
    const link = join(skills, 'frontier-route')
    await symlink(join(root, 'skills', 'frontier-route'), link, 'junction')
    cli = join(link, 'scripts', 'cli.mjs')
  }
  const project = join(home, 'test project')
  const cwd = join(project, 'src')
  const config = join(home, '.config', 'frontier-route')
  await mkdir(cwd, { recursive: true })
  await mkdir(config, { recursive: true })
  await writeFile(join(config, 'policy.json'), JSON.stringify({ bindings: { pi: 'unlimited' } }))
  await writeFile(join(project, '.frontier-route.json'), JSON.stringify({ tiers: { code: { medium: pick } } }))

  // 让 Node 在临时工作区执行对应子命令的模拟脚本，隔离真实 Orca 和用户账号。
  await writeFile(join(cwd, 'agent'), `
    const installed = process.argv[2] === 'installed'
    if (installed) require('node:fs').appendFileSync('scans', '1')
    const result = installed ? { agents: [{ id: 'pi' }] } : ${JSON.stringify(groups)}
    console.log(JSON.stringify({ ok: true, result }))
  `)
  await writeFile(join(cwd, 'account'), `console.log('{"ok":true,"result":{}}')`)
  await writeFile(join(cwd, 'orchestration'), `
    const fs = require('node:fs')
    fs.appendFileSync('received', fs.readFileSync(0))
    const result = { ...${JSON.stringify(pick)}, state: 'ready', dispatchId: 'd', taskId: 't', runId: 'r' }
    console.log(JSON.stringify({ ok: true, result }))
  `)

  function run(args, input = '', expected = 0) {
    const proc = spawnSync(process.execPath, [cli, ...args, '--source', 'orca'], {
      cwd,
      env: { HOME: home, USERPROFILE: home, ORCA_CLI_COMMAND: process.execPath, PATH: cwd },
      encoding: 'utf8',
      input,
      timeout: 5000
    })
    assert.ifError(proc.error)
    assert.equal(proc.status, expected, proc.stderr || args.join(' '))
    if (expected === 1) {
      assert.equal(proc.stdout, '')
      assert.ok(JSON.parse(proc.stderr).error)
      assert.ok(!proc.stderr.includes('private-value'))
      return
    }
    return JSON.parse(proc.stdout)
  }
  return { run, cwd }
}

test('通过技能链接运行 batch，stdin 和文件输入均沿用调用目录的项目档位', async (t) => {
  const { run, cwd } = await cliFixture(t, { skill: true })
  const jobs = JSON.stringify([job, { level: 'direct', bench: 'general' }], null, 2)
  await writeFile(join(cwd, 'jobs.json'), jobs)
  const { plans } = run(['batch'], jobs)
  assert.deepEqual(plans.map((p) => p.decision), ['worker', 'direct'])
  assert.equal(plans[0].selectionSource, 'project')
  assert.deepEqual(plans[0].args, ['--agent', pick.agent, '--model', pick.model, '--effort', pick.effort])
  assert.deepEqual(run(['batch', '--stdin'], jobs.padStart(128 * 1024)).plans, plans)
  assert.deepEqual(run(['batch', '--file', '-'], jobs).plans, plans)
  assert.deepEqual(run(['batch', '--file', 'jobs.json'], 'ignored').plans, plans)
  run(['batch', '--stdin', '--file', 'jobs.json'], jobs, 1)
  assert.equal(await readFile(join(cwd, 'scans'), 'utf8'), '1111')
  await assert.rejects(readFile(join(cwd, 'received')), { code: 'ENOENT' })
})

test('batch 接受 32 项，含暂缓项时仍输出全部决策并退出 2', async (t) => {
  const { run } = await cliFixture(t)
  const jobs = [job, { ...job, exclude: ['pi'] }, ...Array(30).fill({ ...job, level: 'direct' })]
  const { plans } = run(['batch'], JSON.stringify(jobs), 2)
  assert.equal(plans.length, 32)
  assert.deepEqual(plans.slice(0, 3).map((p) => p.decision), ['worker', 'hold', 'direct'])
  assert.deepEqual(plans[1].args, [])
})

test('batch 在扫描前拒绝损坏、超长或字段不合规的输入，错误不回显任务数据', async (t) => {
  const { run, cwd } = await cliFixture(t)
  for (const input of [
    '',
    '[private-value',
    '{}',
    '[]',
    '[null]',
    '[{"bench":"code"}]',
    '[{"level":"hard"}]',
    JSON.stringify([job, { ...job, spec: 'private-value' }]),
    JSON.stringify([{ ...job, level: 'invalid' }]),
    JSON.stringify(Array(33).fill(job)),
    ' '.repeat(128 * 1024) + JSON.stringify([job])
  ]) {
    run(['batch'], input, 1)
  }
  await assert.rejects(readFile(join(cwd, 'scans')), { code: 'ENOENT' })
})

test('batch 遇到本机清单查询失败时退出 1，隐藏供应商诊断', async (t) => {
  const { run, cwd } = await cliFixture(t)
  await writeFile(join(cwd, 'agent'), "console.error('private-value'); process.exitCode = 1")
  run(['batch'], JSON.stringify([job]), 1)
})

test('plan 和 start 通过 --spec-file - 读取任务，只有显式启动才原样转交正文', async (t) => {
  const { run, cwd } = await cliFixture(t)
  const spec = '实现接口\n$HOME "quoted" $(false)\n'
  const plan = run(['plan', '--spec-file', '-', '--json'], spec)
  assert.equal(plan.request.bench, 'code')
  assert.equal(plan.selectionSource, 'project')
  run(['start'], spec, 1)
  run(['start', '--spec-file', '-'], '  \n', 1)
  run(['plan', '--spec-file', '-'], '中'.repeat(90_000), 1)
  await assert.rejects(readFile(join(cwd, 'received')), { code: 'ENOENT' })
  assert.equal(run(['start', '--spec-file', '-'], spec).ok, true)
  assert.equal(await readFile(join(cwd, 'received'), 'utf8'), spec)
})
