import { describe, expect, it, vi } from 'vitest'
import { SUMMER_DAY } from '../src/core/fixtures'
import { createGrid } from '../src/core/grid'
import { AtmosphereModel } from '../src/core/model'
import { CoupledNest } from '../src/core/research-nesting'

const config = {
  ...SUMMER_DAY, followStorm: false, transport: 'weno', lightning: false, off: ['surface'],
} as const
const shape = { nz: 6, height: 3000 }
const options = { offsetX: 2400, offsetY: 2400, boundaryCells: 3, feedback: 0 }

function models(dry = true) {
  const parent = new AtmosphereModel({ ...config }, createGrid({
    ...shape, nx: 16, ny: 16, width: 9600, depth: 9600,
  }))
  const child = new AtmosphereModel({ ...config }, createGrid({
    ...shape, nx: 24, ny: 24, width: 4800, depth: 4800,
  }))
  if (dry) {
    parent.theta.fill(250)
    parent.q.fill(0)
    parent.cloud.fill(0)
  }
  return { parent, child }
}

describe('fixed CPU nest', () => {
  it.each([1, 3])('advances clocks and projects after each halo update with %i substep(s)', substeps => {
    const { parent, child } = models()
    const calls: string[] = []
    parent.time = 1200
    parent.cold.fill(2)
    vi.spyOn(parent, 'step').mockImplementation(dt => {
      calls.push(`parent:${dt}`)
      parent.cold.fill(8)
    })
    vi.spyOn(child, 'step').mockImplementation(dt => { calls.push(`child:${dt}`) })
    const samples: number[] = []
    vi.spyOn(child, 'rebalanceNest').mockImplementation(dt => {
      calls.push(`project:${dt}`)
      samples.push(child.cold[0])
      child.u[0] = 123
    })
    const parentProject = vi.spyOn(parent, 'rebalanceNest')
    const nest = new CoupledNest(parent, child, options)
    expect(child.time).toBe(1200)
    expect(nest.step(3, substeps).feedbackPoints).toBe(0)
    const dt = 3 / substeps
    expect(calls).toEqual(['project:1', 'parent:3', ...Array.from({ length: substeps }, () => [`child:${dt}`, `project:${dt}`]).flat()])
    expect(samples).toEqual(substeps === 1 ? [2, 8] : [2, 4, 6, 8])
    expect(child.u[0]).toBe(123)
    expect(child.cold[12 + 12 * child.grid.nx]).toBe(2)
    expect(parent.cold.every(value => value === 8)).toBe(true)
    expect(parentProject).not.toHaveBeenCalled()
    expect([parent.time, child.time]).toEqual([1203, 1203])
  })

  it('pairs opposite edges locally, including corners', () => {
    const { parent, child } = models()
    parent.cold.fill(0)
    parent.cold[4 + 8 * parent.grid.nx] = 1
    parent.cold[4 + 4 * parent.grid.nx] = 1
    vi.spyOn(child, 'rebalanceNest').mockImplementation(() => {})
    new CoupledNest(parent, child, options)
    const at = (x: number, y: number) => child.cold[x + y * child.grid.nx]
    expect(at(0, 12)).toBe(0.5)
    expect(at(23, 12)).toBe(0.5)
    expect(at(23, 8)).toBe(0)
    expect([at(0, 0), at(23, 0), at(0, 23), at(23, 23)]).toEqual([0.25, 0.25, 0.25, 0.25])
  })

  it('preserves vapour plus cloud during the warm halo adjustment', () => {
    const { parent, child } = models()
    parent.theta.fill(300)
    parent.q.fill(0.04)
    vi.spyOn(child, 'rebalanceNest').mockImplementation(() => {})
    new CoupledNest(parent, child, options)
    expect(child.cloud[0]).toBeGreaterThan(0)
    expect(Math.abs(child.q[0] + child.cloud[0] - parent.q[0])).toBeLessThanOrEqual(1e-8)
    expect(child.cloud[12 + 12 * child.grid.nx]).toBe(0)
  })

  it('uses the same parent snapshot for every feedback point', () => {
    const { parent, child } = models()
    parent.cold.fill(2)
    vi.spyOn(parent, 'step').mockImplementation(() => {})
    vi.spyOn(child, 'step').mockImplementation(() => {})
    const project = vi.spyOn(parent, 'rebalanceNest').mockImplementation(() => {})
    const nest = new CoupledNest(parent, child, { ...options, feedback: 0.25 })
    const points = nest.step(3, 3).feedbackPoints
    expect(points).toBeGreaterThan(0)
    expect(parent.cold.every(value => value === 2)).toBe(true)
    child.cold.fill(6)
    expect(nest.step(3, 3).feedbackPoints).toBe(points)
    const i = 7 + 7 * parent.grid.nx
    expect(parent.cold[i]).toBe(3)
    expect(parent.cold[i + 1]).toBe(3)
    expect(parent.cold[4 + 4 * parent.grid.nx]).toBe(2)
    expect(project).toHaveBeenCalledTimes(2)
  })

  it('validates modes and clocks before a real model step', () => {
    const { parent, child } = models(false)
    const edges = vi.spyOn(parent, 'edges').mockReturnValue('relaxed-x')
    expect(() => new CoupledNest(parent, child, options)).toThrow(/periodic/)
    edges.mockRestore()
    child.rainMoments = parent.rainMoments === 1 ? 2 : 1
    expect(() => new CoupledNest(parent, child, options)).toThrow(/matching microphysics/)
    child.rainMoments = parent.rainMoments
    const nest = new CoupledNest(parent, child, options)
    expect(() => nest.step(0, 3)).toThrow(/timestep/)
    child.time += 0.01
    expect(() => nest.step(3, 3)).toThrow(/clocks/)
    child.time = parent.time
    const before = parent.time
    nest.step(3, 3)
    expect([parent.time, child.time]).toEqual([before + 3, before + 3])
    expect(child.w.every(Number.isFinite)).toBe(true)
    expect(Math.min(...child.q)).toBeGreaterThanOrEqual(0)
  })
})
