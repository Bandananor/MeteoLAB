// METEOLAB_ICE_TRAJECTORY=1 with METEOLAB_EXCHANGE_SNAPSHOT pointing to Classic T+40.
import { Lightning } from '../../src/core/lightning'
import { DT } from '../../src/core'
import { STATE_FIELDS, STATE_COLUMNS } from '../../src/core/state'
import { momentsAt, reflectivity } from '../../src/core/radar'
import { chargeBudget, waterBudget } from '../../src/core/water'
import { GpuIce2m } from '../../src/gpu/ice2m-pass'
import { gpuStep } from '../../src/gpu/step'

const fields = [...STATE_FIELDS, ...STATE_COLUMNS, 'pressure']

function difference(a, b) {
  let max = 0, sum = 0, peak4 = -Infinity, peak5 = -Infinity, index = 0
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i])
    if (d > max) { max = d; index = i }
    sum += d * d
    peak4 = Math.max(peak4, a[i])
    peak5 = Math.max(peak5, b[i])
  }
  if (!Number.isFinite(sum)) throw new Error('Non-finite trajectory')
  return { max, rms: Math.sqrt(sum / a.length), peak4, peak5, index }
}

function composite(m) {
  const { grid: { layer, n }, env: { rho, exner } } = m
  const dbz = new Float32Array(layer).fill(-Infinity)
  for (let i = 0; i < n; i++) {
    const z = Math.floor(i / layer)
    const value = reflectivity(rho[z], m.rain[i], m.snow[i], m.graupel[i],
      m.theta[i] * exner[z] - 273.15, m.hail[i], undefined, momentsAt(m, i))
    dbz[i % layer] = Math.max(dbz[i % layer], value)
  }
  return dbz
}

function totals(m, start) {
  const { dx, dy, layer, hz, n } = m.grid
  const { ground, remainder, condensate, aloft } = waterBudget(m)
  const mass = {}
  for (const key of ['cloud', 'ice', 'rain', 'snow', 'graupel', 'hail']) {
    let kg = 0
    for (let i = 0; i < n; i++) {
      const z = Math.floor(i / layer)
      kg += m[key][i] * m.env.rho[z] * hz[z]
    }
    mass[key] = kg * dx * dy
  }
  return { mass, ground: ground - start.ground, drift: remainder - start.remainder,
    condensate, aloft, flashes: { ...m.flashCount } }
}

