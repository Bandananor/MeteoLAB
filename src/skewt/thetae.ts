import type { InstrumentPalette } from '../instrument'
import { MONO } from '../theme'

const TOP = 300, BOTTOM = 1050
export const THETA_E_MIN_PRESSURE = TOP

/** Equivalent potential temperature on the same logarithmic pressure axis as the Skew-T. */
export function paintThetaE(ctx: CanvasRenderingContext2D, width: number, height: number,
  profile: readonly { p: number; t: number }[], pal: InstrumentPalette) {
  if (!profile.length) return
  const values = profile.map(q => q.t)
  const min = Math.floor(Math.min(...values) / 10) * 10 - 5
  const max = Math.ceil(Math.max(...values) / 10) * 10 + 5
  const left = 35, right = width - 13, top = 13, bottom = height - 23
  const logRange = Math.log(BOTTOM / TOP)
  const y = (p: number) => top + Math.log(p / TOP) / logRange * (bottom - top)
  const x = (t: number) => left + (t - min) / (max - min) * (right - left)
  ctx.fillStyle = pal.bg; ctx.fillRect(0, 0, width, height)
  ctx.strokeStyle = pal.grid; ctx.fillStyle = pal.label; ctx.font = `10px ${MONO}`
  for (const p of [300, 500, 700, 850, 1000]) {
    const row = y(p)
    ctx.beginPath(); ctx.moveTo(left, row); ctx.lineTo(right, row); ctx.stroke()
    ctx.fillText(String(p), 4, row + 3)
  }
  const step = Math.max(10, Math.ceil((max - min) / 50) * 10)
  for (let t = Math.ceil(min / step) * step; t <= max; t += step) {
    const col = x(t)
    ctx.beginPath(); ctx.moveTo(col, top); ctx.lineTo(col, bottom); ctx.stroke()
    ctx.fillText(String(t), col - 9, bottom + 14)
  }
  ctx.fillText('K', right + 1, bottom + 14)
  ctx.strokeStyle = pal.gridStrong; ctx.strokeRect(left, top, right - left, bottom - top)
  ctx.save(); ctx.beginPath(); ctx.rect(left, top, right - left, bottom - top); ctx.clip()
  ctx.beginPath()
  profile.forEach((q, i) => {
    if (i === 0) ctx.moveTo(x(q.t), y(q.p))
    else ctx.lineTo(x(q.t), y(q.p))
  })
  ctx.lineWidth = 2; ctx.strokeStyle = '#fb967b'; ctx.stroke(); ctx.restore()
}
