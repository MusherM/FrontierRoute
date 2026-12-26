#!/usr/bin/env node
// 校验、同步远程订阅套餐先验表（pricing.json）或执行一次本地用量校准。
import { parseArgs } from 'node:util'
import { mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { bundledPricing, pricingSummary, validatePricingData } from '../lib/pricing.mjs'
import { profile } from '../lib/policy.mjs'
import { discover } from '../lib/service.mjs'

const help = `sync-pricing.mjs · 校验与同步订阅套餐折算先验表（pricing.json）

  node scripts/sync-pricing.mjs --check
  node scripts/sync-pricing.mjs --url https://example.com/pricing.json [--bundled] [--dry-run]
  node scripts/sync-pricing.mjs --calibrate [--source both|orca|codexbar]

  --check      校验包内 data/pricing.json 及本机 pricing-override.json 的格式
  --url        拉取远程 HTTPS 价格先验 JSON（默认写入 ~/.config/frontier-route/pricing-override.json）
  --bundled    配合 --url 使用，直接更新包内 data/pricing.json
  --calibrate  执行一次本机用量校准（未装 CodexBar 时自动回退 pricing.json）
  --source     both | orca | codexbar
  --dry-run    仅校验并预览，不写入文件
  --help       查看说明
`

const bundledPath = new URL('../data/pricing.json', import.meta.url)
const overridePath = (home = homedir()) => join(home, '.config', 'frontier-route', 'pricing-override.json')

async function atomicWrite(file, content) {
  await mkdir(dirname(file), { recursive: true, mode: 0o700 })
  const tmp = file + '.' + randomUUID()
  try {
    const dest = await open(tmp, 'wx', 0o600)
    try {
      await dest.writeFile(content)
      await dest.sync()
    } finally {
      await dest.close()
    }
    await rename(tmp, file)
  } finally {
    await unlink(tmp).catch(() => {})
  }
}

async function main() {
  const { values: v } = parseArgs({
    strict: true,
    options: {
      check: { type: 'boolean' },
      url: { type: 'string' },
      bundled: { type: 'boolean' },
      calibrate: { type: 'boolean' },
      source: { type: 'string' },
      'dry-run': { type: 'boolean' },
      help: { short: 'h', type: 'boolean' }
    }
  })
  if (v.help) return console.log(help)

  if (v.check) {
    const bundled = validatePricingData(JSON.parse(await readFile(bundledPath, 'utf8')))
    let override = null
    try {
      override = validatePricingData(JSON.parse(await readFile(overridePath(), 'utf8')))
    } catch (err) {
      if (err.code !== 'ENOENT') throw err
    }
    console.log(
      JSON.stringify(
        {
          ok: true,
          bundledDate: bundled.date,
          bundledPlans: Object.keys(bundled.plans),
          overrideDate: override?.date ?? null,
          overridePlans: override ? Object.keys(override.plans) : []
        },
        null,
        2
      )
    )
    return
  }

  if (v.calibrate) {
    const state = await discover({ source: v.source })
    const summary = pricingSummary(state, state.pricingCatalog ?? bundledPricing)
    console.log(
      JSON.stringify(
        {
          at: state.at,
          calibrationStatus: state.calibrationStatus,
          calibrationHint: state.calibrationHint,
          detectedPlans: state.detectedPlans,
          pools: summary.pools
        },
        null,
        2
      )
    )
    return
  }

  let url = v.url
  if (!url) {
    const { config } = await profile()
    url = config.pricing?.feedUrl ?? null
  }
  if (!url) throw new Error('请通过 --url 指定 HTTPS 价格表地址，或在策略中设置 pricing.feedUrl')
  const parsedUrl = new URL(url)
  if (parsedUrl.protocol !== 'https:') throw new Error('远程价格表仅支持 https 协议')

  const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const text = await res.text()
  if (Buffer.byteLength(text) > 256 * 1024) throw new Error('远程价格表文件过大')
  const data = validatePricingData(JSON.parse(text))
  const formatted = JSON.stringify(data, null, 2) + '\n'

  if (!v['dry-run']) {
    if (v.bundled) await writeFile(bundledPath, formatted)
    else await atomicWrite(overridePath(), formatted)
  }
  console.log(
    JSON.stringify(
      {
        written: !v['dry-run'],
        target: v.bundled ? 'data/pricing.json' : overridePath(),
        date: data.date ?? null,
        plans: Object.keys(data.plans)
      },
      null,
      2
    )
  )
}

main().catch((err) => {
  console.error(JSON.stringify({ error: err.message }))
  process.exitCode = 1
})
