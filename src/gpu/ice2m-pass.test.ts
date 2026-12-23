import { expect, it, vi } from 'vitest'
import { AtmosphereModel, createGrid, DT } from '../core'
import { SUMMER_DAY } from '../core/fixtures'
import { ice2mProcesses, type Ice2mFields } from '../core/ice2m'
import { Ice2mBatch } from '../core/ice2m-batch'
import { STATE_COLUMNS, STATE_FIELDS } from '../core/state'
import type { GpuDynamics } from './dynamics'
import { gpuStep } from './step'

const grid = createGrid({ nx: 12, ny: 10, nz: 8, width: 18_000, depth: 15_000, height: 12_000 })
const fields = ['theta', 'q', 'cloud', 'ice', 'iceNumber', 'snow', 'rain', 'rainNumber',
  'graupel', 'graupelNumber', 'graupelVolume', 'hail', 'hailNumber', 'hailVolume'] as const

function storm(lightning = true) {
  const m = new AtmosphereModel({ ...SUMMER_DAY, moments: 2, transport: 'weno', lightning }, grid)
  for (let i = 0; i < grid.n; i++) {
    const z = Math.floor(i / grid.layer)
    m.theta[i] = (284 - z * 5) / m.env.exner[z]
    m.cloud[i] = .0008
    m.rain[i] = .001
    m.rainNumber[i] = 3000
    m.ice[i] = .0003
    m.snow[i] = .001
    m.graupel[i] = .002
    m.graupelNumber[i] = 40
    m.graupelVolume[i] = .002 / 500
    m.hail[i] = .001
    m.hailNumber[i] = 3
    m.hailVolume[i] = .001 / 800
    if (lightning) {
      m.chargeGraupel[i] = 1e-12
      m.chargeIce[i] = -1e-12
    }
    m.gpuRainResult!.set([m.cloud[i], m.rain[i] - .00001, 2900, .00001], i * 4)
  }
  return m
}

// Emulate only the dispatch. Check the actual input layout and let the model do both CPU passes.
function dispatch(m: AtmosphereModel, batch: Ice2mBatch) {
  const result = batch.cells.slice()
  const f = Object.fromEntries(fields.map(k => [k, m[k].slice()])) as unknown as Ice2mFields
  for (let i = 0; i < grid.n; i++) {
    const k = i * batch.stride, z = Math.floor(i / grid.layer)
    if (fields.some((name, j) => result[k + j] !== f[name][i]) || result[k + 15] !== -1) {
      throw new Error('Invalid post-snow input')
    }
    const value = ice2mProcesses(f, i, m.env.exner[z], m.env.p[z], m.env.rho[z], DT)
    for (let j = 0; j < fields.length; j++) result[k + j] = f[fields[j]][i]
    result[k + 14] = value.cooling
    result[k + 15] = +value.wetG + 2 * +value.wetH
  }
  return result
}

function sameState(actual: AtmosphereModel, expected: AtmosphereModel, roundedCooling = false) {
  for (const key of [...STATE_FIELDS, ...STATE_COLUMNS, 'pressure'] as const) {
    if (roundedCooling && key === 'cold') {
      // GPU cooling is rounded once before the CPU adds it to the cold tracer.
      expect(actual.cold.every((c, i) => Math.abs(c - expected.cold[i]) <= 2 ** -22 * expected.cold[i])).toBe(true)
    } else expect(actual[key], key).toEqual(expected[key])
  }
  expect(expected.water.rainEvaporated).toBeGreaterThan(0)
  expect(actual.water).toEqual(expected.water)
  expect(actual.charge).toEqual(expected.charge)
}

it.each([true, false])('resumes from a valid ice batch with lightning %s', async lightning => {
  const m = storm(lightning), cpu = storm(lightning), batch = new Ice2mBatch(grid.n)
  cpu.runPhysics(DT, true)
  expect(await m.runBatchedIce(DT, batch, async () => dispatch(m, batch))).toBeNull()
  sameState(m, cpu, true)
})

