import { describe, expect, it } from 'vitest'
import { parseSounding, SCENARIOS, type SimConfig } from './core'
import oax2014 from '../tests/fixtures/soundings/oax-2014-06-16-19z.sharppy?raw'
import { SUMMER_DAY } from './core/fixtures'
import { cleanSettings, decodeSettings, encodeSettings, toCsv } from './share'

const NAMES = SCENARIOS.map(s => s.name)
const encodeText = (json: string) => btoa(json).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const encode = (data: unknown) => btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(data)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

describe('shared links and CSV (src/share.ts)', () => {
  it('carries a domain of its own size', () => {
    const base: SimConfig = { ...SUMMER_DAY }
    expect(decodeSettings(encodeSettings({ ...base, domain: 'custom', domainSize: [72, 54] }, base, null), NAMES)!.values).toEqual({ domain: 'custom', domainSize: [72, 54] })
  })

  it('preserves a signed manual vector and an explicit return to auto over a preset vector', () => {
    const base: SimConfig = { ...SUMMER_DAY, frameMotion: [8, 4] }
    const manual = { ...base, frameMotion: [-12.5, 17.25] as const }
    expect(decodeSettings(encodeSettings(manual, base, NAMES[0]), NAMES)?.values.frameMotion).toEqual([-12.5, 17.25])
    const auto = { ...base, frameMotion: null }
    expect(decodeSettings(encodeSettings(auto, base, NAMES[0]), NAMES)?.values).toEqual({ frameMotion: null })
    expect(cleanSettings({ frameMotion: null, domainSize: null })).toEqual({ frameMotion: null })
  })

  it('carries a moving front, and drops a broken one', () => {
    const base: SimConfig = { ...SUMMER_DAY }, frontLine = { kind: 'cold' as const, contrast: 6, depth: 1.5, slope: 80, speed: 8, heading: 90, start: -15 }
    expect(decodeSettings(encodeSettings({ ...base, frontLine }, base, null), NAMES)!.values).toEqual({ frontLine })
    for (const bad of [{ ...frontLine, kind: 'hot' }, { ...frontLine, depth: 50 }, { ...frontLine, extra: 1 }]) expect(cleanSettings({ frontLine: bad })).toEqual({})
  })

  it('carries the processes switched off, and drops unknown or repeated ones', () => {
    const base: SimConfig = { ...SUMMER_DAY }, off = ['evaporation', 'surface'] as const
    expect(decodeSettings(encodeSettings({ ...base, off }, base, null), NAMES)!.values).toEqual({ off })
    for (const bad of [['radiation'], ['loading', 'loading'], [], 'coriolis']) expect(cleanSettings({ off: bad })).toEqual({})
  })

  it('carries the large-scale advection, and drops a broken one', () => {
    const base: SimConfig = { ...SUMMER_DAY }, largeScale = [{ quantity: 'moisture' as const, bottom: 0, top: 1, amount: 2, start: 0, hours: 3 }, { quantity: 'temperature' as const, bottom: 4, top: 9, amount: -2.5, start: 1, hours: 2 }]
    expect(decodeSettings(encodeSettings({ ...base, largeScale }, base, null), NAMES)!.values).toEqual({ largeScale })
    for (const bad of [[{ ...largeScale[0], quantity: 'wind' }], [{ ...largeScale[0], top: -1 }], [{ ...largeScale[0], amount: 99 }], [{ ...largeScale[0], extra: 1 }]]) expect(cleanSettings({ largeScale: bad })).toEqual({})
  })

  it('carries the zones of the environment, and drops broken ones', () => {
    const base: SimConfig = { ...SUMMER_DAY }, zones = [{ points: [[1, 2], [10.123456, 2], [10, 9]] as [number, number][], temperature: 2.5, moisture: -1 }]
    const back = decodeSettings(encodeSettings({ ...base, zones }, base, null), NAMES)!
    expect(back.values.zones).toEqual([{ points: [[1, 2], [10.1235, 2], [10, 9]], temperature: 2.5, moisture: -1 }])
    for (const bad of [[{ points: [[1, 2], [3, 4]], temperature: 1, moisture: 0 }], [{ points: [[1, 2], [3, 4], [5, 6]], temperature: 99, moisture: 0 }], [{ points: [[1, 2], [3, 4], [5, 6]], temperature: 1, moisture: 0, evil: 1 }], 'zones'])
      expect(cleanSettings({ zones: bad })).toEqual({})
  })


  it('carries the changed settings and the scenario, and gives them back', () => {
    const base: SimConfig = { ...SUMMER_DAY, ...SCENARIOS[2].values }
    const config: SimConfig = { ...base, surfaceTemp: 31.5, wind6: 25, surfaceType: 'urban', domain: 'large', frameMotion: [14, 0], followStorm: false, nightInversion: 4 }
    const link = encodeSettings(config, base, SCENARIOS[2].name)
    expect(link).toMatch(/^[A-Za-z0-9_-]+$/)
    const back = decodeSettings(link, NAMES)!
    expect(back.scenario).toBe(2)
    expect(back.values).toEqual({ surfaceTemp: 31.5, wind6: 25, surfaceType: 'urban', domain: 'large', frameMotion: [14, 0], followStorm: false, nightInversion: 4 })
    // Nothing changed: an empty set of values.
    expect(decodeSettings(encodeSettings(base, base, null), NAMES)).toEqual({ scenario: null, values: {} })
  })

  it('finds the scenario by name; the first links (numbers in the old order) still open the same one', () => {
    expect(decodeSettings(encode({ n: 'HSLC', c: {} }), NAMES)!.scenario).toBe(NAMES.indexOf('HSLC'))
    expect(decodeSettings(encode({ s: 5, c: {} }), NAMES)!.scenario).toBe(NAMES.indexOf('HSLC'))
    // Renamed (2026-10-12): the old name opens the scenario under its new one.
    expect(decodeSettings(encode({ n: 'Сдвиг ветра', c: {} }), NAMES)!.scenario).toBe(NAMES.indexOf('Многоячейковая гроза'))
    expect(decodeSettings(encode({ s: 2, c: {} }), NAMES)!.scenario).toBe(NAMES.indexOf('Многоячейковая гроза'))
    // Retired ones (the first loaded gun, 2026-10-11; «Сухой воздух», 2026-10-12): their own values under the link's,
    // without a scenario — the same experiment. The new «Заряженное ружьё» keeps its name for itself.
    const gun = decodeSettings(encode({ s: 4, c: { hour: 9 } }), NAMES)!
    expect(gun.scenario).toBeNull(); expect(gun.values).toMatchObject({ capStrength: 3, capHeight: 1, surfaceTemp: 30, hour: 9 })
    expect(decodeSettings(encode({ n: 'Заряженное ружьё', c: {} }), NAMES)!.scenario).toBe(NAMES.indexOf('Заряженное ружьё'))
    const dry = decodeSettings(encode({ n: 'Сухой воздух', c: { rhMid: 20 } }), NAMES)!
    expect(dry.scenario).toBeNull(); expect(dry.values).toMatchObject({ rhMid: 20, rhLow: 35, surfaceTemp: 25.5, bubbleRadius: 2.5 })
    expect(decodeSettings(encodeSettings(SUMMER_DAY, SUMMER_DAY, 'Нет такого'), NAMES)!.scenario).toBeNull()
  })

  it('drops whatever is unknown or of the wrong kind, and refuses a broken link', () => {
    const back = decodeSettings(encode({ s: 99, c: { surfaceTemp: '30', surfaceType: 'lava', wind0: 1e9, hour: 7, frameMotion: [1, 'x'], constructor: 1, seed: 5 } }), NAMES)!
    // A whole positive seed is a known setting too (files carry it; a link has it as ?seed= as well).
    expect(back).toEqual({ scenario: null, values: { hour: 7, seed: 5 } })
    // A "__proto__" key in the JSON itself is dropped and pollutes nothing.
    expect(decodeSettings(encodeText('{"c":{"__proto__":{"polluted":1},"hour":8}}'), NAMES)!.values).toEqual({ hour: 8 })
    expect(({} as Record<string, unknown>).polluted).toBeUndefined()
    expect(decodeSettings('%%%not base64', NAMES)).toBeNull()
    expect(decodeSettings(encode([1, 2]), NAMES)).toEqual({ scenario: null, values: {} })
  })

  it('writes CSV with a header, rounded numbers and quoted text', () => {
    const csv = toCsv([{ t: 30, w: 12.34567, note: 'a, "b"' }, { t: 60, w: NaN, note: '' }], [['t_s', r => r.t], ['w_ms', r => r.w], ['note', r => r.note]])
    expect(csv).toBe('t_s,w_ms,note\n30,12.346,"a, ""b"""\n60,,""\n')
  })

  it('carries a loaded sounding (2.2): short enough for a link, read back to rounding, junk and short ones refused', () => {
    const file = parseSounding(oax2014), sounding = { name: 'OAX 140616/1900', levels: file.levels }
    const link = encodeSettings({ ...SUMMER_DAY, sounding }, SUMMER_DAY, null)
    // ~150 levels of a radiosonde: a few kilobytes.
    expect(link.length).toBeLessThan(9000)
    const back = decodeSettings(link, NAMES)!.values.sounding!
    expect(back.name).toBe('OAX 140616/1900'); expect(back.levels).toHaveLength(file.levels.length)
    back.levels.forEach((l, k) => {
      const o = file.levels[k]
      expect(l.z).toBeCloseTo(o.z, -1); expect(l.p).toBeCloseTo(o.p, -1); expect(l.t).toBeCloseTo(o.t, 2)
      expect(l.td === null).toBe(o.td === null); expect(l.u === null).toBe(o.u === null)
    })
    // A .meteolab file keeps the config as it is (objects): read back the same way.
    expect(cleanSettings({ sounding }).sounding!.levels).toHaveLength(file.levels.length)
    // Refused: heights not rising, a temperature out of range, below 10 km, not an array.
    const bad = (levels: unknown) => cleanSettings({ sounding: { levels } }).sounding
    expect(bad(file.levels.map((l, k) => k === 3 ? { ...l, z: 1 } : l))).toBeUndefined()
    expect(bad(file.levels.map((l, k) => k === 3 ? { ...l, t: 900 } : l))).toBeUndefined()
    expect(bad(file.levels.filter(l => l.z < 8000))).toBeUndefined()
    expect(bad('levels')).toBeUndefined()
  })
})
