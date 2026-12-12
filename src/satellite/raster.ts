export type Channel = 'vis' | 'ir'

/**
 * The enhanced infrared scale, °C: grey from warm (dark) to -30 (light), then colours for the cold cloud tops, as the
 * forecasters' «enhanced IR» images: the colder the top, the stronger the updraught that lifted it.
 */
export const IR_STOPS: [number, [number, number, number]][] = [[40, [20, 20, 20]], [-30, [225, 225, 225]], [-31, [120, 190, 235]], [-40, [40, 110, 210]], [-50, [40, 170, 80]], [-58, [235, 220, 60]], [-64, [235, 120, 40]], [-70, [200, 30, 40]], [-76, [255, 255, 255]]]

const mix = (a: number, b: number, f: number) => a + (b - a) * f

/** Coordinates in cells from the south-west corner. Extend the outer half cells to the map edge. */
export function sampleField(field: Float32Array, nx: number, ny: number, x: number, y: number) {
  const u = Math.max(0, Math.min(nx - 1, x - .5)), v = Math.max(0, Math.min(ny - 1, y - .5))
  const i = Math.floor(u), j = Math.floor(v), next = Math.min(nx - 1, i + 1)
  const south = nx * j, north = nx * Math.min(ny - 1, j + 1)
  return mix(mix(field[south + i], field[south + next], u - i),
    mix(field[north + i], field[north + next], u - i), v - j)
}

// Sample the transfer functions once, not once per screen pixel during a pan.
const warm = IR_STOPS[0][0], cold = IR_STOPS[IR_STOPS.length - 1][0]
const intervals = (warm - cold) * 100 // 0.01 °C per lookup step
const ir = new Uint8Array(3 * (intervals + 1))
for (let i = 0, k = 1; i < ir.length / 3; i++) {
  const t = warm - i / 100
  while (t < IR_STOPS[k][0]) k++
  const [a, ca] = IR_STOPS[k - 1], [b, cb] = IR_STOPS[k]
  for (let j = 0; j < 3; j++) ir[3 * i + j] = Math.round(mix(ca[j], cb[j], (a - t) / (a - b)))
}
const grey = Uint8Array.from({ length: 65536 }, (_, i) => Math.round(255 * (i / 65535) ** (1 / 1.6)))

/** Start at the top-left pixel centre of the visible crop and step south with each scanline. */
export function rasterize(target: Pick<ImageData, 'width' | 'height' | 'data'>, channel: Channel,
  field: Float32Array, nx: number, ny: number, x0: number, y0: number, stepX: number, stepY: number) {
  const { width, height, data } = target
  let p = 0
  for (let row = 0; row < height; row++) {
    const y = y0 - row * stepY
    for (let col = 0; col < width; col++) {
      const v = sampleField(field, nx, ny, x0 + col * stepX, y)
      if (channel === 'ir') {
        const i = 3 * Math.max(0, Math.min(intervals, Math.round((warm - v) * 100)))
        data[p] = ir[i]; data[p + 1] = ir[i + 1]; data[p + 2] = ir[i + 2]
      } else {
        data[p] = data[p + 1] = data[p + 2] = grey[Math.round(65535 * Math.min(1, v / .9))]
      }
      data[p + 3] = 255
      p += 4
    }
  }
}
