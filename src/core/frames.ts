// Light frames of a precise run (roadmap C2): the prognostic fields of a saved state (state.ts) at one byte a node, so a
// run's course can be played back with the instruments. A frames file: 'MLFR', the header length (uint32), a JSON
// header (format, version, settings, grid, seconds between frames), padding to 4 bytes, then the frames one after another,
// each a record: its byte length (uint32), its model time (float32), its gzip-compressed payload. Records are only ever
// appended, so a run writes them as it goes; a reader finds them by walking the lengths.
//
// A payload: the time, the mesocyclone's persistence, the charge carried to the ground and the flash counts (float64),
// then each of STATE_FIELDS level by level — per level an offset and a scale (float32), then one byte a node — and the
// STATE_COLUMNS as float32. A hydrometeor is stored as its square root, so weak echoes keep their
// detail near zero (the smallest step of rain then ~1e-7 kg/kg); the others linearly. Decoded, a frame is a SavedState:
// applyState puts it into a model like a saved file (to within the bytes' resolution).
import type { SimConfig } from './config'
import { MAX_NODES, type Grid } from './grid'
import type { AtmosphereModel } from './model'
import { STATE_COLUMNS, STATE_FIELDS, type SavedState, type StateHeader } from './state'

// Version 2 (3.0): the raindrop number (state version 4) among the fields; version 3 (3.0): two-moment graupel and hail
// (state version 5); older files still load.
const MAGIC = 'MLFR', VERSION = 3
/** The fields a frames file of this version holds, and the state version its frames decode to. */
export const frameFields = (version: number) => version === 1 ? STATE_FIELDS.slice(0, 17) : version === 2 ? STATE_FIELDS.slice(0, 18) : STATE_FIELDS
const stateVersion = (version: number) => version === 1 ? 3 : version === 2 ? 4 : 5
/** Hydrometeors (never negative, mostly zero, spanning decades): stored as square roots. The vapour is linear: nearly
 * uniform on a level, its level's own range keeps it to ~1e-6 kg/kg. */
const ROOTED: ReadonlySet<string> = new Set(['cloud', 'rain', 'cold', 'ice', 'snow', 'graupel', 'hail', 'iceNumber', 'rainNumber', 'graupelNumber', 'graupelVolume', 'hailNumber', 'hailVolume'])
/** Bytes of the record's own head: the payload's length and the frame's time. */
export const RECORD_HEAD = 8

export interface FramesHeader { format: 'meteolab-frames'; version: number; config: unknown; nx: number; ny: number; nz: number; every: number }

/** The settings a frames file was made with, read from its first bytes (to build the model it plays back in). */
export async function frameSettings(file: Blob) { return readFramesHeader(new Uint8Array(await file.slice(0, Math.min(file.size, 1 << 20)).arrayBuffer())).header }
export interface FrameEntry { offset: number; length: number; time: number }
export type FrameField = (typeof STATE_FIELDS)[number] | (typeof STATE_COLUMNS)[number]
export type FrameSlice = { field: FrameField; level: number }
export type FramePoint = readonly [number, number]

type FrameModel = Pick<AtmosphereModel, 'grid' | 'time' | 'rotation' | 'chargeGround' | 'flashCount' | (typeof STATE_FIELDS)[number] | (typeof STATE_COLUMNS)[number]>

const pad4 = (n: number) => Math.ceil(n / 4) * 4
const fieldBytes = (nz: number, n: number) => 8 * nz + pad4(n)

/** The file's start: the magic, the header, padding. */
export function framesHeader(config: SimConfig, grid: Pick<Grid, 'nx' | 'ny' | 'nz'>, every: number): Uint8Array {
  const header: FramesHeader = { format: 'meteolab-frames', version: VERSION, config, nx: grid.nx, ny: grid.ny, nz: grid.nz, every }
  const json = new TextEncoder().encode(JSON.stringify(header)), out = new Uint8Array(pad4(8 + json.length))
  out.set(new TextEncoder().encode(MAGIC)); new DataView(out.buffer).setUint32(4, json.length, true); out.set(json, 8)
  return out
}

