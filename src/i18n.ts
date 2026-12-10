// The interface's language (2.7.1): Russian at the site's root, English under /en/ (the same bundle; the English
// pages are their own HTML files). A text is written as a pair L('русский', 'English') where it is used, so a change
// to one stays next to the other. The physics' worker learns the language from its first message (setLang); in
// tests and scripts, with no page, it is Russian.

export type Lang = 'ru' | 'en'

let current: Lang = typeof document !== 'undefined' && /\/en\//.test(location.pathname) ? 'en' : 'ru'

/** The language now. */
export const lang = () => current
/** Sets the language (the worker, from the page's; tests). */
export function setLang(l: Lang) { current = l }
/** The text in the language now. */
export const L = (ru: string, en: string) => current === 'en' ? en : ru

/** A number with the language's decimal separator (a comma in Russian, as the texts write it). */
export const decimal = (v: number, digits: number) => current === 'en' ? v.toFixed(digits) : v.toFixed(digits).replace('.', ',')

/** The same page in the other language: /MeteoLAB/guide/ ⇄ /MeteoLAB/en/guide/ (with the query and the hash). */
export function otherLanguagePath(path: string, base: string) {
  const rest = path.startsWith(base) ? path.slice(base.length) : path.replace(/^\//, '')
  if (/^en\/(?:index\.html)?$/.test(rest)) return base + 'ru/'
  if (/^(?:ru\/(?:index\.html)?|index\.html)$/.test(rest)) return base + 'en/'
  return rest.startsWith('en/') ? base + rest.slice(3) : `${base}en/${rest}`
}

const CHOICE = 'meteolab-lang'
/** Remembers the visitor's choice of language (so the home page no longer guesses it). */
export function rememberLang(l: Lang) { try { localStorage.setItem(CHOICE, l) } catch { /* guessed again next time */ } }
/** An explicit preference wins. The public entry opens in English on first visit. */
export function preferredLang(): Lang {
  try { if (localStorage.getItem(CHOICE) === 'ru') return 'ru' } catch { /* English is available without storage */ }
  return 'en'
}

export function homeEntryPath(base: string, search: string, hash: string, language: Lang) {
  // Old experiment links used the site root before the simulator had its own URL.
  const shared = new URLSearchParams(search).has('cfg')
  const page = shared ? (language === 'en' ? 'en/simulator/' : 'simulator/') : `${language}/`
  return base + page + search + hash
}
