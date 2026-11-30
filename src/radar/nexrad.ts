// NOAA ROC 2620010H (Archive II), 2620002 (radial and moment headers).
export const MAX_ARCHIVE_BYTES = 64 * 1024 ** 2
export const MAX_DECODED_BYTES = 192 * 1024 ** 2
const VOLUME_HEADER = 24, RECORD_PREFIX = 12, MESSAGE_HEADER = 16, FIXED_RECORD = 2432
const MAX_GATES = 4000, MAX_RADIALS = 32_000

export type ArchiveError = 'format' | 'large' | 'missing'
export class Level2Error extends Error {
  readonly code: ArchiveError
  constructor(code: ArchiveError) { super(code); this.code = code }
}

export interface ReflectivityRadial {
  azimuth: number
  width: number
  firstGate: number
  spacing: number
  scale: number
  offset: number
  gates: Uint8Array<ArrayBuffer> | Uint16Array<ArrayBuffer>
}
export interface ReflectivitySweep {
  elevation: number
  time: number | null
  radials: ReflectivityRadial[]
}
export interface Level2Volume {
  station: string
  sweeps: ReflectivitySweep[]
}
type DecodeBzip = (bytes: Uint8Array, maxOutput: number) => Uint8Array

const ascii = (bytes: Uint8Array, at: number, length: number) => String.fromCharCode(...bytes.subarray(at, at + length))
export const bzipHeader = (bytes: Uint8Array, at = 0) => bytes[at] === 66 && bytes[at + 1] === 90 && bytes[at + 2] === 104
const utc = (day: number, ms: number) => day > 0 && day <= 100_000 && ms < 86_400_000 ? (day - 1) * 86_400_000 + ms : null

function genericReflectivity(bytes: Uint8Array, data: DataView, at: number, end: number, azimuth: number): ReflectivityRadial | null {
  const pointers = data.getUint16(at + 30), afterPointers = at + 32 + pointers * 4
  if (pointers > 16 || afterPointers > end) throw new Level2Error('format')
  for (let p = at + 32; p < afterPointers; p += 4) {
    const offset = data.getUint32(p)
    if (!offset) continue
    const block = at + offset
    if (block < afterPointers || block + 4 > end) throw new Level2Error('format')
    if (ascii(bytes, block, 4) !== 'DREF') continue
    if (block + 28 > end) throw new Level2Error('format')
    const count = data.getUint16(block + 8), firstGate = data.getInt16(block + 10), spacing = data.getInt16(block + 12)
    const word = data.getUint8(block + 19), scale = data.getFloat32(block + 20), valueOffset = data.getFloat32(block + 24)
    if (!count) return null
    if (count > MAX_GATES || spacing <= 0 || (word !== 8 && word !== 16) || !(scale > 0 && Number.isFinite(scale)) ||
        !Number.isFinite(valueOffset) || block + 28 + count * word / 8 > end) throw new Level2Error('format')
    const values = block + 28
    const gates = word === 8 ? Uint8Array.from(bytes.subarray(values, values + count)) :
      Uint16Array.from({ length: count }, (_, i) => data.getUint16(values + i * 2))
    return { azimuth, width: data.getUint8(at + 20) === 1 ? 0.5 : 1, firstGate, spacing, scale, offset: valueOffset, gates }
  }
  return null
}

function legacyReflectivity(bytes: Uint8Array, data: DataView, at: number, end: number, azimuth: number): ReflectivityRadial | null {
  const count = data.getUint16(at + 26), pointer = data.getUint16(at + 36), spacing = data.getUint16(at + 22)
  if (!count || !pointer) return null
  if (count > MAX_GATES || !spacing || pointer < 100 || at + pointer + count > end) throw new Level2Error('format')
  return { azimuth, width: 1, firstGate: data.getUint16(at + 18), spacing, scale: 2, offset: 66,
    gates: Uint8Array.from(bytes.subarray(at + pointer, at + pointer + count)) }
}

