import { L } from '../i18n'

type Paint = (ctx: CanvasRenderingContext2D, width: number, height: number, scale: number) => void

function chart(width: number, height: number, label: string, paint: Paint) {
  const canvas = document.createElement('canvas'), scale = 2
  canvas.width = width * scale
  canvas.height = height * scale
  const ctx = canvas.getContext('2d')!
  ctx.setTransform(scale, 0, 0, scale, 0, 0)
  paint(ctx, width, height, scale)
  const image = new Image()
  image.alt = label
  image.src = canvas.toDataURL('image/png')
  return image
}

/** A fixed-size composition for paper. The current readings stay selectable in the PDF. */
export function skewPrintContent(root: HTMLElement, skew: Paint, hodo: Paint, thetaE: Paint) {
  const content = document.createElement('div')
  content.className = 'skew-print'
  const profiles = document.createElement('div')
  profiles.className = 'skew-print__profiles'
  profiles.append(chart(660, 340, L('Диаграмма Skew-T и профиль ветра', 'Skew-T and wind profile'), skew),
    chart(400, 340, L('Годограф среды', 'Environment hodograph'), hodo))

  const wind = root.querySelector('#skewKinematics')!.cloneNode(true) as HTMLDListElement
  wind.className = 'skew-print__wind'
  wind.removeAttribute('id')

  const diagnostics = root.querySelector('.skew-workbench__diagnostics')!.cloneNode(true) as HTMLElement
  diagnostics.className = 'skew-print__diagnostics'
  diagnostics.querySelector('#skewKindHint')?.remove()
  diagnostics.querySelector('#skewThetaE')!.replaceWith(chart(230, 150, L('Профиль θe', 'θe profile'), thetaE))
  for (const button of diagnostics.querySelectorAll<HTMLButtonElement>('.skew-parcels__kind')) {
    button.closest('tr')!.classList.toggle('is-selected', button.getAttribute('aria-pressed') === 'true')
    button.replaceWith(button.textContent ?? '')
  }
  diagnostics.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'))
  content.append(profiles, wind, diagnostics)
  return content
}
