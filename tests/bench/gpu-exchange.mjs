// Headless gpucheck only. Measure full steps, with no extra queue fences.
import { AtmosphereModel, DT } from '../../src/core'
import { applyState, readState, STATE_COLUMNS, STATE_FIELDS } from '../../src/core/state'
import { chargeBudget, waterBudget } from '../../src/core/water'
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

async function trace(model, dyn, ice) {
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
    const passes = [[dyn, 'step'], [dyn, 'mix']]
    if (ice) passes.push([ice, 'ice'])
    for (const [object, key] of passes) wrap(object, key === 'ice' ? 'run' : key, async (call, args) => {
      phase = sample[key] = { up: 0, down: 0, writeMs: 0, maps: 0 }
      const start = now()
      const result = await call(...args)
      phase.totalMs = now() - start
      if (!phase.maps || !phase.down) throw new Error('Missing readback')
      if (key === 'step') sample.gpuRain = result.warm
      return result
    })
    const methods = ['beginStep', 'dynamicsInputs', 'fallInputs', 'setCarried', 'landed', 'finishTransport',
      'runPhysics', 'mixingInputs', 'endGpuStep', 'discharge']
    const cpu = sample.cpu = {}
    if (ice) wrap(model, 'runBatchedIce', async (call, args) => {
      const start = now()
      const result = await call(...args)
      sample.physicsMs = now() - start
      if (sample.ice) cpu.splitPhysics = sample.physicsMs - sample.ice.totalMs
      return result
    })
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
    const result = await gpuStep(model, dyn, DT, ice)
    sample.gpuMs = now() - start
    if (result.failed || dyn.errors.length) throw new Error(result.failed || dyn.errors.join('; '))
    // discharge is nested inside endGpuStep. Never add both timings to the total.
    cpu.endGpuStepOther = cpu.endGpuStep - (cpu.discharge ?? 0)
    if (ice && !sample.ice) throw new Error('Missing ice pass')
    if (!ice) sample.physicsMs = cpu.runPhysics
    if (!sample.mix || !sample.gpuRain) throw new Error('Expected GPU mixing and 2M rain')
    return sample
  } finally {
    for (const reset of restore.reverse()) reset()
  }
}

function accumulate(differences, reference, model, initial) {
  for (const k of [...STATE_FIELDS, ...STATE_COLUMNS, 'pressure']) {
    const delta = compare(reference[k], model[k], k === 'pressure' ? null : initial[k])
    if (!differences[k] || delta.error > differences[k].error) differences[k] = delta
  }
}

export async function measureExchange(id, useIce = false, secondary = false, mixed = false) {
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
  if (new URLSearchParams(location.search).has('trajectory')) {
    try {
      const { trajectory } = await import('./gpu-trajectory.mjs')
      return await trajectory(id, initial, make(), dyn)
    } finally { dyn.device.destroy() }
  }
  const samples = [], differences = {}, againstCpu = {}, againstGpu = {}
  const startWater = waterBudget(initial), startCharge = chargeBudget(initial)
  const budget = m => ({
    waterDriftKg: waterBudget(m).remainder - startWater.remainder,
    chargeDriftC: chargeBudget(m).remainder - startCharge.remainder,
    flashes: { ...m.flashCount },
  })
  let ice, g4
  const againstG4 = {}
  try {
    if (useIce) {
      if (!initial.canBatchIce()) throw new Error('Expected GPU-compatible 2M ice state')
      const { GpuIce2m } = await import('../../src/gpu/ice2m-pass')
      ice = await GpuIce2m.create(dyn.device, initial.grid, secondary, mixed)
      if (secondary) g4 = await GpuIce2m.create(dyn.device, initial.grid)
    }
    for (let pair = -3; pair < 11; pair++) {
      const cpu = make(), gpu = make(), candidate = useIce ? make() : null
      const baseline = g4 ? make() : null
      let cpuMs, row, iceRow, g4Row
      const runCpu = () => {
        const start = now()
        cpu.step(DT)
        cpuMs = now() - start
      }
      // Alternate the adjacent pair G4/G5 (or G3/G4 without secondary ice).
      if (candidate || !(pair % 2)) runCpu()
      if (baseline) row = await trace(gpu, dyn)
      if (candidate && pair % 2) iceRow = await trace(candidate, dyn, ice)
      if (baseline) g4Row = await trace(baseline, dyn, g4)
      else row = await trace(gpu, dyn)
      if (candidate && !(pair % 2)) iceRow = await trace(candidate, dyn, ice)
      if (!candidate && pair % 2) runCpu()
      if (pair < 0) continue
      const budgets = candidate ? { cpu: budget(cpu), gpu: budget(gpu), candidate: budget(candidate) } : undefined
      if (baseline) {
        budgets.g4 = budget(baseline)
        accumulate(againstG4, baseline, candidate, initial)
      }
      samples.push({ cpuMs, ...row, g4: g4Row, candidate: iceRow, budgets })
      accumulate(differences, cpu, gpu, initial)
      if (candidate) {
        accumulate(againstCpu, cpu, candidate, initial)
        accumulate(againstGpu, gpu, candidate, initial)
      }
    }
    const { nx, ny, nz, dx } = initial.grid
    return { adapter: dyn.adapter, browser: navigator.userAgent, nx, ny, nz, dx, time: initial.time, dt: DT,
      samples, differences, iceStep: useIce ? { secondary, mixed, againstCpu, againstGpu, againstG4: secondary ? againstG4 : undefined } : undefined }
  } finally {
    g4?.destroy()
    ice?.destroy()
    dyn.device.destroy()
  }
}
