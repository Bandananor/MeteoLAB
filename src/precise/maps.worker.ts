import { decodeFrameSection, decodeFrameSlices, frameFields, frameIndex, readFramesHeader, type FrameEntry, type FrameField, type FramePoint, type FrameSlice, type FramesHeader } from '../core/frames'
import { createGrid, domainGrid, MAX_NODES } from '../core/grid'
import { STATE_COLUMNS } from '../core/state'

export type MapQuery = { type: 'slice'; id: number; frame: number; slices: FrameSlice[] } |
  { type: 'section'; id: number; frame: number; field: FrameField; a: FramePoint; b: FramePoint }
type Request = { type: 'open'; file: Blob } | MapQuery
export interface MapArchive {
  nx: number; ny: number; nz: number
  width: number | null; depth: number | null; heights: number[] | null
  fields: FrameField[]
  times: number[]
}
export type MapResponse = { type: 'archive'; archive: MapArchive } |
  { type: 'slice'; id: number; values: Float32Array[] } | { type: 'error'; id?: number }

const scope = self as unknown as {
  addEventListener(type: 'message', fn: (event: MessageEvent<Request>) => void): void
  postMessage(message: MapResponse, transfer?: Transferable[]): void
}
let run: { file: Blob; header: FramesHeader; frames: FrameEntry[] } | null = null

function geometry(header: FramesHeader) {
  const config = header.config as Record<string, unknown> | null
  if (!config || typeof config !== 'object') return null
  const { domain, top, domainSize, spacing } = config
  if (domain !== undefined && domain !== 'standard' && domain !== 'large' && domain !== 'custom' && domain !== 'meso') return null
  if (top !== undefined && !(typeof top === 'number' && top > 0 && top <= 80)) return null
  if (spacing !== undefined && !(typeof spacing === 'number' && spacing > 0 && spacing <= 100)) return null
  let size: [number, number] | undefined
  if (domainSize !== undefined) {
    if (!Array.isArray(domainSize) || domainSize.length !== 2 || !domainSize.every(n => typeof n === 'number' && n > 0 && n <= 2000)) return null
    size = [domainSize[0], domainSize[1]]
  }
  const options = domainGrid(domain, top, size, spacing)
  return options.nx === header.nx && options.ny === header.ny && options.nz === header.nz ? createGrid(options) : null
}

scope.addEventListener('message', async ({ data }) => {
  try {
    if (data.type === 'open') {
      const { file } = data, read = async (offset: number, length: number) => new Uint8Array(await file.slice(offset, offset + length).arrayBuffer())
      const { header, start } = readFramesHeader(await read(0, Math.min(file.size, 1 << 20))), { nx, ny, nz } = header
      if (![nx, ny, nz].every(n => Number.isInteger(n) && n >= 2) || nz > 512 || nx * ny > 1_048_576 ||
          nx * ny * nz > MAX_NODES) throw new Error('invalid frame grid')
      let headers = 0
      const frames = await frameIndex((offset, length) => {
        if (++headers > 30_000) throw new Error('too many frames')
        return read(offset, length)
      }, file.size, start)
      if (!frames.length || frames.some((frame, i) => frame.length < 18 || !Number.isFinite(frame.time) ||
        frame.time < 0 || (i > 0 && frame.time <= frames[i - 1].time))) throw new Error('invalid frame index')
      const grid = geometry(header)
      run = { file, header, frames }
      scope.postMessage({ type: 'archive', archive: {
        nx, ny, nz, width: grid?.width ?? null, depth: grid?.depth ?? null, heights: grid ? Array.from(grid.zs) : null,
        fields: [...frameFields(header.version), ...STATE_COLUMNS], times: frames.map(frame => frame.time),
      } })
    } else {
      const frame = run?.frames[data.frame]
      if (!run || !frame) throw new Error('invalid frame selection')
      const packed = run.file.slice(frame.offset, frame.offset + frame.length)
      if (data.type === 'slice' && (!data.slices.length || data.slices.length > 3)) throw new Error('invalid map selection')
      const values = data.type === 'section' ? [await decodeFrameSection(packed, run.header, data.field, data.a, data.b)] :
        await decodeFrameSlices(packed, run.header, data.slices)
      scope.postMessage({ type: 'slice', id: data.id, values }, values.map(value => value.buffer))
    }
  } catch {
    scope.postMessage({ type: 'error', ...(data.type !== 'open' ? { id: data.id } : {}) })
  }
})
