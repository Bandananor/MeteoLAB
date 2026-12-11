import { L } from '../i18n'
// Radar colour palettes: the built-in ones of every product, the user's own (kept in the browser), and the .pal text
// format the hobby radar programs (GRLevelX and its followers) use and their users share: one stop per line,
// "Color: value R G B [R G B]" (a gradient from this stop, to the second colour or to the next stop's colour),
// "SolidColor: value R G B" (one colour up to the next stop), Color4 / SolidColor4 with an alpha, "Product:", "Units:",
// "Scale:" and "Offset:" (file value = value x Scale + Offset), comments after ";".

/** Palette kinds for reflectivity, radial velocity, spectral width, polarimetry, DMRL-C shear/turbulence diagnostics and volume products. */
export type PaletteKind = 'Z' | 'V' | 'W' | 'PHIDP' | 'SHEAR' | 'TURB' | 'NROT' | 'ZDR' | 'RHO' | 'KDP' | 'VIL' | 'ET' | 'MESH' | 'R'
export type RGB = readonly [number, number, number]
/** A stop: from `value` up, `color` (null: transparent); `solid` holds it to the next stop, otherwise it blends to `to` or to the next stop's colour. */
export interface Stop { value: number; color: RGB | null; to?: RGB | null; solid?: boolean }
export interface Palette { id: string; name: string; kind: PaletteKind; stops: Stop[]; builtin?: boolean }

/**
 * Each kind's units, the range of its colour lookup (wide enough for imported palettes), the .pal product codes it
 * accepts (the first is written on export) and what it shows below the first stop: nothing, or the first colour
 * (velocity: every echo has some speed).
 */
export const KINDS: Record<PaletteKind, { label: string; units: string; palUnits: string; min: number; max: number; codes: string[]; clampBelow: boolean; digits: number }> = {
  Z: { label: L('Отражаемость (Z, CR)', 'Reflectivity (Z, CR)'), units: 'dBZ', palUnits: 'DBZ', min: -30, max: 90, codes: ['BR', 'CR', 'REF', 'DBZ', 'Z'], clampBelow: false, digits: 0 },
  V: { label: L('Скорость (V, SRV)', 'Velocity (V, SRV)'), units: L('м/с', 'm/s'), palUnits: 'MPS', min: -90, max: 90, codes: ['BV', 'SRV', 'VEL', 'V', 'SR'], clampBelow: true, digits: 0 },
  W: { label: L('Ширина спектра (W)', 'Spectrum width (W)'), units: L('м/с', 'm/s'), palUnits: 'MPS', min: 0, max: 20, codes: ['SW', 'WIDTH', 'W'], clampBelow: false, digits: 1 },
  PHIDP: { label: 'ΦDP', units: '°', palUnits: 'DEG', min: 0, max: 360, codes: ['PHIDP', 'PHI'], clampBelow: false, digits: 0 },
  SHEAR: { label: L('Сдвиг ветра 0–1 км', '0–1 km wind shear'), units: L('м/с', 'm/s'), palUnits: 'MPS', min: 0, max: 40, codes: ['SHEAR'], clampBelow: false, digits: 1 },
  TURB: { label: L('Турбулентность Kₘ', 'Turbulence Kₘ'), units: 'm²/s', palUnits: 'M2/S', min: 0, max: 500, codes: ['TURB', 'KM'], clampBelow: false, digits: 0 },
  NROT: { label: 'NROT · Normalized Rotation', units: '', palUnits: 'NONE', min: -5, max: 5, codes: ['NROT', 'ROT'], clampBelow: false, digits: 2 },
  ZDR: { label: 'ZDR', units: L('дБ', 'dB'), palUnits: 'DB', min: -6, max: 10, codes: ['ZDR', 'DR'], clampBelow: false, digits: 1 },
  RHO: { label: 'ρhv (RHO, CC)', units: '', palUnits: 'NONE', min: 0, max: 1.1, codes: ['CC', 'RHO', 'RHOHV', 'PHV'], clampBelow: false, digits: 2 },
  KDP: { label: 'KDP', units: L('°/км', '°/km'), palUnits: 'DEG/KM', min: -4, max: 12, codes: ['KDP', 'KD'], clampBelow: false, digits: 1 },
  VIL: { label: 'VIL', units: L('кг/м²', 'kg/m²'), palUnits: 'KG/M2', min: 0, max: 100, codes: ['VIL', 'DVL'], clampBelow: false, digits: 0 },
  ET: { label: L('Высота эха (ET)', 'Echo tops (ET)'), units: L('км', 'km'), palUnits: 'KM', min: 0, max: 25, codes: ['ET', 'EET'], clampBelow: false, digits: 1 },
  MESH: { label: L('Размер града (MESH)', 'Hail size (MESH)'), units: L('мм', 'mm'), palUnits: 'MM', min: 0, max: 120, codes: ['MESH', 'HAIL'], clampBelow: false, digits: 0 },
  R: { label: L('Интенсивность осадков (R)', 'Rain rate (R)'), units: L('мм/ч', 'mm/h'), palUnits: 'MM/H', min: 0, max: 300, codes: ['R', 'RR', 'RATE', 'PRECIP'], clampBelow: false, digits: 1 },
}

