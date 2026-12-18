// Node 24: node tests/bench/ice2m-replay.mjs <2M snapshot> [steps] [optional CPU profile path]
// Or: node tests/bench/ice2m-replay.mjs <2M snapshot> --stage [optional post-snow.json.gz]
// Compare identical snapshots in fresh processes. Hashing and profile I/O are outside the step timer.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { Session } from 'node:inspector/promises'
import { registerHooks } from 'node:module'

const [path, count = '30', output] = process.argv.slice(2)
const stage = count === '--stage'
const modelURL = new URL('../../src/core/model.ts', import.meta.url).href

registerHooks({
  resolve(specifier, context, next) {
    // Intercept only the model's call. The probe and all other modules import the original CPU kernel.
    if (stage && context.parentURL === modelURL && specifier === './ice2m') {
      return { url: new URL('./ice2m-stage.mjs', import.meta.url).href, shortCircuit: true }
    }
    try { return next(specifier, context) } catch (error) {
      if (error.code !== 'ERR_MODULE_NOT_FOUND' || !specifier.startsWith('.')) throw error
      return next(specifier + '.ts', context)
    }
  },
})
const { AtmosphereModel } = await import('../../src/core/model.ts')
const { applyState, readState, STATE_FIELDS, STATE_COLUMNS } = await import('../../src/core/state.ts')
const { DT } = await import('../../src/core/constants.ts')
const steps = stage ? 1 : Number(count)
const profilePath = stage ? undefined : output
assert.ok(path && Number.isSafeInteger(steps) && steps > 0)
const bytes = readFileSync(path)
const state = readState(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))
const model = new AtmosphereModel(state.header.config)
applyState(model, state)
assert.ok(model.rain2m() && model.ice2m())
const hash = data => createHash('sha256').update(data).digest('hex')
console.log(JSON.stringify({ snapshot: hash(bytes), time: model.time, steps, dt: DT, cells: model.grid.n }))
if (stage) {
  const { checkStage } = await import('./ice2m-stage.mjs')
  const replay = new AtmosphereModel(state.header.config)
  applyState(replay, state)
  const result = checkStage(model, replay, DT, [...STATE_FIELDS, ...STATE_COLUMNS, 'pressure'])
  if (output) {
    const { gzipSync } = await import('node:zlib')
    const data = { snapshot: hash(bytes), time: state.header.time, ...result.fixture }
    const json = JSON.stringify(data, (_, v) => ArrayBuffer.isView(v) ? Array.from(v) : v)
    writeFileSync(output, gzipSync(json), { flag: 'wx' })
  }
  console.log(JSON.stringify(result.summary))
} else await profile()

async function profile() {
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
}
