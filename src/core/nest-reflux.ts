import { ICE2M_MIN } from './ice2m'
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

interface DonorStock { mass: number; free: number; demand: number; factor: number }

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
  private readonly donors?: ReturnType<WaterReflux['donorMap']>
  private readonly graupelLimiter: boolean
  private cumulativeGraupelRecoveredKg = 0
  private cumulativeGraupelClippedKg = 0
  private cumulativeRecoveredKg = 0
  private cumulativeCloudClippedKg = 0
  private mixingKg = 0
  private cumulativeMixingKg = 0
  private totals = { requestedAbsKg: 0, clippedKg: 0, roundoffAbsKg: 0 }

  constructor(parent: AtmosphereModel, child: AtmosphereModel, geometry: NestGeometry, cloudLimiter = false, graupelLimiter = false) {
    if (graupelLimiter && (!cloudLimiter || !parent.ice2m() || !child.ice2m())) {
      throw new Error('Graupel limiter requires cloud recovery and two-moment ice')
    }
    this.graupelLimiter = graupelLimiter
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
    if (cloudLimiter) this.donors = this.donorMap(rx, ry)
    this.coarseKg = new Float64Array(WATER_FIELDS.length * this.faces.length * parent.grid.nz)
    this.fineKg = new Float64Array(this.coarseKg.length)
  }

  begin() {
    if (this.graupelLimiter && (!this.parent.ice2m() || !this.child.ice2m())) {
      throw new Error('Graupel limiter requires two-moment ice')
    }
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

  /** Each face can draw only from the adjacent covered parent footprint. The shared
   * capacity of a fine cell counts just its part inside the composite domain. */
  private donorMap(rx: number, ry: number) {
    const { nx, layer } = this.child.grid
    const coverage = new Float64Array(layer)
    for (const cell of this.cells) for (const y of this.yWeights) for (const x of this.xWeights) {
      coverage[cell.child + y.offset * nx + x.offset] += x.weight * y.weight
    }
    return this.faces.map(({ axis, sign, fineNormal, fineAlong }) => {
      const normal = axis === 0 ? this.xWeights : this.yWeights
      const along = axis === 0 ? this.yWeights : this.xWeights
      const centre = fineNormal + .5 - sign * (axis === 0 ? rx : ry) / 2
      const donors = []
      for (const u of along) for (const v of normal) {
        const a = fineAlong + u.offset, n = centre - sign * v.offset
        const i = axis === 0 ? n + a * nx : a + n * nx
        donors.push({ i, fraction: coverage[i], share: u.weight * v.weight / coverage[i] })
      }
      return donors
    })
  }

  /** Allocate before restriction. All requests at one level compete simultaneously,
   * including perpendicular faces at corners. Never borrow from other phases. */
  private recover(field: 'cloud' | 'graupel') {
    const donors = this.donors
    if (!donors) return 0
    const { parent, child } = this, pg = parent.grid, fg = child.grid
    const cap = .05, fieldSlot = WATER_FIELDS.indexOf(field) * this.faces.length
    let recovered = 0
    for (let k = 0; k < pg.nz; k++) {
      const pool = new Map<number, DonorStock>()
      const requests = []
      for (const [e, face] of this.faces.entries()) {
        const slot = (fieldSlot + e) * pg.nz + k
        const available = parent[field][face.outside + k * pg.layer] * pg.dx * pg.dy * pg.hz[k] * parent.env.rho[k]
        const need = -available - (this.fineKg[slot] - this.coarseKg[slot])
        if (need <= 1e-8) continue
        const links = []
        for (const { i, fraction, share } of donors[e]) {
          const j = i + k * fg.layer
          const mass = child[field][j] * child.env.rho[k] * fg.hz[k] * (fg.dx * fg.dy * fraction)
          if (mass <= 0) continue
          let cell = pool.get(j)
          if (!cell) {
            cell = { mass, free: mass * cap, demand: 0, factor: 1 }
            pool.set(j, cell)
          }
          links.push({ cell, left: mass * share * cap, ask: 0 })
        }
        if (links.length) requests.push({ need, links })
      }
      if (!requests.length) continue
      // Redistribute shortfalls from shared cells only while there is capacity.
      for (let pass = 0; pass < 30; pass++) {
        for (const cell of pool.values()) cell.demand = 0
        for (const r of requests) {
          const stock = r.links.reduce((s, l) => s + Math.min(l.left, l.cell.free), 0)
          const rate = stock > 0 ? Math.min(1, Math.max(0, r.need) / stock) : 0
          for (const l of r.links) {
            l.ask = rate * Math.min(l.left, l.cell.free)
            l.cell.demand += l.ask
          }
        }
        for (const c of pool.values()) c.factor = c.demand > c.free ? c.free / c.demand : 1
        let amount = 0
        for (const r of requests) for (const l of r.links) {
          const take = l.ask * l.cell.factor
          l.cell.free = Math.max(0, l.cell.free - take)
          l.left = Math.max(0, l.left - take)
          r.need -= take
          amount += take
        }
        if (amount < 1e-8) break
      }
      for (const [j, cell] of pool) {
        const old = child[field][j], rate = (cell.mass * cap - cell.free) / cell.mass
        const next = Math.fround(old * (1 - rate))
        if (next === old) continue
        if (field === 'graupel') {
          // Scale both moments by the actual stored mass ratio. Reject the whole
          // debit if rounding or missing moments would change size or density.
          const n = child.graupelNumber[j], v = child.graupelVolume[j]
          if (next <= ICE2M_MIN || !(n > 0 && v > 0)) continue
          const ratio = next / old, nn = Math.fround(n * ratio), vv = Math.fround(v * ratio)
          if (!(nn > 0 && vv > 0)) continue
          const meanError = Math.abs(next / nn / (old / n) - 1)
          const densityError = Math.abs(next / vv / (old / v) - 1)
          if (!(meanError < 2e-7 && densityError < 2e-7)) continue
          child.graupelNumber[j] = nn
          child.graupelVolume[j] = vv
        }
        child[field][j] = next
        recovered += cell.mass * (1 - next / old)
      }
    }
    return recovered
  }

  finish(onClip?: (event: RefluxClip) => void) {
    const { parent, child } = this
    const { dx, dy, hz, nz, layer } = parent.grid
    const graupelRecoveredKg = this.graupelLimiter ? this.recover('graupel') : 0
    const cloudRecoveredKg = this.recover('cloud')
    const recoveredKg = cloudRecoveredKg + graupelRecoveredKg
    let cloudClippedKg = 0, graupelClippedKg = 0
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
        if (name === 'graupel') graupelClippedKg += (limited - wanted) * mass
        if (name === 'cloud') cloudClippedKg += (limited - wanted) * mass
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
    this.cumulativeGraupelRecoveredKg += graupelRecoveredKg
    this.cumulativeGraupelClippedKg += graupelClippedKg
    this.cumulativeRecoveredKg += recoveredKg
    this.cumulativeCloudClippedKg += cloudClippedKg
    this.cumulativeMixingKg += this.mixingKg
    this.totals.requestedAbsKg += requestedAbsKg
    this.totals.clippedKg += clippedKg
    this.totals.roundoffAbsKg += roundoffAbsKg
    return {
      // clippedKg and onClip retain the raw parent deficit. Recovery is a separate fine-grid debit.
      graupelClippedKg, graupelRecoveredKg, cloudRecoveredKg,
      cumulativeGraupelClippedKg: this.cumulativeGraupelClippedKg,
      cumulativeGraupelRecoveredKg: this.cumulativeGraupelRecoveredKg,
      cloudClippedKg, recoveredKg, remainingKg: clippedKg - recoveredKg,
      cumulativeCloudClippedKg: this.cumulativeCloudClippedKg, cumulativeRecoveredKg: this.cumulativeRecoveredKg,
      cumulativeRemainingKg: this.totals.clippedKg - this.cumulativeRecoveredKg,
      mixingRequestedKg: this.mixingKg, cumulativeMixingRequestedKg: this.cumulativeMixingKg,
      requestedKg, requestedAbsKg, appliedKg, clippedKg, roundoffKg, roundoffAbsKg,
      cumulativeRequestedAbsKg: this.totals.requestedAbsKg, cumulativeClippedKg: this.totals.clippedKg,
      cumulativeRoundoffAbsKg: this.totals.roundoffAbsKg, interfaceCells: this.faces.length,
    }
  }
}
