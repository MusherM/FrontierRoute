import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { groups } from './fixtures.mjs'

const cli = join(import.meta.dirname, '..', 'cli.mjs')
const zh = { LANG: 'zh_CN.UTF-8' }
const en = { LANG: 'en_US.UTF-8' }
const job = { level: 'medium', bench: 'code' }

function run(args, locale, { cwd, input = '', status = 0 } = {}) {
  const proc = spawnSync(process.execPath, [cli, ...args], {
    cwd,
    env: { HOME: cwd, USERPROFILE: cwd, ORCA_CLI_COMMAND: process.execPath, PATH: '', ...locale },
    input,
    encoding: 'utf8',
    timeout: 5000
  })
  assert.ifError(proc.error)
  assert.equal(proc.status, status, proc.stderr)
  return proc
}

test('CLI 语言遵循 LC_ALL、LC_MESSAGES、LANG 优先级，无环境变量时保留中文', () => {
  const help = (locale) => run(['--help'], locale).stdout
  const chinese = help(zh)
  const english = help(en)
  assert.match(chinese, /每项必填 level 和 bench/)
  assert.match(english, /JSON array/)
  assert.doesNotMatch(english, /\p{Script=Han}/u)
  assert.equal(help({}), chinese)
  assert.equal(help({ ...zh, LC_MESSAGES: 'fr_FR' }), english)
  assert.equal(help({ ...en, LC_MESSAGES: 'zh-Hant', LC_ALL: '' }), chinese)
  assert.equal(help({ ...zh, LC_MESSAGES: 'zh_TW', LC_ALL: 'C' }), english)
})

test('批次报错保留 JSON 结构、出错任务序号和字段名', () => {
  const input = JSON.stringify([job, { ...job, bench: 'invalid' }])
  for (const locale of [zh, en]) {
    const { stdout, stderr } = run(['batch'], locale, { input, status: 1 })
    assert.equal(stdout, '')
    const { error } = JSON.parse(stderr)
    assert.match(error, locale === zh ? /第 2 项.*bench/ : /job 2.*bench/i)
    if (locale === en) assert.doesNotMatch(error, /\p{Script=Han}/u)
  }
})

test('切换语言只影响终端摘要，结构化决策、启动参数和退出码保持一致', async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), 'frontier-locale-'))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  await writeFile(join(cwd, 'policy.json'), JSON.stringify({ bindings: { pi: 'unlimited' } }))
  await writeFile(join(cwd, 'agent'), `
    const result = process.argv[2] === 'installed' ? { agents: [{ id: 'pi' }] } : ${JSON.stringify(groups)}
    console.log(JSON.stringify({ ok: true, result }))
  `)
  await writeFile(join(cwd, 'account'), `console.log('{"ok":true,"result":{}}')`)
  const options = ['--source', 'orca', '--config', 'policy.json']
  const plan = ['plan', '--bench', job.bench, ...options]
  const english = run(plan, en, { cwd })
  assert.doesNotMatch(english.stdout + english.stderr, /\p{Script=Han}/u)
  assert.match(english.stdout, /Unlimited quota/)
  assert.match(run(plan, zh, { cwd }).stdout, /无限额度/)
  assert.doesNotMatch(run(['calibrate', ...options], en, { cwd }).stdout, /\p{Script=Han}/u)
  const input = JSON.stringify([job, { ...job, level: 'direct' }, { ...job, exclude: ['pi'] }])
  const plans = (locale) =>
    JSON.parse(run(['batch', ...options], locale, { cwd, input, status: 2 }).stdout).plans
  const result = plans(en)
  assert.deepEqual(result.map((p) => p.decision), ['worker', 'direct', 'hold'])
  assert.deepEqual(result, plans(zh))
  assert.ok(english.stdout.includes(result[0].args.join(' ')))
})
