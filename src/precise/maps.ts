import type { FrameField, FramePoint, FrameSlice } from '../core/frames'
import { decimal, L } from '../i18n'
import type { MapArchive, MapQuery, MapResponse } from './maps.worker'

interface Field { key: FrameField; name: string; unit: string; factor?: number; surface?: boolean; signed?: boolean }
const MS = L('м/с', 'm/s'), GKG = L('г/кг', 'g/kg'), K = L('К', 'K'), MM = L('мм', 'mm'), KM = L('км', 'km')
const FIELDS: readonly Field[] = [
  { key: 'w', name: L('Вертикальная скорость', 'Vertical velocity'), unit: MS, signed: true },
  { key: 'u', name: L('Ветер запад–восток (относительно области)', 'Eastward wind (domain-relative)'), unit: MS, signed: true },
  { key: 'v', name: L('Ветер юг–север (относительно области)', 'Northward wind (domain-relative)'), unit: MS, signed: true },
  { key: 'theta', name: L('Потенциальная температура θ', 'Potential temperature θ'), unit: K },
  { key: 'q', name: L('Водяной пар', 'Water vapour'), unit: GKG, factor: 1000 },
  { key: 'cloud', name: L('Облачная вода', 'Cloud water'), unit: GKG, factor: 1000 },
  { key: 'rain', name: L('Дождь в воздухе', 'Rainwater aloft'), unit: GKG, factor: 1000 },
  { key: 'ice', name: L('Облачный лёд', 'Cloud ice'), unit: GKG, factor: 1000 },
  { key: 'snow', name: L('Снег в воздухе', 'Snow aloft'), unit: GKG, factor: 1000 },
  { key: 'graupel', name: L('Крупа в воздухе', 'Graupel aloft'), unit: GKG, factor: 1000 },
  { key: 'hail', name: L('Град в воздухе', 'Hail aloft'), unit: GKG, factor: 1000 },
  { key: 'precipitation', name: L('Осадки у земли с начала прогона', 'Accumulated precipitation at the ground'), unit: MM, surface: true },
  { key: 'hailGround', name: L('Накопленный град у земли', 'Hail accumulation at the ground'), unit: L('мм воды', 'mm water equivalent'), surface: true },
  { key: 'hailSize', name: L('Максимальный диаметр града у земли', 'Maximum hail diameter at the ground'), unit: MM, surface: true },
]
type Limits = [number, number]
type RGB = readonly [number, number, number]
const RAMP: readonly RGB[] = [[19, 32, 44], [36, 86, 126], [32, 151, 156], [130, 199, 135], [246, 231, 151]]
const DIVERGING: readonly RGB[] = [[72, 113, 214], [83, 174, 219], [249, 249, 247], [232, 144, 68], [193, 56, 55]]

const timeLabel = (t: number) => 'T+ ' + [Math.floor(t / 3600), Math.floor(t / 60) % 60, Math.floor(t) % 60].map(i => String(i).padStart(2, '0')).join(':')
const format = (n: number) => n !== 0 && Math.abs(n) < 0.001 ? n.toExponential(2) : decimal(n, Math.abs(n) >= 100 ? 1 : 3).replace(/[.,]0+$|([.,]\d*?[1-9])0+$/, '$1')

function bounds(values: Float32Array, field: Field): Limits | null {
  let min = Infinity, max = -Infinity
  for (const v of values) if (Number.isFinite(v)) { min = Math.min(min, v); max = Math.max(max, v) }
  if (min === Infinity) return null
  const factor = field.factor ?? 1
  if (field.signed) {
    const radius = Math.max(Math.abs(min), Math.abs(max)) * factor || 1
    return [-radius, radius]
  }
  const lo = min * factor, hi = max * factor
  return lo < hi ? [lo, hi] : [lo, lo + Math.max(0.001, Math.abs(lo) * 0.01)]
}

