import { globSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

import { canvasFrame } from './cases/canvas-frame'
import { mmdStageAssembly } from './cases/mmd-stage-assembly'
import { previewSelection } from './cases/preview-selection'
import { syncedPersistence } from './cases/synced-persistence'

// The repository's own config on production file names, so a later config block that replaces a rule entry fails here.
const root = fileURLToPath(new URL('../../..', import.meta.url))
const eslint = new ESLint({ cwd: root })
const boundaryRule = /^(?:test\/|airi\/)|no-restricted-(?:imports|syntax|properties|globals)$/

/** The boundary rules that report `code`, one entry per diagnostic. */
async function reported(filePath: string, code: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath })
  expect(result.messages.filter(message => message.fatal)).toEqual([])
  return result.messages.flatMap(message => message.ruleId && boundaryRule.test(message.ruleId) ? [message.ruleId] : [])
}

interface Boundary {
  path: string
  rule: string
  /** Each one must give exactly one diagnostic, from `rule`. */
  rejected: string[]
  accepted: string[]
}

const app = 'apps/stage-tamagotchi/src'
const mmd = 'packages/stage-ui-mmd/src/composables/mmd'
const dynamicLayers = 'const layers = (await import(\'@proj-airi/motion-driver-humanoid/performance\')).createPerformanceLayers(options)'
const vue = (code: string) => `<script setup lang="ts">\n${code}\n</script>\n`
const writeFeatures = (list: string) => `app.commandLine.appendSwitch('enable-features', ${list})`
const joined = writeFeatures('enabledFeatures.join(\',\')')

