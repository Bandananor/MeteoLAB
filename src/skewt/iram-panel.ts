import { L } from '../i18n'
import { type AtmosphereModel, columnLevels, type Environment, type ParcelIndices, dryAdiabat, environmentLevels, mixingRatioTemperature, moistAdiabat, type ParcelKind, type ParcelPath, parcelIndices, parcelPath, type SkewIndices, skewIndices, type SkewLevel, type StormIndices, stormIndices } from '../core'
import { help, instrumentPalette, instrumentScreen, press, readings, section } from '../instrument'
import { MONO } from '../theme'
import type { SimConfig, SoundingLevel } from '../core'
import { editTemperature, prepareEditedSounding, sampleInitialSounding, temperatureHandles } from './editor'
import { paintHodograph, soundingWind } from './hodograph'
import { installSkewLayout } from './iram-layout'
import { skewPrintContent } from './print'
import { paintThetaE, THETA_E_MIN_PRESSURE } from './thetae'
import { thetaE } from '../core/sounding'

/** Pressure range of the diagram, hPa, and the temperature range along its bottom edge, °C. */
const P_BOTTOM = 1050, P_TOP = 100, T_LEFT = -40, T_RIGHT = 50
const ISOBARS = [1000, 925, 850, 700, 500, 400, 300, 250, 200, 150, 100]
const MIXING = [1, 2, 4, 7, 10, 16, 24]
type DiagramBox = { left: number; right: number; top: number; bottom: number }
function pressureY(p: number, { top, bottom }: DiagramBox) {
  return top + (Math.log(p) - Math.log(P_TOP)) / (Math.log(P_BOTTOM) - Math.log(P_TOP)) * (bottom - top)
}
function temperatureX(t: number, p: number, box: DiagramBox) {
  return box.left + (t - T_LEFT) / (T_RIGHT - T_LEFT) * (box.right - box.left) + (box.bottom - pressureY(p, box))
}
const PARCELS: Record<ParcelKind, { label: string; hint: string }> = {
  sb: { label: L('SB — от земли', 'SB — surface-based'), hint: L('Частица от земли с температурой и влажностью приземного воздуха.', 'A parcel from the ground with the temperature and humidity of the surface air.') },
  ml: { label: L('ML — перемешанный слой', 'ML — mixed layer'), hint: L('Средние θ и влажность нижних 100 гПа: устойчивее к дневным колебаниям у самой земли, обычный выбор синоптика.', 'The mean θ and humidity of the lowest 100 hPa: steadier against the daytime swings right at the ground, the forecaster’s usual choice.') },
  mu: { label: L('MU — наиболее неустойчивая', 'MU — most unstable'), hint: L('Частица с наибольшей θe в нижних 300 гПа; над холодным куполом или инверсией может стартовать выше земли.', 'The parcel with the highest θe in the lowest 300 hPa; over a cold pool or an inversion it may start above the ground.') },
}
const KINDS = Object.keys(PARCELS) as ParcelKind[]
type Probe = 'none' | 'core' | 'inflow'
/** Distance of the inflow probe from the cell centre, m. */
const INFLOW_DISTANCE = 8000

/** Which live sounding the diagram shows: its model time (s), the share of quiet columns it averages, or all of them. */
export interface LiveInfo { time: number; quiet: number; all: boolean }

/** One kept live sounding (Atmosphere.liveHistory): its model time, environment and standard parcels. */
export interface HistoryEntry extends LiveInfo { env: Environment; indices: ParcelIndices }
/** How many earlier profiles the diagram draws faintly behind the one shown. */
const PAST_SHOWN = 3

/** Where the model's virtual radiosonde goes: the selected cell (centre, motion) or nothing. */
export interface ProbeCell { id: number; x: number; y: number; u: number; v: number }

interface TemperatureDraft {
  original: SoundingLevel[]
  levels: SoundingLevel[]
  handles: number[]
  selection: number
  undo: SoundingLevel[][]
}

/**
 * The Skew-T log-p diagram: a separate screen like the radar. Temperature falls along lines skewed 45°, pressure on a
 * log scale; dry adiabats, pseudo-adiabats and saturation mixing-ratio lines behind. The environment (temperature red,
 * dewpoint green) with wind barbs, one standard parcel (SB/ML/MU) with its CAPE and CIN shaded and LCL, LFC, EL marked,
 * and optionally a virtual radiosonde of the running model at the selected cell's core or in its inflow. The environment
 * is the live sounding (src/core/live.ts: the model now, away from the storms), the starting one faint behind it.
 */
export class SkewTPanel {
  readonly root: HTMLDivElement; private readonly canvas: HTMLCanvasElement; private readonly ctx: CanvasRenderingContext2D
  private readonly hodograph: HTMLCanvasElement
  private readonly thetaCanvas: HTMLCanvasElement
  private model: AtmosphereModel | null = null
  private env: SkewLevel[] = []; private start: SkewLevel[] = []; private live: LiveInfo = { time: 0, quiet: 1, all: false }; private parcels: Partial<Record<ParcelKind, ParcelPath>> = {}; private summary: SkewIndices | null = null; private dcape = 0
  private storm: StormIndices | null = null
  private wind: ReturnType<typeof soundingWind> = []
  private drawnWind: ReturnType<typeof soundingWind> | null = null
  private thetaProfile: { p: number; t: number }[] = []
  private diagnosticEnv: Environment | null = null
  private readonly stpCanvas: HTMLCanvasElement
  private readonly streamCanvas: HTMLCanvasElement
  private drawnTheta: typeof this.thetaProfile | null = null
  private kind: ParcelKind = 'ml'; private probe: Probe = 'inflow'; private cell: ProbeCell | null = null
  private column: SkewLevel[] = []
  /** The live sounding now and the kept ones; the moment shown (-1: now); whether earlier profiles are drawn; their levels by time. */
  private liveEnv: Environment | null = null; private history: HistoryEntry[] = []; private moment = -1; private showPast = true
  private readonly pastLevels = new Map<number, SkewLevel[]>()
  /** The moment shown (for the side texts) and the ML parcel of the live sounding now (for the chart). */
  private shown: LiveInfo = { time: 0, quiet: 1, all: false }; private liveMl: ParcelIndices['ml'] | null = null
  private hover: { x: number; y: number } | null = null; private lastDraw = 0; private lastTime = -1
  /** Plot rectangle in CSS pixels (set by draw). */
  private box: DiagramBox = { left: 0, right: 0, top: 0, bottom: 0 }
  private draft: TemperatureDraft | null = null
  private drag: { id: number; x: number; currentX: number; handle: number; before: SoundingLevel[] } | null = null
  private editFrame = 0
  onApply?: (sounding: NonNullable<SimConfig['sounding']>) => void
  open = false