function drawChart(canvas: HTMLCanvasElement, data: Float32Array, nx: number, ny: number, field: Field, scale: Limits,
  horizontal: number, vertical: number, xLabel: string, yLabel: string, section = false) {
  const [min, max] = scale, colors = field.signed ? DIVERGING : RAMP, steps = colors.length - 1, factor = field.factor ?? 1
  const ctx = canvas.getContext('2d')!, surface = document.createElement('canvas')
  const resize = Math.min(1, 640 / Math.max(nx, ny)), w = surface.width = Math.max(1, Math.round(nx * resize)), h = surface.height = Math.max(1, Math.round(ny * resize))
  const image = ctx.createImageData(w, h)
  for (let y = 0, p = 0; y < h; y++) {
    const row = (ny - 1 - Math.floor((y + 0.5) * ny / h)) * nx
    for (let x = 0; x < w; x++, p += 4) {
      const value = data[row + Math.floor((x + 0.5) * nx / w)] * factor
      if (!Number.isFinite(value)) continue
      const u = Math.max(0, Math.min(steps, steps * (value - min) / (max - min)))
      const j = Math.min(steps - 1, Math.floor(u))
      for (let k = 0; k < 3; k++) image.data[p + k] = colors[j][k] + (colors[j + 1][k] - colors[j][k]) * (u - j)
      image.data[p + 3] = 255
    }
  }
  surface.getContext('2d')!.putImageData(image, 0, 0)
  const left = 58, top = 14, plotW = section ? 360 : Math.min(360, 360 * horizontal / vertical)
  const plotH = section ? 300 : Math.min(360, 360 * vertical / horizontal)
  const bar = left + plotW + 18, bottom = top + plotH
  canvas.width = 510; canvas.height = 430
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.imageSmoothingEnabled = false
  ctx.drawImage(surface, left, top, plotW, plotH)
  ctx.strokeStyle = '#222'; ctx.strokeRect(left, top, plotW, plotH)
  const ramp = ctx.createLinearGradient(0, bottom, 0, top)
  colors.forEach((c, i) => ramp.addColorStop(i / steps, `rgb(${c.join(',')})`))
  ctx.fillStyle = ramp; ctx.fillRect(bar, top, 12, plotH)
  ctx.strokeRect(bar, top, 12, plotH)
  ctx.fillStyle = '#222'; ctx.font = '14px Arial'
  for (let i = 0; i <= 4; i++) {
    const x = left + plotW * i / 4, y = bottom - plotH * i / 4
    ctx.beginPath()
    ctx.moveTo(x, bottom); ctx.lineTo(x, bottom + 5)
    ctx.moveTo(left - 5, y); ctx.lineTo(left, y)
    ctx.moveTo(bar + 12, y); ctx.lineTo(bar + 17, y)
    ctx.stroke()
    ctx.textAlign = 'center'; ctx.fillText(format(horizontal * i / 4), x, bottom + 20)
    ctx.textAlign = 'right'; ctx.fillText(format(vertical * i / 4), left - 8, y + 5)
    ctx.textAlign = 'left'; ctx.fillText(format(min + (max - min) * i / 4), bar + 21, y + 5)
  }
  ctx.textAlign = 'center'
  ctx.fillText(xLabel, left + plotW / 2, bottom + 39)
  ctx.save(); ctx.translate(15, top + plotH / 2); ctx.rotate(-Math.PI / 2)
  ctx.fillText(yLabel, 0, 0); ctx.restore()
  return { ctx, left, top, plotW, plotH }
}

