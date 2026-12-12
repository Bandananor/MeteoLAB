import type { Grid } from './grid'
import { beamHeightOver } from './ppi'

/**
 * Ground clutter and receiver noise of the simulated radar (notes .claude/literature/radar-profiles.md, 03.11.2026).
 * Targets are fixed in ground coordinates. Their tops relative to the radar site determine the fraction
 * of the beam filled along the 4/3-Earth path (Lang et al., AMS 14.14). On a plain at 0.5° clutter occurs mostly within 20-40 km
 * and at the higher tilts only next to the radar. Its echo: a median of CLUTTER.median dBZ with a tail to CLUTTER.max
 * (Lang et al.: up to 45 dBZ in clear air, mountains > 65 - Dixon et al., AMS 8B.7), zero velocity, rho_hv 0.5-0.85 and a
 * noisy ZDR (Dixon et al.: texture of ZDR > 2.4 dB marks clutter). The clutter filter (CMD/GMAP; the DMRL-C suppresses >= 50
 * dB, the LEMZ brochure) takes CLUTTER.suppression dB off it. Receiver noise: the minimum detectable reflectivity
 * Z_min(r) = CLUTTER.noise + 20 lg r (km) plus a signal-to-noise threshold (WSR-88D ~ -7.5 dBZ at 50 km, Ice & Daniel 2019);
 * weaker echo is not seen. This project's choices: the target heights - a smooth random field over PATCH m squares (towns, woods,
 * hills: clutter lies in patches, not gate by gate), cubed so tall patches are few, up to CLUTTER.targets m - their density
 * within a patch, the spread of the echo and the sidelobe clutter next to the radar.
 */
export const CLUTTER = {
  /** Median and spread (dBZ) of a target's echo, its largest; share of the ground cells with a target; tallest target, m. */
  median: 25, spread: 12, max: 65, density: .6, targets: 150,
  /** Range (m) of the sidelobe clutter at any tilt and how much weaker it is, dB. */
  sidelobeRange: 2000, sidelobe: 25,
  /** rho_hv range and ZDR spread (dB) of clutter. */
  rho: [.5, .85] as const, zdr: 4,
  /** Suppression of the clutter filter, dB. */
  suppression: 50,
  /** Z_min at 1 km and the signal-to-noise threshold, dB. */
  noise: -41.5, snr: 2,
}
/** Synthetic target footprint in metres, independent of the scanner's gate spacing. */
const CELL = 125
/** Size of the patches of the target field on the ground, m. */
const PATCH = 3000

/** Smooth random field in [0, 1) in ground coordinates (bilinear between the corners of PATCH squares). */
function patches(x: number, y: number) {
  const fx = x / PATCH, fy = y / PATCH, x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0
  const at = (x: number, y: number) => hash(x, y, 7)
  return (at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx) * (1 - ty) + (at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx) * ty
}

/** A deterministic number in [0, 1) for a ground cell and a channel. */
function hash(ix: number, iy: number, channel: number) {
  let h = (ix * 73856093) ^ (iy * 19349663) ^ (channel * 83492791)
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b); h = Math.imul(h ^ (h >>> 16), 0x45d9f3b); h ^= h >>> 16
  return (h >>> 0) / 4294967296
}

export interface Clutter { /** dBZ (-Infinity: none). */ dbz: number; /** Linear ZDR. */ zdr: number; rho: number }
const NONE: Clutter = { dbz: -Infinity, zdr: 1, rho: 1 }

/** Flat ground with the radar at the origin. Clutter at `range` (m) and `azimuth` (degrees) for a beam of `beam` degrees at `tilt`, with or without the filter. */
export function clutterAt(range: number, azimuth: number, tilt: number, beam: number, filtered: boolean): Clutter {
  const angle = azimuth * Math.PI / 180
  return groundClutter(range * Math.sin(angle), range * Math.cos(angle), 0, range, tilt, beam, filtered)
}

/** Periodic, cell-centred height field from terrainHeights. Coordinates in metres. */
export function terrainAt(h: Float32Array, grid: Grid, x: number, y: number) {
  const { nx, ny, dx, dy } = grid
  const u = x / dx - .5, v = y / dy - .5, i = Math.floor(u), j = Math.floor(v)
  const west = ((i % nx) + nx) % nx, east = (west + 1) % nx
  const south = ((j % ny) + ny) % ny, north = (south + 1) % ny
  const row = (k: number) => h[k * nx + west] * (1 - (u - i)) + h[k * nx + east] * (u - i)
  return row(south) * (1 - (v - j)) + row(north) * (v - j)
}

/** Ground position and local terrain minus station terrain in metres. No intervening beam blockage. */
export function groundClutter(x: number, y: number, relief: number, range: number, tilt: number, beam: number, filtered: boolean): Clutter {
  const ix = Math.floor(x / CELL), iy = Math.floor(y / CELL)
  if (hash(ix, iy, 1) >= CLUTTER.density) return NONE
  const top = relief + CLUTTER.targets * patches((ix + .5) * CELL, (iy + .5) * CELL) ** 3 * (.5 + .5 * hash(ix, iy, 2)), lower = beamHeightOver(range, tilt - beam / 2), upper = beamHeightOver(range, tilt + beam / 2)
  // Box-Muller from two more channels: the target's own echo.
  const g = Math.sqrt(-2 * Math.log(1 - hash(ix, iy, 3))) * Math.cos(2 * Math.PI * hash(ix, iy, 4))
  let dbz = Math.min(CLUTTER.max, Math.max(0, CLUTTER.median + CLUTTER.spread * g))
  if (top > lower) dbz += 10 * Math.log10(Math.min(1, (top - lower) / Math.max(1, upper - lower)))
  else if (range < CLUTTER.sidelobeRange) dbz -= CLUTTER.sidelobe
  else return NONE
  if (filtered) dbz -= CLUTTER.suppression
  const rho = CLUTTER.rho[0] + (CLUTTER.rho[1] - CLUTTER.rho[0]) * hash(ix, iy, 5), zdr = 10 ** (CLUTTER.zdr * (2 * hash(ix, iy, 6) - 1) / 10)
  return { dbz, zdr, rho }
}

/** The weakest echo (dBZ) the radar sees at `range` (m): the noise floor plus the threshold. */
export const noiseFloor = (range: number) => CLUTTER.noise + 20 * Math.log10(Math.max(range, 100) / 1000) + CLUTTER.snr
