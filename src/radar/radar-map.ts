import { L } from '../i18n'
import { PPI } from '../core/ppi'
import { PPI as Extended } from '../core/iram-ppi'
import { DBZ_FLOOR } from '../core/radar'

type Scan = PPI | Extended
type Point = { x: number; y: number }
type Box = Point & { w: number; h: number }
type Bins = NonNullable<PPI['bins']>
const PIXEL = 125 // Cartesian mode and comparison exports only.

export function blindZoneText(range: number) {
  return L('Мёртвая зона · нет данных', 'Blind zone · no data') + ' (' + Math.round(range) + L(' м)', ' m)')
}

export function coverageNote(id: string) {
  if (id === 'x') return L('Принят один строб для короткого импульса. Реальная граница зависит от режима.', 'One gate assumed for short pulses. Actual coverage varies with mode.')
  if (id === 'dwd') return L('В модели исключён один строб. В обзоре Эссена он ниже порога обнаружения, в Бостедте есть сигнал.', 'One gate assumed. It was below threshold in an Essen sweep but contained echoes at Boostedt.')
  if (id === 'wsr88d') return L('Первый строб Level II с центром 2125 м.', 'First Level II gate centred at 2125 m.')
  return ''
}

export function profileBins(profile: { gate: number; velocityGate?: number; step: number }, product: string) {
  const gate = product === 'V' || product === 'SRV' ? profile.velocityGate ?? profile.gate : profile.gate
  return { gate, beam: profile.step }
}

export function scanSize(grid: { width: number; depth: number }, bins: Bins | null, reach: number) {
  const { width, depth } = grid
  return bins
    ? { w: Math.ceil(Math.min(reach, Math.hypot(width, depth)) / bins.gate), h: Math.round(360 / bins.beam) }
    : { w: Math.round(width / PIXEL), h: Math.round(depth / PIXEL) }
}

export function centre(site: Point, bins: Bins, gate: number, ray: number) {
  const r = (gate + .5) * bins.gate, a = (ray + .5) * bins.beam * Math.PI / 180
  return { x: site.x + r * Math.sin(a), y: site.y + r * Math.cos(a) }
}

// Keep the two existing scientific samplers. Only the panel scans store one
// value per gate and radial, instead of repeatedly sampling Cartesian pixels.
export class RadarScan extends PPI {
  override ground(x: number, y: number) { return this.bins ? centre(this.site, this.bins, x, y) : super.ground(x, y) }
}
export class ExtendedScan extends Extended {
  override ground(x: number, y: number) { return this.bins ? centre(this.site, this.bins, x, y) : super.ground(x, y) }
}

export function polarIndex(dx: number, dy: number, bins: Bins, gates: number) {
  const g = Math.floor(Math.sqrt(dx * dx + dy * dy) / bins.gate)
  if (g >= gates) return -1
  const az = (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360
  return Math.floor(az / bins.beam) * gates + g
}

export function sampleIndex(scan: Scan, x: number, y: number) {
  if (scan.bins) return polarIndex(x - scan.site.x, y - scan.site.y, scan.bins, scan.w)
  const { width, depth } = scan.model.grid
  return Math.min(scan.w - 1, Math.floor(x / width * scan.w)) +
    Math.min(scan.h - 1, Math.floor((depth - y) / depth * scan.h)) * scan.w
}

export function cursorIndex(scan: Scan, point: Point, km = 0) {
  if (!km) return sampleIndex(scan, point.x, point.y)
  const { width, depth } = scan.model.grid
  const cols = Math.ceil(width / (km * 1000)), rows = Math.ceil(depth / (km * 1000))
  const x = Math.min(cols - 1, Math.floor(point.x / width * cols))
  const y = Math.min(rows - 1, Math.floor((depth - point.y) / depth * rows))
  return sampleIndex(scan, (x + .5) * width / cols, depth - (y + .5) * depth / rows)
}

export function comparisonGrid(scan: Scan) {
  const { width, depth } = scan.model.grid
  const { w: columns, h: rows } = scanSize(scan.model.grid, null, 0)
  const values = new Float32Array(columns * rows)
  for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
    const i = sampleIndex(scan, (x + .5) * width / columns, depth - (y + .5) * depth / rows)
    values[y * columns + x] = i < 0 ? DBZ_FLOOR : scan.dbz[i]
  }
  return { values, columns, rows }
}