const hex = (h: string): RGB => [1, 3, 5].map(k => parseInt(h.slice(k, k + 2), 16)) as unknown as RGB
const steps = (pairs: [number, string][]): Stop[] => pairs.map(([value, c]) => ({ value, color: hex(c), solid: true }))
const smooth = (pairs: [number, string][]): Stop[] => pairs.map(([value, c]) => ({ value, color: hex(c) }))
/** Viridis (perceptually uniform, readable with colour blindness) spread from a to b. */
const VIRIDIS = ['#440154', '#414487', '#2a788e', '#22a884', '#7ad151', '#fde725']
const viridis = (a: number, b: number, top?: string): Stop[] => [...VIRIDIS, ...(top ? [top] : [])].map((c, i, all) => ({ value: a + (b - a) * i / (all.length - 1), color: hex(c) }))

export const BUILTIN: Palette[] = ([
  { id: 'z-nws', name: L('NWS (классическая)', 'NWS (classic)'), kind: 'Z', stops: steps([[5, '#04e9e7'], [10, '#019ff4'], [15, '#0300f4'], [20, '#02fd02'], [25, '#01c501'], [30, '#008e00'], [35, '#fdf802'], [40, '#e5bc00'], [45, '#fd9500'], [50, '#fd0000'], [55, '#d40000'], [60, '#bc0000'], [65, '#f800fd'], [70, '#9854c6'], [75, '#fdfdfd']]) },
  { id: 'z-dark', name: L('Тёмная плавная', 'Dark smooth'), kind: 'Z', stops: smooth([[5, '#27384a'], [15, '#3b6e96'], [20, '#2f9e5c'], [30, '#1a6b2c'], [35, '#e3d63a'], [45, '#ef8c1f'], [50, '#d9302b'], [60, '#8c0f30'], [65, '#e36ae0'], [70, '#9a62d8'], [75, '#ffffff']]) },
  { id: 'z-cvd', name: L('Для дальтоников (viridis)', 'Colour-blind friendly (viridis)'), kind: 'Z', stops: viridis(5, 65, '#ffffff') },
  { id: 'v-classic', name: L('Зелёный / красный', 'Green / red'), kind: 'V', stops: steps([[-40, '#00ffa6'], [-35, '#00e676'], [-30, '#00c85a'], [-25, '#00a845'], [-20, '#008c37'], [-15, '#00702b'], [-10, '#005521'], [-5, '#3d4f42'], [0, '#5a4646'], [5, '#701f1f'], [10, '#8c2424'], [15, '#aa2b2b'], [20, '#c83434'], [25, '#e54242'], [30, '#ff6060'], [35, '#ffa0a0']]) },
  { id: 'v-smooth', name: L('Плавная', 'Smooth'), kind: 'V', stops: smooth([[-40, '#b4ffd8'], [-25, '#13d36a'], [-10, '#0b6b34'], [-1, '#4a5a50'], [1, '#5c4646'], [10, '#8a1f24'], [25, '#e8393f'], [40, '#ffc4c4']]) },
  { id: 'v-cvd', name: L('Для дальтоников (синий / оранжевый)', 'Colour-blind friendly (blue / orange)'), kind: 'V', stops: smooth([[-40, '#c6dbef'], [-25, '#4292c6'], [-10, '#08306b'], [-1, '#4d4d4d'], [1, '#4d4d4d'], [10, '#7f2704'], [25, '#f16913'], [40, '#fdd0a2']]) },
  { id: 'zdr-classic', name: L('Классическая', 'Classic'), kind: 'ZDR', stops: smooth([[-2, '#3b3b8f'], [0, '#9b9b9b'], [.5, '#4ca7d8'], [1, '#2aa64a'], [1.5, '#a8d82a'], [2, '#f2e33a'], [3, '#f39b2a'], [4, '#e0302a'], [5, '#d22ad8'], [6, '#ffffff']]) },
  { id: 'zdr-cvd', name: L('Для дальтоников (viridis)', 'Colour-blind friendly (viridis)'), kind: 'ZDR', stops: viridis(-1, 5, '#ffffff') },
  { id: 'rho-classic', name: L('Классическая', 'Classic'), kind: 'RHO', stops: smooth([[.7, '#1b1b70'], [.8, '#3a6ad8'], [.85, '#2ab0c8'], [.9, '#46be4a'], [.93, '#dcd82a'], [.95, '#f0a02a'], [.97, '#e0302a'], [.99, '#a0206a'], [1, '#f2d2f2'], [1.05, '#ffffff']]) },
  { id: 'rho-cvd', name: L('Для дальтоников (viridis)', 'Colour-blind friendly (viridis)'), kind: 'RHO', stops: viridis(.7, 1, '#ffffff') },
  { id: 'kdp-classic', name: L('Классическая', 'Classic'), kind: 'KDP', stops: smooth([[-1, '#555555'], [0, '#9b9b9b'], [.5, '#4ca7d8'], [1, '#2aa64a'], [2, '#f2e33a'], [3, '#f39b2a'], [4, '#e0302a'], [6, '#d22ad8']]) },
  { id: 'kdp-cvd', name: L('Для дальтоников (viridis)', 'Colour-blind friendly (viridis)'), kind: 'KDP', stops: viridis(-.5, 5) },
  { id: 'w-spectrum', name: L('Ширина спектра', 'Spectrum width'), kind: 'W', stops: smooth([[0, '#253494'], [1, '#2c7fb8'], [2, '#41b6c4'], [4, '#a1dab4'], [6, '#ffffb2'], [9, '#fecc5c'], [13, '#fd8d3c'], [18, '#e31a1c']]) },
  { id: 'phidp-classic', name: L('Дифференциальная фаза', 'Differential phase'), kind: 'PHIDP', stops: smooth([[0, '#253494'], [30, '#2c7fb8'], [60, '#41b6c4'], [100, '#a1dab4'], [150, '#ffffb2'], [210, '#fecc5c'], [280, '#fd8d3c'], [360, '#bd0026']]) },
  { id: 'shear-classic', name: L('Сдвиг ветра', 'Wind shear'), kind: 'SHEAR', stops: smooth([[0, '#313695'], [5, '#74add1'], [10, '#abd9e9'], [15, '#ffffbf'], [20, '#fdae61'], [30, '#f46d43'], [40, '#a50026']]) },
  { id: 'turb-classic', name: L('Турбулентность Kₘ', 'Turbulence Kₘ'), kind: 'TURB', stops: smooth([[0, '#313695'], [25, '#74add1'], [50, '#abd9e9'], [100, '#ffffbf'], [200, '#fdae61'], [350, '#f46d43'], [500, '#a50026']]) },
  { id: 'nrot-classic', name: 'NROT · Rotation', kind: 'NROT', stops: smooth([[-5, '#2166ac'], [-2.5, '#67a9cf'], [-1, '#d1e5f0'], [-0.5, '#f7f7f7'], [0, '#f7f7f7'], [0.5, '#fddbc7'], [1, '#ef8a62'], [2.5, '#d6604d'], [5, '#b2182b']]) },
  { id: 'vil-classic', name: L('Классическая', 'Classic'), kind: 'VIL', stops: smooth([[5, '#3b6e96'], [10, '#2f9e5c'], [20, '#e3d63a'], [35, '#ef8c1f'], [50, '#d7301f'], [65, '#c51b8a'], [80, '#ffffff']]) },
  { id: 'vil-cvd', name: L('Для дальтоников (viridis)', 'Colour-blind friendly (viridis)'), kind: 'VIL', stops: viridis(1, 70, '#ffffff') },
  { id: 'et-classic', name: L('Классическая', 'Classic'), kind: 'ET', stops: smooth([[1, '#3b5878'], [3, '#3b6e96'], [6, '#2f9e5c'], [9, '#e3d63a'], [12, '#ef8c1f'], [15, '#d7301f'], [17, '#c51b8a'], [19, '#ffffff']]) },
  { id: 'mesh-classic', name: L('Классическая', 'Classic'), kind: 'MESH', stops: smooth([[5, '#2f9e5c'], [13, '#a8d82a'], [19, '#e3d63a'], [25, '#ef8c1f'], [38, '#d7301f'], [51, '#c51b8a'], [76, '#ffffff']]) },
  { id: 'mesh-cvd', name: L('Для дальтоников (viridis)', 'Colour-blind friendly (viridis)'), kind: 'MESH', stops: viridis(5, 75, '#ffffff') },
  { id: 'et-cvd', name: L('Для дальтоников (viridis)', 'Colour-blind friendly (viridis)'), kind: 'ET', stops: viridis(1, 18, '#ffffff') },
  // Russian radar networks' palettes, as their users share them (.pal files sent to the project, 07.11.2026).
  { id: 'v-iram', name: L('ИРАМ', 'IRAM'), kind: 'V', stops: smooth([[-30, '#000082'], [-27, '#0000c8'], [-25, '#0000ff'], [-23, '#003cff'], [-21, '#0078ff'], [-19, '#00aaff'], [-17, '#00d2ff'], [-15, '#00ffff'], [-13, '#50ffff'], [-11, '#82ffff'], [-9, '#aaffff'], [-7, '#c8ffff'], [-5, '#e1ffff'], [-3, '#f0ffff'], [-1, '#ffffff'], [1, '#ffffff'], [3, '#ffffdc'], [5, '#ffffa0'], [7, '#ffff00'], [9, '#ffdc00'], [11, '#ffb400'], [13, '#ff8200'], [15, '#ff5000'], [17, '#ff0000'], [19, '#eb0000'], [21, '#d20000'], [23, '#be0000'], [25, '#aa0000'], [27, '#8c0000'], [29, '#6e0000'], [31, '#500000']]) },
  { id: 'v-hydromet', name: L('Гидрометцентр', 'Hydrometcentre'), kind: 'V', stops: smooth([[-50, '#a4fef8'], [-40, '#4c8568'], [-30, '#2d5836'], [-25, '#5ba960'], [-20, '#51bd42'], [-15, '#4dff4f'], [-10, '#95fe97'], [-5, '#7ca287'], [-1, '#b9f3ce'], [0, '#ffffff'], [1, '#ff00d0'], [5, '#7f005d'], [10, '#700047'], [15, '#660000'], [20, '#a32424'], [25, '#b94141'], [30, '#ea3e3e'], [40, '#fd8181'], [50, '#feb4b4']]) },
  { id: 'et-meteorad', name: L('МЕТЕОРАД (ВГО)', 'METEORAD (echo tops)'), kind: 'ET', stops: steps([[0.1, '#73ffa6'], [0.2, '#00fa81'], [0.5, '#38c692'], [1, '#499a6d'], [2, '#6e9d82'], [3, '#2b4536'], [4, '#86fff3'], [5, '#29a9c7'], [6, '#084bff'], [7, '#003a70'], [8, '#e4d900'], [9, '#ffa100'], [10, '#ff0000'], [11, '#8c0d00'], [12, '#30c300'], [13, '#154200'], [14, '#c30073'], [15, '#ff00a8'], [16, '#ff67cb']]) },
  // The DMRL-C rain rate's classes, as sent to the project 18.11.2026 (one colour per class).
  { id: 'r-dmrl', name: L('ДМРЛ-С', 'DMRL-C'), kind: 'R', stops: steps([[0.1, '#949494'], [0.3, '#595959'], [0.5, '#0071b8'], [1, '#022388'], [3, '#c4c700'], [5, '#a0cc00'], [7, '#d4a625'], [10, '#b38300'], [20, '#c74600'], [30, '#62ea7d'], [50, '#00b825'], [100, '#e8a6c9'], [120, '#a5318c']]) },
  { id: 'r-cvd', name: L('Для дальтоников (viridis)', 'Colour-blind friendly (viridis)'), kind: 'R', stops: viridis(.1, 100, '#ffffff') },
  { id: 'et-iram', name: L('ИРАМ (ВГО)', 'IRAM (echo tops)'), kind: 'ET', stops: steps([[0.5, '#000080'], [1, '#0000c8'], [1.5, '#0032ff'], [2, '#0064ff'], [2.5, '#0096ff'], [3, '#00c8ff'], [3.5, '#00ffff'], [4, '#64ffff'], [4.5, '#96ffff'], [5, '#c8ffff'], [5.5, '#ffffff'], [6, '#ffffdc'], [6.5, '#ffffb4'], [7, '#ffff64'], [7.5, '#ffff00'], [8, '#ffdc00'], [8.5, '#ffb400'], [9, '#ff8c00'], [9.5, '#ff6400'], [10, '#ff3c00'], [10.5, '#ff0000'], [11, '#dc0000'], [11.5, '#be0000'], [12, '#a00000'], [12.5, '#820000'], [13, '#640000'], [13.5, '#500000'], [14, '#3c0000'], [14.5, '#280000'], [15, '#1e0000'], [15.1, '#140000']]) },
] as Palette[]).map(p => ({ ...p, builtin: true }))

