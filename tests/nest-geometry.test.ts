import { describe, expect, it } from 'vitest'
import { createGrid } from '../src/core/grid'
import { overlapWeights, refluxBox, validateNestGeometry } from '../src/core/nest-geometry'

const parent = createGrid({ nx: 40, ny: 30, nz: 24, width: 24_000, depth: 18_000, height: 15_000 })
const child = createGrid({ nx: 144, ny: 108, nz: 24, width: 14_400, depth: 10_800, height: 15_000 })
const options = { offsetX: 4800, offsetY: 3600 }

describe('nest geometry', () => {
  it('partitions the benchmark domain without double counting its area', () => {
    const geometry = validateNestGeometry(parent, child, options)
    expect(geometry).toEqual({
      ratioX: 6, ratioY: 6, parentI: 8, parentJ: 6, parentCountX: 24, parentCountY: 18, ring: 6,
    })
    const box = refluxBox(geometry, child)
    expect(box).toEqual({ i0: 2, i1: 22, j0: 2, j1: 16 })
    const coverage = new Float64Array(child.layer)
    const weights = overlapWeights(geometry.ratioX)
    for (let j = box.j0; j <= box.j1; j++) {
      for (let i = box.i0; i <= box.i1; i++) {
        for (const x of weights) {
          for (const y of weights) {
            coverage[i * 6 + x.offset + (j * 6 + y.offset) * child.nx] += x.weight * y.weight
          }
        }
      }
    }
    expect(coverage.every(fraction => fraction >= 0 && fraction <= 1)).toBe(true)
    const inside = coverage.reduce((sum, fraction) => sum + fraction) * child.dx * child.dy
    let outside = 0
    for (let j = 0; j < parent.ny; j++) {
      for (let i = 0; i < parent.nx; i++) {
        const x = i - geometry.parentI, y = j - geometry.parentJ
        if (x < box.i0 || x > box.i1 || y < box.j0 || y > box.j1) outside += parent.dx * parent.dy
      }
    }
    expect(inside).toBe(113_400_000)
    expect(outside).toBe(318_600_000)
    expect(inside + outside).toBe(parent.width * parent.depth)
  })

  it.each([
    [{}, { offsetX: 4810 }, /align/],
    [{ dx: 95 }, {}, /refinement/],
    [{ nx: 145 }, {}, /whole/],
    [{}, { offsetX: 600 }, /clearance/],
    [{}, { offsetY: 7200 }, /clearance/],
    [{ height: 15_001 }, {}, /vertical/],
    [{ zs: child.zs.map((z, k) => k === 3 ? z + 0.1 : z) }, {}, /vertical/],
    [{ zs: child.zs.slice(1) }, {}, /vertical/],
    [{ zs: child.zs.map(() => NaN) }, {}, /vertical/],
    [{}, { offsetX: NaN }, /align/],
    [{}, { boundaryCells: 54 }, /ring/],
    [{}, { feedback: Infinity }, /feedback/],
    [{ dx: 0 }, {}, /spacing/],
    [{ nx: 0 }, {}, /dimensions/],
  ] as const)('rejects invalid geometry %#', (grid, overrides, message) => {
    expect(() => validateNestGeometry(parent, { ...child, ...grid }, { ...options, ...overrides })).toThrow(message)
  })

  it('rejects an empty reflux box for an otherwise valid nest', () => {
    const small = createGrid({ ...child, nx: 12, ny: 12, width: 1200, depth: 1200 })
    const geometry = validateNestGeometry(parent, small, { ...options, boundaryCells: 5 })
    expect(() => refluxBox(geometry, small)).toThrow(/full parent control volume/)
  })
})

describe('control-volume overlap', () => {
  it.each([
    [2, [0.5, 1, 0.5]],
    [3, [1, 1, 1]],
    [6, [0.5, 1, 1, 1, 1, 1, 0.5]],
  ] as const)('integrates ratio %i', (ratio, expected) => {
    const weights = overlapWeights(ratio)
    expect(weights.map(({ weight }) => weight)).toEqual(expected)
    expect(weights.reduce((sum, { weight }) => sum + weight, 0)).toBe(ratio)
    expect(weights.reduce((sum, { offset, weight }) => sum + offset * weight, 0)).toBe(0)
  })

  it('reproduces an affine field with mixed 3×6 refinement', () => {
    const mixed = createGrid({ ...child, nx: 72 })
    const { ratioX, ratioY, ring } = validateNestGeometry(parent, mixed, options)
    expect([ratioX, ratioY, ring]).toEqual([3, 6, 6])
    let sum = 0, affine = 0
    for (const x of overlapWeights(ratioX)) {
      for (const y of overlapWeights(ratioY)) {
        const area = x.weight * y.weight / (ratioX * ratioY)
        sum += area
        affine += area * (7 + 2 * x.offset - 3 * y.offset)
      }
    }
    expect(Math.abs(sum - 1)).toBeLessThanOrEqual(1e-12)
    expect(Math.abs(affine - 7)).toBeLessThanOrEqual(1e-12)
  })

  it('assigns a shared fine cell fully across two faces or four corners', () => {
    const half = overlapWeights(6).find(entry => entry.offset === 3)!.weight
    expect(2 * half).toBe(1)
    expect(4 * half * half).toBe(1)
  })
})
