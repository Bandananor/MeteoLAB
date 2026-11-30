import { setLang, L } from '../i18n'
import './maps.css'

const language = new URLSearchParams(location.search).get('lang') === 'en' ? 'en' : 'ru'
setLang(language)
document.documentElement.lang = language
document.title = L('Карты точного прогона · MeteoLab', 'Precise run maps · MeteoLab')
const { PreciseMaps } = await import('./maps')
const viewer = new PreciseMaps(document.querySelector('main')!)
if (window.opener) {
  const opener = window.opener as Window
  const receive = (event: MessageEvent) => {
    if (event.origin !== location.origin || event.source !== opener || event.data?.type !== 'meteolab-map-file' || !(event.data.file instanceof Blob)) return
    viewer.open(event.data.file, typeof event.data.name === 'string' ? event.data.name : 'run.mlframes')
    window.removeEventListener('message', receive)
  }
  window.addEventListener('message', receive)
  opener.postMessage('meteolab-maps-ready', location.origin)
}
