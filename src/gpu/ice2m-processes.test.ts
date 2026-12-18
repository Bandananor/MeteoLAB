import { describe, expect, it } from 'vitest'
import { T0 } from '../core/ice'
import { iceLevel } from './ice2m-processes'

function adjacent(theta: number, offset: number) {
  const value = Float32Array.of(theta)
  new Uint32Array(value.buffer)[0] += offset
  return value[0]
}

describe('2M ice temperature thresholds in WebGPU', () => {
  for (const exner of [1, .938157326, .777793539, .542730256]) {
    it(`keeps the CPU branches for adjacent theta values at Exner ${exner}`, () => {
      const [pi, , , theta0, residual, wet, lower, upper] = iceLevel(exner, 70000, .9)
      for (const limit of [242, 243.15, 271.15, T0]) {
        for (const offset of [-1, 0, 1]) {
          const theta = adjacent(limit / exner, offset), tk = theta * exner
          const tc = Math.fround(Math.fround((theta - theta0) * pi) + residual)
          expect(tc < 0).toBe(tk < T0)
          expect(theta > wet).toBe(tk > 243.15)
          expect(theta > lower && theta <= upper).toBe(tk > 242 && tk <= 271.15)
        }
      }
    })
  }
})
