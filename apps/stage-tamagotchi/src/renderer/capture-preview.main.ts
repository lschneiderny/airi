import { ANTI_FOUC_STORAGE_KEYS } from '@proj-airi/stage-shared/storage'
import { createApp } from 'vue'

import CapturePreview from './components/capture-preview/capture-preview.vue'

import { i18n } from './modules/i18n'

import './styles'
import '@fontsource-variable/dm-sans/index.css'

// The page of a screenshot under review. It opens no database, store or router, and records nothing. So it takes the
// language and the colors from the copies that the other windows keep in `localStorage`.
// eslint-disable-next-line no-restricted-globals -- The setting is in the database, and this copy is for a page that opens none.
const hue = localStorage.getItem(ANTI_FOUC_STORAGE_KEYS.hue)
if (hue)
  document.documentElement.style.setProperty('--chromatic-hue', hue)

createApp(CapturePreview).use(i18n).mount('#app')
