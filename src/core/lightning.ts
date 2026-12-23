import { ElectricSolver, EPSILON0 } from './electric'
import type { Grid } from './grid'
import { mulberry32 } from './math'
import { transientEvent, type TransientEvent } from './tle'

// Lightning, 2.3 step 3: the branched bidirectional discharge of Mansell et al. (2002), in the form of Mansell et al.
// (2010): a flash starts where the field exceeds the runaway breakdown threshold, its channel grows node by node through
// the grid while the field between the channel and the air ahead exceeds a fraction of that threshold, the channel is a
// conductor at one potential that keeps it neutral, and at the end it deposits charge that neutralizes the storm's charge
// along it. A channel that reaches the ground is a cloud-to-ground flash: its potential drops to zero and the ground
// supplies the difference.

/** Runaway breakdown field at sea-level density (Dwyer 2003), V/m; scaled with the air density. */
export const E_INIT = 2.84e5
/** Air density of the standard atmosphere at sea level, kg/m³. */
export const RHO_STANDARD = 1.225
/** Channel propagation threshold as a share of the initiation field (Mansell et al. 2010: 0.43). */
export const F_CRIT = .43
/** Charge density below which the air counts as clear, C/m³: the channel grows only down through it (to the ground). */
export const RHO_MIN = 1e-10
/** Radius of the lightning channel, m (only its logarithm matters: the capacitance per node). */
export const CHANNEL_RADIUS = 1
/**
 * Share of a lone segment's capacitance a channel node keeps: the nodes of a channel shield one another (a branched
 * conductor's capacitance grows with its size, not with the length of its branches; Mansell et al. solve for it with
 * the channel in the Poisson equation, too slow here). Calibrated on the classic supercell: IC flashes then neutralize
 * 5-15 C of each sign, as in Mansell et al. (2010, Table 1: 6.6-15.5 C), at 10-20 flashes a minute (with 1: 20-60 C,
 * 2-3 a minute).
 */
export const SHIELDING = .25
/** Most nodes a channel may have. */
export const MAX_CHANNEL = 3000
/**
 * Most strokes of a CG: after its ground contact the channel grows on the field re-solved after each one (a -CG has 3-5
 * on average, Rakov & Uman 2003).
 */
export const STROKES = 4
/**
 * Most flashes per FLASH_WINDOW seconds of model time: each re-solves the field; the storm keeps discharging on the next
 * steps if needed. Per model time, not per step (30.10.2026, tests/bench/flashgrid.ts): as 10 a step the flash rate
 * followed the time step — the classic supercell on 2 km gave IC 4177 at 3 s and 2129 at 6 s, the limit reached in
 * 57 % of the steps with flashes; on 1.2 km 2313 at 1.5 s against 2069 at 3 s.
 */
export const MAX_FLASHES = 10, FLASH_WINDOW = 3
/** Most flashes in one step of dt seconds: MAX_FLASHES per FLASH_WINDOW, at least one (10 at the live 3 s). */
export const flashLimit = (dt: number) => Math.max(1, Math.round(MAX_FLASHES * dt / FLASH_WINDOW))
/**
 * Conductivity of clear air at the ground, S/m, and its e-folding height, m: σ = 2e-14 exp(z / 6 km) (the small ions;
 * Gish 1944, as in Mansell et al. 2005 and Helsdon & Farley 1987). The relaxation time ε0/σ is ~7 minutes at the
 * ground and ~1 minute at 10 km.
 */
export const SIGMA_GROUND = 2e-14, SIGMA_SCALE = 6000
/**
 * Inside the cloud the droplets and crystals capture the ions: the conductivity is CLOUD_SIGMA of the clear air's where
 * the cloud water and ice exceed CLOUDY kg/kg. The jump at the cloud's edge is what builds the screening layers: the
 * current from the clear air into the cloud stops at its boundary, and there it charges the edge with the sign
 * opposite to the cloud's charge inside.
 */