  constructor(host: HTMLElement, signal?: AbortSignal) {
    this.root = instrumentScreen(host, 'skewt-app', 'METEOLAB · SKEW-T LOG-P',
      `<span>${L('ЧАСТИЦА', 'PARCEL')} <b id="skewKind">ML</b></span><span>${L('ЗОНД', 'PROBE')} <b id="skewProbe">—</b></span><span>${L('СРЕДА', 'ENVIRONMENT')} <b id="skewLive">${L('ИСХОДНАЯ', 'INITIAL')}</b></span><span>T+ <b id="skewTime">00:00</b></span>`,
      section(L('Начальное зондирование', 'Initial sounding'), `
        <button class="btn" id="skewEdit">${L('Редактировать температуру', 'Edit temperature')}</button>
        <div class="skew-editor" id="skewEditor" hidden>
          <p class="psec__hint">${L('Перетащите точку вдоль изобары. Пунктир с точками — заданный профиль, сплошная кривая и индексы — после подготовки моделью.', 'Drag a point along its isobar. The dotted line with points is the input; the solid line and indices show the model’s prepared profile.')}</p>
          <div class="skew-editor__row">
            <label class="field"><span class="field__label">${L('Узел', 'Level')}</span><span class="select"><select id="skewEditLevel"></select></span></label>
            <label class="field"><span class="field__label">${L('Температура', 'Temperature')} · °C</span><input class="input" id="skewEditTemp" type="number" min="-120" max="60" step="any" required></label>
          </div>
          <p class="psec__hint" id="skewEditAdjustment" hidden></p>
          <div class="skew-editor__row">
            <button class="btn" id="skewUndo">${L('Отменить шаг', 'Undo edit')}</button>
            <button class="btn" id="skewReset">${L('Сбросить', 'Reset')}</button>
          </div>
          <button class="btn btn--primary" id="skewApply">${L('Запустить с этим профилем', 'Run with this profile')}</button>
          <button class="btn btn--quiet" id="skewExit">${L('Выйти из редактора', 'Exit editor')}</button>
        </div>`, 'skewInitialSection')
      + section(L('Годограф среды', 'Environment hodograph'), `
        <canvas class="skew-hodograph" id="skewHodograph" data-instrument-companion role="img" aria-label="${L('Ветер на высотах 0–12 км и расчётное движение правой и левой ячеек по Бункерсу', 'Wind at 0–12 km and Bunkers right and left storm motion')}"></canvas>
        <dl class="kv" id="skewKinematics"></dl>`, 'skewWindSection')
      + section(L('Частицы', 'Parcels'), `
        <table class="skew-parcels" id="skewParcels" aria-label="${L('Сравнение частиц', 'Parcel comparison')}">
          <thead><tr><th scope="col">${L('Тип', 'Type')}</th><th scope="col">CAPE<small>${L('Дж/кг', 'J/kg')}</small></th><th scope="col">CIN<small>${L('Дж/кг', 'J/kg')}</small></th>${['LCL', 'LFC', 'EL'].map(label => `<th scope="col">${label}<small>${L('км', 'km')}</small></th>`).join('')}</tr></thead>
          <tbody>${KINDS.map(k => `<tr data-parcel-values="${k}"><th scope="row"><button class="btn skew-parcels__kind" data-kind="${k}" title="${PARCELS[k].hint}">${k.toUpperCase()}</button></th>${'<td>—</td>'.repeat(5)}</tr>`).join('')}</tbody>
        </table><p class="psec__hint" id="skewKindHint"></p><div id="skewParcel"></div>`, 'skewParcelsSection')
      + section(L('Среда', 'Environment'), '<div id="skewEnv"></div>', 'skewEnvSection')
      + section(L('Зонд в модели', 'Probe in the model'), `<div class="seg seg--block seg--text seg--instrument">
          <button data-probe="inflow" title="${L(`Колонка модели в ${INFLOW_DISTANCE / 1000} км от ядра против ветра 0–1 км относительно ячейки: воздух, который ячейка сейчас вдыхает`, `A model column ${INFLOW_DISTANCE / 1000} km from the core, upwind in the cell-relative 0–1 km wind: the air the cell is breathing in now`)}">${L('в притоке', 'inflow')}</button>
          <button data-probe="core" title="${L('Колонка модели в центре восходящего ядра ячейки', 'A model column at the centre of the cell’s updraught core')}">${L('в ядре', 'core')}</button>
          <button data-probe="none">${L('нет', 'none')}</button></div><p class="psec__hint" id="skewProbeInfo"></p>`, 'skewProbeSection')
      + section(L('История среды', 'Environment history'), `<label class="check" title="${L('Бледные линии — живое зондирование 10, 20 и 30 модельных минут назад (от показанного момента): видно, как солнце греет пограничный слой, как уходит крышка, как холодает или сохнет воздух.', 'Faint lines — the live sounding 10, 20 and 30 model minutes earlier (than the moment shown): how the sun warms the boundary layer, how the cap goes, how the air cools or dries.')}"><input type="checkbox" id="skewPast" checked> ${L('Прошлые профили', 'Earlier profiles')}</label>
          <div class="field"><span class="field__head"><span class="field__label">${L('Момент', 'Moment')}</span><output class="field__value" id="skewMomentLabel">${L('сейчас', 'now')}</output></span><input class="range" type="range" id="skewMoment" min="0" max="0" step="1" value="0"></div>
          <canvas id="skewChart" height="120" style="width:100%;height:120px;display:block" title="${L('ML CAPE (красное) и ML CIN (синее) живого зондирования за прогон, раз в 10 модельных минут; вертикаль — показанный момент.', 'ML CAPE (red) and ML CIN (blue) of the live sounding over the run, every 10 model minutes; the vertical — the moment shown.')}"></canvas>
          <dl class="kv" id="skewMomentIdx"></dl>`, 'skewHistorySection')
      + section(L('Курсор', 'Cursor'), '<dl class="kv" id="skewCursor"></dl>', 'skewCursorSection')
      + help(L('Изотермы наклонены на 45°, давление — в логарифмическом масштабе. Сплошные коричневые — сухие адиабаты, пунктирные зелёные — влажные, точечные — отношение смеси насыщения (г/кг). Красное — CAPE, синее — CIN; они закрашены между виртуальными температурами частицы и среды (тонкие точечные линии рядом с кривыми): влага делает воздух легче, и CAPE считается по ним. Ветер — флажки в м/с: полное перо 5, половина 2,5, флаг 25. Среда — живое зондирование: профиль модели сейчас, средний по столбцам без облаков, осадков и холодного купола (раз в модельную минуту); бледный пунктир — исходная среда. Зонд в модели (оранжевое и голубое) показывает, как гроза изменила воздух. История среды: раз в 10 модельных минут живое зондирование сохраняется — бледные линии показывают три прошлых профиля, ползунок «Момент» возвращает диаграмму и индексы к выбранному времени, график — ML CAPE (красное) и ML CIN (синее) за прогон.', 'The isotherms are skewed by 45°, the pressure is on a logarithmic scale. Solid brown — dry adiabats, dashed green — moist ones, dotted — saturation mixing ratio (g/kg). Red — CAPE, blue — CIN; they are shaded between the virtual temperatures of the parcel and the environment (the thin dotted lines beside the curves): moisture makes the air lighter, and CAPE is counted by them. The wind as barbs in m/s: a full barb 5, a half 2.5, a pennant 25. The environment is the live sounding: the model’s profile now, the mean over columns without cloud, precipitation and cold pool (once a model minute); the pale dashes — the initial environment. The probe in the model (orange and light blue) shows how the storm has changed the air. Environment history: the live sounding is kept every 10 model minutes — the faint lines show three earlier profiles, the «Moment» slider takes the diagram and indices back to the time chosen, the chart — ML CAPE (red) and ML CIN (blue) over the run.')), undefined, () => this.reimaginedPrint())
    this.canvas = this.root.querySelector('canvas')!; this.ctx = this.canvas.getContext('2d')!
    this.hodograph = this.root.querySelector('#skewHodograph')!
    this.root.querySelector('.ibar__close')!.addEventListener('click', () => this.toggle(false))
    this.root.querySelectorAll<HTMLButtonElement>('[data-kind]').forEach(b => b.addEventListener('click', () => { this.kind = b.dataset.kind as ParcelKind; this.mark(); this.draw() }))
    this.root.querySelectorAll<HTMLButtonElement>('[data-probe]').forEach(b => b.addEventListener('click', () => { this.probe = b.dataset.probe as Probe; this.mark(); this.refresh(this.cell, true) }))
    this.canvas.addEventListener('mousemove', e => { if (this.draft) return; const r = this.canvas.getBoundingClientRect(); this.hover = { x: e.clientX - r.left, y: e.clientY - r.top }; this.draw() })
    this.canvas.addEventListener('mouseleave', () => { this.hover = null; this.draw() })
    addEventListener('keydown', e => { if (e.key === 'Escape' && this.open) this.toggle(false) }, { signal })
    addEventListener('resize', () => this.open && this.draw(), { signal })
    ;(this.root.querySelector('#skewPast') as HTMLInputElement).addEventListener('change', e => { this.showPast = (e.target as HTMLInputElement).checked; this.draw() })
    ;(this.root.querySelector('#skewMoment') as HTMLInputElement).addEventListener('input', e => {
      const v = Number((e.target as HTMLInputElement).value)
      this.moment = v >= this.history.length ? -1 : v
      this.show()
    })
    this.bindEditor()
    this.mark()
    installSkewLayout(this.root, () => { this.hover = null; this.draw() })
    this.thetaCanvas = this.root.querySelector('#skewThetaE')!
    this.stpCanvas = this.root.querySelector('#skewStpStats')!
    this.streamCanvas = this.root.querySelector('#skewStreamwise')!
  }

