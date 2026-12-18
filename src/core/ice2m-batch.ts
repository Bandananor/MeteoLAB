import { boundedIceNumber, densityOf, GRAUPEL_2M, HAIL_2M, ICE2M_MIN, type Ice2mFields } from './ice2m'
import { meanVolume, RAIN_MIN, RHO_W } from './rain2m'

/** Layout of IceCell in the experimental GPU kernel. Slots 14 and 15 hold cooling and wet flags. */
export const ICE_STRIDE = 16
export const ICE_WATER_TOLERANCE = 8 * 2 ** -23

/** Scratch for a split step with prognostic rain and ice. The prognostic arrays stay at the
 * post-snow state until the entire batch is valid, so a failed dispatch can resume on the CPU. */
export class Ice2mBatch {
  readonly cells: Float32Array<ArrayBuffer>
  // q before warm rain, ice and cloud before snow, then the four charge-transfer masses.
  // The latter include sums of two Float32 values and must retain their double precision.
  readonly saved: Float64Array

  constructor(n: number) {
    this.cells = new Float32Array(ICE_STRIDE * n)
    this.saved = new Float64Array(7 * n)
  }

  capture(f: Ice2mFields, i: number, q0: number, iceBefore: number, cloudBefore: number, before: number[]) {
    const a = 7 * i, s = this.saved
    s[a] = q0; s[a + 1] = iceBefore; s[a + 2] = cloudBefore
    s[a + 3] = before[0]; s[a + 4] = before[1]; s[a + 5] = before[2]; s[a + 6] = before[3]
    const k = ICE_STRIDE * i, x = this.cells
    x[k] = f.theta[i]; x[k + 1] = f.q[i]; x[k + 2] = f.cloud[i]; x[k + 3] = f.ice[i]
    x[k + 4] = f.iceNumber[i]; x[k + 5] = f.snow[i]; x[k + 6] = f.rain[i]; x[k + 7] = f.rainNumber[i]
    x[k + 8] = f.graupel[i]; x[k + 9] = f.graupelNumber[i]; x[k + 10] = f.graupelVolume[i]
    x[k + 11] = f.hail[i]; x[k + 12] = f.hailNumber[i]; x[k + 13] = f.hailVolume[i]
    // Every invocation replaces this sentinel, even when no process is active.
    x[k + 15] = -1
  }

  validate(out: Float32Array) {
    const x = this.cells
    if (out.length !== x.length) throw new Error('Incomplete GPU ice batch')
    for (let k = 0; k < x.length; k += ICE_STRIDE) {
      for (let j = 0; j < ICE_STRIDE; j++) {
        if (!Number.isFinite(out[k + j]) || out[k + j] < 0) throw new Error(`Invalid GPU ice cell ${k / ICE_STRIDE}, slot ${j}`)
      }
      if (!(out[k] > 0) || out[k + 4] !== x[k + 4] || !Number.isInteger(out[k + 15]) || out[k + 15] > 3) {
        throw new Error(`Invalid GPU ice state at cell ${k / ICE_STRIDE}`)
      }
      const initial = water(x, k)
      if (Math.abs(water(out, k) - initial) > ICE_WATER_TOLERANCE * initial) {
        throw new Error(`Invalid GPU ice balance at cell ${k / ICE_STRIDE}`)
      }
      const qr = out[k + 6], nr = out[k + 7]
      if (qr > RAIN_MIN ? !agrees(nr, qr / (RHO_W * meanVolume(qr, nr))) : nr !== 0) {
        throw new Error(`Invalid GPU rain number at cell ${k / ICE_STRIDE}`)
      }
      for (let j = k + 8; j <= k + 11; j += 3) {
        const c = j === k + 8 ? GRAUPEL_2M : HAIL_2M
        const q = out[j], n = out[j + 1], v = out[j + 2]
        if (q > ICE2M_MIN ? !agrees(v, q / densityOf(c, q, v)) || !agrees(n, boundedIceNumber(c, q, n, v)) : n !== 0 || v !== 0) {
          throw new Error(`Invalid GPU ice moments at cell ${k / ICE_STRIDE}`)
        }
      }
    }
  }
}

// Allow rounding at the Float32 bounds, without permitting arbitrary positive moments.
function agrees(actual: number, expected: number) {
  return Math.abs(actual - expected) <= ICE_WATER_TOLERANCE * expected
}

function water(x: Float32Array, k: number) {
  return x[k + 1] + x[k + 2] + x[k + 3] + x[k + 5] + x[k + 6] + x[k + 8] + x[k + 11]
}

export type IcePhase = { batch: Ice2mBatch; phase: 'capture' }
  | { batch: Ice2mBatch; phase: 'resume'; result: Float32Array | null }

export function applyIceCell(f: Ice2mFields, i: number, x: Float32Array) {
  const k = ICE_STRIDE * i
  f.theta[i] = x[k]; f.q[i] = x[k + 1]; f.cloud[i] = x[k + 2]; f.ice[i] = x[k + 3]
  // Ice number is unchanged until the crystal mass adjustment after this stage.
  f.snow[i] = x[k + 5]; f.rain[i] = x[k + 6]; f.rainNumber[i] = x[k + 7]
  f.graupel[i] = x[k + 8]; f.graupelNumber[i] = x[k + 9]; f.graupelVolume[i] = x[k + 10]
  f.hail[i] = x[k + 11]; f.hailNumber[i] = x[k + 12]; f.hailVolume[i] = x[k + 13]
  return { cooling: x[k + 14], wetG: !!(x[k + 15] & 1), wetH: !!(x[k + 15] & 2) }
}