export const CLOUD_SIGMA = .1, CLOUDY = 1e-5
/**
 * Point discharge (corona) from the ground under a strong field: ions of the sign that moves away from the ground,
 * CORONA_RATE (|E0| - CORONA_FIELD) A/m² (E0 the field at the ground, V/m): ~2.5 nA/m² at 10 kV/m (Standler & Winn
 * 1979, Chauzy & Soula 1999, by memory). It builds the positive space charge under the storm that limits the ground
 * field to ~5-10 kV/m. Over the sea there are no points to discharge from (the field at the surface reaches tens of
 * kV/m, Toland & Vonnegut 1977, by memory): no corona there (`Lightning.corona`).
 */
export const CORONA_FIELD = 5e3, CORONA_RATE = 5e-13

export interface Flash {
  /** Model time, s. */
  time: number
  /** IC: inside the cloud (and to the clear air); CG: the channel reached the ground. */
  kind: 'IC' | 'CG'
  /** Grid node where the breakdown started, and the channel's nodes in growth order (the first is the initiation node). */
  start: number
  nodes: Int32Array
  /** For each channel node, the index in `nodes` of the node it grew from (-1 for the first). */
  parent: Int32Array
  /** For each node, the leader polarity: +1 positive (it went into negative charge), -1 negative, 0 none (potential equal). */
  polarity: Int8Array
  /** Channel potential when it stopped growing (CG: before it touched the ground), V. */
  potential: number
  /**
   * IC: charge of each sign neutralized, C (positive). CG: charge lowered to the ground, C, with its sign (a usual
   * negative CG brings negative charge down: < 0).
   */
  charge: number
  /** CG: the node where the channel touched the ground; -1 for IC. */
  ground: number
  /**
   * CG: the charge moment change, C m — the charge lowered from each node times its height, summed (positive when it
   * lowered positive charge); 0 for IC. What drives the field above the storm, and with it sprites and halos (tle.ts).
   */
  moment: number
  /** CG: the charge each stroke lowered to the ground, C, signed, in order (at most STROKES; their sum is `charge`). */
  strokes?: number[]
  /** CG: the transient luminous event above it, if its moment change was enough (tle.ts). */
  tle?: TransientEvent
}

/**
 * Estimated peak current of a CG's strokes, kA, signed as the charge lowered (the model has no current): the regression
 * of Berger et al. (1975) first negative strokes as Cooray, Rakov & Theethayi (2007) give it, I = 10.6 Q^0.7 (Q the
 * impulse charge, C; R² 0.59, scatter ~×1.5, the medians 4.5 C → 30 kA), for each stroke of a -CG from the charge that
 * stroke lowered; for a +CG, whose charge goes mostly in the continuing current, from 0.2 of the flash's charge (the ratio
 * of Berger's median impulse to flash charge, 16 to 80 C — this project's reading, ×2-3 uncertain). Within 2-300 kA.
 * Notes: .claude/literature/lightning-peak-current.md (16.11.2026; the sources through abstracts and quotations). Empty
 * for an IC.
 */
export function peakCurrents(flash: Pick<Flash, 'kind' | 'charge' | 'strokes'>): number[] {
  if (flash.kind !== 'CG') return []
  const amps = (q: number) => Math.sign(q) * Math.min(300, Math.max(2, 10.6 * Math.abs(q) ** .7))
  if (flash.charge > 0) return [amps(.2 * flash.charge)]
  return (flash.strokes?.length ? flash.strokes : [flash.charge]).filter(q => q !== 0).map(amps)
}

/**
 * Where to draw a flash's channel, m from the domain corner (x, y, z per node, in the order of `nodes`): each node
 * shifted at random by up to a third of its cell, the same shifts every time for the same flash, so the 3D view and
 * the detector's map draw one channel that does not follow the grid.
 */
export function channelShape(grid: Grid, flash: Flash) {
  const { nx, layer, dx, dy, zs, dzs } = grid, rng = mulberry32(Math.round(flash.time * 10) + flash.start), shape = new Float64Array(flash.nodes.length * 3)
  flash.nodes.forEach((i, c) => {
    const z = Math.floor(i / layer), y = Math.floor((i - z * layer) / nx), x = i - z * layer - y * nx, h = dzs[Math.min(z, dzs.length - 1)]
    shape[c * 3] = (x + (rng() - .5) * .7) * dx; shape[c * 3 + 1] = (y + (rng() - .5) * .7) * dy; shape[c * 3 + 2] = z === 0 ? 0 : zs[z] + (rng() - .5) * .7 * h
  })
  return shape
}