// A rule with many cases keeps them in `cases/`, one file for each rule.
const boundaries: Record<string, Boundary> = {
  ...canvasFrame,
  ...mmdStageAssembly,
  ...previewSelection,
  ...syncedPersistence,
  'one combined Chromium feature write, in main/index.ts': {
    path: `${app}/main/index.ts`,
    rule: 'airi/single-feature-switch',
    rejected: [
      `${joined}\n${joined}`,
      `if (isLinux) {\n  ${joined}\n}\nfunction later() {\n  ${joined}\n}`,
      `const key = 'enable-features'\n${joined}\napp.commandLine.appendSwitch(key, enabledFeatures.join(','))`,
      `const { appendSwitch } = app.commandLine\n${joined}\nappendSwitch(\`enable-features\`, enabledFeatures.join(','))`,
      'app.commandLine.appendSwitch(\'enable-features\', \'A\')',
      'for (const feature of enabledFeatures)\n  app.commandLine.appendSwitch(\'enable-features\', feature)',
      `for (const feature of enabledFeatures) {\n  if (feature)\n    ${joined}\n}`,
      `while (${joined}) {}`,
      writeFeatures('enabledFeatures.join(\';\')'),
      `const separator = ' '\n${writeFeatures('enabledFeatures.join(separator)')}`,
    ],
    accepted: [
      joined,
      writeFeatures('enabledFeatures.join()'),
      writeFeatures('[...enabledFeatures, extra].join(`,`)'),
      `for (const feature of enabledFeatures) {\n  app.on(feature, () => ${joined})\n}`,
      `for (${joined}; ready; next()) {}`,
      `app.commandLine.appendSwitch('enable-unsafe-webgpu')\n${joined}\napp.commandLine.appendSwitch('ozone-platform-hint', 'auto')`,
      `${joined}\nconst flags = { 'enable-features': 'A' }`,
    ],
  },
  'no Chromium feature write elsewhere in the app': {
    path: `${app}/main/app/window.ts`,
    rule: 'airi/single-feature-switch',
    rejected: [joined, 'cli.appendSwitch(\'enable-features\', \'B\')'],
    accepted: ['cli.appendSwitch(\'other\', \'B\')', 'cli.getSwitchValue(\'enable-features\')'],
  },
  'no Chromium feature write in a file that may detect Wayland': {
    path: `${app}/main/app/ozone.ts`,
    rule: 'airi/single-feature-switch',
    rejected: [joined],
    accepted: ['cli.getSwitchValue(\'ozone-platform\')'],
  },
  'stage window placement in main': {
    path: `${app}/main/windows/stage/index.ts`,
    rule: 'no-restricted-properties',
    rejected: ['window.setBounds(bounds)', 'const stage = window\nstage.setBounds(bounds)', 'const { setBounds } = window', 'window.setPosition(0, 0)'],
    accepted: ['bindStageWindowToDisplay({ place: bounds => placeWindow(window, bounds) })', 'const bounds = window.getBounds()'],
  },
  'stage window placement in the stage page': {
    path: `${app}/renderer/pages/stage.vue`,
    rule: 'no-restricted-properties',
    rejected: [vue('stageWindow.setBounds(bounds)')],
    accepted: [vue('await moveToDisplay(displayId)')],
  },
  'performer layers belong to MMDBody': {
    path: 'packages/stage-ui-mmd/src/scene.ts',
    rule: 'ts/no-restricted-imports',
    rejected: [
      'import { createPerformanceLayers as create } from \'@proj-airi/motion-driver-humanoid/performance\'',
      'import * as performance from \'@proj-airi/motion-driver-humanoid/performance\'',
      'export { createPerformanceLayers } from \'@proj-airi/motion-driver-humanoid/performance\'',
    ],
    accepted: ['import { BODY_TICK } from \'@proj-airi/motion-driver-humanoid/performance\''],
  },
  'performer layers loaded at run time': {
    path: 'packages/stage-ui-mmd/src/scene.ts',
    rule: 'no-restricted-properties',
    rejected: ['const { createPerformanceLayers: create } = await import(\'@proj-airi/motion-driver-humanoid/performance\')', dynamicLayers],
    accepted: ['const { BODY_TICK } = await import(\'@proj-airi/motion-driver-humanoid/performance\')'],
  },
  'performer layers in the frame pipeline, which writes morphs': {
    path: `${mmd}/frame-pipeline.ts`,
    rule: 'no-restricted-properties',
    rejected: [dynamicLayers],
    accepted: ['mesh.morphTargetInfluences[0] = 1'],
  },
  'performer layers inside MMDBody': {
    path: `${mmd}/body/index.ts`,
    rule: 'ts/no-restricted-imports',
    rejected: ['import type { X } from \'@proj-airi/stage-ui-live2d\''],
    accepted: [
      'import { createPerformanceLayers } from \'@proj-airi/motion-driver-humanoid/performance\'',
      'import * as performance from \'@proj-airi/motion-driver-humanoid/performance\'\nperformance.createPerformanceLayers(options)',
      dynamicLayers,
    ],
  },
  'mmd takes no Live2D code': {
    path: 'packages/stage-ui-mmd/src/scene.ts',
    rule: 'ts/no-restricted-imports',
    rejected: ['import type { X } from \'@proj-airi/stage-ui-live2d\''],
    accepted: ['import type { X } from \'@proj-airi/motion-driver-natural\''],
  },
  'expression transports stay out of the decider barrel': {
    path: 'packages/stage-shared/src/expression-performance/index.ts',
    rule: 'ts/no-restricted-imports',
    rejected: [
      'export * from \'./affect-trace-diagnostics\'',
      'export * from \'./affect-trace-transport\'',
      'export { send as sendTrace } from \'./affect-trace-transport\'',
      'export { defineEventa } from \'@moeru/eventa\'',
    ],
    accepted: ['export * from \'./trace\'', 'export type { Trace } from \'./trace\''],
  },
  'expression transports loaded at run time': {
    path: 'packages/stage-shared/src/expression-performance/index.ts',
    rule: 'no-restricted-syntax',
    rejected: ['export const load = () => import(\'./affect-trace-diagnostics\')'],
    accepted: ['export const load = () => import(\'./catalog\')'],
  },
  'lab imports of qa-tools': {
    path: 'packages/lab-tools/src/t2-3d/player.ts',
    rule: 'ts/no-restricted-imports',
    rejected: [
      'import { readTranscript as read } from \'../../../qa-tools/src/model/transcript/jsonl\'',
      'export * from \'../../../qa-tools/src/model/transcript/jsonl\'',
      'import { readTranscript } from \'@proj-airi/qa-tools/src/model/transcript/jsonl\'',
    ],
    accepted: ['import { readTranscript } from \'@proj-airi/qa-tools/model/transcript/jsonl\'', 'import { report } from \'./qa-tools/report\''],
  },
  'lab imports of qa-tools at run time': {
    path: 'packages/lab-tools/src/t2-3d/player.ts',
    rule: 'no-restricted-syntax',
    rejected: ['const jsonl = await import(\'../../../qa-tools/src/model/transcript/jsonl\')', 'const jsonl = await import(`../../../qa-tools/src/model/transcript/jsonl`)'],
    accepted: ['const jsonl = await import(\'@proj-airi/qa-tools/model/transcript/jsonl\')'],
  },
  'qa-tools takes no lab code': {
    path: 'packages/qa-tools/src/run.ts',
    rule: 'ts/no-restricted-imports',
    rejected: ['import { score } from \'@proj-airi/lab-tools\'', 'export * from \'../../lab-tools/src/judging\''],
    accepted: ['import { score } from \'./score\'', 'const sets = \'packages/lab-tools/model-eval/sets\''],
  },
  'qa-tools loads no lab code at run time': {
    path: 'packages/qa-tools/src/run.ts',
    rule: 'no-restricted-syntax',
    rejected: ['const lab = await import(\'../../lab-tools/src/judging\')'],
    accepted: ['const score = await import(\'./score\')'],
  },
  'electron-vueuse renderer entry': {
    path: 'packages/electron-vueuse/src/index.ts',
    rule: 'ts/no-restricted-imports',
    rejected: [
      'export * from \'./main/loop\'',
      'export { loop as rendererLoop } from \'./main\'',
      'export * from \'./main-bridge\'',
      'import { app as electronApp } from \'electron\'',
      'export { createContext } from \'@moeru/eventa/adapters/electron/main\'',
      'export * from \'@proj-airi/electron-screen-capture/main\'',
    ],
    accepted: [
      'export * from \'./composables/use-electron-mouse\'',
      'export { followElectronMainState } from \'./composables/follow-electron-main-state\'',
      'import type { Point } from \'electron\'',
      'export type { LoopOptions } from \'./main/loop\'',
    ],
  },
  'electron-vueuse renderer entry at run time': {
    path: 'packages/electron-vueuse/src/index.ts',
    rule: 'no-restricted-syntax',
    rejected: ['export const load = () => import(\'./main/loop\')', 'export const load = () => import(\'electron\')'],
    accepted: ['export const load = () => import(\'./composables/use-electron-mouse\')', 'export const label = \'./main/loop\''],
  },
  'spine loaded state is in memory': {
    path: 'packages/stage-ui-spine/src/stores/spine.ts',
    rule: 'airi/vue-state',
    rejected: [
      'const isModelLoaded = useModelScopedSetting(\'loaded\', false)',
      'import { useModelScopedSetting as scoped } from \'@proj-airi/stage-shared/storage\'\nconst isModelLoaded = scoped(\'loaded\', false)',
      'import { useModelScopedSetting as ref } from \'@proj-airi/stage-shared/storage\'\nconst isModelLoaded = ref(false)',
      'const isModelLoaded = storage.useDeviceSetting(\'loaded\', false)',
      'import * as storage from \'@proj-airi/stage-shared/storage\'\nconst isModelLoaded = storage.ref(false)',
    ],
    accepted: [
      'const isModelLoaded = ref(false)',
      'const isModelLoaded = shallowRef<boolean>(false)',
      'import { ref as vueRef } from \'vue\'\nconst isModelLoaded = vueRef(false)',
      'const { isModelLoaded } = storeToRefs(store)',
      'import { useModelScopedSetting as scoped } from \'@proj-airi/stage-shared/storage\'\nconst scale = scoped(\'scale\', 1)',
    ],
  },
  'vrm emote state is shallow': {
    path: 'packages/stage-ui-three/src/components/Model/VRMModel.vue',
    rule: 'airi/vue-state',
    rejected: [
      vue('const vrmEmote = ref()'),
      vue('import { ref as deep } from \'vue\'\nconst vrmEmote = deep()'),
      vue('import { ref as shallowRef } from \'vue\'\nconst vrmEmote = shallowRef()'),
      vue('import * as Vue from \'vue\'\nconst vrmEmote = Vue.ref<Emote>()'),
      vue('const vrmEmote = computed(() => instance.emote)'),
    ],
    accepted: [
      vue('const vrmEmote = shallowRef<Emote>()'),
      vue('import * as Vue from \'vue\'\nconst vrmEmote = Vue.shallowRef<Emote>()'),
      vue('import { ref as deep } from \'vue\'\nconst scale = deep(1)'),
    ],
  },
  'deprecated Minecraft action agent': {
    path: 'integrations/minecraft/src/core.ts',
    rule: 'no-restricted-syntax',
    rejected: [
      'actionAgent.run()',
      'context.actionAgent.performAction(step)',
      'this.actionAgent?.performAction(step)',
      'run(actionAgent)',
      'const actionAgent = container.resolve(\'actionAgent\')',
      'const { actionAgent } = services\nactionAgent.getAvailableActions()',
    ],
    accepted: [
      'new ActionRegistry()',
      'const retired = { actionAgent: \'removed\' }',
      'const retired = { actionAgent: \'removed\' }\nlog(retired.actionAgent)',
      'const retired = { actionAgent: \'removed\' }\nretired.actionAgent.trim()',
      'const retired = { actionAgent: \'removed\' }\nconst { actionAgent } = retired\nactionAgent.trim()',
      'interface Retired { actionAgent: string }',
      'log(\'actionAgent\')',
    ],
  },
  'Minecraft plugin registration in a lifecycle hook': {
    path: 'integrations/minecraft/src/plugin.ts',
    rule: 'no-restricted-syntax',
    rejected: ['created', 'loadPlugin', 'spawned', 'beforeCleanup'].map(hook => `const plugin = { async ${hook}(mineflayer) { await mineflayer.loadPlugin(p) } }`),
    accepted: [
      'await mineflayer.loadPlugin(p)',
      'const plugin = { async created(mineflayer) { void mineflayer.loadPlugin(p) } }',
      'const plugin = { created(mineflayer) { mineflayer.on(\'ready\', async () => { await mineflayer.loadPlugin(p) }) } }',
      'const plugin = { loadPlugin: () => pathfinder }',
      'const plugin = { async created(mineflayer) { await mineflayer.ready() } }',
    ],
  },
  'qa tests run': {
    path: 'packages/qa-tools/src/run.test.ts',
    rule: 'test/no-disabled-tests',
    rejected: ['it.skip(\'runs\', () => expect(run()).toBe(true))'],
    accepted: ['it(\'runs\', () => expect(run()).toBe(true))'],
  },
  'qa tests assert': {
    path: 'packages/qa-tools/src/run.test.ts',
    rule: 'test/expect-expect',
    rejected: ['it(\'runs\', () => run())'],
    accepted: ['it(\'runs\', () => expect(run()).toBe(true))'],
  },
  'qa tests are not focused': {
    path: 'packages/qa-tools/src/run.test.ts',
    rule: 'test/no-only-tests',
    rejected: ['it.only(\'runs\', () => expect(run()).toBe(true))'],
    accepted: ['it(\'runs\', () => expect(run()).toBe(true))'],
  },
  'packages whose root entry only warns': {
    path: 'packages/stage-ui/src/entry.ts',
    rule: 'no-restricted-imports',
    rejected: ['import \'@proj-airi/stage-pages\'', 'import { X } from \'@proj-airi/stage-layouts\''],
    accepted: ['import { X } from \'@proj-airi/stage-layouts/components\''],
  },
  'main process window context': {
    path: `${app}/main/app/window.ts`,
    rule: 'no-restricted-imports',
    rejected: ['import { createContext as create } from \'@moeru/eventa/adapters/electron/main\''],
    accepted: ['import { createWindowContext } from \'../libs/electron/window-context\''],
  },
  'main process listeners': {
    path: `${app}/main/app/window.ts`,
    rule: 'no-restricted-properties',
    rejected: ['ipcMain.on(\'x\', run)', 'window.setMaxListeners(0)', 'const cpu = metric.cpu.percentCPUUsage'],
    accepted: ['app.on(\'x\', run)', 'const cpu = metric.cpu.cumulativeCPUUsage'],
  },
  'Linux backends run without Electron': {
    path: `${app}/main/services/linux-desktop/backends/kwin.ts`,
    rule: 'no-restricted-imports',
    rejected: ['import { app } from \'electron\'', 'import dbus from \'dbus-native\''],
    accepted: ['import { connect } from \'../dbus/transport\''],
  },
  'Linux backends take options': {
    path: `${app}/main/services/linux-desktop/backends/kwin.ts`,
    rule: 'no-restricted-syntax',
    rejected: ['const desktop = process.env.XDG_CURRENT_DESKTOP'],
    accepted: ['const desktop = options.env.XDG_CURRENT_DESKTOP'],
  },
  'mmd frame writes': {
    path: 'packages/stage-ui-mmd/src/scene.ts',
    rule: 'no-restricted-syntax',
    rejected: ['mesh.morphTargetInfluences[0] = 1', 'mesh.morphTargetInfluences[0]++', 'read(mmd.physics.bodies)', 'read(physics.bodies)'],
    accepted: ['const weight = mesh.morphTargetInfluences[0]', 'read(scene.bodies)'],
  },
  'visual baseline tolerance': {
    path: 'packages/stage-ui/src/a.visual.browser.test.ts',
    rule: 'no-restricted-syntax',
    rejected: ['await expect(element).toMatchScreenshot({ comparatorOptions: {} })'],
    accepted: ['await expect(element).toMatchScreenshot()', 'const options = { comparatorOptions: {} }'],
  },
  'headless Live2D motion imports': {
    path: 'packages/stage-ui-live2d/src/composables/live2d/natural-motion/a.ts',
    rule: 'ts/no-restricted-imports',
    rejected: ['import { Container } from \'pixi.js\'', 'import Model from \'../Model.vue\''],
    accepted: ['import { ease } from \'./ease\''],
  },
  'headless Live2D motion clocks': {
    path: 'packages/stage-ui-live2d/src/composables/live2d/natural-motion/a.ts',
    rule: 'no-restricted-globals',
    rejected: ['setTimeout(run, 10)', 'const width = window.innerWidth'],
    accepted: ['step(nowMs)'],
  },
  'deterministic motion': {
    path: 'packages/motion-driver-humanoid/src/x.ts',
    rule: 'no-restricted-properties',
    rejected: ['const now = performance.now()', 'const draw = Math.random()'],
    accepted: ['const draw = rng()', 'const floor = Math.floor(1)'],
  },
}

