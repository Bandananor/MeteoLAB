// Node 24: node tests/bench/nest-water-budget.mjs <v9 snapshot> <on|off> <seconds> [new JSONL path] [--mix-reflux] [--cloud-limiter] [--graupel-limiter] [--graupel-ledger]
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, next) {
    try { return next(specifier, context) } catch (error) {
      if (error.code !== 'ERR_MODULE_NOT_FOUND' || !specifier.startsWith('.')) throw error
      return next(specifier + '.ts', context)
    }
  },
})
const { AtmosphereModel } = await import('../../src/core/model.ts')
const { createGrid } = await import('../../src/core/grid.ts')
const { STATE_FIELDS, STATE_COLUMNS, applyState, readState } = await import('../../src/core/state.ts')
const { CoupledNest } = await import('../../src/core/research-nesting.ts')
const { refluxBox } = await import('../../src/core/nest-geometry.ts')
const { DT } = await import('../../src/core/constants.ts')

const [path, mode, durationArg = '600', output] = process.argv.slice(2)
const duration = Number(durationArg)
assert.ok(path && ['on', 'off'].includes(mode) && Number.isInteger(duration / DT) && duration > 0)
if (output) writeFileSync(output, '', { flag: 'wx' })
function report(sample) {
  const line = JSON.stringify(sample)
  if (output) appendFileSync(output, line + '\n')
  else console.log(line)
}
const bytes = readFileSync(path), headerLength = bytes.readUInt32LE(4)
assert.equal(bytes.toString('ascii', 0, 4), 'MLAB')
const header = JSON.parse(bytes.toString('utf8', 8, 8 + headerLength))
assert.equal(header.format, 'meteolab-state')
assert.equal(header.version, 9)
assert.equal(header.time, 1200)
assert.equal(header.config.moments, 2)
assert.deepEqual([header.nx, header.ny, header.nz], [40, 30, 24])
const pg = createGrid(header.geometry)
// v9 keeps the v5 field order, followed by snowNumber and tke, then columns.
const start = Math.ceil((8 + headerLength) / 4) * 4
assert.equal(bytes.length - start, ((STATE_FIELDS.length + 2) * pg.n + 16 * pg.layer) * 4)
const nativeHeader = Buffer.from(JSON.stringify({ ...header, version: 5 }))
const nativeStart = Math.ceil((8 + nativeHeader.length) / 4) * 4
const fieldsBytes = STATE_FIELDS.length * pg.n * 4
const native = Buffer.alloc(nativeStart + fieldsBytes + STATE_COLUMNS.length * pg.layer * 4)
native.write('MLAB')
native.writeUInt32LE(nativeHeader.length, 4)
nativeHeader.copy(native, 8)
bytes.copy(native, nativeStart, start, start + fieldsBytes)
const columnsStart = start + fieldsBytes + 2 * pg.n * 4
bytes.copy(native, nativeStart + fieldsBytes, columnsStart, columnsStart + STATE_COLUMNS.length * pg.layer * 4)
const saved = readState(native.buffer.slice(native.byteOffset, native.byteOffset + native.byteLength))

const config = { ...header.config, off: [...new Set([...(header.config.off ?? []), 'surface'])] }
const fg = createGrid({ ...header.geometry, nx: 144, ny: 108, width: 14400, depth: 10800 })
const p = new AtmosphereModel(config, pg), f = new AtmosphereModel(config, fg)
for (const model of [p, f]) { model.rainMoments = 2; model.iceMoments = 2 }
applyState(p, saved)
assert.ok(p.rain2m() && p.ice2m() && f.rain2m() && f.ice2m())