  /** Binds the diagram to a (new) model, starting from its starting environment. */
  attach(model: AtmosphereModel) {
    this.clearEditor()
    this.model = model
    this.start = environmentLevels(model.env, model.grid.height)
    this.column = []; this.lastTime = -1; this.history = []; this.moment = -1; this.pastLevels.clear()
    this.setLive(model.env, { time: 0, quiet: 1, all: false })
  }

  /**
   * A new live sounding (src/core/live.ts) and the kept ones (Atmosphere.liveHistory): the moment slider follows "now"
   * unless a past moment is chosen and still kept.
   */
  setLive(env: Environment, info: LiveInfo, history: readonly HistoryEntry[] = []) {
    const chosen = this.moment >= 0 ? this.history[this.moment]?.time : undefined
    this.liveEnv = env; this.live = info; this.liveMl = parcelIndices(env, this.model!.grid.height).ml; this.history = history.filter(h => h.time < info.time - 1e-6)
    this.moment = chosen === undefined ? -1 : this.history.findIndex(h => h.time === chosen)
    for (const t of [...this.pastLevels.keys()]) if (!this.history.some(h => h.time === t)) this.pastLevels.delete(t)
    const slider = this.root.querySelector('#skewMoment') as HTMLInputElement
    slider.max = String(this.history.length); slider.value = String(this.moment < 0 ? this.history.length : this.moment)
    this.show()
  }

  /** Levels of a kept sounding (cached by its time). */
  private levelsOf(h: HistoryEntry) {
    let l = this.pastLevels.get(h.time)
    if (!l) { l = environmentLevels(h.env, this.model!.grid.height); this.pastLevels.set(h.time, l) }
    return l
  }

  /** The diagram's environment: the moment chosen (a kept sounding) or the live one now; its parcels and indices. */
  private show() {
    if (this.draft) return
    const past = this.moment >= 0 ? this.history[this.moment] : null, env = past ? past.env : this.liveEnv!, info: LiveInfo = past ?? this.live
    const height = this.model!.grid.height
    this.shown = info
    const t = Math.floor(info.time / 60), clock = `T+${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`
    ;(this.root.querySelector('#skewMomentLabel') as HTMLElement).textContent = past ? (past.time <= 0 ? L('исходная', 'initial') : clock) : L('сейчас', 'now')
    this.showEnvironment(env, height)
    const label = info.time <= 0 ? L('ИСХОДНАЯ', 'INITIAL') : `${past ? L('ПРОШЛОЕ ', 'PAST ') : ''}T+${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}, ${info.all ? L('ВСЯ ОБЛАСТЬ', 'WHOLE DOMAIN') : `${Math.round(info.quiet * 100)} % ${L('ОБЛАСТИ', 'OF THE DOMAIN')}`}`
    ;(this.root.querySelector('#skewLive') as HTMLElement).textContent = label
    if (this.open) this.draw()
  }

  private showEnvironment(env: Environment, height: number) {
    this.diagnosticEnv = env
    this.env = environmentLevels(env, height)
    this.parcels = { sb: parcelPath(env, height, 'sb'), ml: parcelPath(env, height, 'ml'), mu: parcelPath(env, height, 'mu') }
    this.summary = skewIndices(env, height)
    const indices = parcelIndices(env, height)
    this.dcape = indices.dcape
    this.storm = stormIndices(env, indices)
    this.wind = soundingWind(env, height)
    this.thetaProfile = this.env.filter(l => l.p >= THETA_E_MIN_PRESSURE)
      .map(l => ({ p: l.p, t: thetaE(l.t, env.qEnv(l.z * 1000), l.p * 100) }))
      .filter(l => Number.isFinite(l.t))
    for (const kind of KINDS) {
      const parcel = this.parcels[kind]!
      const cells = this.root.querySelectorAll<HTMLTableCellElement>(`[data-parcel-values="${kind}"] td`)
      const values = [parcel.cape.toFixed(0), parcel.cin.toFixed(0), ...[parcel.lcl, parcel.lfc, parcel.el].map(z => z?.toFixed(1) ?? '—')]
      cells.forEach((cell, i) => { cell.textContent = values[i] })
    }
    const helicity = (srh: number) => `${srh.toFixed(0)} ${L('м²/с²', 'm²/s²')}`
    this.root.querySelector('#skewKinematics')!.innerHTML = readings([
      [L('SRH (RM) 0–1 км', 'SRH (RM) 0–1 km'), helicity(this.storm.srh01)],
      [L('SRH (RM) 0–3 км', 'SRH (RM) 0–3 km'), helicity(this.storm.srh03)],
      [L('Сдвиг 0–6 км', 'Shear 0–6 km'), `${this.storm.shear06.toFixed(0)} ${L('м/с', 'm/s')}`],
    ])
    this.root.querySelector('#skewStormIndices')!.innerHTML = readings([
      ['SCP', this.storm.scp.toFixed(1)], ['STP', this.storm.stp.toFixed(1)],
      [L('STP, эффект. слой', 'STP, effective layer'), this.storm.stpEffective.toFixed(1)],
      ['SHIP', this.storm.ship.toFixed(1)], ['DCP', this.storm.dcp.toFixed(1)],
    ])
  }

  toggle(open = !this.open) {
    this.open = open; this.root.hidden = !open
    if (open) this.refresh(this.cell, true)
    else if (this.draft) { this.clearEditor(); this.show() }
  }

  /** Called every frame with the selected cell (or null): resamples the model column after new model time, ~2 times a second. */
  refresh(cell: ProbeCell | null, force = false) {
    this.cell = cell
    const m = this.model
    if (!this.open || !m || this.draft) return
    const now = performance.now()
    if (!force && (m.time === this.lastTime || now - this.lastDraw < 500)) return
    this.lastTime = m.time
    this.sample()
    this.draw()
    const s = Math.floor(m.time); (this.root.querySelector('#skewTime') as HTMLElement).textContent = `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
  }

  /** The model column at the probe point (nearest node). */
  private sample() {
    const m = this.model!, cell = this.cell, info = this.root.querySelector('#skewProbeInfo') as HTMLElement, label = this.root.querySelector('#skewProbe') as HTMLElement
    this.column = []
    if (this.probe === 'none') { label.textContent = L('НЕТ', 'NONE'); info.textContent = L('Зонд в модели не показан.', 'No probe in the model shown.'); return }
    if (!cell) { label.textContent = '—'; info.textContent = L('Выберите ячейку (щелчок по ней на 3D-виде или в списке): зонд пойдёт в её приток или ядро.', 'Select a cell (click it in the 3D view or in the list): the probe will go into its inflow or core.'); return }
    let { x, y } = cell
    if (this.probe === 'inflow') {
      // Upstream of the 0-1 km wind relative to the cell (ground-relative environment wind minus the cell's motion).
      let su = 0, sv = 0, n = 0
      for (let z = 0; z <= 1000; z += 250) { const [u, v] = m.env.windUV(z); su += u; sv += v; n++ }
      const ru = su / n - cell.u, rv = sv / n - cell.v, speed = Math.hypot(ru, rv)
      if (speed > .5) { x -= INFLOW_DISTANCE * ru / speed; y -= INFLOW_DISTANCE * rv / speed }
    }
    const { nx, ny, dx, dy } = m.grid, i = ((Math.round(x / dx) % nx) + nx) % nx, j = ((Math.round(y / dy) % ny) + ny) % ny
    this.column = columnLevels(m, i, j)
    label.textContent = `${L('№', '#')}${cell.id} ${this.probe === 'inflow' ? L('ПРИТОК', 'INFLOW') : L('ЯДРО', 'CORE')}`
    const ground = this.column[0], base = this.start[0]
    info.innerHTML = L(`Ячейка №${cell.id}, точка ${(i * dx / 1000).toFixed(1)}, ${(j * dy / 1000).toFixed(1)} км. У земли <b>${ground.t.toFixed(1)}°</b> / Td <b>${ground.td.toFixed(1)}°</b> (было ${base.t.toFixed(1)}° / ${base.td.toFixed(1)}°).`, `Cell #${cell.id}, point ${(i * dx / 1000).toFixed(1)}, ${(j * dy / 1000).toFixed(1)} km. At the ground <b>${ground.t.toFixed(1)}°</b> / Td <b>${ground.td.toFixed(1)}°</b> (was ${base.t.toFixed(1)}° / ${base.td.toFixed(1)}°).`)
  }

