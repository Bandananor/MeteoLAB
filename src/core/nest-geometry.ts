import type { Grid } from './grid'

type NestGrid = Pick<Grid, 'nx' | 'ny' | 'nz' | 'dx' | 'dy' | 'width' | 'depth' | 'height' | 'zs'>

export interface NestGeometryOptions {
  offsetX: number
  offsetY: number
  boundaryCells?: number
  feedback?: number
}

export interface NestGeometry {
  ratioX: number
  ratioY: number
  parentI: number
  parentJ: number
  parentCountX: number
  parentCountY: number
  ring: number
}

const ALIGNMENT_TOLERANCE = 1e-6
const VERTICAL_TOLERANCE_M = 1e-5

function validateGrid(grid: NestGrid, label: string): void {
  if ([grid.nx, grid.ny, grid.nz].some(n => !Number.isSafeInteger(n) || n <= 0)) {
    throw new Error(`Invalid ${label} grid dimensions`)
  }
  if ([grid.dx, grid.dy, grid.width, grid.depth, grid.height].some(m => !Number.isFinite(m) || m <= 0)) {
    throw new Error(`Invalid ${label} grid spacing or extent`)
  }
  if (grid.zs.length !== grid.nz || grid.zs.some(z => !Number.isFinite(z))) {
    throw new Error(`Invalid ${label} vertical coordinates`)
  }
}

function alignAxis(axis: string, np: number, nc: number, dp: number, dc: number, offset: number) {
  const refinement = dp / dc
  const ratio = Math.round(refinement)
  if (!Number.isSafeInteger(ratio) || ratio < 2 || Math.abs(refinement - ratio) > ALIGNMENT_TOLERANCE) {
    throw new Error(`Nest refinement on ${axis} must be an integer of at least 2`)
  }
  const origin = offset / dp
  const start = Math.round(origin)
  if (!Number.isSafeInteger(start) || Math.abs(origin - start) > ALIGNMENT_TOLERANCE) {
    throw new Error(`Nest origin on ${axis} must align with the parent grid`)
  }
  if (nc % ratio !== 0) {
    throw new Error(`Nest on ${axis} must span whole parent cells`)
  }
  const count = nc / ratio
  if (start < 2 || start + count > np - 2) {
    throw new Error(`Nest on ${axis} needs two parent cells of clearance at each edge`)
  }
  return { ratio, start, count }
}

export function validateNestGeometry(parent: NestGrid, child: NestGrid, options: NestGeometryOptions): NestGeometry {
  validateGrid(parent, 'parent')
  validateGrid(child, 'child')
  const x = alignAxis('X', parent.nx, child.nx, parent.dx, child.dx, options.offsetX)
  const y = alignAxis('Y', parent.ny, child.ny, parent.dy, child.dy, options.offsetY)
  if (parent.nz !== child.nz || Math.abs(parent.height - child.height) > VERTICAL_TOLERANCE_M ||
      child.zs.some((z, k) => Math.abs(z - parent.zs[k]) > VERTICAL_TOLERANCE_M)) {
    throw new Error('Nesting requires matching vertical coordinates')
  }
  const boundaryCells = options.boundaryCells ?? Math.max(x.ratio, y.ratio)
  const ring = Math.max(1, Math.round(boundaryCells))
  if (!Number.isFinite(boundaryCells) || 2 * ring >= Math.min(child.nx, child.ny)) {
    throw new Error('Invalid nest boundary ring')
  }
  const feedback = options.feedback ?? 0.25
  if (!Number.isFinite(feedback) || feedback < 0 || feedback > 1) {
    throw new Error('Nest feedback must be between 0 and 1')
  }
  return {
    ratioX: x.ratio, ratioY: y.ratio, parentI: x.start, parentJ: y.start,
    parentCountX: x.count, parentCountY: y.count, ring,
  }
}

/** Overlap lengths in fine cells, centered on a parent node. Their sum is the refinement ratio. */
export function overlapWeights(ratio: number): { offset: number; weight: number }[] {
  if (!Number.isSafeInteger(ratio) || ratio < 2) {
    throw new Error('Overlap requires an integer refinement ratio of at least 2')
  }
  const half = Math.floor(ratio / 2)
  return Array.from({ length: 2 * half + 1 }, (_, index) => {
    const offset = index - half
    const weight = ratio % 2 === 0 && Math.abs(offset) === half ? 0.5 : 1
    return { offset, weight }
  })
}

/** Inclusive parent-cell bounds relative to the nest origin. */
export function refluxBox(geometry: NestGeometry, child: Pick<Grid, 'nx' | 'ny'>) {
  const { ratioX, ratioY, ring } = geometry
  const halfX = Math.floor(ratioX / 2)
  const halfY = Math.floor(ratioY / 2)
  const i0 = Math.ceil((ring + halfX + 1) / ratioX)
  const i1 = Math.floor((child.nx - 2 - ring - halfX) / ratioX)
  const j0 = Math.ceil((ring + halfY + 1) / ratioY)
  const j1 = Math.floor((child.ny - 2 - ring - halfY) / ratioY)
  if (i1 < i0 || j1 < j0) {
    throw new Error('Water reflux requires a full parent control volume inside the protected core')
  }
  return { i0, i1, j0, j1 }
}
