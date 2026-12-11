// The instrument screens (radar, Skew-T, weather station) share one shell from the design system (styles/layout.css
// .instrument): a bar with the instrument's name and readings, the screen, and a side panel of sections. They are
// always dark (data-theme="dark" on their root, whatever the page's theme) and lie over the simulator.
import { L } from './i18n'
import { mediaStamp, stampPngBlob } from './export/stamp'
import type { MesoStrength } from './core'

/** Builds a hidden instrument screen in `host`; `screen` goes over its canvas, `side` is the side panel's markup. */
export function instrumentScreen(host: HTMLElement, kind: string, name: string, fields: string, side: string, screen = '', printContent?: () => HTMLElement | null) {
  const root = document.createElement('div')
  root.className = `instrument instrument-overlay ${kind}`; root.dataset.theme = 'dark'; root.hidden = true
  root.innerHTML = `
    <header class="ibar"><span class="ibar__name">${name}</span><span class="ibar__sep"></span><span class="ibar__fields">${fields}</span><button class="btn ibar__snap" title="${L('Сохранить экран прибора картинкой PNG', 'Save the instrument’s screen as a PNG image')}">${L('Снимок', 'Snapshot')}</button><button class="btn ibar__print" title="${L('Печать прибора или сохранение в PDF', 'Print the instrument or save as PDF')}" aria-label="${L('Печать прибора или сохранение в PDF', 'Print the instrument or save as PDF')}">PDF</button><button class="btn ibar__close" title="${L('Вернуться к 3D (Esc)', 'Back to 3D (Esc)')}">${L('Закрыть', 'Close')} <span class="kbd">Esc</span></button></header>
    <div class="instrument__body"><div class="instrument__screen"><canvas></canvas>${screen}</div><aside class="instrument__side">${side}</aside></div>`
  host.appendChild(root)
  root.querySelector('.ibar__snap')!.addEventListener('click', () => snapshot(root, kind.replace(/-app$/, '')))
  root.querySelector('.ibar__print')!.addEventListener('click', () => { void printInstrument(root, printContent) })
  return root
}

/** Capture the canvas and its optional companion chart on the instrument background. */
function instrumentImage(root: HTMLElement) {
  const canvas = root.querySelector<HTMLCanvasElement>('.instrument__screen > canvas')!, out = document.createElement('canvas')
  if (!canvas.width || !canvas.height) return null
  const companion = root.querySelector<HTMLCanvasElement>('canvas[data-instrument-companion]')
  out.width = canvas.width + (companion?.width ?? 0)
  out.height = Math.max(canvas.height, companion?.height ?? 0)
  const ctx = out.getContext('2d')
  if (!ctx) return null
  ctx.fillStyle = instrumentPalette(root).bg; ctx.fillRect(0, 0, out.width, out.height); ctx.drawImage(canvas, 0, 0)
  if (companion) ctx.drawImage(companion, canvas.width, 0)
  return out
}

/** The instrument's canvas as a PNG, named by the time. */
function snapshot(root: HTMLElement, name: string) {
  const out = instrumentImage(root)
  if (!out) return
  out.toBlob(async shot => {
    if (!shot) return
    const blob = await stampPngBlob(shot, mediaStamp(L(`Экран прибора «${name}»`, `The “${name}” instrument’s screen`)))
    const a = document.createElement('a'), now = new Date(), two = (n: number) => String(n).padStart(2, '0')
    a.href = URL.createObjectURL(blob); a.download = `meteolab-${name}-${two(now.getHours())}-${two(now.getMinutes())}-${two(now.getSeconds())}.png`; a.click()
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000)
  }, 'image/png')
}

