import { describe, expect, it } from 'vitest'
import { SUMMER_DAY } from '../src/core/fixtures'
import { createGrid } from '../src/core/grid'
import { AtmosphereModel } from '../src/core/model'
import { refluxBox, validateNestGeometry } from '../src/core/nest-geometry'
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

  it('integrates diffusion with density, scalar factor and substep weights before limiting', () => {
    const { parent, child } = models()
    const r = new WaterReflux(parent, child, validateNestGeometry(parent.grid, child.grid, options))
    const k = 2, slope = 2 ** -16
    const { nx, layer } = child.grid
    parent.cloud.fill(.001)
    child.cloud.fill(0)
    for (let i = 0; i < layer; i++) child.cloud[k * layer + i] = (i % nx) * slope
    const kh = new Float64Array(child.grid.n).fill(120)
    const west = k * parent.grid.layer + 5 + 7 * parent.grid.nx, east = west + 9
    const initial = parent.cloud[west]
    r.begin()
    for (const dt of [1, 2]) r.captureMix(dt, kh, [[child.cloud, null, 3]], true)
    const report = r.finish()
    const change = 3 * 3 * 120 * slope / (child.grid.dx * parent.grid.dx)
    expect(parent.cloud[west]).toBe(Math.fround(initial + change))
    expect(parent.cloud[east]).toBe(Math.fround(initial - change))
    expect(parent.cloud[west - parent.grid.layer]).toBe(initial)
    expect(report.clippedKg).toBe(0)
    expect(report.mixingRequestedKg).toBeCloseTo(0, 8)
    expect(report.requestedAbsKg).toBeGreaterThan(0)

    // Opposing advection cancels diffusion even when the receiving cells start empty.
    parent.cloud.fill(0)
    r.begin()
    r.captureMix(3, kh, [[child.cloud, null, 3]], true)
    r.capture({ horizontalScalarFlux: (_a, _x, _y, z, axis) =>
      z === k && axis === 0 ? child.env.rho[k] * 3 * 120 * slope / child.grid.dx : 0 }, 3, [child.cloud], true)
    expect(r.finish().requestedAbsKg).toBeLessThan(1e-8)
  })

  it('requires the water register and observes mixing during a coupled step', () => {
    const { parent, child } = models()
    expect(() => new CoupledNest(parent, child, { ...options, mixReflux: true })).toThrow(/requires water reflux/)
    const nest = new CoupledNest(parent, child, { ...options, waterReflux: true, mixReflux: true })
    child.fixedViscosity = 120
    child.q[3 + 8 * child.grid.nx + child.grid.layer] += .001
    nest.step(3, 2)
    expect(Math.abs(nest.lastReflux!.mixingRequestedKg)).toBeGreaterThan(0)
    expect(nest.lastReflux!.cumulativeMixingRequestedKg).toBe(nest.lastReflux!.mixingRequestedKg)
  })

  it.each([[2, 2], [3, 3], [2, 3], [6, 6]])(
    'shares one fine cloud budget at the southwest corner for refinement %i × %i', (rx, ry) => {
      const { parent } = models()
      const child = new AtmosphereModel(config, createGrid({
        nx: 12 * rx, ny: 12 * ry, nz: 6, height: 3000, width: 7200, depth: 7200,
      }))
      const geometry = validateNestGeometry(parent.grid, child.grid, options)
      const { i0, j0 } = refluxBox(geometry, child.grid)
      const r = new WaterReflux(parent, child, geometry, true)
      parent.cloud.fill(0)
      child.cloud.fill(0)
      const k = 2, { nx, layer, dx, dy, hz } = child.grid
      const edge = Math.ceil((i0 - .5) * rx) + nx * Math.ceil((j0 - .5) * ry)
      const i = edge + k * layer
      const q = Math.fround(.001)
      child.cloud[i] = child.cloud[i + layer] = child.cloud[i - 1] = q
      child.ice[i] = q
      const area = dx * dy * (rx % 2 ? 1 : .5) * (ry % 2 ? 1 : .5)
      const mass = area * hz[k] * child.env.rho[k]
      // Both west and south require more liquid than the shared corner can supply.
      r.begin()
      r.capture({ horizontalScalarFlux: (_a, _x, _y, z) => z === k ? 1 : 0 }, 3, [child.cloud], true)
      const report = r.finish()
      expect(child.cloud[i]).toBe(Math.fround(q * .95))
      expect(child.cloud[i - 1]).toBe(q)
      expect(child.cloud[i + layer]).toBe(q)
      expect(child.ice[i]).toBe(q)
      expect(report.recoveredKg).toBeCloseTo((q - child.cloud[i]) * mass, 7)
      expect(report.cloudClippedKg).toBeGreaterThan(report.recoveredKg)
      expect(report.remainingKg).toBeCloseTo(report.clippedKg - report.recoveredKg, 7)
      const covered = geometry.parentI + i0 + (geometry.parentJ + j0) * parent.grid.nx + k * parent.grid.layer
      expect(parent.cloud[covered]).toBe(Math.fround(child.cloud[i] * area / (600 * 600)))
      r.begin()
      const next = r.finish()
      expect(next.recoveredKg).toBe(0)
      expect(next.cumulativeRecoveredKg).toBe(report.recoveredKg)
      expect(next.cumulativeRemainingKg).toBe(report.remainingKg)
    },
  )

  it('debits only the available deficit and leaves the default fine field unchanged', () => {
    for (const enabled of [false, true]) {
      const { parent, child } = models()
      const geometry = validateNestGeometry(parent.grid, child.grid, options)
      const r = new WaterReflux(parent, child, geometry, enabled)
      parent.cloud.fill(0)
      child.cloud.fill(.001)
      const old = child.cloud[0]
      r.begin()
      r.capture({ horizontalScalarFlux: (_a, _x, _y, k, axis) => k === 2 && axis === 0 ? .0001 : 0 }, 3, [child.cloud], true)
      const report = r.finish()
      expect(report.cloudClippedKg).toBeGreaterThan(0)
      if (enabled) {
        expect(report.recoveredKg / report.cloudClippedKg).toBeCloseTo(1, 3)
        expect(Math.min(...child.cloud)).toBeGreaterThan(old * .95)
      } else {
        expect(report.recoveredKg).toBe(0)
        expect(child.cloud.every(v => v === old)).toBe(true)
      }
    }
  })

  it('rejects cloud recovery without mixing reflux', () => {
    const { parent, child } = models()
    expect(() => new CoupledNest(parent, child, { ...options, waterReflux: true, cloudLimiter: true })).toThrow(/requires mixing reflux/)
  })

  it.each(['active', 'disabled', 'missing number', 'missing volume', 'trace mass'])(
    'limits graupel and its moments atomically before restriction: %s', mode => {
      const { parent, child } = models()
      for (const m of [parent, child]) {
        m.rainMoments = m.iceMoments = 2
        m.graupel.fill(0)
        m.graupelNumber.fill(0)
        m.graupelVolume.fill(0)
        m.cloud.fill(0)
      }
      const geometry = validateNestGeometry(parent.grid, child.grid, options)
      const { i0, j0 } = refluxBox(geometry, child.grid)
      const r = new WaterReflux(parent, child, geometry, true, mode !== 'disabled')
      const k = 2, { nx, layer, dx, dy, hz } = child.grid
      const i = 2 * i0 - 1 + (2 * j0 - 1) * nx + k * layer
      const q = Math.fround(mode === 'trace mass' ? 1e-12 : .001)
      const n = mode === 'missing number' ? 0 : 800
      const v = mode === 'missing volume' ? 0 : Math.fround(q / 400)
      child.graupel[i] = child.graupel[i + layer] = q
      child.graupelNumber[i] = n
      child.graupelVolume[i] = v
      child.cloud[i] = .001
      const cloud = child.cloud[i]
      r.begin()
      r.capture({ horizontalScalarFlux: (_a, _x, _y, z) => z === k ? 1 : 0 }, 3, [child.graupel, child.cloud], true)
      const report = r.finish()
      const next = mode === 'active' ? Math.fround(q * .95) : q
      const mass = dx * dy * .25 * hz[k] * child.env.rho[k]
      expect(child.graupel[i]).toBe(next)
      expect(child.graupelNumber[i]).toBe(Math.fround(n * (next / q)))
      expect(child.graupelVolume[i]).toBe(Math.fround(v * (next / q)))
      expect(child.graupel[i + layer]).toBe(q)
      expect(child.cloud[i]).toBe(Math.fround(cloud * .95))
      expect(report.graupelRecoveredKg).toBeCloseTo((q - next) * mass, 7)
      expect(report.recoveredKg).toBe(report.graupelRecoveredKg + report.cloudRecoveredKg)
      expect(report.graupelClippedKg).toBeGreaterThan(0)
      const covered = geometry.parentI + i0 + (geometry.parentJ + j0) * parent.grid.nx + k * parent.grid.layer
      for (const field of ['graupel', 'graupelNumber', 'graupelVolume'] as const) {
        expect(parent[field][covered]).toBe(Math.fround(child[field][i] / 16))
      }
      r.begin()
      const second = r.finish()
      expect(second.graupelRecoveredKg).toBe(0)
      expect(second.cumulativeGraupelRecoveredKg).toBe(report.graupelRecoveredKg)
      expect(second.cumulativeRemainingKg).toBe(report.remainingKg)
    },
  )

  it('guards the graupel limiter against missing cloud recovery or inactive ice moments', () => {
    const { parent, child } = models()
    const opts = { ...options, waterReflux: true, mixReflux: true, graupelLimiter: true }
    expect(() => new CoupledNest(parent, child, opts)).toThrow(/requires cloud recovery/)
    parent.iceMoments = child.iceMoments = 1
    expect(() => new CoupledNest(parent, child, { ...opts, cloudLimiter: true })).toThrow(/two-moment ice/)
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
