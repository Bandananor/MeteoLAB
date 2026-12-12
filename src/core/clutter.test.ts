import { describe, expect, it } from 'vitest'
import { AtmosphereModel, createGrid, PPI, terrainAt } from '.'
import { PPI as IramPPI } from './iram-ppi'
import { QUIET } from './fixtures'

const grid = createGrid({ nx: 16, ny: 12, nz: 20, width: 19200, depth: 13500, height: 15000, bottomSpacing: 100 })

it('samples terrain at cell centres and interpolates across the periodic seam', () => {
  const h = new Float32Array(grid.layer)
  h[0] = 100
  expect(terrainAt(h, grid, grid.dx / 2, grid.dy / 2)).toBe(100)
  expect(terrainAt(h, grid, grid.width, 0)).toBe(25)
  expect(terrainAt(h, grid, 0, 0)).toBe(25)
})

for (const [name, Radar] of [['Original', PPI], ['IRAM', IramPPI]] as const) {
  describe(name + ' ground clutter', () => {
    function scanner(hill: boolean) {
      const model = new AtmosphereModel({ ...QUIET, terrain: hill ? { kind: 'hill', height: .45, width: 3 } : undefined }, grid)
      const radar = new Radar(model, 128, 90)
      radar.dual = radar.clutter = true
      radar.tilt = .5
      return (x: number) => {
        radar.site = { x, y: 6750 }
        radar.layout()
        radar.sample()
        return { rho: radar.rho.slice(), dbz: radar.dbz.slice() }
      }
    }

    it('preserves the signature of common ground targets as range and power change', () => {
      const scan = scanner(false), a = scan(4800), b = scan(14400)
      const common = [...a.rho.keys()].filter(i => Number.isFinite(a.rho[i]) && Number.isFinite(b.rho[i]))
      expect(common.length).toBeGreaterThan(1000)
      expect(common.every(i => a.rho[i] === b.rho[i])).toBe(true)
      expect(common.some(i => Math.abs(a.dbz[i] - b.dbz[i]) > 3)).toBe(true)
      expect(scan(4800).dbz).toEqual(a.dbz)
    })

    it('sees fewer low targets from a hilltop and restores them after relocation', () => {
      const scan = scanner(true), slope = scan(4800), summit = scan(9600)
      expect(slope.rho.filter(Number.isFinite).length).toBeGreaterThan(500)
      expect(summit.rho.filter(Number.isFinite).length).toBeLessThan(slope.rho.filter(Number.isFinite).length)
      expect(scan(4800).dbz).toEqual(slope.dbz)
    })
  })
}