function chart(canvas: HTMLCanvasElement, data: Float32Array, grid: MapArchive, field: Field, scale: Limits,
  probe: HTMLElement, pick: (point: FramePoint) => boolean) {
  const { nx, ny, width, depth } = grid, horizontal = (width ?? nx * 1000) / 1000, vertical = (depth ?? ny * 1000) / 1000
  const { ctx, left, top, plotW, plotH } = drawChart(canvas, data, nx, ny, field, scale, horizontal, vertical,
    width === null ? 'i' : `x, ${KM}`, depth === null ? 'j' : `y, ${KM}`)
  const factor = field.factor ?? 1
  let point: FramePoint = [Math.floor(nx / 2), Math.floor(ny / 2)]
  const inspect = (i: number, j: number) => {
    i = Math.max(0, Math.min(nx - 1, i)); j = Math.max(0, Math.min(ny - 1, j)); point = [i, j]
    const value = data[j * nx + i]
    probe.textContent = `${field.name} · ${width === null ? `i ${i + 1}, j ${j + 1}` : `x ${format((i + .5) * horizontal / nx)}, y ${format((j + .5) * vertical / ny)} ${KM}`} · ${Number.isFinite(value) ? format(value * factor) + ' ' + field.unit : '—'}`
  }
  canvas.tabIndex = 0
  canvas.onclick = event => {
    const box = canvas.getBoundingClientRect(), x = ((event.clientX - box.left) * canvas.width / box.width - left) / plotW
    const y = 1 - ((event.clientY - box.top) * canvas.height / box.height - top) / plotH
    if (x < 0 || x >= 1 || y < 0 || y >= 1) return
    const next: FramePoint = [Math.floor(x * nx), Math.floor(y * ny)]
    inspect(...next); pick(next)
  }
  canvas.onkeydown = event => {
    if ((event.key === 'Enter' || event.key === ' ') && pick(point)) { event.preventDefault(); return }
    const delta = new Map([['ArrowLeft', [-1, 0]], ['ArrowRight', [1, 0]], ['ArrowUp', [0, 1]], ['ArrowDown', [0, -1]]]).get(event.key)
    if (!delta) return
    event.preventDefault()
    inspect(point[0] + delta[0], point[1] + delta[1])
  }
  let original: ImageData | null = null
  return (a?: FramePoint, b?: FramePoint) => {
    if (original) ctx.putImageData(original, 0, 0)
    if (!a) { original = null; return }
    original ??= ctx.getImageData(0, 0, canvas.width, canvas.height)
    const at = ([i, j]: FramePoint): [number, number] => [left + (i + .5) * plotW / nx, top + (1 - (j + .5) / ny) * plotH]
    const [ax, ay] = at(a)
    ctx.save()
    if (b) {
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(...at(b))
      ctx.lineWidth = 4; ctx.strokeStyle = '#202720'; ctx.stroke()
      ctx.lineWidth = 2; ctx.strokeStyle = '#fff'; ctx.stroke()
    }
    for (const [label, p] of [['A', a], ['B', b]] as const) if (p) {
      const [x, y] = at(p)
      ctx.beginPath(); ctx.arc(x, y, 9, 0, 2 * Math.PI)
      ctx.fillStyle = '#fff'; ctx.fill(); ctx.lineWidth = 1; ctx.strokeStyle = '#202720'; ctx.stroke()
      ctx.fillStyle = '#202720'; ctx.font = 'bold 12px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
      ctx.fillText(label, x, y)
    }
    ctx.restore()
  }
}

function drawSection(canvas: HTMLCanvasElement, values: Float32Array, grid: MapArchive, field: Field, a: FramePoint, b: FramePoint) {
  const { nx, ny, nz, width, depth, heights } = grid
  const columns = values.length / nz
  const distance = Math.hypot((b[0] - a[0]) * (width === null ? 1 : width / nx / 1000),
    (b[1] - a[1]) * (depth === null ? 1 : depth / ny / 1000))
  const levels = heights ?? Array.from({ length: nz }, (_, z) => z)
  const span = levels[nz - 1]
  const rows = 300, uniform = new Float32Array(columns * rows)
  let lower = 0
  for (let r = 0; r < rows; r++) {
    const height = span * (r + .5) / rows
    while (lower < nz - 2 && height > levels[lower + 1]) lower++
    const t = (height - levels[lower]) / (levels[lower + 1] - levels[lower])
    for (let c = 0; c < columns; c++) uniform[r * columns + c] = values[lower * columns + c] * (1 - t) + values[(lower + 1) * columns + c] * t
  }
  drawChart(canvas, uniform, columns, rows, field, bounds(values, field) ?? [0, 1], distance, heights ? span / 1000 : span,
    width === null ? L('A–B, шаги сетки', 'A–B, grid steps') : `A–B, ${KM}`, heights ? `z, ${KM}` : 'k', true)
}

