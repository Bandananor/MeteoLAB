import { describe, expect, it } from 'vitest'
import { squallEcho } from './squall-echo'

describe('WR04 transverse echo coverage', () => {
  it('keeps the same echo coverage when a straight line is shorter than the classifier minimum', () => {
    const stripe = (ny: number) => {
      const g = { nx: 240, ny, dx: 1200, dy: 1200 }
      const echo = new Float32Array(g.nx * ny)
      for (let y = 0; y < ny; y++) {
        const front = y * g.nx + 120
        echo.fill(35, front - 26, front)
        echo.fill(52, front, front + 5)
      }
      return squallEcho(echo, g, 144)
    }
    const short = stripe(60), long = stripe(80)
    expect(short.transverseKm).toBe(72)
    expect(short.transverseKm).toBeLessThan(short.minLineKm)
    expect(short.line).toBeNull()
    expect(long.line?.stratiform).toBe('trailing')
    for (const result of [short, long]) {
      expect(result.frontCore).toEqual({ fraction: 1, maxGapKm: 0 })
      expect(result.rearEcho).toEqual({ fraction: 1, maxGapKm: 0 })
    }
  })

  it('wraps front distance and joins gaps across the y seam on a rectangular grid', () => {
    const g = { nx: 144, ny: 8, dx: 1000, dy: 1500 }
    const echo = new Float32Array(g.nx * g.ny)
    // Front at x=0. The front band includes both endpoints. The rear band excludes −20 km.
    for (let y = 2; y <= 5; y++) echo[y * g.nx + (y % 2 ? 10 : g.nx - 20)] = 40
    echo[g.nx - 50] = 30
    echo[g.nx - 51] = 55
    echo[g.nx + 11] = 55
    echo[6 * g.nx + 1] = 39
    echo[7 * g.nx + g.nx - 21] = 29
    const sample = squallEcho(echo, g, 144)
    expect(sample.frontCore).toEqual({ fraction: .5, maxGapKm: 6 })
    expect(sample.rearEcho).toEqual({ fraction: 1 / 8, maxGapKm: 10.5 })
  })

  it('distinguishes a missing front from a tracked front without echo', () => {
    const g = { nx: 240, ny: 60, dx: 1200, dy: 1200 }, echo = new Float32Array(g.nx * g.ny)
    const missing = squallEcho(echo, g, null), clear = squallEcho(echo, g, 0)
    expect(missing.frontCore).toBeNull()
    expect(missing.rearEcho).toBeNull()
    expect(clear.frontCore).toEqual({ fraction: 0, maxGapKm: 72 })
    expect(clear.rearEcho).toEqual({ fraction: 0, maxGapKm: 72 })
  })
})