describe.each(Object.entries(boundaries))('%s', (_, { path, rule, rejected, accepted }) => {
  it.each(rejected)('rejects %s', async (code) => {
    expect(await reported(path, code)).toEqual([rule])
  }, 60_000)

  it.each(accepted)('accepts %s', async (code) => {
    expect(await reported(path, code)).toEqual([])
  }, 60_000)
})

// The README's support table names the paths. Its file rows cover one module, and its folder rows cover what is inside.
describe('rules that leave upstream code alone', () => {
  const [gap] = canvasFrame['a visible canvas keeps its frame across a wait'].rejected
  const [twoOwners] = syncedPersistence['replicated state has one owner'].rejected
  const constEnum = 'export const enum Mode { On }'

  it.each([
    ['airi/canvas-frame', 'plugins/airi-plugin-claude-code/src/probe.ts', 'plugins/airi-plugin-web-extension/src/probe.ts', gap],
    ['airi/canvas-frame', 'packages/ui-timeline/src/components/probe.ts', 'packages/ui/src/components/probe.ts', gap],
    ['airi/synced-persistence', 'packages/stage-ui/src/stores/modules/artistry.ts', 'packages/stage-ui/src/stores/modules/artistry-probe.ts', twoOwners],
    ['airi/synced-persistence', 'packages/stage-pages/src/pages/v2/probe.ts', 'packages/stage-pages/src/pages/probe.ts', twoOwners],
  ])('%s skips %s but not %s', async (rule, kept, supported, code) => {
    expect(await reported(supported, code)).toEqual([rule])
    expect(await reported(kept, code)).toEqual([])
    expect(await reported(kept, constEnum)).toEqual(['no-restricted-syntax'])
  }, 60_000)

  // WXT loads the extension from `entrypoints/`, outside `src/`.
  it.each([
    ['content.ts', gap],
    ['popup/App.vue', canvasFrame['a visible canvas keeps its frame in a component'].rejected[0]],
  ])('airi/canvas-frame covers the extension entrypoint %s', async (entrypoint, code) => {
    expect(await reported(`plugins/airi-plugin-web-extension/entrypoints/${entrypoint}`, code)).toEqual(['airi/canvas-frame'])
  }, 60_000)
})

