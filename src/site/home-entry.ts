import { homeEntryPath, preferredLang } from '../i18n'

location.replace(homeEntryPath(import.meta.env.BASE_URL, location.search, location.hash, preferredLang()))