type Selection = FrameSlice & { spec: Field }
type Pending = (values: Float32Array[] | null) => void
type SectionTool = { canvas: HTMLCanvasElement; pick(point: FramePoint): boolean; clear(): void }

function composeSheet(sections: HTMLElement[]) {
  const first = sections[0].querySelector('canvas')!
  const columns = sections[0].querySelectorAll('canvas').length
  const padding = 16, gap = 8, heading = 32, caption = 24
  const rowHeight = heading + caption + first.height + gap
  const sheet = document.createElement('canvas')
  sheet.width = 2 * padding + columns * first.width + (columns - 1) * gap
  sheet.height = 2 * padding + sections.length * rowHeight - gap
  const ctx = sheet.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, sheet.width, sheet.height)
  ctx.fillStyle = '#202720'
  ctx.textBaseline = 'middle'
  sections.forEach((section, row) => {
    const y = padding + row * rowHeight
    ctx.font = '600 18px monospace'
    ctx.fillText(section.querySelector('h2')!.textContent, padding, y + heading / 2)
    ctx.font = '600 16px system-ui, sans-serif'
    ctx.textAlign = 'center'
    section.querySelectorAll('figure').forEach((figure, column) => {
      const x = padding + column * (first.width + gap)
      ctx.fillText(figure.querySelector('figcaption')!.textContent, x + first.width / 2, y + heading + caption / 2, first.width - gap)
      ctx.drawImage(figure.querySelector('canvas')!, x, y + heading + caption)
    })
    ctx.textAlign = 'start'
  })
  return sheet
}

export class PreciseMaps {
  private readonly root: HTMLElement
  private archive: MapArchive | null = null
  private worker: Worker | null = null
  private pending: Pending | null = null
  private ticket = 0
  private scales = new Map<string, Limits>()
  private exporting = false
  private sectionTool: SectionTool | null = null

  constructor(root: HTMLElement) {
    this.root = root
    root.innerHTML = `<header class="maps-header"><div><a href="../" class="maps-brand">MeteoLab</a><h1>${L('Карты точного прогона', 'Precise run maps')}</h1></div>
      <label class="map-file"><span>${L('Открыть .mlframes', 'Open .mlframes')}</span><input type="file" accept=".mlframes"></label></header>
      <div class="maps-options" hidden>
        <div class="maps-columns"></div>
        <div class="maps-times"></div>
        <div class="maps-actions"><button data-add>${L('Добавить кадр', 'Add frame')}</button><label><input type="checkbox" data-lock> ${L('Фиксировать шкалы', 'Lock colour scales')}</label>
        <button data-draw class="map-primary">${L('Построить карты', 'Draw maps')}</button><button data-png disabled>${L('Скачать PNG', 'Download PNG')}</button></div>
      </div>
      <p class="maps-status" role="status">${L('Выберите файл кадров точного прогона.', 'Choose a precise run frame archive.')}</p>
      <p class="maps-probe"></p><div class="maps-sheet"></div><div class="maps-section"></div>`
    const input = this.el<HTMLInputElement>('.map-file input')
    input.addEventListener('change', () => {
      const file = input.files?.[0]
      if (file) this.open(file, file.name)
      input.value = ''
    })
    this.el('[data-add]').onclick = () => this.addTime(this.archive!.times.length - 1)
    this.el('[data-draw]').onclick = () => void this.render()
    this.el('[data-png]').onclick = () => this.exportPng()
    this.el<HTMLInputElement>('[data-lock]').onchange = () => void this.render()
  }

  private el<T extends HTMLElement = HTMLElement>(selector: string) { return this.root.querySelector<T>(selector)! }
  private status(text: string) { this.el('.maps-status').textContent = text }

