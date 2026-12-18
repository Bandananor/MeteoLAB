// G4 benchmark only. The Node loader in ice2m-replay redirects model.ts here for --stage.
// Capture the real input after snow and the associated number/volume adjustments, before secondary ice.
import assert from 'node:assert/strict'
import { ice2mProcesses as cpu } from '../../src/core/ice2m.ts'
export * from '../../src/core/ice2m.ts'

let visit
export function ice2mProcesses(...args) {
  return visit ? visit(...args) : cpu(...args)
}

const water = ['q', 'cloud', 'rain', 'ice', 'snow', 'graupel', 'hail']
const fields = ['theta', ...water, 'iceNumber', 'rainNumber', 'graupelNumber', 'graupelVolume', 'hailNumber', 'hailVolume']
const buffers = n => Object.fromEntries(fields.map(key => [key, new Float32Array(n)]))
const flags = ({ wetG, wetH }) => Number(wetG) | (Number(wetH) << 1)

function observe(model, dt, callback) {
  const seen = new Uint8Array(model.grid.n)
  const { layer } = model.grid, { exner, p, rho } = model.env
  visit = (f, i, pi, pressure, density, step, intercept) => {
    const z = Math.floor(i / layer)
    assert.equal(seen[i], 0, 'duplicate or invalid node')
    seen[i] = 1
    assert.equal(pi, exner[z])
    assert.equal(pressure, p[z])
    assert.equal(density, rho[z])
    assert.equal(step, dt)
    assert.equal(intercept, undefined, 'expected prognostic rain number')
    return callback(f, i, z)
  }
  try { model.step(dt) } finally { visit = undefined }
  assert.ok(seen.every(Boolean), 'missing ice2mProcesses calls')
}

export function checkStage(reference, replay, dt, stateKeys) {
  const { n, layer, nx, ny, nz, dx, dy, hz } = reference.grid
  const { exner, p, rho } = reference.env
  const input = buffers(n), expected = buffers(n)
  const cooling = new Float64Array(n), wet = new Uint8Array(n)
  observe(reference, dt, (f, i, z) => {
    if (!i) assert.deepEqual(Object.keys(f).sort(), [...fields].sort())
    for (const k of fields) input[k][i] = f[k][i]
    const result = cpu(f, i, exner[z], p[z], rho[z], dt)
    for (const k of fields) expected[k][i] = f[k][i]
    cooling[i] = result.cooling
    wet[i] = flags(result)
    return result
  })

  // A batched kernel must be independent of the traversal order. Keep its results for the second full step.
  const batch = structuredClone(input)
  const results = new Array(n)
  let waterResidualKg = 0, waterAbsKg = 0, maxWaterError = 0, wetG = 0, wetH = 0, cooled = 0
  for (let i = n - 1; i >= 0; i--) {
    const z = Math.floor(i / layer)
    const result = results[i] = cpu(batch, i, exner[z], p[z], rho[z], dt)
    assert.equal(result.cooling, cooling[i])
    assert.equal(flags(result), wet[i])
    assert.ok(Number.isFinite(result.cooling) && result.cooling >= 0)
    wetG += Number(result.wetG)
    wetH += Number(result.wetH)
    cooled += Number(result.cooling > 0)
    let change = 0
    for (const key of water) change += batch[key][i] - input[key][i]
    const kg = change * dx * dy * hz[z] * rho[z]
    waterResidualKg += kg
    waterAbsKg += Math.abs(kg)
    maxWaterError = Math.max(maxWaterError, Math.abs(change))
  }
  for (const k of fields) {
    assert.ok(input[k].every(Number.isFinite) && batch[k].every(Number.isFinite), 'non-finite ' + k)
    assert.deepEqual(batch[k], expected[k], 'stage output ' + k)
  }
  // Reinsert just this stage. The rest of the model still computes splinters, charge, mixing and projection.
  observe(replay, dt, (f, i) => {
    for (const k of fields) {
      assert.equal(f[k][i], input[k][i], 'stage input ' + k)
      f[k][i] = batch[k][i]
    }
    return results[i]
  })
  for (const k of stateKeys) {
    assert.ok(ArrayBuffer.isView(reference[k]), 'missing field ' + k)
    assert.deepEqual(replay[k], reference[k], 'complete step ' + k)
  }
  const summary = { nodes: n, stageFields: fields.length, stepFields: stateKeys.length, wetG, wetH, cooled,
    waterResidualKg, waterAbsKg, maxWaterError }
  return { summary, fixture: { nx, ny, nz, dx, dy, hz, dt, exner, p, rho, input, expected, cooling, wet } }
}
