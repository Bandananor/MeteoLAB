// A model step with the GPU (Э3 steps 5-6): the same step as AtmosphereModel.step, its parts split between the CPU and
// GpuDynamics — the sedimentation and the transport with the pressure in the stages on the GPU, the physics on the CPU,
// then turbulence, surface friction and projection on the GPU. 2M warm rain shares the transport readback.
// Used by the worker (simulation.worker.ts) and the check (tests/bench/gpucheck.ts).
import type { AtmosphereModel } from '../core/model'
import type { GpuDynamics } from './dynamics'
import type { GpuIce2m } from './ice2m-pass'

function finite(values: Float32Array) {
  for (let i = 0; i < values.length; i++) if (!Number.isFinite(values[i])) return false
  return true
}

/**
 * One step by dt (the caller advances model.time). Returns the time spent waiting for the GPU (ms) and, if the GPU
 * failed, why: the step is then finished on the CPU, and the caller should stop using this GpuDynamics.
 */
export async function gpuStep(m: AtmosphereModel, g: GpuDynamics, dt: number, ice?: Pick<GpuIce2m, 'batch' | 'run'>): Promise<{ waitMs: number; failed: string | null }> {
  m.beginStep(dt, false)
  const { fields, env } = m.dynamicsInputs(), falls = m.fallInputs(dt)
  let t0 = performance.now(), waitMs = 0
  const correct = m.rain2m() && !m.volumeShare
  const rain = correct && m.rainFormation && m.gpuRainResult ? m : undefined
  const first = await g.step(fields, env, dt, false, falls, correct, rain).catch((e: unknown) => { g.errors.push(String(e)); return null })
  waitMs += performance.now() - t0
  if (first && !g.errors.length && (!first.fields.every(finite) || !first.ground.every(finite) || (first.corrected && fields.some((f, k) => f.conserve && !finite(first.corrected!.subarray(4 * k, 4 * k + 4)))))) {
    g.errors.push('non-finite GPU transport result')
  }
  if (!first || g.errors.length) {
    m.recoverSedimentation(dt); m.dynamics(dt); m.endStep(dt)
    return { waitMs, failed: g.errors[0] ?? 'no result' }
  }
  m.setCarried(first.fields); m.landed(falls, first.ground)
  m.finishTransport(dt, first.corrected)
  if (first.warm && rain?.gpuRainResult) {
    const result = rain.gpuRainResult
    for (let i = 0; i < m.grid.n; i++) {
      const j = 4 * i
      const cloud = result[j], water = result[j + 1], count = result[j + 2], evaporation = result[j + 3]
      const before = m.cloud[i] + m.rain[i]
      const residual = Math.abs(cloud + water + evaporation - before)
      if (!(cloud >= 0 && water >= 0 && evaporation >= 0 && count >= 0 && Number.isFinite(count)
        && residual <= 1e-6 * before + 1e-15)) {
        g.errors.push(`Invalid GPU rain balance at cell ${i}`)
        break
      }
    }
  }
  const warm = !!(first.warm && rain && !g.errors.length)
  if (ice && warm && m.canBatchIce()) {
    const failure = await m.runBatchedIce(dt, ice.batch, async () => {
      const start = performance.now()
      try {
        const values = await ice.run(m.env, dt)
        if (g.errors.length) throw new Error(g.errors[0])
        return values
      } finally { waitMs += performance.now() - start }
    })
    if (failure && !g.errors.length) g.errors.push(failure)
  } else m.runPhysics(dt, warm)
  if (g.errors.length) {
    m.finishStep(dt)
    return { waitMs, failed: g.errors[0] }
  }
  if (!m.gpuMixing()) { m.finishStep(dt); return { waitMs, failed: null } }
  t0 = performance.now()
  const second = await g.mix(fields, m.mixingInputs(dt), dt).catch((e: unknown) => { g.errors.push(String(e)); return null })
  waitMs += performance.now() - t0
  if (second && !g.errors.length && (!second.fields.every(finite) || !finite(second.pressure))) {
    g.errors.push('non-finite GPU mixing result')
  }
  if (!second || g.errors.length) { m.finishStep(dt); return { waitMs, failed: g.errors[0] ?? 'no result' } }
  m.endGpuStep(dt, second.fields, second.pressure)
  return { waitMs, failed: null }
}