  open(file: Blob, name: string) {
    this.worker?.terminate(); this.pending?.(null); this.pending = null; this.archive = null
    this.scales.clear()
    this.clearSection()
    this.el<HTMLButtonElement>('[data-draw]').disabled = false
    this.el<HTMLButtonElement>('[data-png]').disabled = true
    this.el('.maps-options').hidden = true; this.el('.maps-sheet').replaceChildren(); this.el('.maps-probe').textContent = ''
    this.status(L(`Читаем ${name}…`, `Reading ${name}…`))
    const worker = new Worker(new URL('./maps.worker.ts', import.meta.url), { type: 'module' })
    this.worker = worker
    worker.onmessage = ({ data }: MessageEvent<MapResponse>) => {
      if (this.worker !== worker) return
      if (data.type === 'archive') this.prepare(data.archive)
      else if (data.type === 'error' && data.id === undefined) this.status(L('Не удалось открыть файл кадров.', 'Could not open the frame archive.'))
      else if (data.id === this.ticket) { this.pending?.(data.type === 'slice' ? data.values : null); this.pending = null }
    }
    worker.onerror = () => {
      if (this.worker !== worker) return
      this.pending?.(null); this.pending = null
      this.status(L('Не удалось прочитать файл кадров.', 'Could not read the frame archive.'))
    }
    worker.postMessage({ type: 'open', file })
  }

  private prepare(archive: MapArchive) {
    this.archive = archive
    const columns = this.el('.maps-columns')
    const available = FIELDS.filter(f => archive.fields.includes(f.key))
    columns.replaceChildren(...['w', 'theta', 'precipitation'].map((initial, index) => {
      const block = document.createElement('div')
      block.className = 'maps-column'
      const field = document.createElement('select'), level = document.createElement('select')
      field.setAttribute('aria-label', L(`Поле ${index + 1}`, `Field ${index + 1}`))
      level.setAttribute('aria-label', L(`Уровень поля ${index + 1}`, `Level for field ${index + 1}`))
      field.replaceChildren(new Option(L('Скрыть поле', 'Hide field'), ''), ...available.map(f => new Option(f.name, f.key)))
      level.replaceChildren(...Array.from({ length: archive.nz }, (_, z) => new Option(archive.heights
        ? `${decimal(archive.heights[z] / 1000, 2)} ${KM}` : `${L('Уровень', 'Level')} ${z + 1}`, String(z))))
      field.value = initial
      field.onchange = () => { level.disabled = !field.value || !!available.find(f => f.key === field.value)?.surface }
      field.dispatchEvent(new Event('change'))
      if (index === 0) level.selectedIndex = archive.heights ? Math.max(0, archive.heights.findIndex(z => z >= 2500)) : 0
      block.append(field, level); return block
    }))
    this.el('.maps-times').replaceChildren()
    this.addTime(Math.floor((archive.times.length - 1) / 2))
    this.el('.maps-options').hidden = false
    void this.render()
  }

  private addTime(index: number) {
    const container = this.el('.maps-times'), n = this.archive!.times.length
    if (container.childElementCount >= 6) return
    const label = document.createElement('label'), input = document.createElement('input'), clock = document.createElement('output')
    const remove = document.createElement('button')
    input.type = 'range'; input.max = String(n - 1); input.value = String(index)
    input.setAttribute('aria-label', L('Время кадра', 'Frame time'))
    const update = () => { clock.textContent = timeLabel(this.archive!.times[Number(input.value)]); input.setAttribute('aria-valuetext', clock.textContent) }
    input.oninput = update; update()
    remove.textContent = '×'; remove.setAttribute('aria-label', L('Убрать кадр', 'Remove frame'))
    remove.onclick = event => { event.preventDefault(); if (container.childElementCount > 1) label.remove() }
    label.append(input, clock, remove); container.append(label)
  }