/**
 * Electric field and discharges of the storm charge. The charge carriers are the model's four fields (C/kg); flashes
 * change them in place, exactly conserving the charge (with what the CG flashes take from the ground: `fromGround`).
 */
export class Lightning {
  readonly grid: Grid
  readonly solver: ElectricSolver
  /** Net charge density at the nodes, C/m³, and its potential, V (the last solve). */
  readonly rho: Float64Array; readonly phi: Float64Array
  /** Charge the flashes have taken from the ground since the start, C (a negative CG takes positive charge up: > 0). */
  fromGround = 0
  /** Charge moment change of the flash being grown, C m. */
  private moment = 0
  // Only valid within one discharge. The caller can replace charges between steps.
  private fieldDirty = true
  /**
   * Charge the air has lost by conduction (to the ground and the upper atmosphere) and gained from the corona since the
   * start, C: > 0 when it lost positive charge.
   */
  conducted = 0
  /** Whether the ground gives corona: over land, not over the sea. */
  corona = true
  private readonly change: Float64Array; private readonly sigma: Float64Array
  /** Cloud water, ice and snow at the nodes, kg/kg (set by `cloud`; without it the channel knows the cloud by its charge alone). */
  private cloudy?: Float32Array
  private readonly air: ArrayLike<number>
  /** Initiation field of each level, V/m, and the capacitance of a node of each level, F. */
  private readonly eInit: Float64Array; private readonly capacitance: Float64Array
  private readonly mark: Int32Array; private readonly failed: Int32Array; private flashId = 0
  /** Random numbers of the channel growth: started afresh at every discharge from the seed and the model time, so a run continued from a saved state flashes exactly as the original. */
  private rng: () => number; private readonly seed: number
  /**
   * Growth front of the flash: the nodes beside the channel it may grow into, with the shortest link to each (its
   * length times the propagation threshold, V) and the channel node it comes from.
   */
  private readonly frontier: Int32Array; private readonly weight: Float64Array; private size = 0
  private readonly seen: Int32Array; private readonly scale: Float64Array; private readonly link: Int32Array

  /** `air`: the air density of each level, kg/m³. */
  constructor(grid: Grid, air: ArrayLike<number>, seed = 1) {
    this.grid = grid; this.air = air
    this.solver = new ElectricSolver(grid)
    this.rho = new Float64Array(grid.n); this.phi = new Float64Array(grid.n)
    this.eInit = Float64Array.from({ length: grid.nz }, (_, z) => E_INIT * air[z] / RHO_STANDARD)
    // A node's channel is a thin conductor as long as the cell (L, the cube root of its volume): 2π ε0 L / ln(L / r),
    // lowered by the shielding of the channel's other nodes.
    this.capacitance = Float64Array.from(grid.hz, h => { const L = Math.cbrt(grid.dx * grid.dy * h); return SHIELDING * 2 * Math.PI * EPSILON0 * L / Math.log(L / CHANNEL_RADIUS) })
    this.mark = new Int32Array(grid.n); this.failed = new Int32Array(grid.n)
    this.seed = seed; this.rng = mulberry32(seed)
    this.frontier = new Int32Array(grid.n); this.weight = new Float64Array(grid.n)
    this.seen = new Int32Array(grid.n); this.scale = new Float64Array(grid.n); this.link = new Int32Array(grid.n)
    this.change = new Float64Array(grid.n); this.sigma = new Float64Array(grid.n)
  }