describe('surfaces that preview a provider', () => {
  const [selects] = previewSelection['a provider preview keeps the selection in its script'].rejected
  const [binds] = previewSelection['a provider preview keeps the selection in its template'].rejected
  const providers = 'packages/stage-pages/src/pages/settings/providers'
  const shared = 'packages/stage-ui/src/components/scenarios/providers'
  const pages = globSync(`${providers}/{speech,transcription}/**/*.vue`, { cwd: root })

  it.each([
    ...pages,
    ...['speech-playground', 'speech-playground-openai-compatible', 'transcription-playground', 'voicevox-family-settings'].map(name => `${shared}/${name}.vue`),
  ])('keep the selection in %s', async (path) => {
    expect(await reported(path, selects)).toEqual(['airi/preview-selection'])
    expect(await reported(path, binds)).toEqual(['airi/preview-selection'])
  }, 60_000)

  it('include the pages of both kinds', () => {
    expect(pages).toContain(`${providers}/speech/openai-compatible-audio-speech.vue`)
    expect(pages).toContain(`${providers}/transcription/browser-web-speech-api.vue`)
  })

  it.each([
    'packages/stage-pages/src/pages/settings/modules/speech.vue',
    'packages/stage-pages/src/pages/settings/modules/hearing/transcriber.vue',
    `${providers}/chat/[providerId].vue`,
  ])('leave the explicit selection to %s', async (path) => {
    expect(await reported(path, selects)).toEqual([])
    expect(await reported(path, binds)).toEqual([])
  }, 60_000)
})

