import { L } from '../i18n'
import { press, section } from '../instrument'

const STORAGE_KEY = 'meteolab-skewt-layout'

/** Reparent the shared controls and charts so both layouts use the same sounding and editor. */
export function installSkewLayout(root: HTMLElement, onChange: () => void) {
  const body = root.querySelector<HTMLElement>('.instrument__body')!
  const screen = root.querySelector<HTMLElement>('.instrument__screen')!
  const side = root.querySelector<HTMLElement>('.instrument__side')!
  const originalSections = [...side.children]
  const initial = root.querySelector<HTMLElement>('#skewInitialSection')!
  const editorButton = root.querySelector<HTMLButtonElement>('#skewEdit')!
  const wind = root.querySelector<HTMLElement>('#skewWindSection')!
  const parcels = root.querySelector<HTMLElement>('#skewParcelsSection')!
  const environment = root.querySelector<HTMLElement>('#skewEnvSection')!
  const controls = document.createElement('div')
  controls.className = 'skew-layout'
  controls.innerHTML = `<div class="seg skew-layout__options" role="group" aria-label="${L('Компоновка Skew-T', 'Skew-T layout')}">
      <button type="button" data-skew-layout="legacy">Legacy</button>
      <button type="button" data-skew-layout="reimagined" title="${L('Экспериментальная компоновка', 'Experimental layout')}">Reimagined <small>β</small></button>
    </div>`
  body.before(controls)

  const workbench = document.createElement('div')
  workbench.className = 'skew-workbench'; workbench.hidden = true
  workbench.innerHTML = `<div class="skew-workbench__diagnostics">
    ${section(L('Профиль θe', 'θe profile'), `<canvas id="skewThetaE" class="skew-thetae" role="img" aria-label="${L('Эквивалентная потенциальная температура по давлению', 'Equivalent potential temperature by pressure')}"></canvas>`)}
    ${section(L('Индексы грозы', 'Storm indices'), '<dl class="kv" id="skewStormIndices"></dl>')}
  </div>`
  body.prepend(workbench)
  const diagnostics = workbench.firstElementChild!
  const buttons = controls.querySelectorAll<HTMLButtonElement>('[data-skew-layout]')

  const apply = (reimagined: boolean) => {
    workbench.hidden = !reimagined
    root.classList.toggle('is-reimagined', reimagined)
    if (reimagined) {
      workbench.prepend(screen, initial, wind)
      diagnostics.prepend(parcels, environment)
      controls.appendChild(editorButton)
    } else {
      body.insertBefore(screen, side)
      side.append(...originalSections)
      initial.insertBefore(editorButton, initial.querySelector('#skewEditor'))
    }
    press(buttons, button => (button.dataset.skewLayout === 'reimagined') === reimagined)
    body.scrollTop = 0
  }

  let reimagined = false
  try { reimagined = localStorage.getItem(STORAGE_KEY) === 'reimagined' } catch { /* storage is optional */ }
  apply(reimagined)
  for (const button of buttons) button.addEventListener('click', () => {
    const next = button.dataset.skewLayout === 'reimagined'
    if (next === reimagined) return
    reimagined = next
    try { localStorage.setItem(STORAGE_KEY, reimagined ? 'reimagined' : 'legacy') } catch { /* storage is optional */ }
    apply(reimagined)
    onChange()
  })
}