export function readLevel2(file: Uint8Array, bunzip: DecodeBzip): Level2Volume {
  const signature = ascii(file, 0, 8)
  if (file.length > MAX_DECODED_BYTES) throw new Level2Error('large')
  if (file.length < VOLUME_HEADER + 4 || !(signature.startsWith('AR2V') || signature === 'ARCHIVE2')) throw new Level2Error('format')
  const header = new DataView(file.buffer, file.byteOffset, file.byteLength)
  const headerTime = utc(header.getUint32(12), header.getUint32(16))
  const headerStation = ascii(file, 20, 4)
  let station = /^[A-Z][A-Z0-9]{3}$/.test(headerStation) ? headerStation : ''
  const sweeps: ReflectivitySweep[] = []
  const angles: number[][] = []
  let active: ReflectivitySweep | undefined, index = -1, radialCount = 0, decodedBytes = 0

  function addRecords(bytes: Uint8Array) {
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    for (let record = 0; record < bytes.length;) {
      const message = record + RECORD_PREFIX, at = message + MESSAGE_HEADER
      if (at > bytes.length) throw new Level2Error('format')
      const type = data.getUint8(message + 3)
      if (type === 29) return // Archive II places the optional model-data message after the radials.
      const end = type === 31 ? message + 2 * data.getUint16(message) : record + FIXED_RECORD
      if (end < at || end > bytes.length) throw new Level2Error('format')
      record = end
      if (type !== 31 && type !== 1) continue
      const modern = type === 31
      if (end - at < (modern ? 32 : 100)) throw new Level2Error('format')
      if (++radialCount > MAX_RADIALS) throw new Level2Error('large')
      const status = (modern ? data.getUint8(at + 21) : data.getUint16(at + 12)) & 127
      const elevationIndex = modern ? data.getUint8(at + 22) : data.getUint16(at + 16)
      if (status === 0 || status === 3 || status === 5 || elevationIndex !== index) {
        index = elevationIndex
        active = undefined
      }
      const azimuth = modern ? data.getFloat32(at + 12) : data.getUint16(at + 8) * (360 / 65536)
      const elevation = modern ? data.getFloat32(at + 24) : data.getUint16(at + 14) * (360 / 65536)
      if (!Number.isFinite(azimuth) || !Number.isFinite(elevation) || (modern && data.getUint8(at + 16) !== 0)) continue
      const ray = modern ? genericReflectivity(bytes, data, at, end, azimuth) : legacyReflectivity(bytes, data, at, end, azimuth)
      if (!ray) continue
      if (!active) {
        const time = modern ? utc(data.getUint16(at + 8), data.getUint32(at + 4)) : utc(data.getUint16(at + 4), data.getUint32(at))
        active = { elevation: 0, time: time ?? headerTime, radials: [] }
        sweeps.push(active)
        angles.push([])
      }
      if (!station && modern) {
        const site = ascii(bytes, at, 4)
        if (/^[A-Z][A-Z0-9]{3}$/.test(site)) station = site
      }
      active.radials.push(ray)
      angles[angles.length - 1].push(elevation > 180 ? elevation - 360 : elevation)
    }
  }

  if (bzipHeader(file, VOLUME_HEADER + 4)) {
    for (let at = VOLUME_HEADER; at < file.length;) {
      if (at + 4 > file.length) throw new Level2Error('format')
      const size = Math.abs(header.getInt32(at))
      at += 4
      if (!size && at === file.length) break
      if (!bzipHeader(file, at) || size < 4 || at + size > file.length) throw new Level2Error('format')
      const bytes = bunzip(file.subarray(at, at + size), Math.min(16 * 1024 ** 2, MAX_DECODED_BYTES - decodedBytes))
      decodedBytes += bytes.length
      addRecords(bytes)
      at += size
    }
  } else addRecords(file.subarray(VOLUME_HEADER))
  if (!sweeps.length) throw new Level2Error('missing')
  sweeps.forEach((sweep, i) => {
    const ordered = angles[i].sort((a, b) => a - b), middle = ordered.length / 2
    sweep.elevation = (ordered[Math.floor(middle)] + ordered[Math.ceil(middle) - 1]) / 2
  })
  return { station, sweeps }
}

/** Build a bearing lookup once per sweep, keeping unsampled azimuth sectors empty. */
export function reflectivityLookup(sweep: ReflectivitySweep) {
  const bins = 3600, nearest = new Int32Array(bins).fill(-1), distance = new Float32Array(bins).fill(Infinity)
  const earth = 4 / 3 * 6_371_000, elevation = sweep.elevation * Math.PI / 180
  sweep.radials.forEach(({ azimuth, width }, index) => {
    const center = ((azimuth % 360 + 360) % 360) * 10
    const half = width * 5 + 1
    for (let i = Math.ceil(center - half); i <= Math.floor(center + half); i++) {
      const bin = (i + bins) % bins, error = Math.abs(i - center)
      if (error < distance[bin]) { nearest[bin] = index; distance[bin] = error }
    }
  })
  return (east: number, north: number) => {
    const bin = Math.round(Math.atan2(east, north) * bins / (2 * Math.PI))
    const ray = sweep.radials[nearest[(bin + bins) % bins]]
    if (!ray) return NaN
    const arc = Math.hypot(east, north) / earth, cos = Math.cos(elevation + arc)
    if (!(cos > 0)) return NaN
    const range = earth * Math.sin(arc) / cos
    const gate = Math.round((range - ray.firstGate) / ray.spacing)
    const raw = ray.gates[gate]
    return raw >= 2 ? (raw - ray.offset) / ray.scale : NaN
  }
}