it.each(['skipped cell', 'bad number', 'bad volume', 'bad drops', 'added water', 'device loss', 'wrong size'])(
  'finishes on CPU exactly once on %s during GPU ice', async failure => {
    const m = storm(), reference = storm()
    const batch = new Ice2mBatch(failure === 'wrong size' ? 1 : grid.n)
    // Keep the original GPU rain and CPU mixing identical on both paths.
    const dynamics = (model: AtmosphereModel) => {
      vi.spyOn(model, 'gpuMixing').mockReturnValue(false)
      const gpu: Pick<GpuDynamics, 'errors' | 'step'> = {
        errors: [],
        async step(fields, _env, _dt, _timed, falls = []) {
          return { warm: true, fields: fields.map(f => f.q.slice()), ground: falls.map(() => new Float32Array(grid.layer)), gpuMs: 0 }
        },
      }
      return gpu as GpuDynamics
    }
    const run = vi.fn(async () => {
      const out = dispatch(m, batch)
      out[0] += 1 // No partial commit before the last cell has been checked.
      if (failure === 'device loss') throw new Error('device lost after readback')
      if (failure === 'skipped cell') out[out.length - 1] = batch.cells[out.length - 1]
      if (failure === 'bad number') out[out.length - 7] = 1e30
      if (failure === 'bad volume') out[out.length - 3] = 1e30
      if (failure === 'bad drops') out[out.length - 9] = 1e30
      if (failure === 'added water') out[out.length - 15] += .01
      return out
    })
    expect((await gpuStep(reference, dynamics(reference), DT)).failed).toBeNull()
    const { failed } = await gpuStep(m, dynamics(m), DT, { batch, run })
    expect(run).toHaveBeenCalledTimes(failure === 'wrong size' ? 0 : 1)
    expect(failed).toContain(failure === 'device loss' ? 'device lost' : failure === 'wrong size' ? 'Incompatible' : 'cell ' + (grid.n - 1))
    sameState(m, reference)
  })

it('replays secondary ice once if the last GPU cell loses retained crystals', async () => {
  const m = storm(), cpu = storm(), batch = new Ice2mBatch(grid.n, true)
  m.iceNumber.fill(1e5)
  cpu.iceNumber.fill(1e5)
  cpu.runPhysics(DT, true)
  const failure = await m.runBatchedIce(DT, batch, async () => {
    const out = dispatch(m, batch)
    for (let k = 0; k < out.length; k += batch.stride) {
      const before = batch.cells[k + 16]
      if (before > 0) out[k + 4] *= out[k + 3] / before
      out[k + 16] = out[k + 3]
      out[k + 17] = out[k + 8]
    }
    const last = out.length - batch.stride
    expect(out[last + 4]).toBeGreaterThan(0)
    out[last + 4] = 0
    return out
  })
  expect(failure).toContain('Invalid GPU secondary ice at cell ' + (grid.n - 1))
  sameState(m, cpu)
})

it('rejects a graupel loss that did not feed secondary ice', () => {
  const batch = new Ice2mBatch(1, true)
  batch.cells[0] = 270
  batch.cells[3] = .001
  const out = batch.cells.slice()
  out[16] = out[3]
  out[17] = .0001
  expect(() => batch.validate(out)).toThrow('Invalid GPU secondary ice')
})

it('replays the entire mixed pass once after impossible evaporation in the last cell', async () => {
  const m = storm(), cpu = storm(), batch = new Ice2mBatch(grid.n, true, true)
  cpu.runPhysics(DT, true)
  const failure = await m.runBatchedIce(DT, batch, async () => {
    const out = dispatch(m, batch)
    for (let k = 0; k < out.length; k += batch.stride) {
      out[k + 4] = out[k + 3] > 1e-12 ? out[k + 3] / 1e-10 : 0
      out[k + 16] = 0
      out[k + 17] = out[k + 8]
    }
    const last = out.length - batch.stride
    out[last + 16] = out[last + 1] + .001
    return out
  })
  expect(failure).toContain('Invalid GPU mixed adjustment at cell ' + (grid.n - 1))
  sameState(m, cpu)
})

it('rejects impossible evaporation and unbounded crystal counts after adjustment', () => {
  const batch = new Ice2mBatch(1, true, true)
  batch.cells.set([270, .002, 0, .001, 2e6])
  const out = batch.cells.slice()
  out[16] = .003
  expect(() => batch.validate(out)).toThrow('Invalid GPU mixed adjustment')
  out[16] = .001
  expect(() => batch.validate(out)).not.toThrow()
  for (const n of [0, 2e9]) {
    out[4] = n
    expect(() => batch.validate(out)).toThrow('Invalid GPU mixed adjustment')
  }
})