const sorted = (stops: readonly Stop[]) => [...stops].sort((a, b) => a.value - b.value)

/** The colour of value v (null: transparent), [r, g, b, alpha 0-255]. */
export function colorAt(palette: Palette, v: number): [number, number, number, number] | null {
  const stops = sorted(palette.stops)
  if (!stops.length || Number.isNaN(v)) return null
  let k = -1
  while (k + 1 < stops.length && stops[k + 1].value <= v) k++
  if (k < 0) { if (!KINDS[palette.kind].clampBelow || !stops[0].color) return null; return [...stops[0].color, 255] }
  const s = stops[k], next = stops[k + 1]
  if (!s.color) return null
  const target = s.to !== undefined ? s.to : next?.color
  if (s.solid || !next || !target) return [...s.color, 255]
  const f = (v - s.value) / (next.value - s.value)
  return [0, 1, 2].map(j => Math.round(s.color![j] + (target[j] - s.color![j]) * f)).concat(255) as [number, number, number, number]
}

/** Entries of a colour lookup over its kind's range. */
export const LUT_SIZE = 1024

/** RGBA lookup of LUT_SIZE entries over KINDS[kind].min..max (alpha 0: transparent). */
export function lookup(palette: Palette) {
  const { min, max } = KINDS[palette.kind], out = new Uint8ClampedArray(LUT_SIZE * 4)
  for (let k = 0; k < LUT_SIZE; k++) { const c = colorAt(palette, min + (max - min) * (k + .5) / LUT_SIZE); if (c) out.set(c, k * 4) }
  return out
}