export async function trajectory(id, a, b, dyn) {
  if (DT !== 3 || a.time !== 2400 || b.time !== a.time || a.volumeShare || b.volumeShare ||
      fields.some(k => difference(a[k], b[k]).max !== 0 || a[k].buffer === b[k].buffer)) {
    throw new Error('Expected independent matching T+40 states on a flat grid')
  }
  const start = waterBudget(a), dispatches = [0, 0]
  const passes = [await GpuIce2m.create(dyn.device, a.grid), await GpuIce2m.create(dyn.device, b.grid, true, true)]
  const outputs = []
  // Observe the post-snow state without changing the production validator.
  const clips = passes.map(() => ({ cells: 0, kg: 0, negativeIce: 0 }))
  for (const [j, pass] of passes.entries()) {
    const { layer, dx, dy, hz } = a.grid
    const capture = pass.batch.capture.bind(pass.batch)
    pass.batch.capture = (f, i, q0, iceBefore, cloudBefore, before) => {
      capture(f, i, q0, iceBefore, cloudBefore, before)
      if (iceBefore < 0 || f.ice[i] < 0) clips[j].negativeIce++
      if (f.snow[i] < 0) {
        const z = Math.floor(i / layer)
        clips[j].cells++
        clips[j].kg -= f.snow[i] * a.env.rho[z] * dx * dy * hz[z]
      }
    }
  }
  const ice = passes.map((p, j) => ({
    batch: p.batch,
    run: async (...args) => { dispatches[j]++; return outputs[j] = await p.run(...args) },
  }))
  const models = [a, b]
  const params = new URLSearchParams(location.search)
  const mode = params.get('ic')
  const audits = mode ? models.map(m => monitorIC(m, mode)) : null
  const p3 = params.get('trajectory') === 'p3'
  const steps = p3 ? Number(params.get('flashSteps') ?? 10) : 200
  const probes = p3 ? models.map(m => observeLightning(m, m.time + steps * DT)) : null
  try {
    for (let step = 1; step <= steps; step++) {
      const ms = []
      for (const j of step % 2 ? [0, 1] : [1, 0]) {
        const t = performance.now()
        const { failed } = await gpuStep(models[j], dyn, DT, ice[j])
        // The simulation worker advances time outside gpuStep.
        models[j].time += DT
        ms[j] = performance.now() - t
        if (failed || dyn.errors.length || dispatches[j] !== step || models[j].time !== 2400 + step * DT) {
          const cell = /cell (\d+)/.exec(failed)?.[1]
          if (cell && outputs[j]) {
            const { stride, cells } = ice[j].batch
            const k = cell * stride, z = Math.floor(cell / a.grid.layer)
            const { exner, p, rho } = models[j].env
            throw new Error(JSON.stringify({ step, mode: j + 4, failed, z, env: [exner[z], p[z], rho[z]],
              input: [...cells.subarray(k, k + stride)], output: [...outputs[j].subarray(k, k + stride)] }))
          }
          throw new Error('Step ' + step + ' G' + (4 + j) + ': ' + (failed || dyn.errors[0] || 'missing dispatch or time mismatch'))
        }
      }
      const delta = Object.fromEntries(fields.map(k => [k, difference(a[k], b[k])]))
      const row = { step, time: a.time, clips, ms, delta, g4: totals(a, start), g5: totals(b, start) }
      if (step === 1 || step % 20 === 0) {
        const x = composite(a), y = composite(b)
        row.dbz = difference(x, y)
        row.dbz.changed40 = x.reduce((n, v, i) => n + Number((v >= 40) !== (y[i] >= 40)), 0)
      }
      if (audits) row.ic = audits.map(read => read())
      if (probes) row.lightning = probes.map(read => read())
      const response = await fetch('/' + id + '-sample', { method: 'POST', body: JSON.stringify(row) })
      if (!response.ok) throw new Error('Could not save step ' + step)
    }
    const { nx, ny, nz, dx } = a.grid
    return { steps, time: a.time, dispatches, adapter: dyn.adapter, nx, ny, nz, dx, dt: DT }
  } finally { for (const p of passes) p.destroy() }
}

// METEOLAB_ICE_TRAJECTORY=p3. Observe the actual draws, never advance the generator twice.
function observeLightning(m, finalTime) {
  const discharge = m.discharge.bind(m)
  let attempts, replay
  m.discharge = dt => {
    attempts = []
    if (!m.lightning) m.lightning = new Lightning(m.grid, m.env.rho, m.config.seed + 1)
    const l = m.lightning
    const strongest = l.strongest, flash = l.flash, deposit = l.deposit, run = l.discharge
    l.discharge = function (carriers, time, limit) {
      if (time === finalTime) {
        replay = [false, true].map(rejectEmpty => {
          const copy = new Lightning(m.grid, m.env.rho, m.config.seed + 1)
          copy.cloud([this.cloudy])
          const state = carriers.map(c => c.slice()), skipped = []
          // Change only the decision to count IC flashes with no representable transfer.
          if (rejectEmpty) copy.flash = function (start, fields, t) {
            const before = fields.map(c => c.slice())
            const f = flash.call(this, start, fields, t)
            if (f.kind === 'IC' && f.charge !== 0 && fields.every((c, j) => c.every((v, i) => v === before[j][i]))) {
              skipped.push({ start, charge: f.charge })
              f.charge = 0
            }
            return f
          }
          const flashes = copy.discharge(state, time, limit)
          return { skipped, flashes: flashes.map(f => ({ start: f.start, kind: f.kind, charge: f.charge, nodes: [...f.nodes] })) }
        })
      }
      return run.call(this, carriers, time, limit)
    }
    l.deposit = function (nodes, polarity, voltage, grounded, carriers) {
      const a = attempts.at(-1)
      if (a.start !== 39369 && m.time + dt !== finalTime) return deposit.call(this, nodes, polarity, voltage, grounded, carriers)
      const values = () => nodes.map(i => carriers.map(c => c[i]))
      const before = values()
      const grid = this.grid
      const balance = nodes.map(i => {
        const z = Math.floor(i / grid.layer)
        return [i, this.rho[i] * grid.dx * grid.dy * grid.hz[z], this.capacitance[z] * (voltage - this.phi[i])]
      })
      const transferred = deposit.call(this, nodes, polarity, voltage, grounded, carriers)
      const after = values()
      const changed = nodes.map((_, i) => before[i].some((v, k) => v !== after[i][k]))
      ;(a.deposits ??= []).push({ balance, transferred, changed, before, after })
      return transferred
    }
    l.strongest = function (stamp) {
      const [start, ratio] = strongest.call(this, stamp)
      attempts.push({ start, ratio, draws: [] })
      return [start, ratio]
    }
    l.flash = function (...args) {
      const a = attempts.at(-1), rng = this.rng
      this.rng = () => {
        const r = rng()
        let total = 0
        for (let i = 0; i < this.size; i++) total += this.weight[i]
        let pick = r * total, at = 0
        while (at < this.size - 1 && (pick -= this.weight[at]) > 0) at++
        const node = this.frontier[at]
        a.draws.push([node, r, total, this.clear(node), this.phi[node], this.rho[node]])
        return r
      }
      try {
        const f = flash.apply(this, args)
        Object.assign(a, { kind: f.kind, charge: f.charge, nodes: [...f.nodes] })
        return f
      } finally { this.rng = rng }
    }
    try { return discharge(dt) } finally { l.flash = flash; l.strongest = strongest; l.deposit = deposit; l.discharge = run }
  }
  return () => ({ attempts, replay })
}

