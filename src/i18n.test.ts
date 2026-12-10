import { afterEach, describe, expect, it, vi } from 'vitest'
import { decimal, homeEntryPath, L, lang, otherLanguagePath, preferredLang, setLang } from './i18n'

describe('interface language', () => {
  afterEach(() => { setLang('ru'); vi.unstubAllGlobals() })

  it('is Russian without a page (tests, scripts) and picks the pair by the language', () => {
    expect(lang()).toBe('ru')
    expect(L('гроза', 'storm')).toBe('гроза'); expect(decimal(1.25, 1)).toBe('1,3')
    setLang('en')
    expect(L('гроза', 'storm')).toBe('storm'); expect(decimal(1.25, 1)).toBe('1.3')
  })

  it('maps a page to the same page in the other language, under the site’s base', () => {
    expect(otherLanguagePath('/MeteoLAB/guide/meteo/', '/MeteoLAB/')).toBe('/MeteoLAB/en/guide/meteo/')
    expect(otherLanguagePath('/MeteoLAB/en/guide/meteo/', '/MeteoLAB/')).toBe('/MeteoLAB/guide/meteo/')
    expect(otherLanguagePath('/MeteoLAB/', '/MeteoLAB/')).toBe('/MeteoLAB/en/')
    expect(otherLanguagePath('/MeteoLAB/en/', '/MeteoLAB/')).toBe('/MeteoLAB/ru/')
    expect(otherLanguagePath('/MeteoLAB/ru/index.html', '/MeteoLAB/')).toBe('/MeteoLAB/en/')
    expect(otherLanguagePath('/en/simulator/', '/')).toBe('/simulator/')
  })

  it('starts in English and respects an explicit Russian choice', () => {
    vi.stubGlobal('navigator', { languages: ['ru-RU'] })
    const getItem = vi.fn<() => string | null>().mockReturnValue(null)
    vi.stubGlobal('localStorage', { getItem })
    expect(preferredLang()).toBe('en')
    getItem.mockReturnValue('ru')
    expect(preferredLang()).toBe('ru')
    getItem.mockImplementation(() => { throw new Error('storage disabled') })
    expect(preferredLang()).toBe('en')
  })

  it('keeps the site base, query, and fragment for shared runs and landing links', () => {
    expect(homeEntryPath('/MeteoLAB/', '?cfg=abc%2B123&seed=42', '#radar', 'en'))
      .toBe('/MeteoLAB/en/simulator/?cfg=abc%2B123&seed=42#radar')
    expect(homeEntryPath('/MeteoLAB/', '?cfg=abc', '', 'ru')).toBe('/MeteoLAB/simulator/?cfg=abc')
    expect(homeEntryPath('/', '?seed=42', '#scenarios', 'en')).toBe('/en/?seed=42#scenarios')
    expect(homeEntryPath('/', '', '#scenarios', 'ru')).toBe('/ru/#scenarios')
  })
})