  private mark() {
    press(this.root.querySelectorAll<HTMLButtonElement>('[data-kind]'), b => b.dataset.kind === this.kind)
    const [name, ...rest] = PARCELS[this.kind].label.split(' — ')
    ;(this.root.querySelector('#skewKindHint') as HTMLElement).innerHTML = `<b>${name} — ${rest.join(' — ')}.</b> ${PARCELS[this.kind].hint}`
    press(this.root.querySelectorAll<HTMLButtonElement>('[data-probe]'), b => b.dataset.probe === this.probe)
    ;(this.root.querySelector('#skewKind') as HTMLElement).textContent = this.kind.toUpperCase()
  }

  private bindEditor() {
    const level = this.root.querySelector<HTMLSelectElement>('#skewEditLevel')!
    const temperature = this.root.querySelector<HTMLInputElement>('#skewEditTemp')!
    this.root.querySelector('#skewEdit')!.addEventListener('click', () => this.beginEditor())
    this.root.querySelector('#skewExit')!.addEventListener('click', () => {
      this.clearEditor(); this.show(); this.refresh(this.cell, true)
      this.root.querySelector<HTMLButtonElement>('#skewEdit')!.focus()
    })
    this.root.querySelector('#skewApply')!.addEventListener('click', () => {
      const draft = this.draft
      if (!draft || draft.levels === draft.original || !temperature.reportValidity()) return
      this.onApply?.({ name: L('Зондирование Skew-T', 'Skew-T sounding'), levels: draft.levels })
    })
    this.root.querySelector('#skewUndo')!.addEventListener('click', () => {
      const prior = this.draft?.undo.pop()
      if (prior && this.draft) { this.draft.levels = prior; this.previewEditor() }
    })
    this.root.querySelector('#skewReset')!.addEventListener('click', () => {
      const draft = this.draft
      if (!draft) return
      draft.levels = draft.original; draft.undo.length = 0
      this.previewEditor()
    })
    level.addEventListener('change', () => {
      if (!this.draft) return
      this.draft.selection = Number(level.value)
      this.updateEditorControls(); this.draw()
    })
    const applyNumber = () => {
      const draft = this.draft
      if (!draft || !temperature.reportValidity()) return
      const before = draft.levels
      draft.levels = editTemperature(before, draft.handles, draft.selection, temperature.valueAsNumber - before[draft.handles[draft.selection]].t)
      if (draft.levels !== before) draft.undo.push(before)
      this.previewEditor()
    }
    temperature.addEventListener('change', applyNumber)
    temperature.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); applyNumber() } })
    this.canvas.addEventListener('pointerdown', e => this.beginTemperatureDrag(e))
    this.canvas.addEventListener('pointermove', e => {
      if (this.drag?.id !== e.pointerId) return
      this.drag.currentX = e.clientX
      if (!this.editFrame) this.editFrame = requestAnimationFrame(() => { this.editFrame = 0; this.updateTemperatureDrag() })
    })
    this.canvas.addEventListener('pointerup', e => this.endTemperatureDrag(e, false))
    this.canvas.addEventListener('pointercancel', e => this.endTemperatureDrag(e, true))
    this.canvas.addEventListener('lostpointercapture', e => this.endTemperatureDrag(e, true))
  }

  private beginEditor() {
    if (!this.model || this.draft) return
    const original = sampleInitialSounding(this.model.env, this.model.grid.height), handles = temperatureHandles(original)
    this.draft = { original, levels: original, handles, selection: 0, undo: [] }
    const picker = this.root.querySelector<HTMLSelectElement>('#skewEditLevel')!
    picker.replaceChildren(...handles.map((i, k) => new Option(`${Math.round(original[i].p / 100)} ${L('гПа', 'hPa')}`, String(k))))
    this.hover = null
    this.showEditor(true)
    this.previewEditor()
    picker.focus({ preventScroll: true })
  }

  private showEditor(active: boolean) {
    this.root.classList.toggle('is-editing', active)
    this.root.querySelector<HTMLElement>('#skewEditor')!.hidden = !active
    this.root.querySelector<HTMLElement>('#skewEdit')!.hidden = active
    for (const id of ['skewProbeSection', 'skewHistorySection', 'skewCursorSection']) this.root.querySelector<HTMLElement>(`#${id}`)!.hidden = active
  }

  private clearEditor() {
    cancelAnimationFrame(this.editFrame); this.editFrame = 0
    const pointer = this.drag?.id
    this.drag = null; this.draft = null
    if (pointer !== undefined && this.canvas.hasPointerCapture(pointer)) this.canvas.releasePointerCapture(pointer)
    this.showEditor(false)
  }

  private updateEditorControls() {
    const draft = this.draft!
    this.root.querySelector<HTMLSelectElement>('#skewEditLevel')!.value = String(draft.selection)
    const t = draft.levels[draft.handles[draft.selection]].t
    this.root.querySelector<HTMLInputElement>('#skewEditTemp')!.value = String(Number(t.toFixed(2)))
    this.root.querySelector<HTMLButtonElement>('#skewUndo')!.disabled = !draft.undo.length || !!this.drag
    this.root.querySelector<HTMLButtonElement>('#skewReset')!.disabled = draft.levels === draft.original || !!this.drag
    this.root.querySelector<HTMLButtonElement>('#skewApply')!.disabled = draft.levels === draft.original || !!this.drag
  }

  private previewEditor() {
    const draft = this.draft!, model = this.model!
    const { env, notes } = draft.levels === draft.original ? { env: model.env, notes: [] }
      : prepareEditedSounding(draft.levels, model.config, model.grid)
    this.showEnvironment(env, model.grid.height)
    this.root.querySelector('#skewLive')!.textContent = L('ПРЕДПРОСМОТР', 'PREVIEW')
    this.root.querySelector('#skewProbe')!.textContent = '—'
    this.root.querySelector('#skewTime')!.textContent = '00:00'
    const adjustment = this.root.querySelector<HTMLElement>('#skewEditAdjustment')!
    adjustment.textContent = notes.join(' ')
    adjustment.hidden = !notes.length
    this.updateEditorControls(); this.draw()
  }

  private beginTemperatureDrag(event: PointerEvent) {
    const draft = this.draft
    if (!draft || this.drag || event.button !== 0) return
    const rect = this.canvas.getBoundingClientRect(), x = event.clientX - rect.left, y = event.clientY - rect.top
    let closest = 18, handle = -1
    draft.handles.forEach((i, k) => {
      const { p, t } = draft.levels[i], hx = temperatureX(t, p / 100, this.box), hy = pressureY(p / 100, this.box)
      if (hx < this.box.left || hx > this.box.right || hy < this.box.top || hy > this.box.bottom) return
      const distance = Math.hypot(x - hx, y - hy)
      if (distance < closest) { closest = distance; handle = k }
    })
    if (handle < 0) return
    event.preventDefault()
    this.canvas.setPointerCapture(event.pointerId)
    this.drag = { id: event.pointerId, x: event.clientX, currentX: event.clientX, handle, before: draft.levels }
    draft.selection = handle
    this.updateEditorControls(); this.draw()
  }

  private updateTemperatureDrag() {
    const drag = this.drag, draft = this.draft
    if (!drag || !draft) return
    const degrees = (drag.currentX - drag.x) * (T_RIGHT - T_LEFT) / (this.box.right - this.box.left)
    draft.levels = editTemperature(drag.before, draft.handles, drag.handle, Math.round(10 * degrees) / 10)
    this.previewEditor()
  }

  private endTemperatureDrag(event: PointerEvent, discard: boolean) {
    const drag = this.drag, draft = this.draft
    if (!drag || drag.id !== event.pointerId || !draft) return
    cancelAnimationFrame(this.editFrame); this.editFrame = 0
    if (discard) draft.levels = drag.before
    else {
      drag.currentX = event.clientX
      this.updateTemperatureDrag()
      if (draft.levels !== drag.before) draft.undo.push(drag.before)
    }
    this.drag = null
    this.previewEditor()
  }

  // Diagram coordinates: y from log pressure, x from temperature plus the 45° skew (one pixel right per pixel up).
  private P(y: number) { const { top, bottom } = this.box; return Math.exp(Math.log(P_TOP) + (y - top) / (bottom - top) * (Math.log(P_BOTTOM) - Math.log(P_TOP))) }
  private T(x: number, y: number) { const { left, right, bottom } = this.box; return T_LEFT + (x - left - (bottom - y)) / (right - left) * (T_RIGHT - T_LEFT) }

  private draw() {
    if (!this.open) return
    this.lastDraw = performance.now()
    // The canvas fills its screen area (absolutely positioned there): size it from the parent.
    const c = this.canvas, host = c.parentElement!, dpr = Math.min(devicePixelRatio, 2), w = host.clientWidth, h = host.clientHeight
    c.style.width = `${w}px`; c.style.height = `${h}px`
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr) }
    this.box = this.paintDiagram(this.ctx, w, h, dpr)
    this.side()
    this.drawHodograph()
    this.drawThetaE()
    this.drawStormDiagnostics()
    if (!this.draft) { this.cursor(); this.chart() }
  }

  private reimaginedPrint() {
    if (!this.root.classList.contains('is-reimagined') || !this.storm) return null
    const pal = instrumentPalette(this.root), storm = this.storm
    return skewPrintContent(this.root,
      (ctx, w, h, scale) => this.paintDiagram(ctx, w, h, scale, true),
      (ctx, w, h) => paintHodograph(ctx, w, h, this.wind, storm, pal),
      (ctx, w, h) => paintThetaE(ctx, w, h, this.thetaProfile, pal))
  }

  private paintDiagram(ctx: CanvasRenderingContext2D, w: number, h: number, dpr: number, paper = false) {
    const pal = instrumentPalette(this.root)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.fillStyle = pal.bg; ctx.fillRect(0, 0, w, h); ctx.font = `11px ${MONO}`
    // Square-ish plot (the 45° skew needs equal scales), wind barbs to its right. On a narrow screen (a phone) the plot
    // takes the whole width: no heights next to the isobars and the barbs close to its edge.
    const narrow = w < 600, probe = !this.draft && this.column.length > 0, margin = paper ? 88 : narrow ? 40 : 56
    const reimagined = this.root.classList.contains('is-reimagined')
    const reserve = narrow ? (probe ? 80 : 50) : reimagined ? (probe ? 120 : 78) : 160
    const size = Math.max(200, Math.min(h - (narrow ? 40 : 50), w - margin - reserve))
    const box = { left: margin, right: margin + size, top: 18, bottom: 18 + size }
    const { left, right, top, bottom } = box, parcel = this.parcels[this.kind]
    const Y = (p: number) => pressureY(p, box), X = (t: number, p: number) => temperatureX(t, p, box)
    ctx.save(); ctx.beginPath(); ctx.rect(left, top, right - left, bottom - top); ctx.clip()
    const line = (pts: { p: number; t: number }[], color: string, width = 1, dash: number[] = []) => {
      ctx.beginPath(); pts.forEach((q, k) => { const x = X(q.t, q.p), y = Y(q.p); if (k) ctx.lineTo(x, y); else ctx.moveTo(x, y) })
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash); ctx.stroke(); ctx.setLineDash([])
    }
    const span = (from: number, to: number, f: (p: number) => number) => { const pts = []; for (let p = from; p >= to; p -= 10) pts.push({ p, t: f(p) }); return pts }
    // Background: isotherms, dry adiabats, pseudo-adiabats, mixing ratio lines.
    for (let t = -120; t <= T_RIGHT; t += 10) line([{ p: P_BOTTOM, t }, { p: P_TOP, t }], t === 0 ? '#668b9c' : pal.grid, t === 0 ? 1.3 : 1)
    for (let th = 250; th <= 470; th += 10) line(span(P_BOTTOM, P_TOP, p => dryAdiabat(th, p)), 'rgba(190,150,115,.48)')
    for (let t0 = -16; t0 <= 36; t0 += 4) line(moistAdiabat(t0), 'rgba(125,190,140,.48)', 1, [4, 4])
    for (const r of MIXING) line(span(P_BOTTOM, 600, p => mixingRatioTemperature(r / 1000, p)), 'rgba(155,185,165,.36)', 1, [1, 3])
    for (const p of ISOBARS) { ctx.strokeStyle = pal.grid; ctx.beginPath(); ctx.moveTo(left, Y(p)); ctx.lineTo(right, Y(p)); ctx.stroke() }
    // CAPE (parcel warmer) and CIN (colder, below the LFC) between the parcel and the environment, by their virtual
    // temperatures, as CAPE is counted (the moisture makes the air lighter: ~1-2 K near the ground in summer).
    if (parcel) for (let k = 0; k + 1 < parcel.path.length; k++) {
      const a = parcel.path[k], b = parcel.path[k + 1], warm = a.tv > a.tvEnv
      const aboveLfc = parcel.pLfc !== null && a.p <= parcel.pLfc && (parcel.pEl === null || a.p > parcel.pEl)
      const belowLfc = parcel.pLfc !== null && a.p > parcel.pLfc
      if (!(warm && aboveLfc) && !(!warm && belowLfc)) continue
      ctx.fillStyle = warm ? 'rgba(232,88,64,.32)' : 'rgba(70,130,220,.32)'
      ctx.beginPath(); ctx.moveTo(X(a.tvEnv, a.p), Y(a.p)); ctx.lineTo(X(a.tv, a.p), Y(a.p)); ctx.lineTo(X(b.tv, b.p), Y(b.p)); ctx.lineTo(X(b.tvEnv, b.p), Y(b.p)); ctx.fill()
    }
    // The model column (thinner), the environment, the parcel.
    if (probe) { line(this.column.map(l => ({ p: l.p, t: l.td })), '#4fc3e6', 1.6); line(this.column.map(l => ({ p: l.p, t: l.t })), '#ffa040', 1.6) }
    if (!this.draft && this.live.time > 0) { line(this.start.map(l => ({ p: l.p, t: l.td })), '#3f8a55', 1.3, [4, 3]); line(this.start.map(l => ({ p: l.p, t: l.t })), '#b04a3f', 1.3, [4, 3]) }
    if (!this.draft && this.showPast) {
      const upto = this.moment >= 0 ? this.moment : this.history.length, shown = this.history.slice(Math.max(1, upto - PAST_SHOWN), upto)
      shown.forEach((h, k) => {
        const a = .25 + .45 * (k + 1) / shown.length, lv = this.levelsOf(h)
        line(lv.map(l => ({ p: l.p, t: l.td })), `rgba(62,207,106,${a * .7})`, 1.2); line(lv.map(l => ({ p: l.p, t: l.t })), `rgba(255,74,61,${a * .7})`, 1.2)
      })
    }
    line(this.env.map(l => ({ p: l.p, t: l.td })), '#3ecf6a', 2.2); line(this.env.map(l => ({ p: l.p, t: l.t })), '#ff4a3d', 2.2)
    // The virtual temperatures, thin and dotted: the environment's beside its temperature, the parcel's beside its path.
    if (parcel) { line(parcel.path.map(q => ({ p: q.p, t: q.tvEnv })), '#ff4a3d', 1, [1, 3]); line(parcel.path.map(q => ({ p: q.p, t: q.tv })), '#e9eef0', 1, [1, 3]) }
    if (parcel) line(parcel.path, '#e9eef0', 1.4, [6, 4])
    if (this.draft) {
      const { levels, handles, selection } = this.draft
      line(levels.map(l => ({ p: l.p / 100, t: l.t })), '#ff9b90', 1.5, [2, 4])
      handles.forEach((i, k) => {
        const { p, t } = levels[i]
        ctx.beginPath(); ctx.arc(X(t, p / 100), Y(p / 100), k === selection ? 6 : 4, 0, 2 * Math.PI)
        ctx.fillStyle = '#ff7769'; ctx.fill(); ctx.strokeStyle = '#ffe8e3'; ctx.lineWidth = 1.25; ctx.stroke()
      })
    }
    ctx.restore()
    ctx.strokeStyle = pal.gridStrong; ctx.lineWidth = 1; ctx.strokeRect(left + .5, top + .5, right - left, bottom - top)
    // Axes: isobar labels with the environment's height, temperatures along the bottom, mixing ratios at 600 hPa.
    ctx.fillStyle = pal.label
    if (paper) ctx.textAlign = 'right'
    for (const p of ISOBARS) {
      const z = this.heightAt(p), y = Y(p)
      ctx.fillText(`${p}`, left - (paper ? 6 : 34), y + 3)
      if (z !== null && !narrow) {
        ctx.fillStyle = paper ? '#81959e' : '#4b6670'
        ctx.fillText(`${z.toFixed(1)}${L('км', 'km')}`, left - (paper ? 38 : 52), y + (paper ? 3 : 15))
        ctx.fillStyle = pal.label
      }
    }
    if (paper) ctx.textAlign = 'start'
    for (let t = T_LEFT; t <= T_RIGHT; t += 10) ctx.fillText(`${t}°`, X(t, P_BOTTOM) - 8, bottom + 13)
    ctx.fillStyle = '#a2b8a8'
    for (const r of MIXING) { const x = X(mixingRatioTemperature(r / 1000, 600), 600); if (x > left && x < right) ctx.fillText(`${r}`, x - 3, Y(600) - 3) }
    // Parcel levels and the 0 °C level, on the right edge.
    const marks: [string, number | null, string][] = parcel ? [['LCL', parcel.pLcl, '#6fb3c9'], ['LFC', parcel.pLfc, '#e0b450'], ['EL', parcel.pEl, '#e07a5f']] : []
    const freezing = this.summary?.freezing ?? null
    if (freezing !== null) marks.push(['0°C', this.pressureAt(freezing), '#3b9fc6'])
    for (const [name, p, color] of marks) {
      if (p === null) continue
      const y = Y(p); ctx.strokeStyle = color; ctx.beginPath(); ctx.moveTo(right - 26, y); ctx.lineTo(right, y); ctx.stroke()
      ctx.fillStyle = color; ctx.fillText(name, right - 28 - ctx.measureText(name).width, y + 3)
    }
    this.barbs(ctx, this.env, right + (narrow ? 26 : 34), '#cfe0e5', box)
    if (probe) this.barbs(ctx, this.column.filter((_, k) => k % 3 === 1), right + (narrow ? 58 : 84), '#ffa040', box)
    ctx.fillStyle = pal.label; ctx.fillText(L('среда', 'env.'), right + (narrow ? 8 : 22), top - 4); if (!this.draft && this.live.time > 0) { ctx.fillStyle = '#b04a3f'; ctx.fillText(L('- - исходная', '- - initial'), left + 6, top + 12) } if (probe) { ctx.fillStyle = '#ffa040'; ctx.fillText(L('зонд', 'probe'), right + (narrow ? 48 : 72), top - 4) }
    if (reimagined && !narrow) {
      const windLeft = right + (probe ? 110 : 67)
      const windRight = Math.min(w - 14, windLeft + 154)
      if (windRight - windLeft >= 96) this.drawWindSpeed(ctx, windLeft, windRight, box)
    }
    return box
  }

  /** Wind speed next to the barbs on the diagram's own pressure axis. */
  private drawWindSpeed(ctx: CanvasRenderingContext2D, left: number, right: number, box: DiagramBox) {
    const { top, bottom } = box
    const pal = instrumentPalette(this.root)
    const speed = this.env.map(({ p, u, v }) => ({ p, value: Math.hypot(u, v) }))
    const step = Math.max(5, Math.ceil(Math.max(...speed.map(q => q.value)) / 15) * 5)
    const x = (v: number) => left + v / (3 * step) * (right - left)
    ctx.strokeStyle = pal.grid; ctx.fillStyle = pal.label; ctx.lineWidth = 1
    ctx.fillText(L('Ветер · м/с', 'Wind · m/s'), left + 4, top - 4)
    for (const p of ISOBARS) {
      const y = pressureY(p, box)
      ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(right, y); ctx.stroke()
    }
    for (let v = 0; v <= 3 * step; v += step) {
      const col = x(v)
      ctx.beginPath(); ctx.moveTo(col, top); ctx.lineTo(col, bottom); ctx.stroke()
      ctx.fillText(String(v), col - 3, bottom + 13)
    }
    ctx.strokeStyle = pal.gridStrong; ctx.strokeRect(left, top, right - left, bottom - top)
    ctx.save(); ctx.beginPath(); ctx.rect(left, top, right - left, bottom - top); ctx.clip()
    ctx.beginPath()
    speed.forEach(({ p, value }, i) => {
      if (i === 0) ctx.moveTo(x(value), pressureY(p, box))
      else ctx.lineTo(x(value), pressureY(p, box))
    })
    ctx.strokeStyle = '#73bdf2'; ctx.lineWidth = 1.6; ctx.stroke(); ctx.restore()
  }

  private drawHodograph() {
    const canvas = this.hodograph, { clientWidth: width, clientHeight: height } = canvas
    if (!this.storm || Math.min(width, height) < 80) return
    const ratio = Math.min(devicePixelRatio, 2), pixelsWide = Math.round(width * ratio), pixelsHigh = Math.round(height * ratio)
    if (this.drawnWind === this.wind && canvas.width === pixelsWide && canvas.height === pixelsHigh) return
    const ctx = canvas.getContext('2d')!
    canvas.width = pixelsWide; canvas.height = pixelsHigh
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    paintHodograph(ctx, width, height, this.wind, this.storm, instrumentPalette(this.root))
    this.drawnWind = this.wind
  }

  /** SHARPpy-style lower diagnostic insets: effective-layer STP reference distribution, PHT guidance and streamwiseness. */
  private drawStormDiagnostics() {
    if (!this.storm || !this.diagnosticEnv || !this.root.classList.contains('is-reimagined')) return
    const paintCanvas = (canvas: HTMLCanvasElement, paint: (ctx: CanvasRenderingContext2D, w: number, h: number) => void) => {
      const w = canvas.clientWidth, h = canvas.clientHeight
      if (w < 80 || h < 80) return
      const dpr = Math.min(devicePixelRatio, 2), pw = Math.round(w * dpr), ph = Math.round(h * dpr)
      if (canvas.width !== pw || canvas.height !== ph) { canvas.width = pw; canvas.height = ph }
      const ctx = canvas.getContext('2d')!
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, w, h)
      paint(ctx, w, h)
    }
    paintCanvas(this.stpCanvas, (ctx, w, h) => {
      const left = 28, right = w - 8, top = 14, bottom = h - 28, ymax = 11
      const y = (v: number) => bottom - v / ymax * (bottom - top)
      ctx.font = `9px ${MONO}`; ctx.textAlign = 'right'; ctx.fillStyle = '#aeb8c2'; ctx.strokeStyle = '#26323c'
      for (let v = 0; v <= 10; v += 2) { ctx.beginPath(); ctx.moveTo(left, y(v)); ctx.lineTo(right, y(v)); ctx.stroke(); ctx.fillText(String(v), left - 5, y(v) + 3) }
      ctx.strokeStyle = '#e34b4b'; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.moveTo(left, y(1)); ctx.lineTo(right, y(1)); ctx.stroke(); ctx.setLineDash([])
      // Published EF-class reference quantiles (upper whisker, Q3, median, Q1, lower whisker); NONTOR is intentionally
      // left unpopulated because the displayed source dataset does not provide a matching non-tornadic distribution.
      const refs = [
        { n: 'EF4+', q: [11, 8.3, 5.3, 2.8, 1.2] }, { n: 'EF3', q: [8.4, 4.5, 2.4, 1, .2] },
        { n: 'EF2', q: [5.6, 3.7, 1.7, .6, 0] }, { n: 'EF1', q: [4.5, 2.6, 1.2, .3, 0] }, { n: 'EF0', q: [3.7, 2, .8, .1, 0] }, { n: 'NONTOR', q: null as number[] | null },
      ]
      const step = (right - left) / refs.length
      refs.forEach((r, i) => {
        const x = left + step * (i + .5)
        if (r.q) {
          const [hi, q3, med, q1, lo] = r.q
          ctx.strokeStyle = '#43c7a2'; ctx.fillStyle = 'rgba(42,180,145,.13)'; ctx.lineWidth = 1.5
          ctx.beginPath(); ctx.moveTo(x, y(hi)); ctx.lineTo(x, y(lo)); ctx.moveTo(x - 5, y(hi)); ctx.lineTo(x + 5, y(hi)); ctx.moveTo(x - 5, y(lo)); ctx.lineTo(x + 5, y(lo)); ctx.stroke()
          ctx.fillRect(x - 9, y(q3), 18, y(q1) - y(q3)); ctx.strokeRect(x - 9, y(q3), 18, y(q1) - y(q3))
          ctx.strokeStyle = '#f0d95a'; ctx.beginPath(); ctx.moveTo(x - 9, y(med)); ctx.lineTo(x + 9, y(med)); ctx.stroke()
        }
        ctx.fillStyle = '#aeb8c2'; ctx.textAlign = 'center'; ctx.fillText(r.n, x, h - 9)
      })
      const current = this.storm!.stpEffective
      if (Number.isFinite(current)) { ctx.strokeStyle = '#ff4b4b'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(left, y(Math.max(0, Math.min(ymax, current)))); ctx.lineTo(right, y(Math.max(0, Math.min(ymax, current)))); ctx.stroke(); ctx.fillStyle = '#ff7777'; ctx.textAlign = 'left'; ctx.fillText(`STPE ${current.toFixed(1)}`, left + 4, Math.max(10, y(current) - 4)) }
      ctx.fillStyle = '#aeb8c2'; ctx.textAlign = 'left'; ctx.fillText('STP', 3, 10)
    })
    paintCanvas(this.streamCanvas, (ctx, w, h) => {
      const env = this.diagnosticEnv!, [cu, cv] = this.storm!.rightMover
      const left = 30, right = w - 8, top = 12, bottom = h - 24, x = (v: number) => left + (v + 100) / 200 * (right - left), y = (z: number) => bottom - z / 6 * (bottom - top)
      ctx.font = `9px ${MONO}`; ctx.strokeStyle = '#26323c'; ctx.fillStyle = '#aeb8c2'; ctx.textAlign = 'right'
      for (let z = 0; z <= 6; z++) { ctx.beginPath(); ctx.moveTo(left, y(z)); ctx.lineTo(right, y(z)); ctx.stroke(); ctx.fillText(String(z), left - 5, y(z) + 3) }
      ctx.textAlign = 'center'; ctx.fillText('−100', x(-100), h - 8); ctx.fillText('0', x(0), h - 8); ctx.fillText('+100 %', x(100), h - 8)
      let previous: { z: number; value: number } | null = null
      for (let z = 100; z <= 6000; z += 100) {
        const [u0, v0] = env.windUV(Math.max(0, z - 50)), [u1, v1] = env.windUV(z + 50), [u, v] = env.windUV(z)
        const du = (u1 - u0) / 100, dv = (v1 - v0) / 100, omU = -dv, omV = du, om = Math.hypot(omU, omV), srU = u - cu, srV = v - cv, sr = Math.hypot(srU, srV)
        if (om < 1e-6 || sr < .1) { previous = null; continue }
        const value = Math.max(-100, Math.min(100, (omU * srU + omV * srV) / (om * sr) * 100))
        if (previous) {
          ctx.beginPath(); ctx.moveTo(x(0), y(previous.z / 1000)); ctx.lineTo(x(previous.value), y(previous.z / 1000)); ctx.lineTo(x(value), y(z / 1000)); ctx.lineTo(x(0), y(z / 1000)); ctx.closePath()
          ctx.fillStyle = value >= 0 ? 'rgba(230,55,55,.48)' : 'rgba(65,125,235,.48)'; ctx.fill()
          ctx.strokeStyle = value >= 0 ? '#f05a55' : '#5d9bff'; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(x(previous.value), y(previous.z / 1000)); ctx.lineTo(x(value), y(z / 1000)); ctx.stroke()
        }
        previous = { z, value }
      }
      ctx.fillStyle = '#aeb8c2'; ctx.textAlign = 'left'; ctx.fillText('AGL km', 3, 10)
    })
    const s = this.storm!, p = this.parcels.ml
    const stp = s.stpEffective, lcl = (p?.lcl ?? 99) * 1000
    const hazard = !s.effective || s.effective.base > 0 ? 'NONE' : stp >= 3 && s.srh01 >= 200 && lcl <= 1000 ? 'PDS TOR' : stp >= 1 ? 'TOR' : stp >= .5 ? 'MRGL TOR' : s.scp >= 1 && s.shear06 >= 20 ? 'SVR' : s.scp >= .5 ? 'MRGL SVR' : 'NONE'
    const box = this.root.querySelector<HTMLElement>('#skewHazard')!
    box.textContent = hazard
    box.style.color = hazard === 'PDS TOR' ? '#d38cff' : hazard.includes('TOR') ? '#ff7777' : hazard.includes('SVR') ? '#f2d45c' : '#f2d45c'
    const caption = this.root.querySelector<HTMLElement>('#skewStpCaption')!
    caption.textContent = L(`STPE сейчас: ${stp.toFixed(1)} · EF-квантили — справочная выборка, NONTOR без распределения.`, `Current STPE: ${stp.toFixed(1)} · EF quantiles are reference climatology; NONTOR distribution unavailable.`)
  }

  private drawThetaE() {
    const canvas = this.thetaCanvas, { clientWidth: width, clientHeight: height } = canvas
    if (width < 80 || height < 80) return
    const ratio = Math.min(devicePixelRatio, 2), pixelsWide = Math.round(width * ratio), pixelsHigh = Math.round(height * ratio)
    if (this.drawnTheta === this.thetaProfile && canvas.width === pixelsWide && canvas.height === pixelsHigh) return
    const ctx = canvas.getContext('2d')!
    canvas.width = pixelsWide; canvas.height = pixelsHigh
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
    paintThetaE(ctx, width, height, this.thetaProfile, instrumentPalette(this.root))
    this.drawnTheta = this.thetaProfile
  }

  /** ML CAPE and CIN of the kept soundings and now, against model time; the moment shown marked. */
  private chart() {
    const c = this.root.querySelector('#skewChart') as HTMLCanvasElement, ctx = c.getContext('2d')!, dpr = Math.min(devicePixelRatio, 2)
    const w = c.clientWidth || 260, h = 120
    if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr) }
    const pal = instrumentPalette(this.root)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.fillStyle = pal.bg; ctx.fillRect(0, 0, w, h); ctx.font = `10px ${MONO}`
    const now = this.liveMl ? { time: this.live.time, ml: this.liveMl } : null
    const pts = [...this.history.map(e => ({ time: e.time, ml: e.indices.ml })), ...(now ? [now] : [])]
    const idx = this.root.querySelector('#skewMomentIdx') as HTMLElement
    if (pts.length < 2) { ctx.fillStyle = pal.label; ctx.fillText(L('копится: раз в 10 мин модели', 'building: every 10 model min'), 6, h / 2); idx.innerHTML = ''; return }
    const t1 = Math.max(60, pts[pts.length - 1].time), top = Math.max(100, ...pts.map(p => p.ml.cape)), bottom = -Math.max(50, ...pts.map(p => p.ml.cin))
    const L0 = 34, R0 = w - 6, T0 = 8, B0 = h - 16
    const X = (t: number) => L0 + (R0 - L0) * t / t1, Y = (v: number) => T0 + (B0 - T0) * (top - v) / (top - bottom)
    ctx.strokeStyle = pal.grid; ctx.beginPath(); ctx.moveTo(L0, Y(0)); ctx.lineTo(R0, Y(0)); ctx.stroke()
    ctx.fillStyle = pal.label; ctx.fillText(String(Math.round(top)), 2, T0 + 8); ctx.fillText('0', 2, Y(0) + 3)
    if (B0 - Y(0) > 14) ctx.fillText(`−${Math.round(-bottom)}`, 2, B0)
    ctx.fillText(L('мин', 'min'), R0 - 18, h - 3); ctx.fillText(String(Math.round(t1 / 60)), R0 - 40, h - 3)
    const plot = (f: (p: typeof pts[0]) => number, color: string) => { ctx.strokeStyle = color; ctx.lineWidth = 1.6; ctx.beginPath(); pts.forEach((p, k) => { const x = X(p.time), y = Y(f(p)); if (k) ctx.lineTo(x, y); else ctx.moveTo(x, y) }); ctx.stroke() }
    plot(p => p.ml.cape, '#ff4a3d'); plot(p => -p.ml.cin, '#4f8fe0')
    const sel = this.moment >= 0 ? pts[this.moment] : pts[pts.length - 1]
    ctx.strokeStyle = pal.label; ctx.setLineDash([2, 2]); ctx.beginPath(); ctx.moveTo(X(sel.time), T0); ctx.lineTo(X(sel.time), B0); ctx.stroke(); ctx.setLineDash([])
    const first = pts[0].ml
    idx.innerHTML = readings([['ML CAPE', `${sel.ml.cape.toFixed(0)} ${L('Дж/кг', 'J/kg')} (${L('было', 'was')} ${first.cape.toFixed(0)})`], ['ML CIN', `${sel.ml.cin.toFixed(0)} ${L('Дж/кг', 'J/kg')} (${L('было', 'was')} ${first.cin.toFixed(0)})`], ['LCL', sel.ml.lcl === null ? '—' : `${sel.ml.lcl.toFixed(2)} ${L('км', 'km')}`]])
  }

  /** Wind barbs every 50 hPa along x: full barb 5 m/s, half 2.5, pennant 25. The staff points where the wind comes from. */
  private barbs(ctx: CanvasRenderingContext2D, levels: SkewLevel[], x: number, color: string, box: DiagramBox) {
    ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = 1.2
    let last = Infinity
    for (const l of levels) {
      if (l.p > P_BOTTOM || l.p < P_TOP || last - l.p < 45) continue
      last = l.p
      const y = pressureY(l.p, box), speed = Math.hypot(l.u, l.v)
      if (speed < 1.25) { ctx.beginPath(); ctx.arc(x, y, 3, 0, Math.PI * 2); ctx.stroke(); continue }
      // Unit vector towards where the wind comes from (screen y grows downwards).
      const ux = -l.u / speed, uy = l.v / speed, len = 26, tx = x + ux * len, ty = y + uy * len, px = -uy, py = ux
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(tx, ty); ctx.stroke()
      let rest = Math.round(speed / 2.5) * 2.5, pos = 0
      const at = (d: number) => [tx - ux * d, ty - uy * d]
      while (rest >= 25) { const [ax, ay] = at(pos), [bx, by] = at(pos + 6); ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(ax + px * 10, ay + py * 10); ctx.lineTo(bx, by); ctx.fill(); pos += 8; rest -= 25 }
      while (rest >= 5) { const [ax, ay] = at(pos); ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(ax + px * 10 + ux * 4, ay + py * 10 + uy * 4); ctx.stroke(); pos += 4; rest -= 5 }
      if (rest >= 2.5) { const [ax, ay] = at(pos === 0 ? 4 : pos); ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(ax + px * 5 + ux * 2, ay + py * 5 + uy * 2); ctx.stroke() }
    }
  }

  /** Height (km) of pressure p (hPa) in the environment, from its levels; null outside them. */
  private heightAt(p: number) {
    const e = this.env
    for (let k = 1; k < e.length; k++) if (e[k].p <= p) { const a = e[k - 1], b = e[k], f = Math.log(a.p / p) / Math.log(a.p / b.p); return a.z + (b.z - a.z) * f }
    return null
  }

  private pressureAt(z: number) {
    const e = this.env
    for (let k = 1; k < e.length; k++) if (e[k].z >= z) { const a = e[k - 1], b = e[k], f = (z - a.z) / (b.z - a.z); return Math.exp(Math.log(a.p) + (Math.log(b.p) - Math.log(a.p)) * f) }
    return null
  }

  private cursor() {
    const out = this.root.querySelector('#skewCursor') as HTMLElement, hv = this.hover, { left, right, top, bottom } = this.box
    if (!hv || hv.x < left || hv.x > right || hv.y < top || hv.y > bottom) { out.innerHTML = readings([[L('курсор', 'cursor'), L('наведите на диаграмму', 'hover over the diagram')]]); return }
    const p = this.P(hv.y), t = this.T(hv.x, hv.y), z = this.heightAt(p), theta = (t + 273.15) * (1000 / p) ** .2857
    const ctx = this.ctx; ctx.strokeStyle = '#2f7d86'; ctx.setLineDash([2, 3]); ctx.beginPath(); ctx.moveTo(left, hv.y); ctx.lineTo(right, hv.y); ctx.stroke(); ctx.setLineDash([])
    const env = this.env.find(l => l.p <= p)
    out.innerHTML = readings([['p', `${p.toFixed(0)} ${L('гПа', 'hPa')}${z !== null ? ` · ${z.toFixed(2)} ${L('км', 'km')}` : ''}`], ['T', `${t.toFixed(1)}° · θ ${theta.toFixed(1)} K`],
      ...(env ? [[L('среда', 'environment'), `${env.t.toFixed(1)}° / Td ${env.td.toFixed(1)}°`], [L('ветер', 'wind'), `${Math.hypot(env.u, env.v).toFixed(0)} ${L('м/с', 'm/s')}`]] as [string, string][] : [])])
  }

  private side() {
    const p = this.parcels[this.kind], s = this.summary
    const km = (z: number | null, pr: number | null) => z === null ? '—' : `${z.toFixed(1)} ${L('км', 'km')} · ${pr!.toFixed(0)} ${L('гПа', 'hPa')}`
    if (p) (this.root.querySelector('#skewParcel') as HTMLElement).innerHTML = `<dl class="kv">${readings([['LI', p.li === null ? '—' : `${p.li.toFixed(1)} K`], ...(p.start > 0 ? [[L('старт', 'start'), `${p.start.toFixed(1)} ${L('км', 'km')}`] as [string, string]] : []), ['LCL', km(p.lcl, p.pLcl)], ['LFC', km(p.lfc, p.pLfc)], ['EL', km(p.el, p.pEl)]])}</dl>`
    const shownLive = this.shown, live = shownLive.time <= 0 ? L('исходная (расчёт ещё не шёл)', 'initial (the run has not started)') : shownLive.all ? L('вся область: столбцов без облаков и оттока меньше 5 %', 'the whole domain: fewer than 5 % of the columns are free of cloud and outflow') : L(`модель ${shownLive === this.live ? 'сейчас' : 'в выбранный момент'}, ${Math.round(shownLive.quiet * 100)} % области без облаков и оттока`, `the model ${shownLive === this.live ? 'now' : 'at the moment chosen'}, ${Math.round(shownLive.quiet * 100)} % of the domain free of cloud and outflow`)
    if (s && this.storm) (this.root.querySelector('#skewEnv') as HTMLElement).innerHTML = `<span class="t-caption">${this.draft ? L('предпросмотр начальной среды', 'initial environment preview') : live}</span><dl class="kv">${readings([
      [L('влагосодержание', 'precipitable water'), `${s.pw.toFixed(0)} ${L('мм', 'mm')}`], [L('γ 0–3 км', 'γ 0–3 km'), `${s.lapse03.toFixed(1)} ${L('K/км', 'K/km')}`], [L('γ 700–500 гПа', 'γ 700–500 hPa'), `${s.lapse75.toFixed(1)} ${L('K/км', 'K/km')}`],
      ['0 °C', s.freezing === null ? '—' : `${s.freezing.toFixed(1)} ${L('км', 'km')}`], ['DCAPE', `${this.dcape.toFixed(0)} ${L('Дж/кг', 'J/kg')}`], ['ECAPE (MU)', `${this.storm.ecape.ecape.toFixed(0)} ${L('Дж/кг', 'J/kg')}`],
      ...(this.root.classList.contains('is-reimagined') ? [] : [['SHIP', this.storm.ship.toFixed(1)] as [string, string]]),
    ])}</dl>`
  }
}
