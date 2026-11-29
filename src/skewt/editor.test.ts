import { describe, expect, it } from 'vitest'
import { createGrid, Environment, environmentProfile } from '../core'
import { SUMMER_DAY } from '../core/fixtures'
import { cleanSettings, decodeSettings, encodeSettings } from '../share'
import { editTemperature, prepareEditedSounding, sampleInitialSounding, temperatureHandles } from './editor'

const grid = createGrid()
const environment = new Environment(SUMMER_DAY, grid, environmentProfile(SUMMER_DAY, grid.height))

describe('Skew-T initial temperature editing', () => {
  it('tapers between neighboring handles and leaves the wind and water vapour intact', () => {
    const original = sampleInitialSounding(environment, grid.height), handles = temperatureHandles(original)
    const selected = 4, edited = editTemperature(original, handles, selected, 4)
    const center = handles[selected], lower = handles[selected - 1], upper = handles[selected + 1]
    expect(edited[center].t - original[center].t).toBeCloseTo(4)
    expect(edited[lower]).toBe(original[lower]); expect(edited[upper]).toBe(original[upper])
    expect(edited[lower + 1].t - original[lower + 1].t).toBeGreaterThan(0)
    expect(edited.map(({ p, z, qv, td, u, v }) => [p, z, qv, td, u, v]))
      .toEqual(original.map(({ p, z, qv, td, u, v }) => [p, z, qv, td, u, v]))
    expect(editTemperature(original, handles, selected, 0)).toBe(original)
  })

  it('respects the dew point and produces a profile accepted by model, link and file loaders', () => {
    const original = sampleInitialSounding(environment, grid.height), handles = temperatureHandles(original)
    const levels = editTemperature(original, handles, 3, -100)
    expect(levels.every(l => l.t >= l.td!)).toBe(true)
    const config = { ...SUMMER_DAY, sounding: { name: 'Skew-T', levels } }
    expect(cleanSettings(config).sounding?.levels).toEqual(levels)
    const restored = decodeSettings(encodeSettings(config, SUMMER_DAY, null), [])?.values.sounding
    expect(restored?.levels.length).toBe(levels.length)
    const { env } = prepareEditedSounding(levels, config, grid)
    const launched = new Environment(config, grid, environmentProfile(config, grid.height))
    expect(env.theta).toEqual(launched.theta)
    expect(env.q).toEqual(launched.q)
  })
})
