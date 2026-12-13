import { saturationAdjust } from './microphysics'
import { overlapWeights, validateNestGeometry, type NestGeometryOptions } from './nest-geometry'
import { REFLUX_OWNED_FIELDS, WaterReflux, type RefluxClip } from './nest-reflux'
import type { AtmosphereModel, MixingObserver, TransportFluxObserver } from './model'

export interface CoupledNestOptions extends NestGeometryOptions {
  waterReflux?: boolean
  /** Include horizontal turbulent diffusion in the same limited flux correction. */
  mixReflux?: boolean
  /** Experimental: compensate cloud water deficits from the fine side of the interface. */
  cloudLimiter?: boolean
  /** Experimental: debit graupel mass, number and volume together. */
  graupelLimiter?: boolean
}

const NONNEGATIVE_FIELDS = [
  'q', 'cloud', 'rain', 'ice', 'snow', 'graupel', 'hail', 'rainNumber', 'iceNumber',
  'graupelNumber', 'graupelVolume', 'hailNumber', 'hailVolume',
] as const
const FIELDS = ['u', 'v', 'w', 'theta', 'cold', ...NONNEGATIVE_FIELDS] as const
const nonnegative = new Set<string>(NONNEGATIVE_FIELDS)

function smooth(x: number) {
  const t = Math.max(0, Math.min(x, 1))
  return t * t * (3 - 2 * t)
}

function lerp(a: number, b: number, t: number) {
  return (1 - t) * a + t * b
}

function checkModel(model: AtmosphereModel) {
  const { config } = model
  if (model.scheme() !== 'weno' || config.terrain || model.edges() !== 'periodic' ||
      model.electrified() || !config.off?.includes('surface') || model.frame.some(v => v !== 0)) {
    throw new Error('CPU nesting requires fixed, flat, periodic WENO models with lightning and surface exchange off')
  }
}

/** Experimental fixed CPU nest. Owns the exchange, while each model advances its own fields. */
export class CoupledNest {
  readonly parent: AtmosphereModel
  readonly child: AtmosphereModel
  readonly geometry
  private readonly feedback: number
  private readonly reflux?: WaterReflux
  private readonly observeParent?: TransportFluxObserver
  private readonly observeChild?: TransportFluxObserver
  private readonly mixParent?: MixingObserver
  private readonly mixChild?: MixingObserver
  lastReflux?: ReturnType<WaterReflux['finish']>
  private readonly fields
  private readonly halo: {
    at: number; edge: number; mirrorX: number; mirrorY: number; corner: number; wx: number; wy: number
  }[] = []
  private readonly map: { base: number; tx: number; ty: number }[] = []
  private readonly restriction: { parent: number; child: number; alpha: number }[] = []
  private readonly weights: { offset: number; weight: number }[] = []
  private readonly feedbackBase?: Float32Array