  private async render() {
    const archive = this.archive, worker = this.worker, draw = this.el<HTMLButtonElement>('[data-draw]')
    if (!archive || !worker || draw.disabled) return
    const fields = [...this.root.querySelectorAll('.maps-column')].flatMap(block => {
      const [field, level] = block.querySelectorAll('select'), spec = FIELDS.find(f => f.key === field.value)
      return spec ? [{ spec, field: spec.key, level: Number(level.value) }] : []
    })
    const frames = [...new Set([...this.root.querySelectorAll<HTMLInputElement>('.maps-times input')].map(el => Number(el.value)))].sort((a, b) => a - b)
    if (!fields.length) { this.status(L('Выберите хотя бы одно поле.', 'Choose at least one field.')); return }
    const rows: Float32Array[][] = []
    draw.disabled = true
    this.status(L('Читаем выбранные слои…', 'Reading the selected layers…'))
    try {
      for (const frame of frames) {
        const reading = await this.read({ type: 'slice', id: ++this.ticket, frame, slices: fields.map(({ field, level }) => ({ field, level })) })
        if (worker !== this.worker) return
        if (!reading) { this.status(L('Не удалось прочитать выбранный кадр.', 'Could not read the selected frame.')); return }
        rows.push(reading)
      }
      this.show(archive, frames, fields, rows)
      this.status('')
    } finally { if (worker === this.worker) draw.disabled = false }
  }

  private read(query: MapQuery) {
    return new Promise<Float32Array[] | null>(resolve => {
      this.pending = resolve
      this.worker!.postMessage(query)
    })
  }

  private clearSection() {
    this.sectionTool?.clear()
    this.sectionTool = null
    this.el('.maps-section').replaceChildren()
  }

  private startSection(button: HTMLButtonElement, canvas: HTMLCanvasElement, frame: number, field: Field,
    mark: (a?: FramePoint, b?: FramePoint) => void) {
    if (this.el<HTMLButtonElement>('[data-draw]').disabled) return
    const cancel = this.sectionTool?.canvas === canvas && button.getAttribute('aria-pressed') === 'true'
    this.clearSection()
    if (cancel) return
    let a: FramePoint | undefined
    const reset = () => {
      button.textContent = L('Разрез A–B', 'Section A–B')
      button.setAttribute('aria-pressed', 'false')
    }
    this.sectionTool = {
      canvas,
      pick: b => {
        if (button.getAttribute('aria-pressed') !== 'true') return false
        if (!a) {
          a = b; mark(a)
          button.textContent = L('Выберите точку B', 'Pick point B')
        } else if (a[0] !== b[0] || a[1] !== b[1]) {
          mark(a, b); reset()
          void this.renderSection(frame, field, a, b)
        }
        return true
      },
      clear: () => { mark(); reset() },
    }
    button.textContent = L('Выберите точку A', 'Pick point A')
    button.setAttribute('aria-pressed', 'true')
    canvas.focus({ preventScroll: true })
  }

  private async renderSection(frame: number, field: Field, a: FramePoint, b: FramePoint) {
    const archive = this.archive!, worker = this.worker, draw = this.el<HTMLButtonElement>('[data-draw]')
    const target = this.el('.maps-section')
    draw.disabled = true
    target.textContent = L('Читаем разрез…', 'Reading the section…')
    try {
      const result = await this.read({ type: 'section', id: ++this.ticket, frame, field: field.key, a, b })
      if (worker !== this.worker) return
      if (!result) { target.textContent = L('Не удалось прочитать разрез.', 'Could not read the section.'); return }
      const section = document.createElement('section'), title = document.createElement('h2'), figure = document.createElement('figure')
      const caption = document.createElement('figcaption'), canvas = document.createElement('canvas'), png = document.createElement('button')
      title.textContent = `A–B · ${timeLabel(archive.times[frame])}`
      caption.textContent = `${field.name} · ${field.unit}`
      canvas.setAttribute('aria-label', `${title.textContent} · ${caption.textContent}`)
      drawSection(canvas, result[0], archive, field, a, b)
      png.textContent = L('Скачать разрез PNG', 'Download section PNG')
      png.setAttribute('data-section-png', '')
      png.onclick = () => this.exportPng(true)
      figure.append(caption, canvas); section.append(title, figure, png); target.replaceChildren(section)
      section.scrollIntoView({ block: 'nearest' })
    } finally { if (worker === this.worker) draw.disabled = false }
  }

