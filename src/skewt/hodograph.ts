import type { Environment, StormIndices } from '../core'
import type { InstrumentPalette } from '../instrument'
import { L } from '../i18n'
import { MONO } from '../theme'

const LAYERS = [
  { start: 0, end: 3, color: '#fb836f' },
  { start: 3, end: 6, color: '#78ce83' },
  { start: 6, end: 9, color: '#7cbcff' },
  { start: 9, end: 12, color: '#cb9ded' },
] as const

export function soundingWind(env: Environment, height: number) {
  const wind: { z: number; u: number; v: number }[] = []
  for (let z = 0; z <= Math.min(height, 12_000); z += 250) {
    const [u, v] = env.windUV(z)
    wind.push({ z: z / 1000, u, v })
  }
  return wind
}

/** Ground-relative wind and Bunkers motion on the same m/s axes. Heights along the curve are in km. */
export function paintHodograph(ctx: CanvasRenderingContext2D, width: number, height: number,
  wind: ReturnType<typeof soundingWind>, storm: StormIndices, pal: InstrumentPalette) {
  const movers = [
    { label: 'RM', motion: storm.rightMover, color: '#f5cf76', align: 'left' },
    { label: 'LM', motion: storm.leftMover, color: '#d7b7f2', align: 'right' },
  ] as const
  const maxSpeed = Math.max(...wind.map(({ u, v }) => Math.hypot(u, v)), ...movers.map(({ motion }) => Math.hypot(...motion)))
  const spacing = Math.max(10, Math.ceil(maxSpeed / 40) * 10)
  const outer = Math.max(2, Math.ceil(maxSpeed / spacing)) * spacing
  const cx = width / 2, cy = (height - 24) / 2
  const radius = Math.min(cx - 24, cy - 12), scale = radius / outer
  const point = (u: number, v: number) => [cx + u * scale, cy - v * scale] as const
  const occupied: { left: number; right: number; top: number; bottom: number }[] = []
  const annotate = (text: string, x: number, y: number, offsets: readonly (readonly [number, number])[]) => {
    const widthOfText = ctx.measureText(text).width
    for (const [dx, dy] of offsets) {
      const left = x + dx - (dx < 0 ? widthOfText : 0), right = left + widthOfText
      const bottom = y + dy, top = bottom - 10
      if (left < 4 || right > width - 4 || top < 3 || bottom > height - 24) continue
      if (occupied.some(box => left < box.right + 2 && right > box.left - 2 && top < box.bottom + 2 && bottom > box.top - 2)) continue
      ctx.fillText(text, left, bottom)
      occupied.push({ left, right, top, bottom })
      return
    }
  }

  ctx.fillStyle = pal.bg; ctx.fillRect(0, 0, width, height)
  ctx.font = `10px ${MONO}`; ctx.lineWidth = 1; ctx.textAlign = 'left'
  ctx.strokeStyle = pal.grid; ctx.fillStyle = pal.label
  for (let r = spacing; r <= outer; r += spacing) {
    ctx.beginPath(); ctx.arc(cx, cy, r * scale, 0, 2 * Math.PI); ctx.stroke()
  }
  ctx.strokeStyle = pal.gridStrong
  ctx.beginPath(); ctx.moveTo(cx - radius, cy); ctx.lineTo(cx + radius, cy)
  ctx.moveTo(cx, cy - radius); ctx.lineTo(cx, cy + radius); ctx.stroke()
  annotate(L('С', 'N'), cx, cy - radius, [[4, 10]])
  annotate(L('В', 'E'), cx + radius, cy, [[6, 4]])
  annotate(L('м/с', 'm/s'), 8, 15, [[0, 0]])

  ctx.lineWidth = 2.5; ctx.lineCap = 'round'
  for (const layer of LAYERS) {
    const segment = wind.filter(({ z }) => z >= layer.start && z <= layer.end)
    ctx.beginPath()
    segment.forEach(({ u, v }, i) => {
      const [x, y] = point(u, v)
      if (i === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.strokeStyle = layer.color; ctx.stroke()
  }
  for (const { label, motion, color, align } of movers) {
    const [x, y] = point(...motion)
    ctx.fillStyle = color; ctx.fillRect(x - 2, y - 2, 4, 4)
    const dx = align === 'left' ? 5 : -5
    annotate(label, x, y, [[dx, 12], [dx, -5], [-dx, 12], [-dx, -5]])
  }
  ctx.fillStyle = pal.text
  for (const { z, u, v } of wind.filter(({ z }) => [0, 1, 3, 6, 9, 12].includes(z))) {
    const [x, y] = point(u, v)
    ctx.beginPath(); ctx.arc(x, y, 2.2, 0, 2 * Math.PI); ctx.fill()
    annotate(String(z), x, y, [[4, -5], [-4, -5], [4, 12], [-4, 12]])
  }
  ctx.fillStyle = pal.label
  for (let r = spacing; r <= outer; r += spacing) {
    const diagonal = r * scale * Math.SQRT1_2
    annotate(String(r), cx - diagonal, cy + diagonal, [[-3, 2], [3, 12]])
  }
  ctx.textAlign = 'center'
  LAYERS.forEach(({ start, end, color }, i) => {
    ctx.fillStyle = color
    const unit = i === LAYERS.length - 1 ? ` ${L('км', 'km')}` : ''
    ctx.fillText(`${start}–${end}${unit}`, (i + .5) * width / LAYERS.length, height - 8)
  })
  ctx.textAlign = 'left'
}
