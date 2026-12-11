import { L } from '../i18n'
import { press, section } from '../instrument'

const STORAGE_KEY = 'meteolab-iram-skewt-layout'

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
    ${section(L('THETA-E', 'THETA-E'), `<canvas id="skewThetaE" class="skew-thetae" role="img" aria-label="${L('Эквивалентная потенциальная температура по давлению', 'Equivalent potential temperature by pressure')}"></canvas>`)}
    ${section(L('SIG-TOR · EFFECTIVE LAYER STP', 'SIG-TOR · EFFECTIVE LAYER STP'), `<canvas id="skewStpStats" class="skew-diagnostic" role="img" aria-label="${L('Распределение эффективного STP по категориям EF', 'Effective-layer STP distribution by EF category')}"></canvas><p class="t-caption" id="skewStpCaption"></p>`)}
    ${section(L('ОЦЕНКА УГРОЗ ПО ЗОНДИРОВАНИЮ', 'SOUNDING HAZARD GUIDANCE'), `<div class="skew-hazard" id="skewHazard">—</div><dl class="kv skew-hazard__indices" id="skewStormIndices"></dl><p class="t-caption">${L('Оценка среды по критериям MeteoLAB на основе SHARPpy. NONE означает, что пороги этой панели не достигнуты.', 'MeteoLAB sounding guidance based on SHARPpy. NONE means that this panel’s thresholds were not met.')}</p>`)}
    ${section(L('STREAMWISENESS', 'STREAMWISENESS'), `<canvas id="skewStreamwise" class="skew-diagnostic" role="img" aria-label="${L('Доля потоковой горизонтальной завихрённости по высоте', 'Streamwise horizontal vorticity fraction by height')}"></canvas>`)}
  </div>`
  body.prepend(workbench)
  const diagnostics = workbench.firstElementChild!
  const buttons = controls.querySelectorAll<HTMLButtonElement>('[data-skew-layout]')

  const apply = (reimagined: boolean) => {
    workbench.hidden = !reimagined
    root.classList.toggle('is-reimagined', reimagined)
    if (reimagined) {
      workbench.prepend(screen, initial, wind)
      diagnostics.append(parcels, environment)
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