  private exportPng(section = false) {
    const sections = [...this.root.querySelectorAll<HTMLElement>(section ? '.maps-section > section' : '.maps-sheet > section')]
    const button = this.el<HTMLButtonElement>(section ? '[data-section-png]' : '[data-png]')
    if (!sections.length || button.disabled) return
    const sheet = composeSheet(sections)
    if (!section) this.exporting = true
    button.disabled = true
    sheet.toBlob(blob => {
      if (!section) this.exporting = false
      button.disabled = !sections[0].isConnected && (section || !this.root.querySelector('.maps-sheet > section'))
      if (!blob) {
        if (sections[0].isConnected) this.status(L('Не удалось сохранить карты в PNG.', 'Could not save the maps as PNG.'))
        return
      }
      const url = URL.createObjectURL(blob), link = document.createElement('a')
      link.href = url; link.download = section ? 'meteolab-section.png' : 'meteolab-maps.png'; link.click()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    }, 'image/png')
  }

  private show(archive: MapArchive, frames: number[], fields: Selection[], rows: Float32Array[][]) {
    const locked = this.el<HTMLInputElement>('[data-lock]').checked, container = this.el('.maps-sheet'), probe = this.el('.maps-probe')
    probe.textContent = ''
    this.clearSection()
    container.style.setProperty('--columns', String(fields.length))
    const limits = fields.map(({ field, level, spec }, i) => {
      const key = `${field}:${level}`
      const runtime = rows.map(row => bounds(row[i], spec)).filter((range): range is Limits => range !== null)
      const range: Limits = locked && this.scales.has(key) ? this.scales.get(key)! :
        runtime.length ? [Math.min(...runtime.map(r => r[0])), Math.max(...runtime.map(r => r[1]))] : [0, 1]
      this.scales.set(key, range)
      return range
    })
    container.replaceChildren(...frames.map((frame, r) => {
      const section = document.createElement('section'), title = document.createElement('h2'), plots = document.createElement('div')
      title.textContent = timeLabel(archive.times[frame]); plots.className = 'maps-plots'
      plots.append(...fields.map(({ spec, level }, c) => {
        const figure = document.createElement('figure'), caption = document.createElement('figcaption'), canvas = document.createElement('canvas')
        const height = spec.surface ? L('у земли', 'surface') : archive.heights
          ? `${decimal(archive.heights[level] / 1000, 2)} ${KM}` : `${L('уровень', 'level')} ${level + 1}`
        caption.textContent = `${spec.name} · ${height} · ${spec.unit}`
        canvas.setAttribute('aria-label', caption.textContent)
        const mark = chart(canvas, rows[r][c], archive, spec, limits[c], probe,
          point => this.sectionTool?.canvas === canvas && this.sectionTool.pick(point))
        figure.append(caption, canvas)
        if (!spec.surface) {
          const button = document.createElement('button')
          button.className = 'maps-section-button'
          button.textContent = L('Разрез A–B', 'Section A–B')
          button.setAttribute('aria-pressed', 'false')
          button.onclick = () => this.startSection(button, canvas, frame, spec, mark)
          figure.append(button)
        }
        return figure
      }))
      section.append(title, plots); return section
    }))
    const foot = document.createElement('p'); foot.className = 'maps-note'
    foot.textContent = L('Значения округлены при записи .mlframes. Щелчок или стрелки на карте показывают значение в узле.', 'Values are quantized in .mlframes. Click a map or use the arrow keys to inspect a grid value.')
    container.append(foot)
    this.el<HTMLButtonElement>('[data-png]').disabled = this.exporting
  }
}
