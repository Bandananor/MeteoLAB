import { lang } from '../i18n'

export function openPreciseMaps(file?: Blob, name?: string) {
  const url = new URL(import.meta.env.BASE_URL + 'viewer/', location.origin)
  url.searchParams.set('lang', lang())
  const popup = window.open(url, '_blank', 'popup,width=1320,height=900')
  if (!popup) return false
  if (file) {
    const listener = (event: MessageEvent<unknown>) => {
      if (event.origin !== location.origin || event.source !== popup || event.data !== 'meteolab-maps-ready') return
      popup.postMessage({ type: 'meteolab-map-file', file, name }, location.origin)
      window.removeEventListener('message', listener)
      clearTimeout(timeout)
    }
    window.addEventListener('message', listener)
    const timeout = window.setTimeout(() => window.removeEventListener('message', listener), 30_000)
  }
  return true
}