describe('the owners of the MMD stage composition', () => {
  const [composes] = mmdStageAssembly['a host leaves the MMD stage composition to the assembly'].rejected
  const [, pushes] = mmdStageAssembly['a host leaves the stages of its MMD body to the assembly'].rejected

  it.each([
    'packages/qa-tools/src/t2-3d/runner/run.ts',
    'packages/qa-tools/src/t2-3d/contact/surface-mmd.ts',
    'packages/lab-tools/src/t2-3d/trial/bodies.ts',
    `${mmd}/travel-stage-host.ts`,
    'packages/stage-ui/src/components/scenes/probe.ts',
    `${app}/renderer/probe.ts`,
  ])('do not include %s', async (path) => {
    expect(await reported(path, pushes)).toContain('airi/mmd-stage-assembly')
  }, 60_000)

  it.each([`${mmd}/stage-assembly.ts`, `${mmd}/stage-composition.ts`, `${mmd}/body/fixture.ts`, `${mmd}/body/body.test.ts`])('include %s', async (path) => {
    expect(await reported(path, composes)).toEqual([])
    expect(await reported(path, pushes)).toEqual([])
  }, 60_000)
})

// A flat config rule entry replaces an earlier one, so each block that narrows a rule must restate what it replaces.
describe('restrictions that a narrower block must keep', () => {
  const constEnum = 'export const enum Mode { On }'
  const prototype = 'read(target.__proto__)'
  const storage = 'read(window.localStorage)'
  const ozone = 'const ozone = await import(\'./ozone\')'

  it.each([
    [`${app}/main/index.ts`, [constEnum, storage], 'no-restricted-syntax'],
    [`${app}/main/services/linux-desktop/backends/kwin.ts`, [constEnum, storage, ozone], 'no-restricted-syntax'],
    [`${app}/main/services/linux-desktop/backends/kwin.ts`, [joined], 'airi/single-feature-switch'],
    [`${app}/main/services/linux-desktop/index.ts`, ['import dbus from \'dbus-native\'', 'import localforage from \'localforage\'', 'import { useLocalStorage } from \'@vueuse/core\''], 'no-restricted-imports'],
    [`${app}/main/services/linux-desktop/dbus/transport.ts`, ['import { app } from \'electron\'', 'import { createContext } from \'@moeru/eventa/adapters/electron/main\''], 'no-restricted-imports'],
    [`${app}/main/windows/stage/index.ts`, ['ipcMain.on(\'x\', run)', 'window.setMaxListeners(0)', prototype], 'no-restricted-properties'],
    [`${app}/main/app/window.ts`, [prototype], 'no-restricted-properties'],
    ['packages/motion-driver-humanoid/src/x.ts', [prototype], 'no-restricted-properties'],
    ['packages/motion-driver-humanoid/src/x.ts', ['read(global)', 'setTimeout(run, 10)'], 'no-restricted-globals'],
    ['packages/stage-ui-live2d/src/composables/live2d/natural-motion/a.ts', ['read(localStorage)', 'read(self)'], 'no-restricted-globals'],
    ['packages/stage-ui-mmd/src/scene.ts', [constEnum, storage], 'no-restricted-syntax'],
    ['packages/stage-ui-mmd/src/scene.ts', [prototype], 'no-restricted-properties'],
    [`${mmd}/frame-pipeline.ts`, [constEnum, storage], 'no-restricted-syntax'],
    [`${mmd}/body/index.ts`, [constEnum, storage, 'mesh.morphTargetInfluences[0] = 1'], 'no-restricted-syntax'],
    ['packages/stage-ui-spine/src/stores/spine.ts', [constEnum, storage], 'no-restricted-syntax'],
    ['packages/stage-ui-three/src/components/Model/VRMModel.vue', [vue(storage)], 'no-restricted-syntax'],
    ['packages/stage-shared/src/expression-performance/index.ts', [constEnum, storage], 'no-restricted-syntax'],
    ['packages/lab-tools/src/player.ts', [constEnum], 'no-restricted-syntax'],
    ['packages/qa-tools/src/run.ts', [constEnum], 'no-restricted-syntax'],
    ['packages/electron-vueuse/src/index.ts', [constEnum], 'no-restricted-syntax'],
    ['integrations/minecraft/src/core.ts', [constEnum], 'no-restricted-syntax'],
    ['packages/stage-ui/src/a.visual.browser.test.ts', [constEnum], 'no-restricted-syntax'],
  ])('keeps them in %s: %j', async (path, snippets, rule) => {
    for (const code of snippets)
      expect(await reported(path, code), code).toEqual([rule])
  }, 60_000)
})
