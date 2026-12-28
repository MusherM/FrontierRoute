import { englishMessage } from '../lib/messages.mjs'

const languages = ['auto', 'en', 'zh']
const preferenceKey = 'frontier-route.language'
const listeners = new Set()

export function resolveLocale(preference, host, browser) {
  const tag = preference === 'zh' || preference === 'en' ? preference : host || browser || 'zh'
  return /^zh(?:$|[-_])/i.test(tag) ? 'zh-CN' : 'en-US'
}

function readPreference() {
  try {
    const value = globalThis.window?.localStorage.getItem(preferenceKey)
    if (languages.includes(value)) return value
  } catch {
    // Some embedded frames only allow in-memory preferences.
  }
  return 'auto'
}

function currentLocale() {
  const frame = globalThis.window
  return resolveLocale(language, frame?.orca?.locale, frame?.navigator?.language)
}

export let language = readPreference()
export let locale = currentLocale()
export let isZh = locale === 'zh-CN'
export const t = (zh, en) => isZh ? zh : en

export function localized(zh, en) {
  const labels = {}
  for (const key of Object.keys(zh)) {
    Object.defineProperty(labels, key, { enumerable: true, get: () => t(zh[key], en[key]) })
  }
  return labels
}

export function onLocaleChange(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function syncLocale() {
  const next = currentLocale()
  if (next === locale) return
  locale = next
  isZh = locale === 'zh-CN'
  for (const listener of listeners) listener()
}

export function setLanguage(value) {
  if (!languages.includes(value)) return
  language = value
  try {
    globalThis.window?.localStorage.setItem(preferenceKey, value)
  } catch {
    // The selection still applies to the open panel.
  }
  syncLocale()
}

export const translateMessage = (text) => isZh ? text : englishMessage(text)