/** Index into a lookup of `kind` for value v, or -1 for NaN. */
export function lutIndex(kind: PaletteKind, v: number) {
  if (Number.isNaN(v)) return -1
  const { min, max } = KINDS[kind]
  return Math.max(0, Math.min(LUT_SIZE - 1, Math.floor((v - min) / (max - min) * LUT_SIZE)))
}

/** The range the palette's stops cover (for its colour bar). */
export function extent(palette: Palette): [number, number] {
  const values = palette.stops.map(s => s.value), { min, max } = KINDS[palette.kind]
  if (values.length < 2) return [min, max]
  return [Math.min(...values), Math.max(...values)]
}

/** A CSS gradient of the palette over [a, b] (steps stay sharp: two colours at each step's edge). */
export function cssGradient(palette: Palette, [a, b] = extent(palette)) {
  const parts: string[] = [], n = 120, css = (c: ReturnType<typeof colorAt>) => c ? `rgb(${c[0]} ${c[1]} ${c[2]})` : 'transparent'
  for (let k = 0; k <= n; k++) { const v = a + (b - a) * k / n; parts.push(`${css(colorAt(palette, Math.min(v, b - 1e-9 * Math.abs(b - a))))} ${(k / n * 100).toFixed(2)}%`) }
  return `linear-gradient(90deg, ${parts.join(', ')})`
}