  /**
   * The conduction current σE of the small ions over dt s and the corona from the ground, from the potential of the last
   * solve: the charge moves between the nodes through their faces (σ of a face the harmonic mean of its two nodes', as
   * conductances in series), into the ground and the top (φ = 0, they take what reaches them) and comes out of the
   * ground as corona. It goes on the ion carrier `air` (C/kg); the cloud is the one `cloud` set (none: all clear air).
   * Returns the charge the air lost, C (also added to `conducted`).
   */
  conduct(air: Float32Array, dt: number) {
    const { nx, ny, nz, layer, dx, dy, zs, dzs, hz, xp, yp } = this.grid, phi = this.phi, sigma = this.sigma, change = this.change, cloudy = this.cloudy
    for (let z = 0, i = 0; z < nz; z++) { const clear = SIGMA_GROUND * Math.exp(zs[z] / SIGMA_SCALE); for (let e = i + layer; i < e; i++) sigma[i] = cloudy && cloudy[i] > CLOUDY ? clear * CLOUD_SIGMA : clear }
    change.fill(0)
    const series = (a: number, b: number) => 2 * a * b / (a + b)
    let lost = 0
    for (let z = 0; z < nz - 1; z++) {
      const across = dy * hz[z] * dt / dx, along = dx * hz[z] * dt / dy, up = dx * dy * dt / dzs[z]
      for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
        const i = x + y * nx + z * layer
        // Through the side faces (interior levels only: the ground and the top are conductors) and the face above.
        if (z > 0) {
          const ix = xp[x] + y * nx + z * layer, iy = x + yp[y] + z * layer
          const qx = series(sigma[i], sigma[ix]) * (phi[i] - phi[ix]) * across, qy = series(sigma[i], sigma[iy]) * (phi[i] - phi[iy]) * along
          change[i] -= qx + qy; change[ix] += qx; change[iy] += qy
        }
        const j = i + layer, q = series(sigma[i], sigma[j]) * (phi[i] - phi[j]) * up
        // Into the ground from the lowest level, out at the top level; between the interior levels, from one to the other.
        if (z === 0) { change[j] += q; lost -= q } else if (z === nz - 2) { change[i] -= q; lost += q } else { change[i] -= q; change[j] += q }
      }
    }
    // The corona: the field at the ground E0 = -φ1 / dz (positive upwards, under negative charge) beyond CORONA_FIELD
    // drives ions of its sign up into the lowest level.
    if (this.corona) for (let c = 0; c < layer; c++) {
      const e0 = -phi[c + layer] / dzs[0], over = Math.abs(e0) - CORONA_FIELD
      if (over <= 0) continue
      const q = Math.sign(e0) * CORONA_RATE * over * dx * dy * dt
      change[c + layer] += q; lost -= q
    }
    for (let z = 1; z < nz - 1; z++) {
      const perKg = 1 / (this.air[z] * dx * dy * hz[z])
      for (let i = z * layer, e = i + layer; i < e; i++) if (change[i] !== 0) air[i] += change[i] * perKg
    }
    this.conducted += lost
    return lost
  }

  /** Fills `rho` from the carriers (C/kg) and solves for `phi`. */
  solve(carriers: readonly ArrayLike<number>[]) {
    const { nz, layer } = this.grid
    if (carriers.length === 4) {
      // Keep the scalar sum order, including the initial +0 for signed zeros.
      const [ice, graupel, rain, air] = carriers
      for (let z = 0, i = 0; z < nz; z++) {
        const density = this.air[z]
        for (let e = i + layer; i < e; i++) this.rho[i] = (0 + ice[i] + graupel[i] + rain[i] + air[i]) * density
      }
    } else {
      for (let z = 0, i = 0; z < nz; z++) for (let e = i + layer; i < e; i++) {
        let sum = 0
        for (const c of carriers) sum += c[i]
        this.rho[i] = sum * this.air[z]
      }
    }
    this.solver.solve(this.rho, this.phi)
    this.fieldDirty = false
  }

  /** The node (interior levels, not those that failed this step) where |E| / Einit is largest, and that ratio (from the last solve). */
  strongest(stamp = -1): [number, number] {
    const { nx, ny, nz, layer, dx, dy, zs, xp, xm, yp, ym } = this.grid, phi = this.phi
    let best = -1, ratio = 0
    for (let z = 1; z < nz - 1; z++) {
      const dz = zs[z + 1] - zs[z - 1], limit2 = this.eInit[z] ** 2
      for (let y = 0; y < ny; y++) for (let x = 0; x < nx; x++) {
        const i = x + y * nx + z * layer, row = y * nx + z * layer
        const ex = (phi[xp[x] + row] - phi[xm[x] + row]) / (2 * dx), ey = (phi[x + yp[y] + z * layer] - phi[x + ym[y] + z * layer]) / (2 * dy), ez = (phi[i + layer] - phi[i - layer]) / dz
        const r = (ex * ex + ey * ey + ez * ez) / limit2
        if (r > ratio && this.failed[i] !== stamp) { ratio = r; best = i }
      }
    }
    return [best, Math.sqrt(ratio)]
  }

  /** Sets the cloud for the channel and the conduction: the sum of the given mixing ratios (kg/kg) at each node. */
  cloud(fields: readonly ArrayLike<number>[]) {
    const c = this.cloudy ??= new Float32Array(this.grid.n)
    c.fill(0)
    for (const f of fields) for (let i = 0; i < c.length; i++) c[i] += f[i]
  }

  /**
   * Discharges the storm: while the field somewhere exceeds the initiation threshold (and at most `limit` times, see
   * flashLimit), one flash there. `carriers` are the charge fields, C/kg (changed in place); returns the flashes.
   */
  discharge(carriers: readonly Float32Array[], time: number, limit = MAX_FLASHES): Flash[] {
    const flashes: Flash[] = [], stamp = ++this.flashId
    this.rng = mulberry32(this.seed ^ Math.imul(Math.round(time * 10), 0x9E3779B1))
    for (let k = 0; k <= limit; k++) {
      if (k === 0 || this.fieldDirty) this.solve(carriers)
      if (k === limit) break
      const [start, ratio] = this.strongest(stamp)
      if (ratio <= 1) break
      const flash = this.flash(start, carriers, time)
      // A breakdown that could not grow into charge to neutralize (a strong field over clear air) is not a flash; that
      // node is left out for the rest of this step.
      if (flash.charge === 0) { this.failed[start] = stamp; continue }
      flashes.push(flash)
    }
    return flashes
  }

  /**
   * One flash from node `start`: grows the channel, deposits its charge; starts from the potential of the last solve.
   * The channel grows in stages, each on a fixed potential until no link exceeds the threshold, then deposits its
   * charge and the field is solved again: the first time the channel leaves the cloud downwards (the air below a
   * region it has charged is no longer what the solve before the flash saw: with the potential frozen, the positive end
   * of a flash started above the main negative charge went through it and on to the ground, ~60% of the CG positive),
   * and after the ground contact once per stroke (each takes what the field around the channel then still drives, so a
   * CG drains its region bit by bit and stops by itself, as the strokes of a real one; at most STROKES).
   */
  flash(start: number, carriers: readonly Float32Array[], time: number): Flash {
    const { layer } = this.grid, id = ++this.flashId, { frontier, weight, scale, link } = this
    const nodes: number[] = [], parent: number[] = [], polarity: number[] = []
    let sum = 0, potential = 0, ground = -1, before = 0, touched = false, left = false, neutralized = 0, lowered = 0, strokes = 0
    const strokeCharges: number[] = []
    this.size = 0; this.moment = 0
    const add = (j: number, from: number) => {
      this.mark[j] = id; nodes.push(j); parent.push(from)
      if (j < layer) {
        // The ground: a CG. The channel takes the ground's potential and the breakdown goes on until it quenches itself.
        ground = j; before = potential; potential = 0; touched = true
        return
      }
      // Until then the channel is neutral: its potential is the mean of the potentials around it (equal capacitance per node).
      if (ground < 0) { sum += this.phi[j]; potential = sum / nodes.length }
      this.extend(j, nodes.length - 1, id)
    }
    add(start, -1)
    for (;;) {
      const grown = nodes.length
      let event = false
      while (nodes.length < MAX_CHANNEL) {
        // Every link from the channel to a node beside it where the field, channel to air, exceeds the propagation
        // threshold; one is chosen with probability in proportion to how far it exceeds it. In clear air only the leader
        // heading for the ground's potential goes on (Mansell et al. 2010: the tip must keep the sign that connects to
        // the ground), and there is one ground contact per flash. Once the channel has touched the ground (its potential
        // 0) it grows only into the charge of the region its leader came from (the potential of the sign it had before):
        // the return strokes and what follows drain that region; growing into both signs, a CG took 60-90% of its nodes
        // after the contact, 40-130 C and sometimes the opposite polarity (the meteorologist's review 14.10.2026).
        const phi = this.phi
        let total = 0
        for (let f = 0; f < this.size; f++) {
          const j = frontier[f]
          const w = (ground >= 0 && (j < layer || phi[j] * before <= 0)) || (this.clear(j) && (phi[j] - potential) * potential >= 0) ? 0 : Math.abs(potential - phi[j]) / scale[j] - 1
          weight[f] = w > 0 ? w : 0; total += weight[f]
        }
        if (total === 0) break
        let pick = this.rng() * total, n = 0
        while (n < this.size - 1 && (pick -= weight[n]) > 0) n++
        const j = frontier[n], from = link[j]
        // The first step out of the cloud: the stage ends there (the link stays on the front for the next one).
        if (!left && ground < 0 && this.clear(j)) { left = true; event = true; break }
        frontier[n] = frontier[--this.size]
        // Through clear air a leader does not branch: the other links from the same clear-air node leave the front.
        if (this.clear(nodes[from])) for (let f = this.size - 1; f >= 0; f--) if (link[frontier[f]] === from) frontier[f] = frontier[--this.size]
        add(j, from)
        if (touched) { touched = false; event = true; break }
      }
      // Before the contact each stage neutralizes charge of both signs, after it each stroke lowers charge to the ground.
      if (ground >= 0) { const q = this.deposit(nodes, polarity, potential, true, carriers); lowered += q; strokeCharges.push(q) } else neutralized += this.deposit(nodes, polarity, potential, false, carriers)
      if (ground >= 0 && (++strokes >= STROKES || (!event && nodes.length === grown))) break
      if (ground < 0 && !event) break
      if (nodes.length >= MAX_CHANNEL) break
      // The field of the charge as it now stands; before the contact the channel stays neutral on it.
      if (this.fieldDirty) this.solve(carriers)
      if (ground < 0) { sum = 0; for (const i of nodes) sum += this.phi[i]; potential = sum / nodes.length }
    }
    const flash: Flash = { time, kind: ground >= 0 ? 'CG' : 'IC', start, nodes: Int32Array.from(nodes), parent: Int32Array.from(parent), polarity: Int8Array.from(polarity), potential: ground >= 0 ? before : potential, charge: ground >= 0 ? lowered : neutralized, ground, moment: ground >= 0 ? this.moment : 0 }
    if (ground >= 0) { flash.strokes = strokeCharges; const tle = transientEvent(this.moment); if (tle) flash.tle = tle }
    return flash
  }

  /** Whether node i is clear air for the channel: not charged cloud (|ρ| below RHO_MIN, or no cloud there when the hydrometeors are known). */
  private clear(i: number) { return Math.abs(this.rho[i]) < RHO_MIN || (this.cloudy !== undefined && this.cloudy[i] <= CLOUDY) }

  /**
   * Deposits the charge of the channel at potential V: on each node its capacitance times the potential difference,
   * limited to neutralizing the charge there. Before the ground contact (`grounded` false) the channel stays neutral:
   * both signs scaled to the smaller, and the charge of each sign is returned; after it the ground supplies the
   * difference, and the charge lowered to the ground is returned with its sign. Nodes new since the last deposit get
   * their leader polarity.
   */
  private deposit(nodes: number[], polarity: number[], V: number, grounded: boolean, carriers: readonly Float32Array[]) {
    const { layer, dx, dy } = this.grid, phi = this.phi, deposit = new Float64Array(nodes.length)
    let positive = 0, negative = 0
    for (let c = 0; c < nodes.length; c++) {
      const i = nodes[c], z = Math.floor(i / layer)
      if (z === 0) { if (c >= polarity.length) polarity.push(0); continue }
      const q = this.capacitance[z] * (V - phi[i]), here = this.rho[i] * dx * dy * this.grid.hz[z]
      if (c >= polarity.length) polarity.push(q > 0 ? 1 : q < 0 ? -1 : 0)
      if (q * here >= 0) continue
      const d = Math.sign(q) * Math.min(Math.abs(q), Math.abs(here))
      deposit[c] = d
      if (d > 0) positive += d; else negative -= d
    }
    let charge: number
    if (!grounded) {
      const both = Math.min(positive, negative)
      for (let c = 0; c < nodes.length; c++) deposit[c] *= deposit[c] > 0 ? (positive > 0 ? both / positive : 0) : (negative > 0 ? both / negative : 0)
      charge = both
    } else {
      // Deposited in the cloud from the ground: the charge lowered to the ground is its opposite, from the height of each node.
      charge = negative - positive
      this.fromGround -= charge
      for (let c = 0; c < nodes.length; c++) if (deposit[c] !== 0) this.moment -= deposit[c] * this.grid.zs[Math.floor(nodes[c] / layer)]
    }
    // A residual after cancellation can be smaller than one Float32 rounding
    // interval on every carrier. Such an IC stage did not discharge the cloud.
    let changed = false
    for (let c = 0; c < nodes.length; c++) {
      if (deposit[c] !== 0 && this.neutralize(carriers, nodes[c], deposit[c])) changed = true
    }
    if (changed) this.fieldDirty = true
    return grounded || changed ? charge : 0
  }

  /**
   * Puts the nodes beside channel node i (index c in the channel) on the growth front of flash `id`. The channel grows
   * through charged cloud (|ρ| at least RHO_MIN) and down through clear air (to the ground); not to the top level (the
   * conducting upper atmosphere, outside the storm), and not across the domain's sides: the model is periodic there,
   * but a channel through the edge into the storm's own copy is not a real one (it made CG 48 km wide).
   */
  private extend(i: number, c: number, id: number) {
    const { nx, ny, nz, layer, dx, dy, zs } = this.grid, z = Math.floor(i / layer), y = Math.floor((i - z * layer) / nx), x = i - z * layer - y * nx
    for (let k = Math.max(0, z - 1); k <= Math.min(nz - 2, z + 1); k++) {
      const hz = zs[k] - zs[z], threshold = F_CRIT * .5 * (this.eInit[z] + this.eInit[k])
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (x + di < 0 || x + di >= nx || y + dj < 0 || y + dj >= ny) continue
        const j = x + di + (y + dj) * nx + k * layer
        if (this.mark[j] === id || (k >= z && Math.abs(this.rho[j]) < RHO_MIN)) continue
        const s = Math.sqrt((di * dx) ** 2 + (dj * dy) ** 2 + hz * hz) * threshold
        if (this.seen[j] !== id) { this.seen[j] = id; this.frontier[this.size++] = j }
        else if (s >= this.scale[j]) continue
        this.scale[j] = s; this.link[j] = c
      }
    }
  }

  /**
   * Adds charge q (C) at node i, taken from the carriers holding charge of the opposite sign, in proportion to their
   * charge: the channel's charge neutralizes the charge already there (none changes sign, as |q| ≤ the net charge there).
   */
  private neutralize(carriers: readonly Float32Array[], i: number, q: number) {
    const z = Math.floor(i / this.grid.layer), perKg = q / (this.air[z] * this.grid.dx * this.grid.dy * this.grid.hz[z])
    let opposite = 0
    for (const c of carriers) if (c[i] * q < 0) opposite -= c[i] * Math.sign(q)
    if (opposite <= 0) return false
    let changed = false
    for (const c of carriers) if (c[i] * q < 0) {
      const before = c[i]
      c[i] += perKg * Math.abs(before) / opposite
      if (c[i] !== before) changed = true
    }
    return changed
  }
}
