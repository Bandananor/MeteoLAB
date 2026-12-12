// Headless gpucheck only. Measure the unmodified step, with no extra queue fences.
import { AtmosphereModel, DT } from '../../src/core'
import { applyState, readState, STATE_COLUMNS, STATE_FIELDS } from '../../src/core/state'
import { GpuDynamics } from '../../src/gpu/dynamics'
import { gpuStep } from '../../src/gpu/step'

const now = () => performance.now()
function compare(a, b, initial) {
  let scale = 0, error = 0
  for (let i = 0; i < a.length; i++) {
    scale = Math.max(scale, Math.abs(a[i] - (initial ? initial[i] : 0)))
    error = Math.max(error, Math.abs(a[i] - b[i]))
  }
  if (!Number.isFinite(scale + error)) throw new Error('Non-finite field')
  return { scale, error, relative: scale ? error / scale : error ? null : 0 }
}

async function trace(model, dyn) {
  const sample = {}
  let phase
  const restore = []
  function wrap(object, key, fn) {
    const descriptor = Object.getOwnPropertyDescriptor(object, key)
    const original = object[key]
    object[key] = function (...args) { return fn(original.bind(this), args) }
    restore.push(() => descriptor ? Object.defineProperty(object, key, descriptor) : delete object[key])
  }
  try {
    for (const key of ['step', 'mix']) wrap(dyn, key, async (call, args) => {
      phase = sample[key] = { up: 0, down: 0, writeMs: 0, maps: 0 }
      const start = now()
      const result = await call(...args)
      phase.totalMs = now() - start
      if (!phase.maps || !phase.down) throw new Error('Missing readback')
      if (key === 'step') sample.gpuRain = result.warm
      return result
    })
    const methods = ['beginStep', 'dynamicsInputs', 'fallInputs', 'setCarried', 'landed', 'finishTransport',
      'runPhysics', 'mixingInputs', 'endGpuStep']
    const cpu = sample.cpu = {}
    for (const key of methods) wrap(model, key, (call, args) => {
      const start = now()
      const value = call(...args)
      cpu[key] = (cpu[key] ?? 0) + now() - start
      return value
    })
    wrap(GPUQueue.prototype, 'writeBuffer', (call, args) => {
      const [, , data, offset = 0, count] = args
      const unit = data.BYTES_PER_ELEMENT || 1
      phase.up += count === undefined ? data.byteLength - offset * unit : count * unit
      const t = now()
      call(...args)
      phase.writeMs += now() - t
    })
    // Ground and 3D buffers map concurrently. Count the interval just once.
    let waitStart, copyStart
    wrap(GPUBuffer.prototype, 'mapAsync', (call, args) => {
      if (!phase.maps++) waitStart = now()
      return call(...args)
    })
    wrap(GPUBuffer.prototype, 'getMappedRange', (call, args) => {
      if (!phase.down) {
        copyStart = now()
        phase.waitMs = copyStart - waitStart
      }
      const range = call(...args)
      phase.down += range.byteLength
      return range
    })
    wrap(GPUBuffer.prototype, 'unmap', (call, args) => {
      call(...args)
      phase.copyMs = now() - copyStart
    })
    const start = now()
    const result = await gpuStep(model, dyn, DT)
    sample.gpuMs = now() - start
    if (result.failed || dyn.errors.length) throw new Error(result.failed || dyn.errors.join('; '))
    sample.physicsMs = cpu.runPhysics
    if (!sample.mix || !sample.gpuRain) throw new Error('Expected GPU mixing and 2M rain')
    return sample
  } finally {
    for (const reset of restore.reverse()) reset()
  }
}

export async function measureExchange(id) {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' })
  const info = adapter?.info
  if (!info || info.isFallbackAdapter || /swiftshader|warp|llvmpipe|software|basic render/i.test([info.vendor, info.architecture, info.description].join(' '))) {
    throw new Error('Hardware WebGPU adapter required')
  }
  const state = readState(await (await fetch('/' + id)).arrayBuffer())
  const make = () => {
    const model = new AtmosphereModel(state.header.config)
    applyState(model, state)
    return model
  }
  const initial = make()
  if (!initial.ice2m() || !initial.rain2m() || !initial.gpuMixing()) throw new Error('Expected GPU-compatible 2M state')
  const dyn = await GpuDynamics.fromAdapter(initial.grid, initial.env, adapter)
  const samples = [], differences = {}
  try {
    for (let pair = -3; pair < 11; pair++) {
      const cpu = make(), gpu = make()
      let cpuMs, row
      for (const gpuFirst of [!!(pair % 2), !(pair % 2)]) {
        if (gpuFirst) row = await trace(gpu, dyn)
        else {
          const start = now()
          cpu.step(DT)
          cpuMs = now() - start
        }
      }
      if (pair < 0) continue
      samples.push({ cpuMs, ...row })
      for (const k of [...STATE_FIELDS, ...STATE_COLUMNS, 'pressure']) {
        const delta = compare(cpu[k], gpu[k], k === 'pressure' ? null : initial[k])
        if (!differences[k] || delta.error > differences[k].error) differences[k] = delta
      }
    }
    const { nx, ny, nz, dx } = initial.grid
    return { adapter: dyn.adapter, browser: navigator.userAgent, nx, ny, nz, dx, time: initial.time, dt: DT, samples, differences }
  } finally {
    dyn.device.destroy()
  }
}