/** Tick values for a colour bar over [a, b]: the finest "nice" step (1, 2, 2.5, 5 x 10^n) giving at most 7 ticks. */
export function ticks([a, b]: [number, number]) {
  const base = 10 ** (Math.floor(Math.log10(b - a)) - 1)
  for (const step of [1, 2, 2.5, 5, 10, 20, 25, 50, 100].map(m => m * base)) {
    const out: number[] = []
    for (let k = Math.ceil(a / step - 1e-9); k * step <= b + 1e-9; k++) out.push(+(k * step).toPrecision(12))
    if (out.length <= 7) return out
  }
  return [a, b]
}

/** Reads a .pal file; throws an Error with a message for the user if it has no colours. `kind` is the fallback product. */
export function parsePal(text: string, fallback: PaletteKind, name = L('Импорт', 'Import')): Omit<Palette, 'id'> {
  let kind: PaletteKind = fallback, scale = 1, offset = 0, units = ''
  const raw: { value: number; color: RGB | null; to?: RGB | null; solid: boolean }[] = []
  const rgb = (n: number[], alpha: boolean): RGB | null => alpha && n[3] === 0 ? null : [n[0], n[1], n[2]].map(c => Math.max(0, Math.min(255, Math.round(c)))) as unknown as RGB
  for (const line of text.split(/\r?\n/)) {
    const clean = line.replace(/[;#].*$/, '').trim(), m = /^([A-Za-z0-9]+)\s*:\s*(.*)$/.exec(clean)
    if (!m) continue
    const key = m[1].toLowerCase(), rest = m[2].trim(), n = rest.split(/[\s,]+/).map(Number)
    if (key === 'product') { const code = rest.toUpperCase(); kind = (Object.keys(KINDS) as PaletteKind[]).find(k => KINDS[k].codes.includes(code)) ?? kind }
    else if (key === 'units') units = rest.toUpperCase()
    else if (key === 'scale' && n[0] > 0) scale = n[0]
    else if (key === 'offset' && Number.isFinite(n[0])) offset = n[0]
    else if (key === 'color' || key === 'color4' || key === 'solidcolor' || key === 'solidcolor4') {
      const alpha = key.endsWith('4'), width = alpha ? 4 : 3
      if (n.length < 1 + width || n.slice(0, 1 + width).some(x => !Number.isFinite(x))) continue
      const second = n.length >= 1 + 2 * width && n.slice(1 + width, 1 + 2 * width).every(Number.isFinite) ? rgb(n.slice(1 + width), alpha) : undefined
      raw.push({ value: n[0], color: rgb(n.slice(1), alpha), ...(second !== undefined ? { to: second } : {}), solid: key.startsWith('solid') })
    }
  }
  if (!raw.length) throw new Error(L('В файле нет строк Color: или SolidColor:', 'The file has no Color: or SolidColor: lines'))
  // Velocity in knots or mph without a Scale line: to m/s.
  const unit = kind === 'V' && scale === 1 ? (units === 'KTS' || units === 'KT' ? 1 / .514444 : units === 'MPH' ? 1 / .44704 : 1) : 1
  const stops = raw.map(s => ({ ...s, value: (s.value - offset) / (scale * unit) }))
  return { name, kind, stops: sorted(stops) }
}

/** The palette as .pal text (values in the model's units: dBZ, m/s, dB, unitless, deg/km). */
export function toPal(palette: Palette) {
  const k = KINDS[palette.kind], c = (x: RGB) => x.join(' ')
  const lines = [`; MeteoLab — ${palette.name}`, `Product: ${k.codes[0]}`, `Units: ${k.palUnits}`]
  for (const s of sorted(palette.stops)) {
    if (!s.color) { lines.push(`Color4: ${s.value} 0 0 0 0`); continue }
    lines.push(s.solid ? `SolidColor: ${s.value} ${c(s.color)}` : `Color: ${s.value} ${c(s.color)}${s.to ? ` ${c(s.to)}` : ''}`)
  }
  return lines.join('\n') + '\n'
}

/** The user's palettes and the chosen one of every kind, in the browser. */
const STORE = 'meteolab-palettes'
interface Stored { user: Palette[]; chosen: Partial<Record<PaletteKind, string>> }

export class Palettes {
  private data: Stored = { user: [], chosen: {} }
  private readonly storage: Pick<Storage, 'getItem' | 'setItem'> | null
  private readonly storageKey: string
  constructor(storage: Pick<Storage, 'getItem' | 'setItem'> | null = typeof localStorage === 'undefined' ? null : localStorage, storageKey = STORE) {
    this.storage = storage
    this.storageKey = storageKey
    try {
      const d = JSON.parse(this.storage?.getItem(this.storageKey) ?? 'null')
      if (d && Array.isArray(d.user)) this.data = { user: d.user.filter(valid), chosen: d.chosen && typeof d.chosen === 'object' ? d.chosen : {} }
    } catch { /* a broken entry: start empty */ }
  }

  all(kind: PaletteKind) { return [...BUILTIN.filter(p => p.kind === kind), ...this.data.user.filter(p => p.kind === kind)] }
  get(id: string) { return BUILTIN.find(p => p.id === id) ?? this.data.user.find(p => p.id === id) }
  chosen(kind: PaletteKind) { const id = this.data.chosen[kind]; const p = id ? this.get(id) : undefined; return p?.kind === kind ? p : this.all(kind)[0] }
  choose(kind: PaletteKind, id: string) { this.data.chosen[kind] = id; this.save() }

  /** Adds or replaces a user palette (a built-in id gets a new one) and chooses it. */
  put(p: Omit<Palette, 'id' | 'builtin'> & { id?: string }) {
    const id = p.id && !BUILTIN.some(b => b.id === p.id) ? p.id : `user-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4)}`
    const palette: Palette = { id, name: p.name.trim() || L('Своя', 'Own'), kind: p.kind, stops: sorted(p.stops) }
    this.data.user = [...this.data.user.filter(u => u.id !== id), palette]; this.data.chosen[p.kind] = id; this.save()
    return palette
  }

  remove(id: string) {
    const p = this.data.user.find(u => u.id === id)
    if (!p) return
    this.data.user = this.data.user.filter(u => u.id !== id)
    if (this.data.chosen[p.kind] === id) delete this.data.chosen[p.kind]
    this.save()
  }

  private save() { try { this.storage?.setItem(this.storageKey, JSON.stringify(this.data)) } catch { /* storage full or blocked: keep in memory */ } }
}

const isRgb = (c: unknown) => Array.isArray(c) && c.length === 3 && c.every(x => typeof x === 'number' && x >= 0 && x <= 255)
/** A stored palette of the right shape (it comes back from the browser's storage, which anything could have written). */
function valid(p: unknown): p is Palette {
  const q = p as Palette
  return !!q && typeof q.id === 'string' && typeof q.name === 'string' && q.kind in KINDS && Array.isArray(q.stops) && q.stops.length > 0
    && q.stops.every(s => typeof s.value === 'number' && Number.isFinite(s.value) && (s.color === null || isRgb(s.color)) && (s.to === undefined || s.to === null || isRgb(s.to)))
}
