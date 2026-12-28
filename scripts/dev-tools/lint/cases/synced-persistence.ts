const imports = `

import { refManualReset, useEventListener, useStorage } from '@vueuse/core'
import { useDeviceSetting, useModelScopedSetting, useProfileCharactersRef, useProfileSetting } from '@proj-airi/stage-shared/storage'
import { defineStore } from 'pinia'
import { computed, reactive, readonly, ref, toRef } from 'vue'
`
const listening = 'const theme = useProfileSetting(\'theme\', \'\')'

/**
 * A setup store that replicates its state, because `synced.state` defaults to true. The imports come last, so a failed
 * test name starts with the store.
 */
function store(setup: string, options = '{ synced: { actions: [\'save\'] } }') {
  return `export const useThemeStore = defineStore('theme', () => {\n${setup}\n}, ${options})${imports}`
}

/** Cases of `airi/synced-persistence` for `project-boundaries.test.ts`. */
export const syncedPersistence = {
  'replicated state has one owner': {
    path: 'packages/stage-ui/src/stores/theme.ts',
    rule: 'airi/synced-persistence',
    rejected: [
      // The state switch is on: by default, by value, and through named options.
      store(`${listening}\nreturn { theme }`),
      store(`${listening}\nreturn { theme }`, '{ synced: true }'),
      `const synced = { state: true } as const\nconst options = { synced }\n${store(`${listening}\nreturn { theme }`, 'options')}`,
      `export const useThemeStore = defineStore('theme', { state: () => ({ theme: useStorage('theme', '') }), synced: {} })${imports}`,
      `function setup() {\n${listening}\nreturn { theme }\n}\nexport const useThemeStore = defineStore('theme', setup, { synced: { state: true } })${imports}`,
      // The setting listens: by default, by value, and through named options.
      store('return { size: useModelScopedSetting(\'live2d\', \'size\', 1, { deep: true }) }'),
      store('const cards = useProfileCharactersRef()\nreturn { cards }'),
      store('const oneWay = { listenToChanges: false }\nconst theme = useDeviceSetting(\'theme\', \'\', { ...oneWay, listenToChanges: true })\nreturn { theme }'),
      // Aliases.
      'import { useProfileSetting as setting } from \'@proj-airi/stage-shared/storage\'\nimport * as pinia from \'pinia\'\nexport const useThemeStore = pinia.defineStore(\'theme\', () => ({ theme: setting(\'theme\', \'\') }), { synced: {} })',
      store(`${listening}\nconst shown = theme\nconst api = { shown }\nreturn { ...api, count: ref(0) }`),
      store('let theme\ntheme = useProfileSetting(\'theme\', \'\')\nreturn { theme }'),
      store(`${listening}\nif (theme.value)\n  return { theme }\nreturn { theme: ref('') }`),
      // Pinia replicates each of these wrappers.
      store(`${listening}\nreturn { theme: readonly(theme) }`),
      store(`${listening}\nreturn { theme: toRef(() => theme.value) }`),
      store(`${listening}\nreturn { theme: ref(theme) }`),
      store(`${listening}\nconst settings = reactive({ theme })\nreturn { settings: readonly(settings) }`),
      // Storage listeners, whether or not the store returns what they write.
      store('window.addEventListener(\'storage\', reload)\nreturn { theme: ref(\'\') }'),
      store('const event = \'storage\'\nfunction start() { addEventListener(event, reload) }\nreturn { start }'),
      store('useEventListener([\'focus\', \'storage\'], reload)\nreturn {}'),
      store('const target = globalThis\nuseEventListener(target, \'storage\', reload)\nreturn {}'),
      store('window.onstorage = reload\nreturn {}'),
    ],
    accepted: [
      // The store does not replicate its state.
      store(`${listening}\nreturn { theme }`, '{ synced: { state: false } }'),
      `const synced = { state: false }\n${store(`${listening}\nreturn { theme }`, '{ synced: { ...synced, actions: [] } }')}`,
      store(`${listening}\nreturn { theme }`, '{ synced: false }'),
      store(`${listening}\nreturn { theme }`, '{}'),
      // One-way settings.
      store('const oneWay = { listenToChanges: false }\nconst theme = useProfileSetting(\'theme\', \'\', oneWay)\nconst size = useDeviceSetting(\'size\', 1, { deep: true, ...oneWay })\nreturn { theme, size }'),
      store('const cards = useProfileCharactersRef({ listenToChanges: false })\nreturn { cards }'),
      store('return { theme: useStorage(\'theme\', \'\', undefined, { listenToStorageChanges: false }) }'),
      // Private refs, and returned values that Pinia does not replicate from them.
      store(`${listening}\nconst shown = ref('')\nfunction read() { return { theme } }\nreturn { shown, read }`),
      store(`${listening}\nreturn { theme: computed(() => theme.value), initial: ref(theme.value), draft: refManualReset(theme), resetTheme: theme.reset }`),
      store(`${listening}\nreturn { ...{ theme }, theme: ref('') }`),
      // Unrelated calls.
      store('const theme = useProfileSetting(\'theme\')\nreturn { theme }').replace(', useProfileSetting }', ' }').replace('export', 'function useProfileSetting(key) { return key }\nexport'),
      store('document.addEventListener(\'visibilitychange\', reload)\nbus.addEventListener(\'storage\', reload)\nuseEventListener(bus, \'storage\', reload)\nreturn {}'),
      `window.addEventListener('storage', reload)\n${store('return { theme: ref(\'\') }')}`,
    ],
  },
}
