// 用明确的数据列生成便携快照。只解析 JSON，不执行报告脚本。
import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

const inputIdx = process.argv.indexOf('--input')
const source =
  inputIdx > 0 && process.argv[inputIdx + 1]
    ? process.argv[inputIdx + 1]
    : new URL('../../ModelHarnessBench/dev/model-harness-bench/reorg/kit/data.js', import.meta.url)
const target = new URL('../data/bench.json', import.meta.url)
const original = await readFile(source, 'utf8')
const json = original.trim().match(/^const\s+DATA\s*=\s*(\{.*\});?$/s)
if (!json) throw new Error('数据文件需要是单个 DATA 对象')
const data = JSON.parse(json[1])
const labels = {
  general: ['AA v5.1', 'AA_FULL', 'USD/task'],
  code: ['FrontierCode-AA 2.0', 'frontiercode-2-0', 'USD/suite'],
  terminal: ['Terminal-Bench 4.1', 'terminalbench-4-1', 'USD/suite'],
  reasoning: ['HLE-Diamond', 'hle-diamond', 'USD/suite']
}
const suites = {}
for (const [key, [name, field, unit]] of Object.entries(labels)) {
  const raw = key === 'general' ? data.AA_FULL : data.AA_PB[field]
  if (!Array.isArray(raw) || !raw.length) throw new Error('缺少评测 ' + field)
  const rows = []
  const names = new Set()
  for (const r of raw) {
    const match = /^(.+?)(?: \(([^()]+)\))?$/.exec(r.name)
    if (!match || names.has(r.name)) throw new Error('名称重复或格式未知 ' + r.name)
    names.add(r.name)
    if (!Number.isFinite(r.score) || r.score < 0 || r.score > 100) throw new Error('得分异常 ' + r.name)
    if ([r.cost, r.time].some((v) => v !== null && (!Number.isFinite(v) || v < 0))) {
      throw new Error('费用或时间异常 ' + r.name)
    }
    rows.push([match[1], match[2] ?? null, r.score, r.cost, r.time])
  }
  suites[key] = { name, field, unit, rows }
}
const snapshot = {
  date: '2026-12-22',
  source: 'dev/model-harness-bench/reorg/kit/data.js',
  sha256: createHash('sha256').update(original).digest('hex'),
  fields: ['model', 'effort', 'score', 'cost', 'minutesPerTask'],
  suites
}
const output =
  JSON.stringify(snapshot, null, 2).replace(
    /\[\n {10}"([^"\n]+)",\n {10}(.*?),\n {10}(.*?),\n {10}(.*?),\n {10}(.*?)\n {8}\]/g,
    '["$1", $2, $3, $4, $5]'
  ) + '\n'
if (process.argv.includes('--check')) {
  if (output !== (await readFile(target, 'utf8')))
    throw new Error('快照与项目数据不一致，请核对版本后重新生成')
} else {
  await writeFile(target, output)
}
console.log(
  snapshot.date,
  snapshot.sha256.slice(0, 12),
  Object.values(suites).map((s) => s.rows.length)
)