let peak = -Infinity, cx = 0, cy = 0
for (let k = 0; k < pg.nz; k++) {
  if (pg.zs[k] < 2000 || pg.zs[k] > 5000) continue
  for (let i = 0; i < pg.layer; i++) if (p.w[k * pg.layer + i] > peak) {
    peak = p.w[k * pg.layer + i]; cx = i % pg.nx; cy = Math.floor(i / pg.nx)
  }
}
const sx = (cx - Math.floor(pg.nx / 2) + pg.nx) % pg.nx
const sy = (cy - Math.floor(pg.ny / 2) + pg.ny) % pg.ny
for (const name of [...STATE_FIELDS, ...STATE_COLUMNS]) {
  const field = p[name], copy = field.slice()
  for (let k = 0; k < field.length / pg.layer; k++) for (let y = 0; y < pg.ny; y++) for (let x = 0; x < pg.nx; x++) {
    field[k * pg.layer + y * pg.nx + x] = copy[k * pg.layer + ((y + sy) % pg.ny) * pg.nx + (x + sx) % pg.nx]
  }
}
const graupelLimiter = process.argv.includes('--graupel-limiter')
const cloudLimiter = process.argv.includes('--cloud-limiter')
const mixReflux = process.argv.includes('--mix-reflux')
const nest = new CoupledNest(p, f, { offsetX: 4800, offsetY: 3600, boundaryCells: 6, feedback: 0.25, waterReflux: mode === 'on', mixReflux, cloudLimiter, graupelLimiter })
const b = refluxBox(nest.geometry, fg)
const parentArea = new Float64Array(pg.layer).fill(pg.dx * pg.dy)
for (let j = b.j0; j <= b.j1; j++) for (let i = b.i0; i <= b.i1; i++) {
  parentArea[i + nest.geometry.parentI + (j + nest.geometry.parentJ) * pg.nx] = 0
}
const overlap = (x, d, lo, hi) => Math.max(0, Math.min(x + d / 2, hi) - Math.max(x - d / 2, lo))
const fineArea = Float64Array.from({ length: fg.layer }, (_, i) =>
  overlap(i % fg.nx * fg.dx, fg.dx, (b.i0 - 0.5) * pg.dx, (b.i1 + 0.5) * pg.dx) *
  overlap(Math.floor(i / fg.nx) * fg.dy, fg.dy, (b.j0 - 0.5) * pg.dy, (b.j1 + 0.5) * pg.dy))
const area = weights => weights.reduce((s, a) => s + a, 0)
assert.equal(area(fineArea), 113_400_000)
assert.equal(area(fineArea) + area(parentArea), pg.width * pg.depth)
const water = ['q', 'cloud', 'ice', 'rain', 'snow', 'graupel', 'hail']

function budgets(m, weights) {
  const g = m.grid, all = g.dx * g.dy
  let air = 0, precipitation = 0, fullAir = 0, fullPrecipitation = 0
  let condensed = 0, peakW = -Infinity
  for (let k = 0; k < g.nz; k++) {
    const massPerArea = m.env.rho[k] * g.hz[k]
    for (let y = 0; y < g.ny; y++) for (let x = 0; x < g.nx; x++) {
      const i = x + y * g.nx, n = k * g.layer + i
      let q = 0
      for (const name of water) q += m[name][n]
      air += q * weights[i] * massPerArea
      fullAir += q * all * massPerArea
      if (m === f && x >= 6 && x < g.nx - 6 && y >= 6 && y < g.ny - 6) {
        condensed += (f.cloud[n] + f.ice[n]) * massPerArea * all
        peakW = Math.max(peakW, f.w[n])
      }
    }
  }
  for (let i = 0; i < g.layer; i++) {
    precipitation += weights[i] * m.precipitation[i]
    fullPrecipitation += all * m.precipitation[i]
  }
  return { air, precipitation, fullAir, fullPrecipitation,
    ...(m === f ? { peakW, condensateKgM2: condensed / ((g.nx - 12) * (g.ny - 12) * all) } : {}) }
}

// Cloud liquid over exactly the fine area used by the composite water budget.
function cloudProfile() {
  const levelsKg = new Float64Array(fg.nz)
  const columns = new Float64Array(fg.layer)
  for (let k = 0; k < fg.nz; k++) {
    const densityDepth = f.env.rho[k] * fg.hz[k]
    for (let i = 0; i < fg.layer; i++) {
      const path = f.cloud[i + k * fg.layer] * densityDepth
      columns[i] += path
      levelsKg[k] += path * fineArea[i]
    }
  }
  let cloudyAreaM2 = 0
  for (let i = 0; i < fg.layer; i++) if (columns[i] >= .01) cloudyAreaM2 += fineArea[i]
  return { levelsKg: [...levelsKg], cloudyAreaM2 }
}

