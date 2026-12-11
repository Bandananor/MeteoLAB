import { DBZ_FLOOR } from '../core/radar'
import { decimal, L } from '../i18n'
import { MAX_ARCHIVE_BYTES, reflectivityLookup, type Level2Volume } from './nexrad'
import type { Level2Response } from './nexrad.worker'
import { cssGradient, extent, lookup, lutIndex, ticks, type Palette } from './iram-palettes'

export interface SyntheticScan {
  values: Float32Array
  columns: number
  rows: number
  width: number
  depth: number
  tilt: number
  time: number
  radar: string
  palette: Palette
}

const WIDTHS_KM = [24, 48, 72, 96, 144, 240, 480, 960]
const km = L('км', 'km')
const DIRECTIONS: Partial<Record<string, readonly [number, number]>> = {
  ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, 1], ArrowDown: [0, -1],
}

function paint(canvas: HTMLCanvasElement, span: number, colors: Uint8ClampedArray, sample: (east: number, north: number) => number) {
  const ctx = canvas.getContext('2d')!, { width, height } = canvas, image = ctx.createImageData(width, height)
  for (let y = 0, p = 0; y < height; y++) {
    const north = (0.5 - (y + 0.5) / height) * span
    for (let x = 0; x < width; x++, p += 4) {
      const i = 4 * lutIndex('Z', sample(((x + 0.5) / width - 0.5) * span, north))
      if (i < 0 || !colors[i + 3]) continue
      image.data[p] = colors[i]; image.data[p + 1] = colors[i + 1]; image.data[p + 2] = colors[i + 2]; image.data[p + 3] = colors[i + 3]
    }
  }
  ctx.putImageData(image, 0, 0)
}

export class RadarComparison {
  private readonly snapshot: () => SyntheticScan | null
  private readonly dialog: HTMLDialogElement
  private readonly observedCanvas: HTMLCanvasElement
  private readonly syntheticCanvas: HTMLCanvasElement
  private readonly scanNote: HTMLElement
  private readonly modelNote: HTMLElement
  private readonly status: HTMLElement
  private readonly tilt: HTMLSelectElement
  private readonly zoom: HTMLSelectElement
  private readonly resetCenter: HTMLButtonElement
  private volume: Level2Volume | null = null
  private fileName = ''
  private archive: { volume: Level2Volume; fileName: string }[] = []
  private archiveQueue: File[] = []
  private archiveIndex = 0
  private readonly timeline: HTMLInputElement
  private readonly timelineLabel: HTMLElement
  private model: SyntheticScan | null = null
  private worker: Worker | null = null
  private loadTimer = 0
  private east = 0
  private north = 0