/** Prepare a printable copy before the browser switches to its print layout. */
async function printInstrument(root: HTMLElement, printContent?: () => HTMLElement | null) {
  if (document.querySelector('.instrument-print')) return
  const content = printContent?.()
  const canvas = content ? null : instrumentImage(root)
  if (!content && !canvas) return

  const page = document.createElement('article')
  page.className = 'instrument-print'
  page.classList.toggle('instrument-print--wide', !!content || (canvas !== null && canvas.width > canvas.height))
  const title = document.createElement('h1')
  title.textContent = root.querySelector('.ibar__name')!.textContent
  const fields = document.createElement('p')
  fields.className = 'instrument-print__fields'
  for (const field of root.querySelector('.ibar__fields')!.children) {
    const label = document.createElement('span')
    label.textContent = field.textContent?.replace(/\s+/g, ' ').trim() ?? ''
    fields.appendChild(label)
  }

  const footer = document.createElement('footer')
  const stamp = mediaStamp(title.textContent ?? '')
  footer.append(stamp.Software)
  if (stamp.Comment) {
    const link = document.createElement('a')
    link.href = stamp.Comment
    link.textContent = L('Настройки запуска', 'Run settings')
    footer.appendChild(link)
  }

  page.append(title, fields)
  if (content) page.appendChild(content)
  else if (canvas) {
    const image = new Image()
    image.alt = title.textContent ?? ''
    image.src = canvas.toDataURL('image/png')
    page.appendChild(image)
  }
  page.appendChild(footer)
  document.body.appendChild(page)
  const remove = () => page.remove()
  try {
    await Promise.all([...page.querySelectorAll('img')].map(image => image.decode()))
    window.addEventListener('afterprint', remove, { once: true })
    window.print()
  } catch {
    window.removeEventListener('afterprint', remove)
    remove()
  }
}

/** A section of the side panel. */
export const section = (title: string, body: string, id = '') => `<section class="psec"${id ? ` id="${id}"` : ''}><h3 class="psec__title">${title}</h3>${body}</section>`
/** The help at the bottom of the side panel. */
export const help = (text: string, id = '') => `<details class="group" open><summary><span class="group__title">${L('Справка', 'Help')}</span></summary><div class="group__body"><p class="help"${id ? ` id="${id}"` : ''}>${text}</p></div></details>`
/** Two large numbers side by side. */
export const numbers = (items: [label: string, value: string, unit: string][]) =>
  `<div class="metrics">${items.map(([label, value, unit]) => `<div class="metric"><span class="label">${label}</span><span class="metric__value"><span class="metric__num">${value}</span><span class="unit">${unit}</span></span></div>`).join('')}</div>`
/** A list of readings. */
export const readings = (items: [string, string][]) => items.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')
/** Marks the pressed button of a group. */
export const press = (buttons: Iterable<HTMLElement>, pressed: (b: HTMLElement) => boolean) => { for (const b of buttons) b.setAttribute('aria-pressed', String(pressed(b))) }

export interface InstrumentPalette { bg: string; bar: string; grid: string; gridStrong: string; label: string; text: string; meso: Record<MesoStrength, string> }
let palettes = new WeakMap<HTMLElement, InstrumentPalette>()
/** Each instrument has its own CSS palette: radar keeps its map colours, while scientific plots can use black. */
export function instrumentPalette(root: HTMLElement): InstrumentPalette {
  const cached = palettes.get(root)
  if (cached) return cached
  const css = getComputedStyle(root), v = (name: string) => css.getPropertyValue(name).trim()
  const palette: InstrumentPalette = {
    bg: v('--instrument-bg'), bar: v('--instrument-bar'), grid: v('--instrument-grid'), gridStrong: v('--instrument-grid-strong'), label: v('--instrument-label'), text: v('--text'),
    meso: { circulation: v('--meso-circulation'), weak: v('--meso-weak'), moderate: v('--meso-moderate'), strong: v('--meso-strong') },
  }
  palettes.set(root, palette)
  return palette
}

/** Switching instrument styles also changes the mounted analysis and detector canvases. */
export function resetInstrumentPalettes() { palettes = new WeakMap() }
