import { L } from './i18n'

interface Point { x: number; y: number }
interface Rect extends Point { w: number; h: number }
interface Fit { area: Rect; width: number; height: number; scale: number }

const MAX_ZOOM = 8
const STEP = Math.SQRT2
const clamp = (value: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, value))
const centre = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 })
const distance = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y)
const midpoint = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })

/** Keeps the camera centre in map coordinates and leaves label sizes to the renderer. */
export class MapViewport {
  private zoom = 1
  private focus = { x: .5, y: .5 }
  private fit?: Fit

  frame(area: Rect, width: number, height: number, padding: number | Point) {
    const pad = typeof padding === 'number' ? { x: padding, y: padding } : padding
    const scale = Math.min(Math.max(1, area.w - pad.x) / width, Math.max(1, area.h - pad.y) / height)
    this.fit = { area, width, height, scale }
    this.constrain()
    return this.project()
  }

  private project() {
    const fit = this.fit!
    const p = centre(fit.area), scale = fit.scale * this.zoom
    return { x: p.x - this.focus.x * fit.width * scale, y: p.y - this.focus.y * fit.height * scale, scale }
  }

  private constrain() {
    const { area, width, height, scale } = this.fit!
    const left = Math.min(.5, area.w / (2 * width * scale * this.zoom))
    const top = Math.min(.5, area.h / (2 * height * scale * this.zoom))
    this.focus.x = clamp(this.focus.x, left, 1 - left)
    this.focus.y = clamp(this.focus.y, top, 1 - top)
  }

  contains(p: Point) {
    const a = this.fit?.area
    return !!a && p.x >= a.x && p.x < a.x + a.w && p.y >= a.y && p.y < a.y + a.h
  }

  private move(from: Point, to: Point, factor = 1) {
    if (!this.fit) return
    const old = this.project(), { area, width, height, scale } = this.fit, p = centre(area)
    this.zoom = clamp(this.zoom * factor, 1, MAX_ZOOM)
    this.focus = {
      x: (from.x - old.x) / (width * old.scale) - (to.x - p.x) / (width * scale * this.zoom),
      y: (from.y - old.y) / (height * old.scale) - (to.y - p.y) / (height * scale * this.zoom),
    }
    this.constrain()
  }

  attach(canvas: HTMLCanvasElement, draw: () => void, panAllowed: (event: PointerEvent) => boolean = () => true, cancelPick = () => {}) {
    canvas.style.touchAction = 'none'
    canvas.tabIndex = 0
    canvas.setAttribute('aria-label', L('Карта. Плюс и минус меняют масштаб, стрелки перемещают карту, 0 сбрасывает вид.', 'Map. Plus and minus zoom, arrow keys pan, 0 resets the view.'))
    const controls = document.createElement('div')
    controls.className = 'map-zoom'
    controls.setAttribute('role', 'group')
    controls.setAttribute('aria-label', L('Масштаб карты', 'Map zoom'))
    const button = (text: string, label: string, action: () => void) => {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'btn btn--xs'
      b.textContent = text
      b.title = label
      b.setAttribute('aria-label', label)
      b.addEventListener('click', action)
      controls.append(b)
      return b
    }
    const zoomBy = (factor: number) => {
      if (!this.fit) return
      const p = centre(this.fit.area)
      this.move(p, p, factor)
      changed()
    }
    const reset = () => {
      this.zoom = 1
      this.focus = { x: .5, y: .5 }
      changed()
    }
    const minus = button('−', L('Отдалить карту', 'Zoom out'), () => zoomBy(1 / STEP))
    const home = button('1×', L('Сбросить масштаб карты', 'Reset map zoom'), reset)
    const plus = button('+', L('Приблизить карту', 'Zoom in'), () => zoomBy(STEP))
    canvas.after(controls)
    let pending = false
    const changed = () => {
      home.textContent = `${Number(this.zoom.toFixed(1))}×`
      minus.disabled = this.zoom === 1
      plus.disabled = this.zoom === MAX_ZOOM
      if (pending) return
      pending = true
      requestAnimationFrame(() => { pending = false; draw() })
    }
    minus.disabled = true
    const local = (e: MouseEvent) => {
      const r = canvas.getBoundingClientRect()
      return { x: e.clientX - r.left, y: e.clientY - r.top }
    }
    canvas.addEventListener('wheel', e => {
      const p = local(e)
      if (!this.contains(p)) return
      e.preventDefault()
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1)
      this.move(p, p, Math.exp(-clamp(delta, -200, 200) * .0025))
      changed()
    }, { passive: false })
    canvas.addEventListener('keydown', e => {
      const pan = { ArrowLeft: [45, 0], ArrowRight: [-45, 0], ArrowUp: [0, 45], ArrowDown: [0, -45] }[e.key]
      if (e.key === '+' || e.key === '=') zoomBy(STEP)
      else if (e.key === '-') zoomBy(1 / STEP)
      else if (e.key === '0') reset()
      else if (pan) { this.move({ x: 0, y: 0 }, { x: pan[0], y: pan[1] }); changed() }
      else return
      e.preventDefault()
      e.stopPropagation()
    })

    const pointers = new Map<number, Point>()
    let start: Point | undefined, dragging = false, suppressClick = false
    const capture = (id: number) => { if (!canvas.hasPointerCapture(id)) canvas.setPointerCapture(id) }
    canvas.addEventListener('pointerdown', e => {
      if (!pointers.size) { dragging = false; suppressClick = false }
      const p = local(e)
      if (e.button !== 0 || !this.contains(p) || pointers.size >= 2) return
      if (!pointers.size && (!panAllowed(e) || (this.zoom === 1 && e.pointerType !== 'touch'))) return
      if (pointers.size && e.pointerType !== 'touch') return
      pointers.set(e.pointerId, p)
      start = p
      capture(e.pointerId)
      if (pointers.size === 2) {
        dragging = true
        suppressClick = true
        cancelPick()
        e.stopImmediatePropagation()
      }
    }, true)
    canvas.addEventListener('pointermove', e => {
      const old = pointers.get(e.pointerId)
      if (!old) return
      const p = local(e)
      const other = Array.from(pointers).find(([id]) => id !== e.pointerId)?.[1]
      if (!dragging && this.zoom > 1 && start && distance(start, p) > 5) {
        dragging = true
        suppressClick = true
        cancelPick()
      }
      pointers.set(e.pointerId, p)
      if (!dragging) return
      if (other) this.move(midpoint(old, other), midpoint(p, other), distance(p, other) / Math.max(1, distance(old, other)))
      else this.move(old, p)
      e.stopImmediatePropagation()
      changed()
    }, true)
    const finish = (e: PointerEvent) => {
      if (pointers.delete(e.pointerId) && dragging) e.stopImmediatePropagation()
    }
    canvas.addEventListener('pointerup', finish, true)
    canvas.addEventListener('pointercancel', finish, true)
    canvas.addEventListener('lostpointercapture', finish)
    canvas.addEventListener('click', e => {
      if (!suppressClick) return
      suppressClick = false
      e.stopImmediatePropagation()
    }, true)
  }
}
