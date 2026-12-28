const imports = `

import { refManualReset, useEventListener, useStorage } from '@vueuse/core'
import { useDeviceSetting, useModelScopedSetting, useProfileCharactersRef, useProfileSetting } from '@proj-airi/stage-shared/storage'
import { defineStore } from 'pinia'
import { computed, reactive, readonly, ref, toRaw, toRef } from 'vue'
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
      `import * as pinia from 'pinia'\nconst p = pinia\n${store(`${listening}\nreturn { theme }`).replace('defineStore(', 'p.defineStore(')}`,
      store(`${listening}\nconst shown = theme\nconst api = { shown }\nreturn { ...api, count: ref(0) }`),
      store('let theme\ntheme = useProfileSetting(\'theme\', \'\')\nreturn { theme }'),
      store(`${listening}\nif (theme.value)\n  return { theme }\nreturn { theme: ref('') }`),
      // An assignment that does not always run, or that keeps the listening ref, does not replace it.
      store('let theme = useProfileSetting(\'theme\', \'\')\nif (preview)\n  theme = ref(\'\')\nreturn { theme }'),
      store('let theme = useProfileSetting(\'theme\', \'\')\nif (preview)\n  theme = ref(\'\')\nelse\n  return { theme }\nreturn {}'),
      store('let theme = ref(\'\')\ntheme = ref(\'dark\')\nif (stored)\n  theme = useProfileSetting(\'theme\', \'\')\nreturn { theme }'),
      store('let theme = useProfileSetting(\'theme\', \'\')\ntheme ??= ref(\'\')\nreturn { theme }'),
      store('let theme = useProfileSetting(\'theme\', \'\')\ntheme = readonly(theme)\nreturn { theme }'),
      store('let theme = ref(\'\')\ntheme = useProfileSetting(\'theme\', \'\')\nreturn { theme }'),
      store('let theme = ref(\'\')\nfunction load() { theme = useProfileSetting(\'theme\', \'\') }\ntheme = ref(\'\')\nload()\nreturn { theme }'),
      // An alias holds the ref that the variable had at that point, and a getter reads the variable later.
      store('let theme = useProfileSetting(\'theme\', \'\')\nconst held = theme\ntheme = ref(\'\')\nreturn { held }'),
      store('let theme = ref(\'\')\nconst shown = toRef(() => theme.value)\ntheme = useProfileSetting(\'theme\', \'\')\nreturn { shown }'),
      store('let theme = ref(\'\')\nlet held\nfor (const key of keys) {\n  held = theme\n  theme = useProfileSetting(key, \'\')\n}\nreturn { held }'),
      // Pinia replicates each of these wrappers.
      store(`${listening}\nreturn { theme: readonly(theme) }`),
      store(`${listening}\nreturn { theme: toRef(() => theme.value) }`),
      store(`${listening}\nreturn { theme: toRef(() => { return theme.value }) }`),
      store(`${listening}\nconst state = { theme }\nreturn { shown: toRef(state, 'theme') }`),
      store(`${listening}\nconst state = reactive({ theme })\nreturn { shown: toRef(state, 'theme') }`),
      store(`${listening}\nreturn { theme: ref(theme) }`),
      store(`${listening}\nconst settings = reactive({ theme })\nreturn { settings: readonly(settings) }`),
      // Everything inside state is state, at any depth.
      store(`${listening}\nreturn { panel: reactive({ preferences: { theme } }) }`),
      store(`${listening}\nreturn { panel: ref({ themes: [theme] }) }`),
      `export const useThemeStore = defineStore('theme', { state: () => ({ preferences: { theme: useProfileSetting('theme', '') } }), synced: {} })${imports}`,
      store(`${listening}\nconst state = reactive({ preferences: { themes: [...[theme]] } })\nreturn { preferences: toRef(state, 'preferences') }`),
      // A plain container is not state, and the same container inside a ref is.
      store(`${listening}\nconst panel = { theme }\nreturn { panel: preview ? panel : ref(panel) }`),
      // `toRaw` gives back the ref, or the plain container behind a proxy. That container counts inside state.
      store(`${listening}\nreturn { theme: toRaw(readonly(theme)) }`),
      store(`${listening}\nreturn { panel: toRaw(ref({ theme })) }`),
      store(`${listening}\nreturn { panel: toRaw(toRef(reactive({ theme }))) }`),
      store(`${listening}\nconst raw = toRaw(reactive({ theme }))\nreturn { raw, panel: reactive({ raw }) }`),
      // Storage listeners, whether or not the store returns what they write.
      store('window.addEventListener(\'storage\', reload)\nreturn { theme: ref(\'\') }'),
      store('const event = \'storage\'\nfunction start() { addEventListener(event, reload) }\nreturn { start }'),
      store('useEventListener([\'focus\', \'storage\'], reload)\nreturn {}'),
      store('const target = globalThis\nuseEventListener(target, \'storage\', reload)\nreturn {}'),
      store('globalThis.window?.addEventListener(\'storage\', reload)\nreturn {}'),
      store('const target = globalThis.window\ntarget?.addEventListener(\'storage\', reload)\nreturn {}'),
      store('window.onstorage = reload\nreturn {}'),
      store('window.onstorage = enabled ? reload : null\nreturn {}'),
      // An incomplete edit can leave a constant that names itself. The rule still reads the rest of the file.
      `const options = { ...options, synced: {} }\n${store(`${listening}\nreturn { theme }`, 'options')}`,
      `const options = { actions: options.actions, synced: {} }\n${store(`${listening}\nreturn { theme, actions: options.actions }`, 'options')}`,
      store(`${listening}\nconst state = preview ? state : { theme }\nreturn state`),
      store('const more = [events]\nconst events = [more, \'storage\']\nuseEventListener(events, reload)\nreturn {}'),
      store(`${listening}\nconst state = { theme: preview ? toRef(state, 'theme') : theme }\nreturn { theme: state.theme }`),
    ],
    accepted: [
      // The store does not replicate its state.
      store(`${listening}\nreturn { theme }`, '{ synced: { state: false } }'),
      `const synced = { state: false }\n${store(`${listening}\nreturn { theme }`, '{ synced: { ...synced, actions: [] } }')}`,
      store(`${listening}\nreturn { theme }`, '{ synced: false }'),
      store(`${listening}\nreturn { theme }`, '{}'),
      // One-way settings.
      store('const oneWay = { listenToChanges: false }\nconst theme = useProfileSetting(\'theme\', \'\', oneWay)\nconst size = useDeviceSetting(\'size\', 1, { deep: true, ...oneWay })\nreturn { theme, size }'),
      store('const oneWay = { listenToChanges: false }\nconst theme = useProfileSetting(\'theme\', \'\', { listenToChanges: true, ...oneWay, deep: true, ...oneWay })\nreturn { theme }'),
      store('const cards = useProfileCharactersRef({ listenToChanges: false })\nreturn { cards }'),
      store('return { theme: useStorage(\'theme\', \'\', undefined, { listenToStorageChanges: false }) }'),
      // Private refs, and returned values that Pinia does not replicate from them.
      store(`${listening}\nconst shown = ref('')\nfunction read() { return { theme } }\nreturn { shown, read }`),
      store(`${listening}\nreturn { theme: computed(() => theme.value), initial: ref(theme.value), draft: refManualReset(theme), resetTheme: theme.reset }`),
      store(`${listening}\nreturn { ...{ theme }, theme: ref('') }`),
      store(`${listening}\nconst state = { theme, size: ref(1) }\nreturn { size: toRef(state, 'size') }`),
      store(`${listening}\nreturn { size: toRef(() => {\nfunction read() { return theme.value }\nreturn 1\n}) }`),
      // A plain object or array that a setup store returns is not state.
      store(`${listening}\nreturn { plain: { preferences: { theme } }, list: [theme], view: readonly({ theme }) }`),
      store(`${listening}\nreturn { panel: toRaw(reactive({ preferences: { theme } })), list: toRaw(readonly(reactive([theme]))) }`),
      store(`${listening}\nconst state = reactive({ theme })\nlet held = state\nconst raw = toRaw(preview ? held : state)\nreturn { raw, view: readonly(raw) }`),
      // An ordinary ref replaces the listening one before the store reads the variable.
      store('let theme = useProfileSetting(\'theme\', \'\')\ntheme = ref(\'\')\nreturn { theme }'),
      store('let theme = useProfileSetting(\'theme\', \'\')\ntheme = ref(theme.value)\nconst shown = theme\nif (preview)\n  return { shown: readonly(shown) }\nreturn { shown: toRef(() => theme.value) }'),
      store('let theme = ref(\'\')\nconst held = theme\ntheme = useProfileSetting(\'theme\', \'\')\nreturn { held }'),
      // Clearing the handler installs no listener.
      store('window.onstorage = null\nreturn {}'),
      store('const none = null\nfunction stop() {\n  window.onstorage = none\n  globalThis.onstorage = undefined\n}\nreturn { stop }'),
      // Unrelated calls.
      store('const theme = useProfileSetting(\'theme\')\nreturn { theme }').replace(', useProfileSetting }', ' }').replace('export', 'function useProfileSetting(key) { return key }\nexport'),
      `import { useProfileSetting } from './preview-settings'\n${store(`${listening}\nreturn { theme }`).replace(', useProfileSetting }', ' }')}`,
      `import * as local from './pinia'\nconst p = local\n${store(`${listening}\nreturn { theme }`).replace('defineStore(', 'p.defineStore(')}`,
      store('const frame = { window: bus }\nframe.window.addEventListener(\'storage\', reload)\nfunction attach(globalThis) { globalThis.window.addEventListener(\'storage\', reload) }\nreturn { attach }'),
      store('document.addEventListener(\'visibilitychange\', reload)\nbus.addEventListener(\'storage\', reload)\nuseEventListener(bus, \'storage\', reload)\nreturn {}'),
      `window.addEventListener('storage', reload)\n${store('return { theme: ref(\'\') }')}`,
    ],
  },
  'replicated state inside stage-shared, which imports its settings by path': {
    path: 'packages/stage-shared/src/stores/theme.ts',
    rule: 'airi/synced-persistence',
    rejected: [
      ...['../storage', '../storage/settings-runtime'].map(source => store(`${listening}\nreturn { theme }`).replace('@proj-airi/stage-shared/storage', source)),
      `import { useVersionedLocalStorage } from '../composables'\n${store('return { theme: useVersionedLocalStorage(\'theme\', \'\') }')}`,
    ],
    accepted: ['./storage', '../storage-preview'].map(source => store(`${listening}\nreturn { theme }`).replace('@proj-airi/stage-shared/storage', source)),
  },
}
