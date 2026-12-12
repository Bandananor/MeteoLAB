import type { FluxTransport } from './advection'
import type { AtmosphereModel } from './model'
import { overlapWeights, refluxBox, type NestGeometry } from './nest-geometry'

const WATER_FIELDS = ['q', 'cloud', 'rain', 'ice', 'snow', 'graupel', 'hail'] as const
export interface RefluxClip {
  field: typeof WATER_FIELDS[number]
  axis: 0 | 1
  sign: -1 | 1
  outside: number
  level: number
  fineKg: number
  coarseKg: number
  availableKg: number
  clippedKg: number
}
const MOMENTS = {
  q: [], cloud: [], rain: ['rainNumber'], ice: ['iceNumber'], snow: [],
  graupel: ['graupelNumber', 'graupelVolume'], hail: ['hailNumber', 'hailVolume'],
} as const

export const REFLUX_OWNED_FIELDS: ReadonlySet<string> = new Set([...WATER_FIELDS, ...Object.values(MOMENTS).flat()])

interface Face {
  axis: 0 | 1
  sign: -1 | 1
  x: number
  y: number
  fineNormal: number
  fineAlong: number
  outside: number
}

/** Replaces the covered water state and corrects its immediate exterior with integrated transport and optional mixing fluxes. */
export class WaterReflux {
  private readonly parent: AtmosphereModel
  private readonly child: AtmosphereModel
  private readonly faces: Face[] = []
  private readonly cells: { parent: number; child: number }[] = []
  private readonly weights: { offset: number; weight: number }[] = []
  private readonly xWeights
  private readonly yWeights
  private readonly coarseKg: Float64Array
  private readonly fineKg: Float64Array
  private mixingKg = 0
  private cumulativeMixingKg = 0
  private totals = { requestedAbsKg: 0, clippedKg: 0, roundoffAbsKg: 0 }

