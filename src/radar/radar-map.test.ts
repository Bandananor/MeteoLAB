import { describe, expect, it } from 'vitest'
import { AtmosphereModel, createGrid } from '../core'
import { QUIET } from '../core/fixtures'
import { RADARS } from '../core/radars'
import { RADARS as IRAM } from '../core/iram-radars'
import { RadarScan, ExtendedScan, comparisonGrid, cursorIndex, polarIndex, profileBins, scanSize, strongest } from './radar-map'

describe('Native radar maps', () => {
  const grid = createGrid({ nx: 32, ny: 32, nz: 20, width: 48000, depth: 36000, height: 15000, bottomSpacing: 100 })
  const model = new AtmosphereModel({ ...QUIET }, grid)
  const site = { x: 12500, y: 9300 }

  for (const [label, Scan, profiles] of [['Original', RadarScan, RADARS], ['IRAM', ExtendedScan, IRAM]] as const) {
    it(label + ' uses the selected product spacing', () => {
      expect(profileBins(profiles.wsr88d, 'Z')).toEqual({ gate: 250, beam: .5 })
      expect(profileBins(profiles.dwd, 'Z')).toEqual({ gate: 250, beam: 1 })
      expect(profileBins(profiles.dmrl, 'Z').gate).toBe(500)
      for (const product of ['V', 'SRV']) expect(profileBins(profiles.dmrl, product).gate).toBe(250)
    })

    it(label + ' keeps every 75 m gate and returns the displayed sector at the cursor', () => {
      const bins = profileBins(profiles.x, 'Z')
      const { w, h } = scanSize(grid, bins, profiles.x.range)
      expect([w, h]).toEqual([400, 360])
      const scan = new Scan(model, w, h)
      scan.site = site; scan.bins = bins; scan.layout()
      for (const ray of [0, 1, 89, 90, 179, 200, 359]) {
        for (const g of [0, 1, 2, 91, 399]) {
          const p = scan.ground(g, ray)
          expect(Math.hypot(p.x - site.x, p.y - site.y)).toBeCloseTo((g + .5) * 75)
          expect(cursorIndex(scan, p)).toBe(ray * w + g)
        }
      }
      expect(cursorIndex(scan, { x: site.x, y: site.y + 74.9 })).toBe(0)
      expect(cursorIndex(scan, { x: site.x, y: site.y + 75 })).toBe(1)
      expect(cursorIndex(scan, { x: site.x, y: site.y + 30000 })).toBe(-1)
      const probe = { x: 14500, y: 15500 }
      scan.dbz[cursorIndex(scan, probe)] = 45
      expect(scan.dbz[cursorIndex(scan, { x: 14100, y: 15900 }, 1)]).toBe(45)
      scan.compositeDbz[399 + w * 180] = 70
      scan.compositeDbz[60] = 50
      expect(strongest(scan)).toEqual(scan.ground(60, 0))
      const view = comparisonGrid(scan)
      expect([view.columns, view.rows]).toEqual([384, 288])
      const j = 161 + 137 * view.columns
      const index = cursorIndex(scan, { x: 161.5 * 125, y: grid.depth - 137.5 * 125 })
      scan.dbz[index] = 37
      expect(comparisonGrid(scan).values[j]).toBe(37)
    })
  }
  it('wraps at north and keeps the same ray along a bearing', () => {
    const bins = { beam: .5, gate: 250 }
    expect(polarIndex(-.01, 310, bins, 100)).toBe(71901)
    expect(polarIndex(.01, 310, bins, 100)).toBe(1)
    expect(polarIndex(310, 0, bins, 100)).toBe(18001)
    expect(polarIndex(3100, 0, bins, 100)).toBe(18012)
  })
  it('retains Cartesian sampling when radial mode is off', () => {
    const scan = new RadarScan(model, 384, 288)
    expect(scan.ground(0, 0)).toEqual({ x: 62.5, y: 35937.5 })
    expect(cursorIndex(scan, scan.ground(26, 21))).toBe(21 * 384 + 26)
  })
})