  constructor(host: HTMLElement, snapshot: () => SyntheticScan | null) {
    this.snapshot = snapshot
    this.dialog = document.createElement('dialog')
    this.dialog.className = 'modal radar-compare'
    this.dialog.setAttribute('aria-labelledby', 'radarCompareTitle')
    this.dialog.innerHTML = `
      <header class="radar-compare__head"><h2 class="modal__title" id="radarCompareTitle">${L('Сравнение с NEXRAD Level II', 'Compare with NEXRAD Level II')}</h2>
      <form method="dialog"><button class="btn btn--quiet">${L('Закрыть', 'Close')}</button></form></header>
      <div class="radar-compare__tools">
        <button class="btn btn--primary" type="button" data-load>${L('Открыть файл Level II', 'Open a Level II file')}</button>
        <input type="file" hidden multiple accept=".ar2,.gz,.bz2,.bin,application/octet-stream">
        <label class="field"><span class="field__label">${L('Наклон NEXRAD', 'NEXRAD tilt')}</span><span class="select"><select data-tilt disabled><option>—</option></select></span></label>
        <label class="field"><span class="field__label">${L('Ширина карты', 'Map width')}</span><span class="select"><select data-zoom>${WIDTHS_KM.map(width => `<option value="${width}">${width} ${km}</option>`).join('')}</select></span></label>
        <button class="btn" type="button" data-center disabled>${L('Центр на радар', 'Center on radar')}</button>
        <button class="btn" type="button" data-refresh>${L('Обновить снимок модели', 'Update model snapshot')}</button>
      </div>
      <div class="radar-archive-timeline"><b>${L('Временная шкала архива', 'Archive timeline')}</b><input type="range" min="0" max="0" value="0" step="1" disabled><span>0 / 0</span></div>
      <p class="modal__text radar-compare__status" role="status"></p>
      <div class="radar-compare__maps">
        <figure><figcaption><b>${L('Наблюдение', 'Observation')}</b><span class="t-caption" data-scan-note></span></figcaption>
          <div class="radar-compare__map"><canvas width="480" height="480" data-observed tabindex="0" aria-label="${L('Отражаемость NEXRAD. Щелчок или стрелки смещают центр.', 'NEXRAD reflectivity. Click or use arrow keys to recenter.')}"></canvas><span data-scale></span></div>
        </figure>
        <figure><figcaption><b>${L('Симуляция', 'Simulation')}</b><span class="t-caption" data-model-note></span></figcaption>
          <div class="radar-compare__map"><canvas width="480" height="480" data-synthetic aria-label="${L('Отражаемость синтетического радара', 'Synthetic radar reflectivity')}"></canvas><span data-scale></span></div>
        </figure>
      </div>
      <div class="colorbar radar-compare__legend" aria-label="${L('Общая шкала отражаемости, dBZ', 'Shared reflectivity scale, dBZ')}"><span class="t-caption">dBZ</span><div class="colorbar__bar"></div><div class="radar-compare__ticks num"></div></div>
      <p class="modal__text radar-compare__help">${L('Одинаковая шкала dBZ и ширина карты. Север сверху. У наблюдения и модели свои координаты и время. Коснитесь карты наблюдения, чтобы перенести центр на выбранную точку.', 'Both maps share the dBZ scale and map width. North is up. Observations and the model use independent coordinates and times. Click or tap the observation map to center on a point.')}</p>`
    host.appendChild(this.dialog)
    const find = <T extends Element>(selector: string) => this.dialog.querySelector<T>(selector)!
    const input = find<HTMLInputElement>('input[type=file]')
    this.timeline = find<HTMLInputElement>('.radar-archive-timeline input')
    this.timelineLabel = find<HTMLElement>('.radar-archive-timeline span')
    this.observedCanvas = find('[data-observed]'); this.syntheticCanvas = find('[data-synthetic]')
    this.scanNote = find('[data-scan-note]'); this.modelNote = find('[data-model-note]')
    this.status = find('[role=status]'); this.tilt = find('[data-tilt]'); this.zoom = find('[data-zoom]'); this.resetCenter = find('[data-center]')
    find('[data-load]').addEventListener('click', () => input.click())
    input.addEventListener('change', () => { const files = [...(input.files ?? [])]; if (files.length) { this.archive = []; this.archiveQueue = files; this.loadNext() }; input.value = '' })
    this.timeline.addEventListener('input', () => this.selectArchive(Number(this.timeline.value)))
    this.tilt.addEventListener('change', () => this.drawObserved())
    this.zoom.addEventListener('change', () => this.draw())
    this.resetCenter.addEventListener('click', () => { this.east = this.north = 0; this.drawObserved() })
    find('[data-refresh]').addEventListener('click', () => this.capture())
    this.dialog.addEventListener('close', () => { if (this.worker) { this.stopLoad(); this.status.textContent = '' } })
    this.observedCanvas.addEventListener('click', event => {
      if (!this.volume) return
      const bounds = this.observedCanvas.getBoundingClientRect()
      this.recenter((event.clientX - bounds.left) / bounds.width - 0.5, 0.5 - (event.clientY - bounds.top) / bounds.height)
    })
    this.observedCanvas.addEventListener('keydown', event => {
      const direction = DIRECTIONS[event.key]
      if (!this.volume || !direction) return
      event.preventDefault()
      this.recenter(direction[0] / 4, direction[1] / 4)
    })
  }

  get open() { return this.dialog.open }

  show() {
    if (this.open) return
    this.capture(!this.model)
    this.dialog.showModal()
  }

  private capture(fit = false) {
    const model = this.snapshot()
    if (!model) return
    this.model = model
    if (fit) this.zoom.value = String(WIDTHS_KM.find(width => width * 1000 >= Math.max(model.width, model.depth)) ?? WIDTHS_KM.at(-1))
    const t = Math.floor(model.time), time = [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60].map(n => String(n).padStart(2, '0')).join(':')
    this.modelNote.textContent = `${model.radar} · ${decimal(model.tilt, 2)}° · T+ ${time}`
    const domain = extent(model.palette)
    this.dialog.querySelector<HTMLElement>('.colorbar__bar')!.style.background = cssGradient(model.palette, domain)
    const labels = this.dialog.querySelector('.radar-compare__ticks')!
    labels.replaceChildren(...ticks(domain).map(value => {
      const label = document.createElement('span')
      label.style.left = `${100 * (value - domain[0]) / (domain[1] - domain[0])}%`
      label.textContent = String(value)
      return label
    }))
    this.draw()
  }

  private stopLoad() {
    this.worker?.terminate()
    this.worker = null
    clearTimeout(this.loadTimer)
  }