/** Reads the header from the file's first bytes (at least the header's length); throws if it is not a frames file. */
export function readFramesHeader(bytes: Uint8Array): { header: FramesHeader; start: number } {
  if (bytes.length < 8 || new TextDecoder().decode(bytes.subarray(0, 4)) !== MAGIC) throw new Error('not a MeteoLab frames file')
  const length = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true)
  if (8 + length > bytes.length) throw new Error('the frames file is truncated')
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(8, 8 + length))) as FramesHeader
  if (header?.format !== 'meteolab-frames' || header.version !== VERSION && header.version !== 2 && header.version !== 1) throw new Error('unknown frames format or version')
  return { header, start: pad4(8 + length) }
}

async function gzip(data: Uint8Array<ArrayBuffer>, mode: 'compress' | 'decompress') {
  const stream = new Blob([data]).stream().pipeThrough(mode === 'compress' ? new CompressionStream('gzip') : new DecompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** One frame of the model as it is now: a record to append to the file. */
export async function encodeFrame(m: FrameModel): Promise<Uint8Array> {
  const { nz, n, layer } = m.grid, size = 40 + STATE_FIELDS.length * fieldBytes(nz, n) + STATE_COLUMNS.length * layer * 4
  const payload = new Uint8Array(size), view = new DataView(payload.buffer)
  ;[m.time, m.rotation.persisted, m.chargeGround, m.flashCount.ic, m.flashCount.cg].forEach((v, k) => view.setFloat64(8 * k, v, true))
  let o = 40
  for (const key of STATE_FIELDS) {
    const a = m[key], rooted = ROOTED.has(key), params = new Float32Array(payload.buffer, o, 2 * nz), bytes = payload.subarray(o + 8 * nz, o + 8 * nz + n)
    for (let z = 0; z < nz; z++) {
      const i0 = z * layer, i1 = i0 + layer
      let lo = Infinity, hi = -Infinity
      for (let i = i0; i < i1; i++) { const v = rooted ? Math.sqrt(Math.max(0, a[i])) : a[i]; if (v < lo) lo = v; if (v > hi) hi = v }
      // Rooted fields start at zero, so a level of rain only keeps zero exact.
      if (rooted) lo = 0
      const scale = hi > lo ? (hi - lo) / 255 : 0
      params[2 * z] = lo; params[2 * z + 1] = scale
      for (let i = i0; i < i1; i++) { const v = rooted ? Math.sqrt(Math.max(0, a[i])) : a[i]; bytes[i] = scale > 0 ? Math.round((v - lo) / scale) : 0 }
    }
    o += fieldBytes(nz, n)
  }
  for (const key of STATE_COLUMNS) { new Float32Array(payload.buffer, o, layer).set(m[key]); o += layer * 4 }
  const packed = await gzip(payload, 'compress'), record = new Uint8Array(RECORD_HEAD + packed.length), head = new DataView(record.buffer)
  head.setUint32(0, packed.length, true); head.setFloat32(4, m.time, true); record.set(packed, RECORD_HEAD)
  return record
}

/** A frame's payload (the record without its head) as a saved state of the file's settings. */
export async function decodeFrame(packed: Uint8Array<ArrayBuffer>, header: FramesHeader): Promise<SavedState> {
  const { nx, ny, nz } = header, layer = nx * ny, n = layer * nz, payload = await gzip(packed, 'decompress'), fields = frameFields(header.version)
  if (payload.length !== 40 + fields.length * fieldBytes(nz, n) + STATE_COLUMNS.length * layer * 4) throw new Error('a frame does not match the grid')
  const view = new DataView(payload.buffer), [time, persisted, chargeGround, ic, cg] = [0, 1, 2, 3, 4].map(k => view.getFloat64(8 * k, true))
  const data = new Float32Array(fields.length * n + STATE_COLUMNS.length * layer)
  let o = 40, d = 0
  for (const key of fields) {
    const rooted = ROOTED.has(key), params = new Float32Array(payload.buffer, o, 2 * nz), bytes = payload.subarray(o + 8 * nz, o + 8 * nz + n)
    for (let z = 0; z < nz; z++) {
      const lo = params[2 * z], scale = params[2 * z + 1]
      for (let i = z * layer, e = i + layer; i < e; i++) { const v = lo + bytes[i] * scale; data[d + i] = rooted ? v * v : v }
    }
    o += fieldBytes(nz, n); d += n
  }
  for (let k = 0; k < STATE_COLUMNS.length; k++) { data.set(new Float32Array(payload.buffer, o, layer), d); o += layer * 4; d += layer }
  const state: StateHeader = { format: 'meteolab-state', version: stateVersion(header.version), config: header.config, time, persisted, nx, ny, nz, chargeGround, flashCount: { ic, cg } }
  return { header: state, data }
}

/** Read a horizontal slice without retaining the other unpacked fields. */
export async function decodeFrameSlice(packed: Blob, header: FramesHeader, field: FrameField, level: number): Promise<Float32Array<ArrayBuffer>> {
  return (await decodeFrameSlices(packed, header, [{ field, level }]))[0]
}

/** Extract several maps from one compressed record in a single streaming pass. */
export async function decodeFrameSlices(packed: Blob, header: FramesHeader, slices: readonly FrameSlice[]): Promise<Float32Array<ArrayBuffer>[]> {
  const { nx, ny, nz } = header, layer = nx * ny, n = layer * nz, fields = frameFields(header.version)
  if (![nx, ny, nz].every(x => Number.isInteger(x) && x >= 2) || n > MAX_NODES) throw new Error('invalid frame grid')
  const stride = fieldBytes(nz, n), columns = 40 + fields.length * stride
  const expected = columns + STATE_COLUMNS.length * layer * 4
  const maps = slices.map(({ field, level }) => {
    const fieldIndex = fields.findIndex(key => key === field), columnIndex = STATE_COLUMNS.findIndex(key => key === field)
    if (columnIndex >= 0) return { data: { offset: columns + 4 * columnIndex * layer, bytes: new Uint8Array(layer * 4) }, params: null, field }
    if (fieldIndex < 0) throw new Error('field is absent in this frames version')
    if (!Number.isInteger(level) || level < 0 || level >= nz) throw new Error('invalid level')
    const base = 40 + fieldIndex * stride
    return { data: { offset: base + 8 * nz + level * layer, bytes: new Uint8Array(layer) },
      params: { offset: base + 8 * level, bytes: new Uint8Array(8) }, field }
  })
  const segments = maps.flatMap(({ data, params }) => params ? [params, data] : [data])
  await readFrameChunks(packed, expected, (value, offset) => {
    for (const { offset: start, bytes } of segments) copyFrameChunk(value, offset, start, bytes)
  })
  return maps.map(({ data, params, field }) => {
    if (!params) return new Float32Array(data.bytes.buffer)
    const read = frameLevelReader(params.bytes, 0, ROOTED.has(field))
    return Float32Array.from(data.bytes, read)
  })
}

function copyFrameChunk(chunk: Uint8Array, offset: number, start: number, bytes: Uint8Array) {
  const a = Math.max(start, offset), b = Math.min(start + bytes.length, offset + chunk.length)
  if (a < b) bytes.set(chunk.subarray(a - offset, b - offset), a - start)
}

function frameLevelReader(params: Uint8Array, offset: number, rooted: boolean) {
  const view = new DataView(params.buffer, params.byteOffset + offset, 8)
  const lo = view.getFloat32(0, true), scale = view.getFloat32(4, true)
  return (byte: number) => {
    const value = lo + scale * byte
    return rooted ? value * value : value
  }
}

/** Interpolate along a line of horizontal grid coordinates, keeping only one unpacked plane at a time. */
export async function decodeFrameSection(packed: Blob, header: FramesHeader, field: FrameField, a: FramePoint, b: FramePoint) {
  const { nx, ny, nz } = header, layer = nx * ny, n = layer * nz, fields = frameFields(header.version)
  const index = fields.findIndex(key => key === field)
  const inGrid = ([x, y]: FramePoint) => Number.isInteger(x) && Number.isInteger(y) && x >= 0 && x < nx && y >= 0 && y < ny
  if (![nx, ny, nz].every(x => Number.isInteger(x) && x >= 2) || n > MAX_NODES ||
      index < 0 || !inGrid(a) || !inGrid(b) || (a[0] === b[0] && a[1] === b[1])) throw new Error('invalid frame section')

  const dx = b[0] - a[0], dy = b[1] - a[1]
  const samples = Math.min(2048, Math.ceil(Math.hypot(dx, dy)) + 1)
  const points = Array.from({ length: samples }, (_, i) => {
    const t = i / (samples - 1), x = a[0] + dx * t, y = a[1] + dy * t
    const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(nx - 1, x0 + 1), y1 = Math.min(ny - 1, y0 + 1)
    return { p00: y0 * nx + x0, p10: y0 * nx + x1, p01: y1 * nx + x0, p11: y1 * nx + x1, tx: x - x0, ty: y - y0 }
  })
  const stride = fieldBytes(nz, n), paramsStart = 40 + index * stride
  const params = new Uint8Array(8 * nz), plane = new Uint8Array(layer)
  const dataStart = paramsStart + params.length, dataEnd = dataStart + n
  const values = new Float32Array(samples * nz)
  const expected = 40 + stride * fields.length + STATE_COLUMNS.length * layer * 4
  let z = 0
  await readFrameChunks(packed, expected, (value, offset) => {
    copyFrameChunk(value, offset, paramsStart, params)
    const end = Math.min(dataEnd, offset + value.length)
    while (dataStart + z * layer < end) {
      const start = dataStart + z * layer
      copyFrameChunk(value, offset, start, plane)
      if (end < start + layer) break
      const read = frameLevelReader(params, z * 8, ROOTED.has(field))
      for (const [i, p] of points.entries()) {
        const lower = read(plane[p.p00]) * (1 - p.tx) + read(plane[p.p10]) * p.tx
        const upper = read(plane[p.p01]) * (1 - p.tx) + read(plane[p.p11]) * p.tx
        values[z * samples + i] = lower * (1 - p.ty) + upper * p.ty
      }
      z++
    }
  })
  return values
}

async function readFrameChunks(packed: Blob, expected: number, accept: (chunk: Uint8Array, offset: number) => void) {
  const reader = packed.stream().pipeThrough(new DecompressionStream('gzip')).getReader()
  let offset = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      const next = offset + value.byteLength
      if (next > expected) throw new Error('a frame does not match the grid')
      accept(value, offset)
      offset = next
    }
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally { reader.releaseLock() }
  if (offset !== expected) throw new Error('a frame does not match the grid')
}

/**
 * The frames of a file by walking the records: `read` gives bytes of the file (a File's slice in the browser, a file
 * handle in Node), `size` its length. A record cut short at the end (a run stopped while writing it) is left out.
 */
export async function frameIndex(read: (offset: number, length: number) => Promise<Uint8Array>, size: number, start: number): Promise<FrameEntry[]> {
  const frames: FrameEntry[] = []
  for (let o = start; o + RECORD_HEAD <= size;) {
    const head = await read(o, RECORD_HEAD), view = new DataView(head.buffer, head.byteOffset, RECORD_HEAD), length = view.getUint32(0, true)
    if (o + RECORD_HEAD + length > size) break
    frames.push({ offset: o + RECORD_HEAD, length, time: view.getFloat32(4, true) })
    o += RECORD_HEAD + length
  }
  return frames
}
