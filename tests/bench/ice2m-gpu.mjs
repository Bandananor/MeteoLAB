// G4. Compare a single WebGPU dispatch against ice2mProcesses at its actual boundary in model.ts.
// The snapshot supplies the post-snow input and the CPU results, before the rest of physics runs.
import { ice2mProcesses } from '../../src/core/ice2m'
import { CRYSTAL_MASS, fragmentsPerKg, saturationAdjustMixed, settleCrystals, SPLINTERS, splintering } from '../../src/core/ice'
import { N0R, RHO_W } from '../../src/core/graupel'
import { GpuIce2m } from '../../src/gpu/ice2m-pass'
import { requestPerformanceAdapter, adapterDetails } from '../../src/gpu/adapter'

const fields = ['theta', 'q', 'cloud', 'ice', 'iceNumber', 'snow', 'rain', 'rainNumber',
  'graupel', 'graupelNumber', 'graupelVolume', 'hail', 'hailNumber', 'hailVolume']
const outputs = [...fields, 'cooling']
const water = new Set(['q', 'cloud', 'ice', 'snow', 'rain', 'graupel', 'hail'])

function probes(fixture, secondary = false, mixed = false) {
  // Include both ice classes, simultaneous melting, missing moments, dry air and wet growth.
  const rows = []
  for (const tc of [-40, -25, -15, -7, -3, -.1, .1, 4, 15]) {
    for (const cloud of [0, .002, .009]) for (const q of [.0002, .004, .007]) {
      for (const [graupel, hail, n] of [[.002, .001, 500], [.003, 0, 10], [0, .003, 2], [.001, .001, 0], [0, 0, 0]]) {
        rows.push({ theta: (273.15 + tc) / .9, q, cloud, ice: .0001, iceNumber: 1e4, snow: .0008,
          rain: .0001, rainNumber: 500, graupel, graupelNumber: graupel ? n : 0, graupelVolume: n ? graupel / 500 : 0,
          hail, hailNumber: hail ? n / 5 : 0, hailVolume: n ? hail / 820 : 0 })
      }
    }
  }
  rows.push({ theta: 300, q: .01 }, { theta: 290, q: .001, graupel: 1e-13, graupelNumber: 1e3, hail: 1e-14 })
  if (secondary) {
    // No cloud or rain remains after snow collection. Probe the unshifted temperature branches.
    for (const tc of [-8, -5, -3, 0]) for (const offset of [-.001, 0, .001]) {
      rows.push({ theta: (273.15 + tc + offset) / .9, q: .004, snow: .001, ice: .0002, iceNumber: 8000 })
    }
  }
  if (mixed) {
    for (const exner of [1, ...fixture.exner]) {
      for (const tc of [-38, 0]) for (const d of [-.0001, 0, .0001]) {
        for (const q of [.000001, .008]) {
          rows.push({ theta: (273.15 + tc + d) / exner, exner, q, cloud: .0005, ice: .0001, iceNumber: 1e5 })
        }
      }
    }
    // Classic T+40, step 99, cell 45730. Isolate the saturation boundary
    // after collection, with the same water fields on adjacent Float32 inputs.
    for (const theta of [324.4262390136719, 324.42626953125, 324.4263000488281]) {
      rows.push({ theta, exner: .7248180057363895, p: 32455.635470509158, rho: .48668927400341716,
        q: .00032606953755021095, cloud: .000012069208423781674, ice: .0005074757500551641, iceNumber: 34956676 })
    }
    // Find consecutive input floats bracketing the phase transition after rain freezing.
    const theta = new Float32Array([235.15 / .9])
    const bits = new Uint32Array(theta.buffer)
    let warmer
    for (let j = 0; j < 4096; j++, bits[0]--) {
      const row = { theta: theta[0], q: .008, cloud: .0005, rain: .0001, rainNumber: 500 }
      const state = Object.fromEntries(fields.map(k => [k, Float32Array.of(row[k] ?? 0)]))
      ice2mProcesses(state, 0, .9, 70000, .9, 3)
      if (state.theta[0] * .9 < 235.15) {
        if (!warmer || state.theta[0] <= row.theta) throw new Error('Missing latent heat at phase boundary')
        rows.push(row, warmer)
        break
      }
      warmer = row
      if (j === 4095) throw new Error('No phase transition after freezing')
    }
    for (const ice of [0, 1e-13, 1e-12, 1.1e-12, .001]) for (const iceNumber of [0, 1e10]) {
      rows.push({ theta: 260 / .9, q: .001, ice, iceNumber })
    }
  }
  const ordinary = rows.length
  // Probe the rounded temperature nearest each branch and both sides at each vertical level.
  for (const exner of [1, ...fixture.exner]) {
    for (const t of [242, 243.15, 271.15, 273.15]) for (const epsilon of [-.0001, 0, .0001]) {
      rows.push({ theta: (t + epsilon) / exner, exner, q: .003, cloud: .008, rain: .001, rainNumber: 1600,
        graupel: .002, graupelNumber: 40, graupelVolume: .002 / 500, hail: .001, hailNumber: 3, hailVolume: .001 / 800 })
    }
  }
  const exner = rows.map(row => row.exner ?? .9)
  const p = rows.map((r, i) => r.p ?? (i < ordinary ? 70000 : 100000))
  const rho = rows.map((r, i) => r.rho ?? (i < ordinary ? .9 : 1.2))
  const input = Object.fromEntries(fields.map(k => [k, Float32Array.from(rows, r => r[k] ?? 0)]))
  const expected = structuredClone(input), evaporation = [], cooling = [], wet = []
  for (let i = 0; i < rows.length; i++) {
    const value = ice2mProcesses(expected, i, exner[i], p[i], rho[i], 3)
    if (secondary) {
      const tc = expected.theta[i] * exner[i] - 273.15
      const frozen = tc < 0 ? Math.max(0, input.rain[i] - expected.rain[i]) : 0
      if (input.ice[i] > 0) expected.iceNumber[i] *= expected.ice[i] / (2 * input.ice[i])
      const count = splintering(tc) * SPLINTERS * Math.max(0, Math.fround(input.cloud[i] + .001) - expected.cloud[i])
        + (frozen > 0 ? fragmentsPerKg((Math.PI * RHO_W * N0R / (rho[i] * input.rain[i])) ** .25) * frozen : 0)
      const g = Math.min(expected.graupel[i], count * CRYSTAL_MASS)
      const snow = Math.min(expected.snow[i], count * CRYSTAL_MASS - g)
      expected.graupel[i] -= g
      expected.snow[i] -= snow
      expected.ice[i] += g + snow
      expected.iceNumber[i] += (g + snow) / CRYSTAL_MASS
    }
    if (mixed) {
      const f = expected
      const d = saturationAdjustMixed(f.theta, f.q, f.cloud, f.ice, i, exner[i], p[i], f.iceNumber)
      settleCrystals(f.ice, f.iceNumber, i)
      evaporation.push(Math.max(0, -d))
    }
    cooling.push(value.cooling)
    wet.push(+value.wetG + 2 * value.wetH)
  }
  return { secondary, mixed, evaporation, input, expected, cooling, wet, nx: 1, ny: 1, nz: rows.length, dx: 1, dy: 1,
    hz: rows.map(() => 1), exner, p, rho, dt: 3 }
}