  private loadNext() {
    const next = this.archiveQueue.shift()
    if (next) this.load(next)
    else if (this.archive.length) {
      this.archive.sort((a, b) => {
        const ta = a.volume.sweeps.find(s => s.time !== null)?.time ?? 0
        const tb = b.volume.sweeps.find(s => s.time !== null)?.time ?? 0
        return ta - tb
      })
      this.selectArchive(this.archive.length - 1)
      this.status.textContent = L(`В архиве: ${this.archive.length} том(ов). Перемещайте ползунок для выбора времени.`, `Archive: ${this.archive.length} volume(s). Move the slider to select a time.`)
    }
  }

  private selectArchive(index: number) {
    if (!this.archive.length) return
    this.archiveIndex = Math.max(0, Math.min(this.archive.length - 1, index))
    const item = this.archive[this.archiveIndex]
    this.volume = item.volume; this.fileName = item.fileName
    this.timeline.max = String(this.archive.length - 1); this.timeline.value = String(this.archiveIndex); this.timeline.disabled = this.archive.length < 2
    this.timelineLabel.textContent = `${this.archiveIndex + 1} / ${this.archive.length} · ${item.fileName}`
    this.tilt.replaceChildren(...item.volume.sweeps.map((sweep, i) => new Option(`${decimal(sweep.elevation, 2)}° · ${i + 1}`, String(i))))
    this.tilt.selectedIndex = 0; this.tilt.disabled = this.resetCenter.disabled = false
    this.drawObserved()
  }

  private load(file: File) {
    this.stopLoad()
    const errors = {
      large: L('Том слишком большой для просмотра в браузере.', 'The volume is too large for the browser viewer.'),
      format: L('Не удалось прочитать файл. Выберите оригинальный том NEXRAD Level II.', 'Could not read the file. Choose an original NEXRAD Level II volume.'),
      missing: L('В томе нет доступных измерений отражаемости.', 'The volume contains no readable reflectivity measurements.'),
    }
    if (file.size > MAX_ARCHIVE_BYTES) { this.status.textContent = errors.large; if (this.archiveQueue.length) this.loadNext(); return }
    this.status.textContent = L('Читаем том…', 'Reading volume…')
    const worker = new Worker(new URL('./nexrad.worker.ts', import.meta.url), { type: 'module' })
    this.worker = worker
    const fail = (message: string) => { if (this.worker === worker) { this.stopLoad(); this.status.textContent = message; if (this.archiveQueue.length) this.loadNext() } }
    worker.onerror = () => fail(errors.format)
    worker.onmessage = ({ data }: MessageEvent<Level2Response>) => {
      if (this.worker !== worker) return
      if ('error' in data) { fail(errors[data.error]); return }
      this.stopLoad()
      this.archive.push({ volume: data.volume, fileName: file.name })
      this.east = this.north = 0
      this.selectArchive(this.archive.length - 1)
      this.status.textContent = this.archiveQueue.length ? L(`Прочитан ${file.name}; загружаем следующий том…`, `Read ${file.name}; loading the next volume…`) : ''
      this.loadNext()
    }
    this.loadTimer = window.setTimeout(() => fail(L('Чтение тома заняло слишком много времени.', 'Reading the volume timed out.')), 45_000)
    worker.postMessage(file)
  }

  private get span() { return Number(this.zoom.value) * 1000 }

  private recenter(x: number, y: number) {
    this.east = Math.max(-500_000, Math.min(500_000, this.east + x * this.span))
    this.north = Math.max(-500_000, Math.min(500_000, this.north + y * this.span))
    this.drawObserved()
  }

  private drawObserved() {
    const sweep = this.volume?.sweeps[this.tilt.selectedIndex]
    if (!sweep || !this.model) {
      this.scanNote.textContent = L('Выберите файл наблюдений', 'Choose an observation file')
      return
    }
    const date = sweep.time === null ? L('время неизвестно', 'time unknown') :
      new Date(sweep.time).toISOString().slice(0, 19).replace('T', ' ') + ' UTC'
    this.scanNote.textContent = `${this.volume?.station || this.fileName} · ${decimal(sweep.elevation, 2)}° · ${date}`
    const sample = reflectivityLookup(sweep), east = this.east, north = this.north
    paint(this.observedCanvas, this.span, lookup(this.model.palette), (x, y) => sample(east + x, north + y))
  }

  private draw() {
    const model = this.model
    if (!model) return
    const { columns, rows, width, depth, values } = model
    paint(this.syntheticCanvas, this.span, lookup(model.palette), (east, north) => {
      const x = Math.floor((east / width + 0.5) * columns), y = Math.floor((0.5 - north / depth) * rows)
      if (x < 0 || x >= columns || y < 0 || y >= rows) return NaN
      const dbz = values[y * columns + x]
      return dbz > DBZ_FLOOR ? dbz : NaN
    })
    for (const label of this.dialog.querySelectorAll('[data-scale]')) label.textContent = `${decimal(this.span / 4000, 0)} ${km}`
    this.drawObserved()
  }
}
