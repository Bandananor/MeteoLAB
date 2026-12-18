import type { Grid } from '../core/grid'
import { classifyEcho, ORG } from '../core/organization'

/** Distance to the nearest periodic image of the gust front, positive ahead. */
export function frontDistanceKm(x: number, frontX: number, nx: number, dxKm: number) {
  const offset = x - frontX + nx / 2
  return (((offset % nx) + nx) % nx - nx / 2) * dxKm
}

/** Fraction of transverse rows with echo and the widest gap, including a gap across the periodic seam. */
function rowCoverage(rows: Uint8Array, dyKm: number) {
  const first = rows.indexOf(1)
  if (first < 0) return { fraction: 0, maxGapKm: rows.length * dyKm }
  let count = 0, missing = 0, gap = 0
  for (let i = 0; i < rows.length; i++) {
    if (rows[(first + i) % rows.length]) { count++; missing = 0 }
    else gap = Math.max(gap, ++missing)
  }
  return { fraction: count / rows.length, maxGapKm: gap * dyKm }
}

/** WR04 moves toward +x. Row coverage is independent of object length and does not imply connectivity. */
export function squallEcho(echo: Float32Array, grid: Pick<Grid, 'nx' | 'ny' | 'dx' | 'dy'>, frontKm: number | null) {
  const { nx, ny } = grid, dx = grid.dx / 1000, dy = grid.dy / 1000
  const echoes = classifyEcho(echo, nx, ny, dx, dy, [1, 0])
  const line = echoes.find(o => o.kind === 'line' || o.kind === 'bow')
  const core = new Uint8Array(ny), rear = new Uint8Array(ny)
  if (frontKm !== null) {
    const front = Math.round(frontKm / dx)
    for (let x = 0; x < nx; x++) {
      const km = frontDistanceKm(x, front, nx, dx)
      if (km < -50 || km > 10) continue
      // The same front window as frontRows, and the 20–50 km rear band in lines-mature.
      const behind = km < -20, rows = behind ? rear : core
      const threshold = behind ? ORG.stratiform : ORG.core
      for (let y = 0; y < ny; y++) if (echo[x + nx * y] >= threshold) rows[y] = 1
    }
  }
  return {
    leadingKind: echoes[0]?.kind ?? null,
    line: line ? { kind: line.kind, lengthKm: line.length, widthKm: line.width, stratiform: line.stratiform } : null,
    transverseKm: ny * dy, minLineKm: ORG.lineLength,
    frontCore: frontKm === null ? null : rowCoverage(core, dy),
    rearEcho: frontKm === null ? null : rowCoverage(rear, dy),
  }
}