const ratio = (error, scale) => error === 0 ? 0 : error / scale
function compare(data, gpu, stride) {
  const { nx, ny, nz, dx, dy, hz, rho, input, expected, cooling, wet } = data
  const nodes = nx * ny * nz, layer = nx * ny
  const stats = Object.fromEntries(outputs.map(key => [key, { error: 0, scale: 0, index: -1 }]))
  let flagMismatches = 0, firstMismatch = -1
  let maxWaterFraction = 0, moved = 0, error = 0, residualKg = 0, residualAbsKg = 0
  for (let i = 0; i < nodes; i++) {
    const z = Math.floor(i / layer), mass = dx * dy * hz[z] * rho[z]
    let initial = 0, residual = 0
    for (let j = 0; j < outputs.length; j++) {
      const k = outputs[j], row = stats[k]
      const before = k === 'cooling' ? 0 : input[k][i], ref = k === 'cooling' ? cooling[i] : expected[k][i]
      const v = gpu[i * stride + j]
      if (!Number.isFinite(v + before + ref) || v < 0) throw new Error('Invalid ' + k + ' at ' + i + ': ' + v)
      const diff = Math.abs(v - ref), change = Math.abs(ref - before)
      if (diff > row.error) Object.assign(row, { error: diff, index: i, before, ref, gpu: v })
      row.scale = Math.max(row.scale, change)
      if (water.has(k)) {
        initial += before
        residual += v - before
        error += diff * mass
        moved += change * mass
      }
    }
    if (data.mixed && Math.abs(gpu[i * stride + 16] - data.evaporation[i]) > 1e-8) {
      throw new Error('Evaporation mismatch at ' + i + ': ' + gpu[i * stride + 16] + ' vs ' + data.evaporation[i])
    }
    if (gpu[i * stride + 15] !== wet[i]) {
      flagMismatches++
      if (firstMismatch < 0) firstMismatch = i
    }
    maxWaterFraction = Math.max(maxWaterFraction, ratio(Math.abs(residual), initial))
    residualKg += mass * residual
    residualAbsKg += mass * Math.abs(residual)
  }
  for (const row of Object.values(stats)) row.relative = ratio(row.error, row.scale)
  return { nodes, fields: stats, flagMismatches, firstMismatch, maxWaterFraction,
    relativeWaterError: ratio(error, moved), residualKg, residualAbsKg }
}

async function dispatch(device, fixture) {
  const { nx, ny, nz, dt, input } = fixture
  const ice = await GpuIce2m.create(device, fixture, fixture.secondary, fixture.mixed)
  const { stride } = ice.batch
  try {
    const rows = ice.batch.cells
    for (let i = 0; i < nx * ny * nz; i++) {
      for (let j = 0; j < fields.length; j++) rows[i * stride + j] = input[fields[j]][i]
      rows[i * stride + 15] = -1
      if (fixture.secondary) {
        rows[i * stride + 16] = 2 * input.ice[i]
        rows[i * stride + 17] = input.cloud[i] + .001
      }
    }
    const result = await ice.run(fixture, dt)
    ice.batch.validate(result)
    return compare(fixture, result, stride)
  } finally { ice.destroy() }
}

export async function checkIceStage(id) {
  const adapter = await requestPerformanceAdapter()
  if (!adapter || adapter.info?.isFallbackAdapter) throw new Error('Hardware WebGPU adapter required')
  const fixture = await (await fetch('/' + id)).json()
  const device = await adapter.requestDevice()
  const errors = []
  device.onuncapturederror = event => errors.push(event.error.message)
  try {
    const tests = await dispatch(device, probes(fixture))
    const secondary = await dispatch(device, probes(fixture, true))
    const mixed = await dispatch(device, probes(fixture, true, true))
    const storm = await dispatch(device, fixture)
    if (errors.length) throw new Error(errors.join('\n'))
    return { adapter: adapterDetails(adapter).name, snapshot: fixture.snapshot, time: fixture.time, dt: fixture.dt, storm, secondary, mixed, probes: tests }
  } finally { device.destroy() }
}