// Bench only. Compare actual Float32 writes in coulombs. Roll back only
// one-sided IC stages before the next field solve. Ground strokes pass through.
function monitorIC(m, mode) {
  const discharge = m.discharge.bind(m)
  const start = chargeBudget(m).remainder
  const { layer, dx, dy, hz } = m.grid
  let stats, previous = start
  m.discharge = dt => {
    const beforeDischarge = chargeBudget(m).remainder
    stats = { prior: beforeDischarge - previous, ground: 0, groundAbs: 0, bothAbs: 0, bothNet: 0,
      mode, one: [], paired: 0, min: null, signed: 0, absolute: 0, reverted: 0 }
    m.lightning ??= new Lightning(m.grid, m.env.rho, m.config.seed + 1)
    const l = m.lightning, deposit = l.deposit, conduct = l.conduct
    let afterFlashes
    l.conduct = function (...args) {
      afterFlashes = chargeBudget(m).remainder
      return conduct.apply(this, args)
    }
    l.deposit = function (nodes, polarity, voltage, grounded, carriers) {
      const before = carriers.map(c => Float32Array.from(nodes, i => c[i]))
      const requested = deposit.call(this, nodes, polarity, voltage, grounded, carriers)
      let plus = 0, minus = 0
      for (let k = 0; k < nodes.length; k++) {
        const i = nodes[k], z = Math.floor(i / layer)
        const mass = dx * dy * hz[z] * m.env.rho[z]
        for (let j = 0; j < carriers.length; j++) {
          const delta = (carriers[j][i] - before[j][k]) * mass
          if (delta > 0) plus += delta
          else minus -= delta
        }
      }
      if (grounded) {
        // The signed charge reported to the ground cancels the atmospheric transfer.
        const net = plus - minus + requested
        stats.ground += net
        stats.groundAbs += Math.abs(net)
        return requested
      }
      if ((plus > 0) !== (minus > 0)) {
        stats.one.push({ start: nodes[0], requested, plus, minus })
        if (mode === 'paired') {
          for (let j = 0; j < carriers.length; j++) {
            for (let k = 0; k < nodes.length; k++) carriers[j][nodes[k]] = before[j][k]
          }
          stats.reverted++
          return 0
        }
      } else if (plus > 0) {
        stats.bothAbs += Math.abs(plus - minus)
        stats.bothNet += plus - minus
        stats.paired++
        stats.min = Math.min(stats.min ?? Infinity, requested)
      }
      stats.signed += plus - minus
      stats.absolute += Math.abs(plus - minus)
      return requested
    }
    try {
      discharge(dt)
      previous = chargeBudget(m).remainder
      stats.conduction = previous - afterFlashes
      stats.flashes = afterFlashes - beforeDischarge
      stats.closure = stats.flashes - stats.signed - stats.ground
      if (!Number.isFinite(stats.closure)) throw new Error('Invalid charge audit')
    } finally { l.deposit = deposit; l.conduct = conduct }
  }
  return () => ({ ...stats, drift: chargeBudget(m).remainder - start })
}