// Polar arrays include ranges outside the model rectangle. Never pick an
// off-map copy of a periodic echo as the automatic section endpoint.
export function strongest(scan: Scan) {
  const { width, depth } = scan.model.grid
  let best = DBZ_FLOOR + 1, point = { x: scan.site.x + 1000, y: scan.site.y }
  for (let i = 0; i < scan.compositeDbz.length; i++) {
    const v = scan.compositeDbz[i]
    if (!(v > best)) continue
    const p = scan.ground(i % scan.w, Math.floor(i / scan.w))
    if (p.x >= 0 && p.y >= 0 && p.x <= width && p.y <= depth) { best = v; point = p }
  }
  return point
}

/** Inverse projection at device pixel centres. Cache only the visible
 * rectangle, not a zoomed image of the whole simulation domain. */
export class RadarMap {
  private readonly canvas = document.createElement('canvas')
  private readonly ctx = this.canvas.getContext('2d')!
  private key = ''
  private indices = new Int32Array(0)
  private pixels!: ImageData
  private dirty = true

  invalidate() { this.dirty = true }

  draw(ctx: CanvasRenderingContext2D, scan: Scan, image: ImageData, box: Box, km = 0) {
    const { width, depth } = scan.model.grid
    const ratio = ctx.getTransform().a
    const x0 = box.x * ratio, y0 = box.y * ratio, w = box.w * ratio, h = box.h * ratio
    const left = Math.max(0, Math.round(x0)), top = Math.max(0, Math.round(y0))
    const right = Math.min(ctx.canvas.width, Math.round(x0 + w)), bottom = Math.min(ctx.canvas.height, Math.round(y0 + h))
    if (right <= left || bottom <= top) return
    const native = !!scan.bins && !km
    const cols = native ? right - left : km ? Math.ceil(width / (km * 1000)) : scan.w
    const rows = native ? bottom - top : km ? Math.ceil(depth / (km * 1000)) : scan.h
    const key = [cols, rows, width, depth, scan.site.x, scan.site.y, scan.bins?.gate, scan.bins?.beam,
      scan.w, km, ...(native ? [left - x0, top - y0, w, h] : [])].join(',')
    if (this.key !== key) {
      this.key = key
      this.canvas.width = cols; this.canvas.height = rows
      this.pixels = this.ctx.createImageData(cols, rows)
      this.indices = new Int32Array(cols * rows)
      const sx = width / (native ? w : cols), sy = depth / (native ? h : rows)
      const x = native ? left - x0 : 0, y = native ? top - y0 : 0
      for (let j = 0, k = 0; j < rows; j++) for (let i = 0; i < cols; i++, k++) {
        this.indices[k] = sampleIndex(scan, (i + x + .5) * sx, depth - (j + y + .5) * sy)
      }
      this.dirty = true
    }
    if (this.dirty) {
      const src = new Uint32Array(image.data.buffer), dst = new Uint32Array(this.pixels.data.buffer)
      for (let i = 0; i < dst.length; i++) dst[i] = this.indices[i] < 0 ? 0 : src[this.indices[i]]
      this.ctx.putImageData(this.pixels, 0, 0)
      this.dirty = false
    }
    ctx.imageSmoothingEnabled = false
    // Coarse display cells can straddle the minimum range. Clip their
    // footprint as well as excluding masked samples from the source scan.
    if (scan.profile.minRange) {
      ctx.save()
      ctx.beginPath()
      ctx.rect(box.x, box.y, box.w, box.h)
      const x = box.x + scan.site.x * box.w / width, y = box.y + (depth - scan.site.y) * box.h / depth
      const radius = scan.profile.minRange * box.w / width
      ctx.moveTo(x + radius, y)
      ctx.arc(x, y, radius, 0, 2 * Math.PI)
      ctx.clip('evenodd')
    }
    if (native) ctx.drawImage(this.canvas, left / ratio, top / ratio, cols / ratio, rows / ratio)
    else ctx.drawImage(this.canvas, box.x, box.y, box.w, box.h)
    if (scan.profile.minRange) ctx.restore()
  }
}