function verify(m, label, elapsed) {
  for (const name of [...water, 'u', 'v', 'w', 'theta', 'precipitation']) {
    const field = m[name]
    for (let i = 0; i < field.length; i++) {
      if (!Number.isFinite(field[i]) || (water.includes(name) && field[i] < 0)) {
        throw new Error(`${label} at +${elapsed}s: ${name}[${i}]=${field[i]}`)
      }
    }
  }
  assert.equal(m.clipped, 0, `${label} wind safety limit at +${elapsed}s`)
}

const surface = [p.water.surface, f.water.surface]
const initialP = budgets(p, parentArea), initialF = budgets(f, fineArea)
const hash = createHash('sha256')
for (const m of [p, f]) for (const name of [...STATE_FIELDS, ...STATE_COLUMNS]) {
  hash.update(new Uint8Array(m[name].buffer, m[name].byteOffset, m[name].byteLength))
}
report({ mode, mixReflux, cloudLimiter, graupelLimiter, start: p.time, duration, geometry: header.geometry, shift: [sx, sy],
  snapshotSha256: createHash('sha256').update(bytes).digest('hex'), initialSha256: hash.digest('hex'), initialP, initialF })
const audit = process.argv.includes('--audit')
const clips = new Map()
function recordClip({ field, axis, sign, outside, level, fineKg, coarseKg, availableKg, clippedKg }) {
  const side = axis === 0 ? (sign < 0 ? 'west' : 'east') : (sign < 0 ? 'south' : 'north')
  const key = [field, side, outside, level].join('/')
  const row = clips.get(key) ?? { field, side, x: outside % pg.nx, y: Math.floor(outside / pg.nx),
    z: pg.zs[level], count: 0, clipped: 0, empty: 0, incoming: 0, outgoing: 0, reversal: 0, available: 0 }
  row.count++
  row.clipped += clippedKg
  row.available += availableKg
  if (availableKg === 0) row.empty += clippedKg
  if (fineKg < 0 && coarseKg > 0) row.reversal += clippedKg
  else if (fineKg < 0) row.incoming += clippedKg
  else row.outgoing += clippedKg
  clips.set(key, row)
}
const tally = process.argv.includes('--graupel-ledger')
  ? (await import('./graupel-ledger.mjs')).graupelLedger(nest, p, f, parentArea, fineArea)
  : undefined
const t0 = performance.now()
for (let elapsed = DT; elapsed <= duration; elapsed += DT) {
  nest.step(DT, 3, audit ? recordClip : undefined)
  assert.deepEqual([p.time, f.time], [1200 + elapsed, 1200 + elapsed])
  assert.deepEqual([p.water.surface, f.water.surface], surface)
  verify(p, 'parent', elapsed)
  verify(f, 'fine', elapsed)
  if (elapsed !== 12 && elapsed % 30 !== 0 && elapsed !== duration) continue
  const a = budgets(p, parentArea), c = budgets(f, fineArea)
  const airDeltaKg = a.air - initialP.air + (c.air - initialF.air)
  const precipDeltaKg = a.precipitation - initialP.precipitation + (c.precipitation - initialF.precipitation)
  report({
    ...(audit ? { clips: [...clips.values()] } : {}),
    tally, cloudProfile: cloudProfile(), mode, elapsed, airDeltaKg, precipDeltaKg, residualKg: airDeltaKg + precipDeltaKg,
    parentResidualKg: a.fullAir - initialP.fullAir + (a.fullPrecipitation - initialP.fullPrecipitation),
    peakW: c.peakW, condensateKgM2: c.condensateKgM2, reflux: nest.lastReflux,
    ms: performance.now() - t0, rssMiB: process.memoryUsage.rss() / 2 ** 20,
  })
  clips.clear()
}
