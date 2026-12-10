import { describe, expect, it } from 'vitest'
import { SUMMER_DAY } from '../src/core/fixtures'
import { createGrid } from '../src/core/grid'
import { AtmosphereModel } from '../src/core/model'
import { validateNestGeometry } from '../src/core/nest-geometry'
import { WaterReflux } from '../src/core/nest-reflux'
import { CoupledNest } from '../src/core/research-nesting'

const config = { ...SUMMER_DAY, followStorm: false, transport: 'weno', lightning: false, off: ['surface'] } as const
const options = { offsetX: 2400, offsetY: 2400 }

function models() {
  const shape = { nx: 24, ny: 24, nz: 6, height: 3000 }
  return {
    parent: new AtmosphereModel(config, createGrid({ ...shape, width: 14400, depth: 14400 })),
    child: new AtmosphereModel(config, createGrid({ ...shape, width: 7200, depth: 7200 })),
  }
}

describe('water reflux at a fixed interface', () => {
  it('corrects all four sides using interpolated fine faces and full local step weights', () => {
    const { parent, child } = models()
    const geometry = validateNestGeometry(parent.grid, child.grid, options)
    const reflux = new WaterReflux(parent, child, geometry)
    parent.rain.fill(0.01)
    parent.rainNumber.fill(100)
    child.rain.fill(0.02)
    child.rainNumber.fill(200)
    const old = parent.rain[0]
    reflux.begin()
    reflux.capture({ horizontalScalarFlux: () => 0 }, 2, [parent.rain], false)
    const linear = { horizontalScalarFlux: (_q: Float32Array, x: number, y: number, _k: number, axis: 0 | 1) => 0.001 * (1 + (axis === 0 ? x : y)) }
    reflux.capture(linear, 1, [child.rain], true)
    reflux.capture(linear, 1, [child.rain], true)
    const report = reflux.finish()
    const at = (x: number, y: number) => x + y * parent.grid.nx
    for (const [x, y, signedFlux] of [[5, 7, -0.0035], [14, 7, 0.0195], [7, 5, -0.0035], [7, 14, 0.0195]]) {
      const expected = Math.fround(old + 2 * signedFlux / (600 * parent.env.rho[0]))
      expect(parent.rain[at(x, y)]).toBe(expected)
      expect(parent.rainNumber[at(x, y)]).toBe(Math.fround(100 * expected / old))
    }
    expect(parent.rain[at(6, 6)]).toBe(child.rain[0])
    expect(parent.rainNumber[at(6, 6)]).toBe(200)
    expect(parent.rain[at(5, 5)]).toBe(old)
    expect(Math.abs(report.appliedKg - report.requestedKg - report.clippedKg - report.roundoffKg))
      .toBeLessThanOrEqual(1e-10 * report.requestedAbsKg)

    reflux.begin()
    const constant = { horizontalScalarFlux: () => 0.125 }
    reflux.capture(constant, 2, [parent.rain], false)
    reflux.capture(constant, 1, [child.rain], true)
    reflux.capture(constant, 1, [child.rain], true)
    const matching = reflux.finish()
    expect(matching.requestedAbsKg).toBe(0)
    expect(matching.cumulativeRequestedAbsKg).toBe(report.requestedAbsKg)
  })

  it('accounts for clipping and leaves moments empty for newly added rain', () => {
    const { parent, child } = models()
    const reflux = new WaterReflux(parent, child, validateNestGeometry(parent.grid, child.grid, options))
    parent.rain.fill(0)
    parent.rainNumber.fill(0)
    const left = 5 + 7 * parent.grid.nx, right = 14 + 7 * parent.grid.nx
    parent.rain[left] = 0.0001
    parent.rainNumber[left] = 30
    reflux.begin()
    reflux.capture({ horizontalScalarFlux: () => 1 }, 3, [child.rain], true)
    let traced = 0
    const report = reflux.finish(event => {
      expect(event.field).toBe('rain')
      expect(event.sign).toBe(-1)
      expect(event.clippedKg).toBeCloseTo(event.coarseKg - event.fineKg - event.availableKg, 6)
      traced += event.clippedKg
    })
    expect(traced).toBe(report.clippedKg)
    expect(parent.rain[left]).toBe(0)
    expect(parent.rainNumber[left]).toBe(0)
    expect(parent.rain[right]).toBeGreaterThan(0)
    expect(parent.rainNumber[right]).toBe(0)
    expect(report.clippedKg).toBeGreaterThan(0)
    expect(Math.abs(report.appliedKg - report.requestedKg - report.clippedKg - report.roundoffKg))
      .toBeLessThanOrEqual(1e-10 * report.requestedAbsKg)
  })

  it.each([[0, false], [0.25, false], [0, true], [0.25, true]] as const)(
    'runs a real CPU step with feedback=%s and waterReflux=%s', (feedback, waterReflux) => {
      const { parent, child } = models()
      const nest = new CoupledNest(parent, child, { ...options, feedback, waterReflux })
      const step = nest.step(3, 2)
      expect(step.feedbackPoints > 0).toBe(feedback > 0)
      expect(nest.lastReflux !== undefined).toBe(waterReflux)
      if (waterReflux) expect(nest.lastReflux!.requestedAbsKg).toBeGreaterThan(0)
      expect([parent.time, child.time]).toEqual([3, 3])
    },
  )
})
