import { language, locale, onLocaleChange, setLanguage, syncLocale, t } from './i18n.mjs'

const picker = document.getElementById('language')
const texts = Array.from(document.querySelectorAll('[data-en]'), (element) => ({
  element,
  zh: element.textContent,
  en: element.dataset.en
}))
const labels = Array.from(document.querySelectorAll('[data-en-label]'), (element) => ({
  element,
  zh: element.getAttribute('aria-label'),
  en: element.dataset.enLabel
}))

function renderLanguage() {
  document.documentElement.lang = locale
  for (const { element, zh, en } of texts) {
    // Keep previews and commands that have already replaced a loading message.
    if (element.textContent === zh || element.textContent === en) element.textContent = t(zh, en)
  }
  for (const { element, zh, en } of labels) {
    element.setAttribute('aria-label', t(zh, en))
    if (element.hasAttribute('title')) element.title = t(zh, en)
  }
}

picker.value = language
picker.addEventListener('change', () => setLanguage(picker.value))
onLocaleChange(renderLanguage)
window.addEventListener('languagechange', syncLocale)
window.addEventListener('focus', syncLocale)
window.orca?.on?.('theme', syncLocale)
renderLanguage()
