import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveLocale, onLocaleChange, setLanguage, locale, translateMessage } from '../panel/i18n.mjs'
import { cost, levels, viewNames, tierShort } from '../panel/common.mjs'
import { chartSVG } from '../panel/chart.mjs'
import { compare } from '../lib/service.mjs'
import { formatCountdown } from '../lib/pricing.mjs'
import { fixture, now, custom } from './fixtures.mjs'

test('面板语言依次使用手动选择、Orca 和浏览器，未支持的语言显示英文', () => {
  assert.equal(resolveLocale('en', 'zh-CN', 'zh'), 'en-US')
  assert.equal(resolveLocale('zh', 'en-US'), 'zh-CN')
  assert.equal(resolveLocale('auto', 'zh-Hant', 'en'), 'zh-CN')
  assert.equal(resolveLocale('auto', 'de-DE', 'zh-CN'), 'en-US')
  assert.equal(resolveLocale('auto', undefined, 'zh_CN'), 'zh-CN')
})

test('语言切换同步刷新标签、时间单位、服务消息与图表，保留价格和模型 ID', (ctx) => {
  const changes = []
  const unsubscribe = onLocaleChange(() => changes.push(locale))
  ctx.after(() => {
    unsubscribe()
    setLanguage('auto')
  })
  setLanguage('en')
  setLanguage('en')
  setLanguage('invalid')
  assert.equal(levels.medium, 'Medium')
  assert.equal(tierShort.hard, 'H')
  assert.equal(viewNames.effective, 'Effective cost')
  assert.equal(cost(0.049), '$0.049')
  assert.equal(translateMessage('Orca 额度 · 超时'), 'Orca quota · Timed out')
  assert.equal(translateMessage('gateway/模型/42'), 'gateway/模型/42')
  for (const [minutes, expected] of [[1, '1 minute'], [60, '1 hour'], [330, '5.5 hours'], [2880, '2 days']]) {
    assert.equal(translateMessage(formatCountdown(minutes * 60000)), expected)
  }
  const p = compare(fixture({ config: custom }), { bench: 'general', level: 'medium' }, now)
  const chart = () => chartSVG(p.plot, p.result.reference, 280, true, p.selected, { floor: p.result.floor })
  assert.match(chart(), /Score/)
  assert.match(chart(), /Unlimited/)
  assert.doesNotMatch(chart(), /[\u3400-\u9fff]|NaN|undefined/)
  setLanguage('zh')
  assert.equal(levels.medium, '中等')
  assert.equal(cost(0.049), '$0.049')
  assert.equal(translateMessage('Orca 额度 · 超时'), 'Orca 额度 · 超时')
  assert.match(chart(), /得分/)
  assert.deepEqual(changes, ['en-US', 'zh-CN'])
})
