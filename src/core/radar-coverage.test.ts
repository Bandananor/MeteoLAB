import { describe, expect, it } from 'vitest'
import { AtmosphereModel, createGrid, DBZ_FLOOR, PPI, RADARS } from '.'
import { PPI as IramPPI } from './iram-ppi'
import { RADARS as IRAM } from './iram-radars'
import { QUIET } from './fixtures'

describe('Radar near-range coverage', () => {
  const model = new AtmosphereModel({ ...QUIET }, createGrid({ nx: 16, ny: 12, nz: 20, width: 19200, depth: 13500, height: 15000, bottomSpacing: 100 }))
  model.rain.fill(.002)
  for (const [label, Scan] of [['Original', PPI], ['IRAM', IramPPI]] as const) {
    it(label + ' masks the full blind interval and retains its outer edge with clutter enabled', () => {
      const p = new Scan(model, 1, 1)
      p.dual = true
      p.clutter = true
      for (const [key, radius] of [['wsr88d', 2000], ['dwd', 250], ['x', 75], ['dmrl', 0]] as const) {
        if (p instanceof IramPPI) p.setProfile(IRAM[key])
        else p.setProfile(RADARS[key])
        const mid = p.ground(0, 0)
        for (const r of [radius, Math.max(0, radius - 1), 0]) {
          p.site = { x: mid.x - r, y: mid.y }
          p.layout()
          p.sample()
          expect(p.inBlindZone(0)).toBe(r < radius)
          if (r >= radius) {
            expect(p.dbz[0]).toBeGreaterThan(10)
            continue
          }
          expect(p.dbz[0]).toBe(DBZ_FLOOR)
          for (const f of [p.velocity, p.zdr, p.rho, p.kdp]) expect(f[0]).toBeNaN()
          if (p instanceof IramPPI) {
            for (const f of [p.phidp, p.nrot, p.spectrumWidth, p.windShear, p.turbulence]) expect(f[0]).toBeNaN()
          }
        }
      }
    })

    it(label + ' excludes nearby echo from volume products, vertical sections and detection scans', () => {
      const p = new Scan(model, 1, 1)
      if (p instanceof IramPPI) p.setProfile(IRAM.wsr88d)
      else p.setProfile(RADARS.wsr88d)
      p.site.x -= 1000
      p.layout()
      p.dual = true
      p.composite()
      p.zdrColumn()
      expect(p.compositeDbz[0]).toBe(DBZ_FLOOR)
      for (const f of [p.vil, p.echoTop, p.mesh, p.rainRate, p.zdrColumnDepth]) expect(f[0]).toBeNaN()
      const cut = p.section(90, 250, 20, 125, 16)
      expect(cut.dbz.every((v, i) => i % 20 >= 8 || v === DBZ_FLOOR)).toBe(true)
      expect(cut.dbz.some(v => v > 10)).toBe(true)
      expect(p.dbzAt(p.site.x + 1999, p.site.y, .5)).toBe(DBZ_FLOOR)
      const polar = p.polar(.5, 500, 8, 4)
      expect(polar.velocity.slice(0, 3).every(Number.isNaN)).toBe(true)
      expect(polar.dbz[3]).toBeGreaterThan(10)
    })
  }
})