  constructor(parent: AtmosphereModel, child: AtmosphereModel, options: CoupledNestOptions) {
    if (parent === child) throw new Error('The parent and child must be independent models')
    this.parent = parent
    this.child = child
    this.geometry = validateNestGeometry(parent.grid, child.grid, options)
    this.validateModels()
    if (!Number.isFinite(parent.time)) throw new Error('Invalid parent clock')
    this.feedback = options.feedback ?? 0.25
    if (options.mixReflux && !options.waterReflux) throw new Error('Mixing reflux requires water reflux')
    if (options.cloudLimiter && !options.mixReflux) throw new Error('Cloud limiter requires mixing reflux')
    if (options.graupelLimiter && !options.cloudLimiter) throw new Error('Graupel limiter requires cloud recovery')
    if (options.waterReflux) {
      const reflux = new WaterReflux(parent, child, this.geometry, options.cloudLimiter, options.graupelLimiter)
      this.reflux = reflux
      this.observeParent = (flux, dt, fields) => reflux.capture(flux, dt, fields, false)
      this.observeChild = (flux, dt, fields) => reflux.capture(flux, dt, fields, true)
      if (options.mixReflux) {
        this.mixParent = (dt, kh, fields) => reflux.captureMix(dt, kh, fields, false)
        this.mixChild = (dt, kh, fields) => reflux.captureMix(dt, kh, fields, true)
      }
    }
    this.fields = FIELDS.map(name => ({
      parent: parent[name], child: child[name], clamp: nonnegative.has(name),
      refluxOwned: this.reflux !== undefined && REFLUX_OWNED_FIELDS.has(name),
      before: new Float32Array(parent.grid.n),
    }))

    const { nx, ny } = child.grid
    const { ratioX, ratioY, parentI, parentJ, parentCountX, parentCountY, ring } = this.geometry
    const seamWidth = Math.max(1, 0.6 * ring)
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const px = parentI + x / ratioX, py = parentJ + y / ratioY
        const ix = Math.floor(px), iy = Math.floor(py)
        this.map.push({ base: ix + iy * parent.grid.nx, tx: px - ix, ty: py - iy })
        const mx = nx - 1 - x, my = ny - 1 - y
        const ex = Math.min(x, mx), ey = Math.min(y, my)
        const edge = Math.min(ex, ey)
        if (edge < ring) this.halo.push({
          at: x + y * nx, edge, mirrorX: mx + y * nx, mirrorY: x + my * nx, corner: mx + my * nx,
          wx: 0.5 * (1 - smooth(ex / seamWidth)), wy: 0.5 * (1 - smooth(ey / seamWidth)),
        })
      }
    }
    if (this.feedback > 0) {
      const hx = Math.floor(ratioX / 2), hy = Math.floor(ratioY / 2)
      for (const y of overlapWeights(ratioY)) for (const x of overlapWeights(ratioX)) {
        this.weights.push({ offset: x.offset + y.offset * nx, weight: x.weight * y.weight / (ratioX * ratioY) })
      }
      for (let j = 0; j < parentCountY; j++) for (let i = 0; i < parentCountX; i++) {
        const x = i * ratioX, y = j * ratioY
        const edge = Math.min(x - hx, nx - 1 - x - hx, y - hy, ny - 1 - y - hy)
        if (edge <= ring) continue
        this.restriction.push({
          parent: parentI + i + (parentJ + j) * parent.grid.nx, child: x + y * nx,
          alpha: this.feedback * smooth((edge - ring) / Math.max(ratioX, ratioY)),
        })
      }
      if (this.restriction.length) this.feedbackBase = new Float32Array(parent.grid.n)
    }
    this.initialize()
  }

  private validateModels() {
    const { parent, child } = this
    checkModel(parent)
    checkModel(child)
    if ((parent.config.microphysics ?? parent.microphysics) !== (child.config.microphysics ?? child.microphysics) ||
        parent.rainMoments !== child.rainMoments || parent.iceMoments !== child.iceMoments || parent.ice2m() !== child.ice2m()) {
      throw new Error('Nest models require matching microphysics and moments')
    }
    if (parent.env.rho.some((rho, k) => rho !== child.env.rho[k])) {
      throw new Error('Nest models require matching reference density')
    }
    for (const name of FIELDS) {
      if (parent[name].length !== parent.grid.n || child[name].length !== child.grid.n) {
        throw new Error(`Invalid nest field length: ${name}`)
      }
    }
  }

  private sample(field: Float32Array, at: number, level: number) {
    const { base, tx, ty } = this.map[at]
    const i = base + level, j = i + this.parent.grid.nx
    return lerp(lerp(field[i], field[i + 1], tx), lerp(field[j], field[j + 1], tx), ty)
  }

  private initialize() {
    const { parent, child } = this
    const { layer, nz } = child.grid
    for (const field of this.fields) {
      for (let k = 0; k < nz; k++) for (let at = 0; at < layer; at++) {
        field.child[k * layer + at] = this.sample(field.parent, at, k * parent.grid.layer)
      }
    }
    child.time = parent.time
    this.updateHalo(1, 60)
    child.rebalanceNest(1)
  }

  private updateHalo(phase: number, dt: number) {
    const { parent, child } = this
    const { ring } = this.geometry
    const blend = Array.from({ length: ring }, (_, e) => e === 0 ? 1 : 1 - Math.exp(-dt / 6 * (1 - smooth(e / ring))))
    for (const field of this.fields) {
      for (let k = 0; k < child.grid.nz; k++) {
        const cp = k * child.grid.layer, pp = k * parent.grid.layer
        const target = (at: number) => {
          const after = this.sample(field.parent, at, pp)
          return phase === 1 ? after : lerp(this.sample(field.before, at, pp), after, phase)
        }
        for (const { at, edge, mirrorX, mirrorY, corner, wx, wy } of this.halo) {
          let value = target(at)
          if (wx > 0) value = lerp(value, target(mirrorX), wx)
          if (wy > 0) {
            const opposite = wx > 0 ? lerp(target(mirrorY), target(corner), wx) : target(mirrorY)
            value = lerp(value, opposite, wy)
          }
          const i = cp + at
          value = lerp(field.child[i], value, blend[edge])
          field.child[i] = field.clamp ? Math.max(0, value) : value
        }
      }
    }
    for (let k = 0; k < child.grid.nz; k++) {
      const { exner, p } = child.env
      for (const { at } of this.halo) {
        const i = k * child.grid.layer + at
        if (child.theta[i] * exner[k] >= 273.15) {
          saturationAdjust(child.theta, child.q, child.cloud, i, exner[k], p[k])
        }
      }
    }
  }

  private restrict() {
    const base = this.feedbackBase
    if (!base) return 0
    const { parent, child } = this
    for (const field of this.fields) {
      if (field.refluxOwned) continue
      base.set(field.parent)
      for (let k = 0; k < parent.grid.nz; k++) {
        const pp = k * parent.grid.layer, cp = k * child.grid.layer
        for (const point of this.restriction) {
          let defect = 0
          for (const { offset, weight } of this.weights) {
            const at = point.child + offset
            defect += weight * (field.child[cp + at] - this.sample(base, at, pp))
          }
          const i = pp + point.parent, value = base[i] + point.alpha * defect
          field.parent[i] = field.clamp ? Math.max(0, value) : value
        }
      }
    }
    return this.restriction.length * parent.grid.nz
  }

  step(dt: number, substeps: number, onClip?: (event: RefluxClip) => void) {
    if (!Number.isFinite(dt) || dt <= 0 || !Number.isInteger(substeps) || substeps < 1 || substeps > 100) {
      throw new Error('Invalid nested timestep')
    }
    const { parent, child } = this
    if (!Number.isFinite(parent.time) || !Number.isFinite(child.time) || Math.abs(parent.time - child.time) > 1e-5) {
      throw new Error('Parent and child clocks must be synchronized')
    }
    this.validateModels()
    for (const field of this.fields) field.before.set(field.parent)
    this.lastReflux = undefined
    this.reflux?.begin()
    parent.step(dt, this.observeParent, this.mixParent)
    parent.time += dt
    const delta = dt / substeps
    for (let m = 1; m <= substeps; m++) {
      child.step(delta, this.observeChild, this.mixChild)
      child.time += delta
      this.updateHalo(m / substeps, delta)
      child.rebalanceNest(delta)
    }
    const feedbackPoints = this.restrict()
    this.lastReflux = this.reflux?.finish(onClip)
    if (feedbackPoints) parent.rebalanceNest(dt)
    return { boundaryPoints: this.halo.length * child.grid.nz, feedbackPoints }
  }
}
