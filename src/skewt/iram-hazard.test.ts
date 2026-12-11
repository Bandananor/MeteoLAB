import { describe, expect, it } from 'vitest'
import { createGrid, domainGrid, Environment, parcelIndices, SCENARIOS, stormIndices } from '../core'
import { DEFAULTS } from '../defaults'
import { classifyIramHazard, iramHazardFromSounding } from './iram-hazard'

const strong = {
  storm: { effective: { base: 0, top: 1500, srh: 250, shear: 28 }, stpEffective: 3, stp: 3, srh01: 220, scp: 8, shear06: 26 },
  surfaceLcl: 800, mixedLayerLcl: 1000, mixedLayerCin: 25,
  stormRelativeWind46: 8, shear08: 25, lapse01: 6, lowMidRh: 65,
}

describe('IRAM sounding hazard guidance', () => {
  it('requires both STPs, effective helicity, surface LCL and weak inhibition for PDS TOR', () => {
    expect(classifyIramHazard(strong)).toBe('PDS TOR')
    expect(classifyIramHazard({ ...strong, storm: { ...strong.storm, stp: 2.99 } })).toBe('TOR')
    expect(classifyIramHazard({ ...strong, storm: { ...strong.storm, effective: { ...strong.storm.effective, srh: 199 } } })).toBe('TOR')
    expect(classifyIramHazard({ ...strong, surfaceLcl: 1000 })).toBe('TOR')
    expect(classifyIramHazard({ ...strong, mixedLayerCin: 50 })).toBe('TOR')
  })

  it('converts the SHARPpy wind thresholds from knots to m/s', () => {
    expect(classifyIramHazard({ ...strong, stormRelativeWind46: 7.7 })).toBe('TOR')
    expect(classifyIramHazard({ ...strong, shear08: 23.1 })).toBe('TOR')
  })

  it('distinguishes TOR and MRGL TOR when STP is near 1', () => {
    const moderate = { ...strong, storm: { ...strong.storm, stpEffective: 1, stp: .2 } }
    expect(classifyIramHazard(moderate)).toBe('TOR')
    const weakerFlow = { ...moderate, stormRelativeWind46: 6, shear08: 19 }
    expect(classifyIramHazard(weakerFlow)).toBe('TOR') // Humidity and lapse rate supply the other TOR branch.
    expect(classifyIramHazard({ ...weakerFlow, lowMidRh: 59 })).toBe('MRGL TOR')
    expect(classifyIramHazard({ ...moderate, mixedLayerCin: 150 })).toBe('SVR')
  })

  it('keeps severe-storm guidance when the inflow is elevated', () => {
    const elevated = { ...strong.storm, effective: { ...strong.storm.effective, base: 300 } }
    expect(classifyIramHazard({ ...strong, storm: elevated })).toBe('SVR')
    expect(classifyIramHazard({ ...strong, storm: { ...elevated, shear06: 18 } })).toBe('MRGL SVR')
    expect(classifyIramHazard({ ...strong, storm: { ...elevated, scp: .49 } })).toBe('NONE')
    expect(classifyIramHazard({ ...strong, storm: { ...elevated, effective: null } })).toBe('NONE')
  })

  it.each([
    ['HSLC', 'TOR'],
    ['Классическая суперячейка', 'TOR'],
    ['Суперячейка WK', 'MRGL SVR'],
    ['Микропорыв', 'NONE'],
  ])('classifies the built-in sounding %s as %s', (name, category) => {
    const config = { ...DEFAULTS, ...SCENARIOS.find(s => s.name === name)!.values }
    const grid = createGrid(domainGrid(config.domain, config.top, config.domainSize))
    const env = new Environment(config, grid)
    const parcels = parcelIndices(env, grid.height)
    expect(iramHazardFromSounding(env, grid.height, parcels, stormIndices(env, parcels))).toBe(category)
  })

  it('retains SVR for a supercell sounding above a cold surface layer', () => {
    const config = { ...DEFAULTS, ...SCENARIOS.find(s => s.name === 'Классическая суперячейка')!.values }
    const grid = createGrid(domainGrid(config.domain, config.top, config.domainSize))
    const base = new Environment(config, grid)
    const env: Environment = Object.create(base, {
      temperatureEnv: { value: (z: number) => base.temperatureEnv(z) - Math.max(0, 12 * (1 - z / 800)) },
    })
    const parcels = parcelIndices(env, grid.height), storm = stormIndices(env, parcels)
    expect(storm.effective?.base).toBe(300)
    expect(iramHazardFromSounding(env, grid.height, parcels, storm)).toBe('SVR')
  })
})
