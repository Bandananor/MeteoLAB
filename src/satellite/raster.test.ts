import { describe, expect, it } from 'vitest'
import { type Channel, IR_STOPS, rasterize, sampleField } from './raster'

function pixel(channel: Channel, values: number[], x = 1) {
  const data = new Uint8ClampedArray(4)
  rasterize({ data, width: 1, height: 1 }, channel, Float32Array.from(values), values.length, 1, x, .5, 1, 1)
  return Array.from(data)
}

describe('satellite display', () => {
  it('maps the interpolated temperature to the IR scale across the cloud edge', () => {
    // -20 and -60 average to -40 °C (blue), even though neither endpoint is blue.
    expect(pixel('ir', [-20, -60])).toEqual([40, 110, 210, 255])
    expect(pixel('ir', [-30, -31])).toEqual([173, 208, 230, 255])
  })

  it('preserves each legend stop and saturates at both ends', () => {
    for (const [t, rgb] of IR_STOPS) expect(pixel('ir', [t])).toEqual([...rgb, 255])
    expect(pixel('ir', [50])).toEqual([20, 20, 20, 255])
    expect(pixel('ir', [-85])).toEqual([255, 255, 255, 255])
  })

  it('applies visible gamma and saturation after sampling and keeps night black', () => {
    const grey = Math.round(255 * (.5 / .9) ** (1 / 1.6))
    expect(pixel('vis', [0, 1])).toEqual([grey, grey, grey, 255])
    expect(pixel('vis', [0, 0])).toEqual([0, 0, 0, 255])
    expect(pixel('vis', [1])).toEqual([255, 255, 255, 255])
  })

  it('uses cell centres and holds the outer half cells without wrapping', () => {
    const f = Float32Array.of(10, 20, 30, 40)
    const sample = (x: number, y: number) => sampleField(f, 2, 2, x, y)
    expect(sample(.5, .5)).toBe(10)
    expect(sample(1.25, .75)).toBe(22.5)
    expect(sample(0, 1)).toBe(20)
    expect(sample(1.95, 1.95)).toBe(40)
    expect([...f]).toEqual([10, 20, 30, 40])
  })

  it('keeps north up and matches point samples in a zoomed crop with unequal spacing', () => {
    const f = Float32Array.of(-20, -40, -40, -60)
    const data = new Uint8ClampedArray(16)
    rasterize({ data, width: 2, height: 2 }, 'ir', f, 2, 2, .75, 1.25, .5, .25)
    for (let k = 0; k < 4; k++) {
      const t = sampleField(f, 2, 2, .75 + (k % 2) * .5, 1.25 - Math.floor(k / 2) * .25)
      expect(Array.from(data.slice(k * 4, k * 4 + 4))).toEqual(pixel('ir', [t]))
    }
    expect(Array.from(data.slice(0, 4))).toEqual([40, 110, 210, 255])
  })
})
