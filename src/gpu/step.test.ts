import { expect, it, vi } from 'vitest'
import { AtmosphereModel, createGrid, DT } from '../core'
import { SUMMER_DAY } from '../core/fixtures'
import type { GpuDynamics } from './dynamics'
import { gpuStep } from './step'

it('resumes physics once after a failed warm rain dispatch', async () => {
  const grid = createGrid({ nx: 12, ny: 10, nz: 8, width: 18_000, depth: 15_000, height: 12_000 })
  const m = new AtmosphereModel({ ...SUMMER_DAY, moments: 2, transport: 'weno' }, grid)
  m.rain.fill(.001)
  m.rainNumber.fill(3000)
  m.q.fill(.001)
  const finish = vi.spyOn(m, 'finishTransport')
  const physics = vi.spyOn(m, 'runPhysics')
  const gpu: Pick<GpuDynamics, 'errors' | 'step' | 'warmRain'> = {
    errors: [],
    async step(fields, _env, _dt, _timed, falls = []) {
      return { fields: fields.map(f => f.q.slice()), ground: falls.map(() => new Float32Array(grid.layer)), gpuMs: 0 }
    },
    async warmRain() { throw new Error('rain dispatch failed') },
  }
  const result = await gpuStep(m, gpu as GpuDynamics, DT)
  expect(result.failed).toContain('rain dispatch failed')
  expect(finish).toHaveBeenCalledTimes(1)
  expect(physics).toHaveBeenCalledExactlyOnceWith(DT, false)
  expect(m.water.rainEvaporated).toBeGreaterThan(0)
})

it.each([true, false])('falls back to CPU sedimentation exactly once with lightning %s', async lightning => {
  const grid = createGrid({ nx: 12, ny: 10, nz: 8, width: 18_000, depth: 15_000, height: 12_000 })
  const make = () => {
    const m = new AtmosphereModel({ ...SUMMER_DAY, moments: 2, transport: 'weno', lightning }, grid)
    m.rain.fill(.001)
    m.rainNumber.fill(3000)
    m.graupel.fill(.0005); m.graupelNumber.fill(100); m.graupelVolume.fill(.0005 / 350)
    m.hail.fill(.0005); m.hailNumber.fill(3); m.hailVolume.fill(.0005 / 800)
    m.chargeGraupel.fill(2e-13)
    return m
  }
  const model = make(), cpu = make()
  for (let z = 0; z < grid.nz; z++) cpu.runTask('fall', z, DT)
  const skipped = [model.rainFallNumber, model.graupelFallNumber, model.hailFallNumber, model.graupelFall, model.hailFall]
  for (const speed of skipped) speed.fill(NaN)
  const gpu = { errors: [], step: async () => {
    for (const speed of skipped) expect(speed.every(Number.isNaN)).toBe(true)
    expect(model.fallSpeed).toEqual(cpu.fallSpeed)
    throw new Error('lost device')
  } } as unknown as GpuDynamics
  const result = await gpuStep(model, gpu, DT)
  cpu.step(DT)
  expect(result.failed).toContain('lost device')
  for (const speed of skipped) expect(speed.every(Number.isFinite)).toBe(true)
  expect(cpu.precipitation.some(x => x > 0)).toBe(true)
  expect(model.precipitation).toEqual(cpu.precipitation)
  expect(model.rain).toEqual(cpu.rain)
  expect(model.rainNumber).toEqual(cpu.rainNumber)
  expect(model.chargeGraupel).toEqual(cpu.chargeGraupel)
  expect(model.charge.precipitation).toBe(cpu.charge.precipitation)
  if (lightning) expect(cpu.charge.precipitation).toBeGreaterThan(0)
  for (const key of ['graupel', 'graupelNumber', 'graupelVolume', 'hail', 'hailNumber', 'hailVolume', 'hailGround', 'hailSize'] as const) {
    expect(model[key]).toEqual(cpu[key])
  }
})

it.each(['transport', 'ground', 'mixing', 'pressure'] as const)('keeps the state finite after invalid GPU %s', async phase => {
  const grid = createGrid({ nx: 12, ny: 10, nz: 8, width: 18_000, depth: 15_000, height: 12_000 })
  const model = new AtmosphereModel({ ...SUMMER_DAY }, grid)
  const physics = vi.spyOn(model, 'runPhysics')
  const finish = vi.spyOn(model, 'finishStep')
  const sediment = vi.spyOn(model, 'sedimentStep')
  const carried = vi.spyOn(model, 'setCarried')
  const landed = vi.spyOn(model, 'landed')
  const mix = vi.fn<GpuDynamics['mix']>(async () => ({
    fields: [Float32Array.of(phase === 'mixing' ? Infinity : 0)],
    pressure: Float32Array.of(phase === 'pressure' ? NaN : 0),
    gpuMs: 0,
  }))
  const gpu: Pick<GpuDynamics, 'step' | 'mix' | 'errors'> = {
    errors: [],
    async step(fields, _env, _dt, _timed, falls = []) {
      const next = fields.map(field => field.q.slice())
      const ground = falls.map(() => new Float32Array(grid.layer))
      if (phase === 'transport') next.at(-1)![grid.n - 1] = NaN
      if (phase === 'ground') ground[0][grid.layer - 1] = Infinity
      return { fields: next, ground, gpuMs: 0 }
    },
    mix,
  }

  const early = phase === 'transport' || phase === 'ground'
  const result = await gpuStep(model, gpu as GpuDynamics, DT)
  expect(result.failed).toBe(`non-finite GPU ${early ? 'transport' : 'mixing'} result`)
  expect(physics).toHaveBeenCalledTimes(1)
  expect(finish).toHaveBeenCalledTimes(1)
  expect(sediment).toHaveBeenCalledTimes(early ? 1 : 0)
  expect(carried).toHaveBeenCalledTimes(early ? 0 : 1)
  expect(landed).toHaveBeenCalledTimes(early ? 0 : 1)
  expect(mix).toHaveBeenCalledTimes(early ? 0 : 1)
  expect(model.dynamicsInputs().fields.every(field => field.q.every(Number.isFinite))).toBe(true)
  expect(model.pressure.every(Number.isFinite)).toBe(true)
})