  constructor(parent: AtmosphereModel, child: AtmosphereModel, geometry: NestGeometry) {
    this.parent = parent
    this.child = child
    const { ratioX: rx, ratioY: ry, parentI, parentJ } = geometry
    const { i0, i1, j0, j1 } = refluxBox(geometry, child.grid)
    const nx = parent.grid.nx
    this.xWeights = overlapWeights(rx)
    this.yWeights = overlapWeights(ry)
    for (const y of this.yWeights) for (const x of this.xWeights) {
      this.weights.push({ offset: x.offset + y.offset * child.grid.nx, weight: x.weight * y.weight / (rx * ry) })
    }
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      this.cells.push({ parent: parentI + i + (parentJ + j) * nx, child: i * rx + j * ry * child.grid.nx })
    }
    for (let j = j0; j <= j1; j++) {
      const y = parentJ + j, left = parentI + i0 - 1, right = parentI + i1
      this.faces.push(
        { axis: 0, sign: -1, x: left, y, outside: left + y * nx, fineNormal: (i0 - 0.5) * rx - 0.5, fineAlong: j * ry },
        { axis: 0, sign: 1, x: right, y, outside: right + 1 + y * nx, fineNormal: (i1 + 0.5) * rx - 0.5, fineAlong: j * ry },
      )
    }
    for (let i = i0; i <= i1; i++) {
      const x = parentI + i, bottom = parentJ + j0 - 1, top = parentJ + j1
      this.faces.push(
        { axis: 1, sign: -1, x, y: bottom, outside: x + bottom * nx, fineNormal: (j0 - 0.5) * ry - 0.5, fineAlong: i * rx },
        { axis: 1, sign: 1, x, y: top, outside: x + (top + 1) * nx, fineNormal: (j1 + 0.5) * ry - 0.5, fineAlong: i * rx },
      )
    }
    this.coarseKg = new Float64Array(WATER_FIELDS.length * this.faces.length * parent.grid.nz)
    this.fineKg = new Float64Array(this.coarseKg.length)
  }

  begin() {
    this.mixingKg = 0
    this.coarseKg.fill(0)
    this.fineKg.fill(0)
  }

  capture(flux: Pick<FluxTransport, 'horizontalScalarFlux'>, dt: number, carried: readonly Float32Array[], fine: boolean, mixing = false) {
    const model = fine ? this.child : this.parent
    const out = fine ? this.fineKg : this.coarseKg
    const { dx, dy, hz, nz } = model.grid
    for (const [s, name] of WATER_FIELDS.entries()) {
      const field = model[name]
      if (!carried.includes(field)) continue
      for (const [e, face] of this.faces.entries()) {
        const { axis, sign } = face
        const measure = axis === 0 ? dy : dx
        for (let k = 0; k < nz; k++) {
          const value = fine
            ? this.fineFlux(flux, field, face, k)
            : flux.horizontalScalarFlux(field, face.x, face.y, k, axis)
          const kg = sign * dt * measure * hz[k] * value
          out[(s * this.faces.length + e) * nz + k] += kg
          if (mixing) this.mixingKg += fine ? kg : -kg
        }
      }
    }
  }

  /** Same faces as WENO. Diffusive mass flux is positive east/north, opposite to the gradient. */
  captureMix(dt: number, kh: Float64Array, fields: readonly [Float32Array, ArrayLike<number> | null, number][], fine: boolean) {
    const m = fine ? this.child : this.parent
    const { nx, layer, dx, dy, xp, yp } = m.grid
    for (const [field, base, factor] of fields) {
      if (field !== m.q && field !== m.cloud && field !== m.ice) continue
      this.capture({
        horizontalScalarFlux(a, x, y, k, axis) {
          const offset = k * layer, i = offset + x + y * nx
          const j = offset + (axis === 0 ? xp[x] + y * nx : x + yp[y])
          const bg = base ? base[k] : 0
          const gradient = ((a[j] - bg) - (a[i] - bg)) / (axis === 0 ? dx : dy)
          return -m.env.rho[k] * factor * (kh[i] + kh[j]) / 2 * gradient
        },
      }, dt, [field], fine, true)
    }
  }

  private fineFlux(flux: Pick<FluxTransport, 'horizontalScalarFlux'>, field: Float32Array, face: Face, k: number) {
    const { axis, fineNormal, fineAlong } = face
    const weights = axis === 0 ? this.yWeights : this.xWeights
    const lo = Math.floor(fineNormal), fraction = fineNormal - lo
    let total = 0
    for (const { offset, weight } of weights) {
      const along = fineAlong + offset
      const at = (n: number) => flux.horizontalScalarFlux(field, axis === 0 ? n : along, axis === 0 ? along : n, k, axis)
      total += weight * ((1 - fraction) * at(lo) + (fraction ? fraction * at(lo + 1) : 0))
    }
    return total
  }

  finish(onClip?: (event: RefluxClip) => void) {
    const { parent, child } = this
    const { dx, dy, hz, nz, layer } = parent.grid
    let requestedKg = 0, requestedAbsKg = 0, appliedKg = 0, clippedKg = 0, roundoffKg = 0, roundoffAbsKg = 0
    for (const [s, name] of WATER_FIELDS.entries()) {
      const coarse = parent[name], fine = child[name], moments = MOMENTS[name]
      const mean = (field: Float32Array, i: number) => {
        let value = 0
        for (const { offset, weight } of this.weights) value += field[i + offset] * weight
        return Math.max(0, value)
      }
      for (let k = 0; k < nz; k++) for (const cell of this.cells) {
        const i = cell.parent + k * layer, j = cell.child + k * child.grid.layer
        coarse[i] = mean(fine, j)
        for (const moment of moments) parent[moment][i] = mean(child[moment], j)
      }
      for (const [e, face] of this.faces.entries()) for (let k = 0; k < nz; k++) {
        const i = face.outside + k * layer, slot = (s * this.faces.length + e) * nz + k
        const mass = dx * dy * hz[k] * parent.env.rho[k]
        const delta = this.fineKg[slot] - this.coarseKg[slot]
        const old = coarse[i], wanted = old + delta / mass, limited = Math.max(0, wanted)
        const stored = Math.fround(limited)
        if (!Number.isFinite(wanted) || !Number.isFinite(stored)) throw new Error('Nonfinite water reflux correction')
        coarse[i] = stored
        const rounding = (stored - limited) * mass
        requestedKg += delta
        requestedAbsKg += Math.abs(delta)
        appliedKg += (stored - old) * mass
        clippedKg += (limited - wanted) * mass
        if (wanted < 0 && onClip) onClip({
          field: name, axis: face.axis, sign: face.sign, outside: face.outside, level: k,
          fineKg: this.fineKg[slot], coarseKg: this.coarseKg[slot], availableKg: old * mass,
          clippedKg: -wanted * mass,
        })
        roundoffKg += rounding
        roundoffAbsKg += Math.abs(rounding)
        if (old > 0) for (const moment of moments) parent[moment][i] *= stored / old
      }
    }
    this.cumulativeMixingKg += this.mixingKg
    this.totals.requestedAbsKg += requestedAbsKg
    this.totals.clippedKg += clippedKg
    this.totals.roundoffAbsKg += roundoffAbsKg
    return {
      mixingRequestedKg: this.mixingKg, cumulativeMixingRequestedKg: this.cumulativeMixingKg,
      requestedKg, requestedAbsKg, appliedKg, clippedKg, roundoffKg, roundoffAbsKg,
      cumulativeRequestedAbsKg: this.totals.requestedAbsKg, cumulativeClippedKg: this.totals.clippedKg,
      cumulativeRoundoffAbsKg: this.totals.roundoffAbsKg, interfaceCells: this.faces.length,
    }
  }
}
