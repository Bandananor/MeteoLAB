// Node 24: node tests/bench/ice2m-replay.mjs <2M snapshot> [steps] [optional CPU profile path]
// Compare identical snapshots in fresh processes. Hashing and profile I/O are outside the step timer.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { Session } from 'node:inspector/promises'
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
const { applyState, readState, STATE_FIELDS, STATE_COLUMNS } = await import('../../src/core/state.ts')
const { DT } = await import('../../src/core/constants.ts')
const [path, count = '30', profilePath] = process.argv.slice(2)
const steps = Number(count)
assert.ok(path && Number.isSafeInteger(steps) && steps > 0)
const bytes = readFileSync(path)
const state = readState(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
const model = new AtmosphereModel(state.header.config)
applyState(model, state)
assert.ok(model.rain2m() && model.ice2m())
const hash = data => createHash('sha256').update(data).digest('hex')
console.log(JSON.stringify({ snapshot: hash(bytes), time: model.time, steps, dt: DT, cells: model.grid.n }))
const session = new Session()
if (profilePath) {
  session.connect()
  await session.post('Profiler.enable')
  await session.post('Profiler.setSamplingInterval', { interval: 250 })
  await session.post('Profiler.start')
}
let totalMs = 0
for (let step = 1; step <= steps; step++) {
  const start = performance.now()
  model.step(DT)
  model.time += DT
  const ms = performance.now() - start
  totalMs += ms
  const fields = Object.fromEntries([...STATE_FIELDS, ...STATE_COLUMNS].map(k => [k, hash(model[k])]))
  console.log(JSON.stringify({ step, ms, fields }))
}
if (profilePath) {
  const { profile } = await session.post('Profiler.stop')
  session.disconnect()
  writeFileSync(profilePath, JSON.stringify(profile), { flag: 'wx' })
}
console.log(JSON.stringify({ steps, stepMs: totalMs / steps, rtf: steps * DT * 1000 / totalMs }))
