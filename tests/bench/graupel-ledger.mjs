import assert from 'node:assert/strict'

// Compare the WENO corrections requested by each moment with the change across
// finish() on the composite domain. The other physics is outside this interval.
export function graupelLedger(nest, p, f, parentArea, fineArea) {
  const register = nest.reflux, pg = p.grid, fg = f.grid
  assert.ok(register && p.ice2m() && f.ice2m())
  const span = register.faces.length * pg.nz
  const fields = ['graupel', 'graupelNumber', 'graupelVolume']
  const total = (m, area, key) => {
    const { layer, hz, nz } = m.grid, field = m[key]
    let sum = 0
    for (let z = 0; z < nz; z++) {
      let level = 0
      for (let i = 0; i < layer; i++) level += field[i + z * layer] * area[i]
      sum += level * hz[z] * m.env.rho[z]
    }
    return sum
  }
  const tally = fields.map(key => ({
    key, initial: total(p, parentArea, key) + total(f, fineArea, key),
    parent: 0, fine: 0, target: 0, gross: 0, pre: 0, after: 0, error: 0,
    absStepError: 0, absFaceError: 0, zeroParentTarget: 0,
  }))
  const req = fields.map(() => new Float64Array(span))
  const capture = register.capture
  register.capture = function (flux, dt, carried, fine, mixing) {
    capture.call(this, flux, dt, carried, fine, mixing)
    if (mixing) return
    const m = fine ? f : p
    const { dx, dy, hz, nz } = m.grid
    for (const [s, key] of fields.entries()) {
      assert.ok(carried.includes(m[key]))
      for (const [e, face] of this.faces.entries()) for (let k = 0; k < nz; k++) {
        const value = fine ? this.fineFlux(flux, m[key], face, k)
          : flux.horizontalScalarFlux(m[key], face.x, face.y, k, face.axis)
        req[s][e * nz + k] += (fine ? 1 : -1) * face.sign * dt * (face.axis === 0 ? dy : dx) * hz[k] * value
      }
    }
  }
  const finish = register.finish
  register.finish = function (onClip) {
    const before = fields.map(key => ({
      parent: total(p, parentArea, key), fine: total(f, fineArea, key), outer: p[key].slice(),
    }))
    const result = finish.call(this, onClip)
    for (const [s, key] of fields.entries()) {
      const a = tally[s], b = before[s]
      const parent = total(p, parentArea, key), fine = total(f, fineArea, key)
      const dp = parent - b.parent, df = fine - b.fine
      let target = 0, outer = 0
      for (const [e, face] of this.faces.entries()) for (let k = 0; k < pg.nz; k++) {
        const i = face.outside + k * pg.layer, j = e * pg.nz + k
        const applied = (p[key][i] - b.outer[i]) * pg.dx * pg.dy * pg.hz[k] * p.env.rho[k]
        const delta = req[s][j]
        // Slot 5 is graupel in WATER_FIELDS. Check the independent mass integral.
        if (s === 0) assert.ok(Math.abs(delta - (this.fineKg[5 * span + j] - this.coarseKg[5 * span + j])) < 1e-6)
        if (!before[0].outer[i]) a.zeroParentTarget += delta
        a.gross += Math.abs(delta)
        a.absFaceError += Math.abs(applied - delta) // parent only
        target += delta
        outer += applied
      }
      assert.ok(Math.abs(outer - dp) < 1e-9 * Math.max(1, b.parent))
      a.pre += b.parent + b.fine - (a.after || a.initial)
      a.parent += dp
      a.fine += df
      a.target += target
      a.after = parent + fine
      const gap = dp + df - target
      a.error += gap
      a.absStepError += Math.abs(gap)
      assert.ok(Math.abs(a.after - a.initial - a.pre - a.target - a.error) < 1e-8 * Math.max(1, a.initial))
      req[s].fill(0)
    }
    assert.ok(Math.abs(tally[0].fine + result.cumulativeGraupelRecoveredKg) < .01)
    for (const m of [p, f]) for (const key of fields.slice(1)) for (const x of m[key]) {
      if (!(Number.isFinite(x) && x >= 0)) throw Error(key + ' invalid: ' + x)
    }
    return result
  }
  return tally
}
