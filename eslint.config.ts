import { readFileSync } from 'node:fs'

import oxlint from 'eslint-plugin-oxlint'
import slop from 'eslint-plugin-slop'

import { defineConfig } from '@moeru/eslint-config'

import { canvasFrame } from './scripts/dev-tools/lint/canvas-frame'
import { live2dTouch } from './scripts/dev-tools/lint/live2d-touch'
import { mmdStageAssembly } from './scripts/dev-tools/lint/mmd-stage-assembly'
import { noDynamicI18nKey } from './scripts/dev-tools/lint/no-dynamic-i18n-key'
import { previewSelection } from './scripts/dev-tools/lint/preview-selection'
import { singleFeatureSwitch } from './scripts/dev-tools/lint/single-feature-switch'
import { syncedPersistence } from './scripts/dev-tools/lint/synced-persistence'
import { vueState } from './scripts/dev-tools/lint/vue-state'
import { upstreamPaths } from './scripts/dev-tools/project-policy'

// ESLint caches results per plugin version, so change the version with a rule.
const airiPlugin = {
  meta: { name: 'airi', version: '30' },
  rules: {
    'canvas-frame': canvasFrame,
    'live2d-touch': live2dTouch,
    'mmd-stage-assembly': mmdStageAssembly,
    'no-dynamic-i18n-key': noDynamicI18nKey,
    'preview-selection': previewSelection,
    'single-feature-switch': singleFeatureSwitch,
    'synced-persistence': syncedPersistence,
    'vue-state': vueState,
  },
}

/** The files and folders that the root README's support table keeps from upstream. */
const keptFromUpstream = upstreamPaths(readFileSync(new URL('README.md', import.meta.url), 'utf8')).flatMap(path => [path, `${path}/**`])

/** `no-restricted-imports` does not see `import()`, so a boundary that a run-time import can cross adds this selector. */
function restrictDynamicImport({ regex, message }: { regex: string, message: string }) {
  const pattern = `/${regex.replaceAll('/', '\\/')}/`
  return { message, selector: `ImportExpression[source.value=${pattern}], ImportExpression > TemplateLiteral.source > TemplateElement[value.raw=${pattern}]` }
}

// The preset bans these. A rule entry replaces the earlier one, so a block that sets either rule repeats them.
const presetRestrictedGlobals = ['global', 'self'].map(name => ({ name, message: 'Use `globalThis` instead.' }))
const presetRestrictedProperties = [
  { property: '__proto__', message: 'Use `Object.getPrototypeOf` or `Object.setPrototypeOf` instead.' },
  ...['__defineGetter__', '__defineSetter__'].map(property => ({ property, message: 'Use `Object.defineProperty` instead.' })),
  ...['__lookupGetter__', '__lookupSetter__'].map(property => ({ property, message: 'Use `Object.getOwnPropertyDescriptor` instead.' })),
]

const mmdRestrictedPatterns = [{
  regex: '(^|/)stage-ui-live2d(/|$)',
  message: 'Keep shared motion math in a renderer-neutral motion driver.',
}]

const performanceLayersMessage = 'MMDBody owns the performer layers for the scene and headless runner.'

const mainRestrictedProperties = [...presetRestrictedProperties, {
  object: 'ipcMain',
  property: 'on',
  message: 'Register the operation through the shared Eventa context.',
}, {
  property: 'setMaxListeners',
  message: 'Share the window context and dispose listeners on close.',
}, {
  property: 'percentCPUUsage',
  message: 'Other callers share the interval. Measure the change in cumulativeCPUUsage.',
}]

const labImportRestriction = {
  regex: '(^|/)lab-tools(/|$)',
  message: 'Research may import QA. Export shared QA helpers from qa-tools.',
}

const qaSourceRestriction = {
  regex: '^(?:(?:\\.\\.?/)*\\.\\./(?:packages/)?qa-tools(?:/|$)|@proj-airi/qa-tools/(?:src|dist)(?:/|$))',
  message: 'Use a qa-tools package export.',
}

const expressionTransportRestriction = {
  regex: '(?:-(?:diagnostics|transport)$|^@moeru/eventa(?:/|$))',
  message: 'Expose diagnostic transports through their own package subpath.',
}

const electronMainRestriction = {
  regex: '^(?:electron(?:/main)?|@moeru/eventa/adapters/electron/main|@proj-airi/[^/]+/main(?:/.*)?|(?:\\.\\.?/)+main(?:[-/].*)?)$',
  message: 'Keep main process code behind the electron-vueuse main entry.',
}

const ozoneImportRestriction = {
  // Matches any specifier that names the ozone module: sibling (`./ozone`), relative from any depth
  // (`../../app/ozone`), and alias (`@/main/app/ozone`), with or without `.ts`.
  // `ozone.ts` is the only module with that name under apps/stage-tamagotchi/src.
  regex: '(^|/)ozone(\\.ts)?$',
  message: 'Do not detect Wayland per call site. Read the host capability snapshot from the host capability service (main/services/electron/host-capabilities.ts) instead.',
}

/** The modules that resolve Wayland once, and their tests. */
const waylandOwners = [
  'apps/stage-tamagotchi/src/main/app/ozone.ts',
  'apps/stage-tamagotchi/src/main/app/ozone.test.ts',
  'apps/stage-tamagotchi/src/main/index.ts',
  'apps/stage-tamagotchi/src/main/services/electron/host-capabilities.ts',
  'apps/stage-tamagotchi/src/main/services/electron/host-capabilities.test.ts',
]

const eager3dImportPaths = ['@proj-airi/stage-ui-mmd', '@proj-airi/stage-ui-three'].map(name => ({
  name,
  allowTypeImports: true,
  message: 'The package root loads the 3D scene. Import a three-free subpath, or load the scene with defineAsyncComponent.',
}))

// Regular expressions, because gitignore-style groups cannot re-include a subpath of an excluded directory.
const eager3dImportPatterns = [{
  regex: '^(?:three|@moeru/three-mmd|@pixiv/three-vrm|@tresjs/)',
  allowTypeImports: true,
  message: 'This library belongs to the 3D renderers. Load the code that needs it with a dynamic import().',
}, {
  // The allowed subpaths are the three-free stores, constants, and helpers.
  regex: '^@proj-airi/stage-ui-(?:mmd|three)/(?!stores(?:/|$)|constants/|assets/|composables/mmd/overlay-flags$|composables/hit-test$)',
  allowTypeImports: true,
  message: 'This module loads three on the eager Live2D path. Load it with a dynamic import() instead.',
}]

const sharedRestrictedSyntax = [
  {
    message: 'Avoid `error instanceof Error ? error.message : ...`. Use `errorMessageFrom(error)` from \'@moeru/std\' (or `errorMessageFromUnknown(error, fallback)` from \'@proj-airi/stage-shared\'). Pair with `?? \'fallback\'` when a default is needed.',
    selector: 'ConditionalExpression[test.type=\'BinaryExpression\'][test.operator=\'instanceof\'][test.right.name=\'Error\'][consequent.type=\'MemberExpression\'][consequent.property.name=\'message\']',
  },
  {
    message: 'Omit TypeScript and JavaScript source extensions from relative imports, dynamic imports, and re-exports.',
    selector: [
      'ImportDeclaration[source.value=/^\\.{1,2}\\/.*\\.[cm]?[jt]sx?$/]',
      'ExportNamedDeclaration[source.value=/^\\.{1,2}\\/.*\\.[cm]?[jt]sx?$/]',
      'ExportAllDeclaration[source.value=/^\\.{1,2}\\/.*\\.[cm]?[jt]sx?$/]',
      'ImportExpression[source.value=/^\\.{1,2}\\/.*\\.[cm]?[jt]sx?$/]',
    ].join(', '),
  },
  'TSEnumDeclaration[const=true]',
  'TSExportAssignment',
]

const apiRestrictedSyntax = [
  {
    message: 'Do not mock internal project modules with vi.mock or vi.doMock. Inject the collaborator through the route, service, or factory boundary and pass a fake or spy in tests.',
    selector: 'CallExpression[callee.type=\'MemberExpression\'][callee.object.name=\'vi\'][callee.property.name=/^(mock|doMock)$/][arguments.0.type=\'Literal\'][arguments.0.value=/^(\\.|@proj-airi\\/|~)/]',
  },
  {
    message: 'Do not use vi.hoisted. If a test needs a collaborator spy, expose an explicit dependency injection point instead of hoisting module mocks.',
    selector: 'CallExpression[callee.type=\'MemberExpression\'][callee.object.name=\'vi\'][callee.property.name=\'hoisted\']',
  },
  {
    message: 'Omit TypeScript and JavaScript source extensions from relative imports, dynamic imports, and re-exports.',
    selector: [
      'ImportDeclaration[source.value=/^\\.{1,2}\\/.*\\.[cm]?[jt]sx?$/]',
      'ExportNamedDeclaration[source.value=/^\\.{1,2}\\/.*\\.[cm]?[jt]sx?$/]',
      'ExportAllDeclaration[source.value=/^\\.{1,2}\\/.*\\.[cm]?[jt]sx?$/]',
      'ImportExpression[source.value=/^\\.{1,2}\\/.*\\.[cm]?[jt]sx?$/]',
    ].join(', '),
  },
]

const sharedRestrictedImportPaths = [
  ...['@proj-airi/stage-pages', '@proj-airi/stage-layouts'].map(name => ({
    name,
    message: 'This entry point only warns. Import an exported subpath.',
  })),
  {
    name: '@better-fetch/fetch',
    message: 'Use `ofetch` for HTTP requests. In a better-auth client plugin, type it with `BetterAuthClientPlugin` from `better-auth/client`.',
  },
  {
    name: 'awilix',
    message: 'Use `injeca` for dependency injection.',
  },
  {
    name: 'colorjs.io',
    message: 'Use `culori` for color parsing and conversion.',
  },
  {
    name: 'debug',
    message: 'Use `@guiiai/logg` and its debug log level.',
  },
  {
    name: 'localforage',
    message: 'Use the unstorage instance in `@proj-airi/stage-ui/database/storage`. Mount an IndexedDB store there and read and write raw values.',
  },
]

const storageRestrictedImports = [
  ...sharedRestrictedImportPaths,
  {
    name: '@vueuse/core',
    importNames: ['useLocalStorage'],
    message: 'Use `useProfileSetting` or `useDeviceSetting` from `@proj-airi/stage-shared/storage` instead of `useLocalStorage`.',
  },
  {
    name: '@proj-airi/stage-shared/composables',
    importNames: [
      'useLocalStorageManualReset',
      'useModelScopedLocalStorage',
      'useModelScopedLocalStorageManualReset',
      'useVersionedLocalStorage',
      'useVersionedLocalStorageManualReset',
    ],
    message: 'Use `@proj-airi/stage-shared/storage` (`useProfileSetting`, `useDeviceSetting`, `useModelScopedSetting`, `useVersionedProfileSetting`, `useVersionedDeviceSetting`) instead.',
  },
]

const mainRestrictedImports = [...storageRestrictedImports, {
  name: '@moeru/eventa/adapters/electron/main',
  importNames: ['createContext'],
  allowTypeImports: true,
  message: 'Use createWindowContext or createAppContext from libs/electron/window-context.',
}]

const linuxDesktop = 'apps/stage-tamagotchi/src/main/services/linux-desktop'
const electronImport = { name: 'electron', message: 'Only the bridge entry point loads Electron. Backends run in Node.' }
const dbusImport = { name: 'dbus-native', message: 'Use the shared bus in dbus/transport.' }

const minecraftHook = ':matches(Property, MethodDefinition)[key.name=/^(created|loadPlugin|spawned|beforeCleanup)$/] > :function.value'

/** The methods of the removed ActionAgent class, and `run`. Any other method can belong to ordinary data of that name. */
const actionAgentMethod = '[property.name=/^(performAction|getAvailableActions|init|destroy|run)$/]'

const honoJsonRestriction = {
  message: 'Use `ok`, `created`, `noContent`, `list`, or `paginated` from \'@proj-airi/backend-shared/http\'. See server/docs/ai/adr/2026-10-19-http-response-conventions.md for the exceptions.',
  selector: 'CallExpression[callee.type=\'MemberExpression\'][callee.object.type=\'Identifier\'][callee.object.name=/^(c|context)$/][callee.property.name=\'json\']',
}

const localStorageGlobal = {
  name: 'localStorage',
  message: 'Use `@proj-airi/stage-shared/storage` (`useProfileSetting`, `useDeviceSetting`, `useModelScopedSetting`) instead of direct `localStorage`.',
}

const localStorageRestriction = {
  message: 'Use `@proj-airi/stage-shared/storage` instead of `window.localStorage` or `globalThis.localStorage`.',
  selector: 'MemberExpression[property.name=\'localStorage\']',
}

const waylandDetectionRestriction = {
  message: 'Do not detect Wayland per call site. Read the host capability snapshot from the host capability service (main/services/electron/host-capabilities.ts) instead.',
  // Covers literal specifiers, template literals whose static parts name ozone (including `${base}/ozone`),
  // and string concatenations. Fully computed specifiers such as `import(name)` cannot be decided statically.
  selector: [
    'ImportExpression[source.value=/(^|\\/)ozone(\\.ts)?$/]',
    'ImportExpression > TemplateLiteral.source > TemplateElement[value.raw=/ozone/]',
    'ImportExpression > TemplateLiteral.source > Literal[value=/ozone/]',
    'ImportExpression > BinaryExpression.source Literal[value=/ozone/]',
  ].join(', '),
}

const activeCardRuntimeRestrictions = [
  {
    message: 'Do not read `activeCard` or `activeCardId` in runtime code. Resolve settings for the conversation character through `useCharacterRuntimeConfig()` in `stores/character/runtime-config`.',
    selector: 'MemberExpression[property.type=\'Identifier\'][property.name=/^(activeCard|activeCardId)$/]',
  },
  {
    message: 'Do not destructure `activeCard` or `activeCardId` in runtime code. Resolve settings for the conversation character through `useCharacterRuntimeConfig()` in `stores/character/runtime-config`.',
    selector: 'ObjectPattern > Property[key.type=\'Identifier\'][key.name=/^(activeCard|activeCardId)$/]',
  },
]

export default defineConfig({
  masknet: false,
  // Load the root Oxlint plugin below. Package auto-detection depends on the virtual store location.
  oxlint: false,
  perfectionist: false,
  preferArrow: false,
  sonarjs: false,
  sortPackageJsonScripts: false,
  typescript: true,
  unocss: true,
  vue: true,
}, oxlint.configs['flat/recommended'], {
  ignores: [
    'eslint-suppressions.json',
    'cspell.config.yaml',
    'cspell.config.yml',
    '**/assets/js/**',
    'packages/cloud-client/src/generated/**', // Hey API owns these files.
    'packages/cloud-client/openapi.yaml', // Generated from the Cloud protobuf contract.
    '**/assets/live2d/models/**',
    'packages/motion-library/library/**', // `pnpm -F @proj-airi/motion-library bake` writes these files.
    'apps/stage-tamagotchi/out/**',
    'apps/stage-tamagotchi-kirie/addons/**',
    'apps/stage-tamagotchi-kirie/tests/**/bin/**',
    'apps/stage-tamagotchi-kirie/tests/**/obj/**',
    'apps/stage-tamagotchi/src/bindings/**',
    'apps/stage-tamagotchi-electron/out/**',
    'apps/stage-tamagotchi-electron/src/renderer/bindings/**',
    '**/drizzle/**',
    '**/.astro/**',
    'docs/superpowers/**',
    '.agents/**',
    '.github/**',
    '.jj/**',
    'CLAUDE.md', // Skip the symbolic link
  ],
}, {
  name: 'airi/slop',
  files: ['**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx,vue}'],
  plugins: { slop },
  // Full inspection keeps editor and CI results independent of Git history.
  settings: { slop: { inspection: { mode: 'full' } } },
  rules: {
    'slop/max-comment-length': 'warn',
    'slop/no-chained-type-assertions': 'warn',
    // Product strings can use this punctuation.
    'slop/no-em-dash': 'off',
    'slop/no-jargon': 'warn',
    'slop/no-static-only-class': 'warn',
    'slop/no-trivial-functions': 'warn',
    // Named primitive aliases can express domain concepts.
    'slop/no-trivial-type-aliases': 'off',
    // The autofix workflow must preserve existing comment syntax.
    'slop/prefer-jsdoc': 'off',
  },
}, {
  name: 'airi/qa-test-coverage',
  files: ['packages/qa-tools/src/**/*.test.ts'],
  rules: {
    'test/no-disabled-tests': 'error',
    'test/expect-expect': 'error',
  },
}, {
  name: 'airi/mmd-dependencies',
  files: ['packages/stage-ui-mmd/**/*.{ts,vue}'],
  rules: {
    'ts/no-restricted-imports': ['error', {
      patterns: mmdRestrictedPatterns,
    }],
  },
}, {
  // `x18n check` finds a key missing from `en` only when the call names it in full.
  // eslint-suppressions.json holds the call sites that predate the rule.
  name: 'airi/i18n-keys',
  files: ['**/*.{ts,tsx,mts,cts,vue}'],
  ignores: ['**/*.{test,spec}.{ts,tsx,mts,cts}'],
  plugins: { airi: airiPlugin },
  rules: {
    'airi/no-dynamic-i18n-key': 'error',
  },
}, {
  files: ['**/*.{ts,tsx,mts,cts,vue}'],
  ignores: [
    '**/*.{test,spec,story}.{ts,tsx,mts,cts,vue}',
    '**/stories/**',
  ],
  rules: {
    'ts/no-explicit-any': 'error',
  },
}, {
  rules: {
    'antfu/import-dedupe': 'error',
    // TODO: remove this
    'depend/ban-dependencies': 'warn',
    'import/order': 'off',
    'markdown/require-alt-text': 'off',
    'no-console': ['error', { allow: ['warn', 'error', 'info'] }],
    'no-restricted-imports': ['error', {
      paths: sharedRestrictedImportPaths,
    }],
    // Catches the manual `error instanceof Error ? error.message : ...`
    // pattern AGENTS.md forbids. The selector matches a ConditionalExpression
    // whose test is `<x> instanceof Error` and whose consequent is `<x>.message`,
    // so it does NOT false-positive on `error instanceof Error ? error : new Error(...)`
    // (where the consequent is the error itself, not its `.message`). Antfu's
    // default no-restricted-syntax patterns are preserved alongside.
    'no-restricted-syntax': ['error', ...sharedRestrictedSyntax],
    'pnpm/json-enforce-catalog': 'off',
    'pnpm/json-valid-catalog': 'off',
    'pnpm/yaml-enforce-settings': 'off',
    // 'sonarjs/cognitive-complexity': 'off',
    // 'sonarjs/no-commented-code': 'off',
    // 'sonarjs/pseudo-random': 'off',
    'style/padding-line-between-statements': 'error',
    'vue/prefer-separate-static-class': 'off',
    'yaml/plain-scalar': 'off',
  },
}, {
  // The character mind's core is pure: it composes the pure rules of stage-shared and nothing that needs a window.
  // See docs/ai/adr/2026-11-17-character-mind-direction.md, decision 9.
  name: 'airi/character-mind-pure',
  files: ['packages/character-mind/src/**'],
  rules: {
    'ts/no-restricted-imports': ['error', {
      paths: [
        ...['vue', 'pinia', '@proj-airi/stage-shared', '@proj-airi/stage-shared/composables'].map(name => ({
          name,
          message: 'The character mind imports only the pure rules of @proj-airi/stage-shared/expression-performance and /situation.',
        })),
        { name: '@proj-airi/motion-driver-natural', message: 'The character mind imports only the pure rules: /idle-schedule, /idle-errands, /cursor-notice, and the /emotions recipe table, and types from /idle-activities and /cue-gestures.' },
      ],
      patterns: [{
        group: ['@vueuse/*', '@proj-airi/stage-ui*', '@proj-airi/stage-shared/stores/*'],
        message: 'The character mind imports only the pure rules of @proj-airi/stage-shared/expression-performance and /situation.',
      }, {
        // The idle schedule, the errand pacing, and the cursor episode draw are pure (airi/deterministic-motion), and the
        // emotion recipe table is data the mind's gesture policy reads; the rest of Natural is the performer.
        regex: '^@proj-airi/motion-driver-natural/(?!idle-schedule$|idle-errands$|idle-activities$|cursor-notice$|cue-gestures$|emotions$)',
        message: 'The character mind imports only the pure rules: /idle-schedule, /idle-errands, /cursor-notice, and the /emotions recipe table, and types from /idle-activities and /cue-gestures.',
      }, {
        regex: '^@proj-airi/motion-driver-natural/(?:idle-activities|cue-gestures)$',
        allowTypeImports: true,
        message: 'The character mind imports only types from /idle-activities and /cue-gestures, which hold the performers.',
      }],
    }],
  },
}, {
  // Only the shell (mind.ts) owns a clock. The core takes time and random draws as arguments.
  name: 'airi/character-mind-pure/core',
  files: ['packages/character-mind/src/**'],
  ignores: ['packages/character-mind/src/mind.ts', '**/*.test.ts'],
  rules: {
    'no-restricted-properties': ['error', ...[['Math', 'random'], ['Date', 'now'], ['performance', 'now']].map(([object, property]) => ({
      object,
      property,
      message: 'The core of the character mind takes nowMs and rng as arguments.',
    }))],
    'no-restricted-globals': ['error', ...['setTimeout', 'setInterval', 'setImmediate', 'requestAnimationFrame', 'queueMicrotask'].map(name => ({
      name,
      message: 'The core of the character mind runs no timers.',
    }))],
  },
}, {
  name: 'airi/deterministic-motion',
  files: ['packages/motion-driver-{natural,humanoid}/src/**/*.ts', 'packages/stage-ui-live2d/src/composables/live2d/natural-motion/**/*.ts'],
  // The NaturalMotion constructor draws the initial seed when its caller supplies none.
  ignores: ['**/*.test.ts', 'packages/motion-driver-natural/src/natural-motion.ts'],
  rules: {
    'no-restricted-properties': ['error', ...presetRestrictedProperties, ...[['Math', 'random'], ['Date', 'now'], ['performance', 'now']].map(([object, property]) => ({
      object,
      property,
      message: 'The pure rules take time and random draws as arguments.',
    }))],
    'no-restricted-globals': ['error', ...presetRestrictedGlobals, ...['setTimeout', 'setInterval', 'setImmediate', 'requestAnimationFrame', 'queueMicrotask'].map(name => ({
      name,
      message: 'The pure rules run no timers.',
    }))],
  },
}, {
  // The eager Live2D path may import only the three-free 3D subpaths; scenes load through `import()`.
  // Pocket was retired. See docs/ai/adr/2026-11-04-lazy-3d-renderers.md.
  name: 'airi/lazy-3d-renderers',
  files: [
    'packages/{stage-ui,stage-layouts,stage-pages}/src/**/*.{ts,vue}',
    'apps/stage-{tamagotchi,web}/src/**/*.{ts,vue}',
  ],
  ignores: ['**/*.test.ts', '**/pages/devtools/**'],
  rules: {
    'ts/no-restricted-imports': ['error', {
      paths: eager3dImportPaths,
      patterns: eager3dImportPatterns,
    }],
  },
}, {
  // These tests write records with localforage, as releases before the unstorage migration did.
  // They prove that the unstorage mounts read those records and that an earlier release reads new ones.
  files: [
    'packages/stage-ui/src/database/storage.browser.test.ts',
    'packages/stage-ui/src/database/repos/character-state.repo.browser.test.ts',
    'packages/stage-ui/src/database/repos/display-models.repo.browser.test.ts',
    'packages/stage-ui/src/database/repos/stickers.repo.browser.test.ts',
  ],
  rules: {
    'no-restricted-imports': 'off',
  },
}, {
  files: ['server/apps/api/**/*.ts'],
  rules: {
    'no-restricted-syntax': ['error', ...apiRestrictedSyntax],
  },
}, {
  // Routes answer through the typed success responses, so each body follows the HTTP response rules.
  files: ['server/apps/api/src/**/*.ts'],
  ignores: ['**/*.test.ts'],
  rules: {
    'no-restricted-syntax': ['error', ...apiRestrictedSyntax, honoJsonRestriction],
  },
}, {
  name: 'airi/visual-baseline',
  files: ['packages/stage-ui/**/*.visual.browser.test.ts'],
  rules: {
    'no-restricted-syntax': ['error', ...sharedRestrictedSyntax, {
      selector: 'CallExpression[callee.property.name="toMatchScreenshot"] > ObjectExpression > Property[key.name=/^comparator(Name|Options)$/]',
      message: 'Set screenshot tolerance in the package Vitest configuration.',
    }],
  },
}, {
  // All persisted settings and structured data in client stages must use `@proj-airi/stage-shared/storage`
  // (IndexedDB `profile-<id>` / `device` / `blobs`) instead of direct `localStorage` or VueUse `useLocalStorage`.
  // The storage runtime itself, tests, and the fork's files that `docs/ai/context/state-persistence.md` keeps on
  // `localStorage` are exempted.
  files: [
    'packages/stage-*/src/**/*.{ts,tsx,vue}',
    'apps/stage-*/src/**/*.{ts,tsx,vue}',
    'apps/stage-tamagotchi-kirie/src-web/src/**/*.{ts,tsx,vue}',
  ],
  ignores: [
    '**/*.{test,spec,story}.{ts,tsx,vue}',
    'packages/stage-shared/src/storage/**',
    'packages/stage-shared/src/composables/**',
    // Settings documents whose owner also reads or clears the plain keys of an older release.
    'packages/stage-ui-mmd/src/stores/{performance-settings,natural-settings,clip-metadata}.ts',
    'packages/stage-ui-live2d/src/composables/live2d/natural-settings.ts',
    'packages/stage-ui/src/features/character-behavior/settings.ts',
    'packages/stage-ui/src/features/situation/inner-state.ts',
    'packages/stage-ui/src/stores/settings/analytics.ts',
    'packages/stage-shared/src/expression-documents/storage.ts',
    // The reset of all state, the move of old display settings, and the two moves of old credentials.
    'packages/stage-ui/src/persistence/{state-registry,client-storage-wipe,unscoped-model-settings}.ts',
    'packages/stage-ui/src/libs/retired-account.ts',
    'apps/stage-tamagotchi/src/renderer/bridges/opencode-go-migration.ts',
    // The startup screen shows before the client databases open, so its language comes from the first-paint mirror.
    'apps/stage-tamagotchi/src/renderer/modules/i18n.ts',
  ],
  rules: {
    'no-restricted-globals': ['error', localStorageGlobal],
    'no-restricted-imports': ['error', {
      paths: storageRestrictedImports,
    }],
    'no-restricted-syntax': ['error', ...sharedRestrictedSyntax, localStorageRestriction],
  },
}, {
  // A rule entry replaces the earlier one, so the two blocks below follow the client storage block. The first keeps its
  // own import patterns for the stage world; the second repeats the storage restriction for the desktop app.
  files: ['packages/motion-driver-{natural,humanoid}/src/**', 'packages/stage-shared/src/stage-world/**'],
  rules: {
    'no-restricted-imports': ['error', {
      patterns: [
        {
          group: ['three', 'three/*', 'vue', 'pinia', '@moeru/three-mmd*', '@proj-airi/stage-ui*'],
          message: 'Motion driver packages must remain renderer-neutral.',
        },
      ],
    }],
  },
}, {
  name: 'airi/headless-live2d-motion',
  files: ['packages/stage-ui-live2d/src/composables/live2d/natural-motion/**/*.ts'],
  ignores: ['**/*.test.ts'],
  rules: {
    'ts/no-restricted-imports': ['error', {
      patterns: [{
        group: ['pixi.js', 'pixi.js/*', '@pixi/*', '*.vue'],
        message: 'Natural motion also runs in Node without the scene or the Vue loader.',
      }],
    }],
    'no-restricted-globals': ['error', ...presetRestrictedGlobals, localStorageGlobal, 'window', 'setTimeout', 'setInterval', 'setImmediate', 'requestAnimationFrame', 'queueMicrotask'],
  },
}, {
  name: 'airi/mmd-frame-writes',
  files: ['packages/stage-ui-mmd/src/**/*.{ts,vue}'],
  ignores: ['**/*.{test,spec,story}.ts', '**/composables/mmd/frame-pipeline.ts', '**/stores/{performance-settings,natural-settings,clip-metadata}.ts'],
  rules: {
    'no-restricted-syntax': ['error', ...sharedRestrictedSyntax, localStorageRestriction, {
      selector: 'AssignmentExpression[left.object.property.name="morphTargetInfluences"], UpdateExpression[argument.object.property.name="morphTargetInfluences"]',
      message: 'Write a morph channel through the morph runtime. The frame pipeline restores the mixer values.',
    }, {
      selector: 'MemberExpression[object.property.name="physics"][property.name="bodies"], MemberExpression[object.name="physics"][property.name="bodies"]',
      message: 'Read pose data from the frame pipeline. Ammo bodies are private to the physics service.',
    }, ...mmdRestrictedPatterns.map(restrictDynamicImport)],
  },
}, {
  name: 'airi/mmd-performance-owner',
  files: ['packages/stage-ui-mmd/src/**/*.{ts,vue}'],
  ignores: ['**/*.test.ts', '**/composables/mmd/body/index.ts'],
  rules: {
    'ts/no-restricted-imports': ['error', {
      patterns: mmdRestrictedPatterns,
      paths: [{
        name: '@proj-airi/motion-driver-humanoid/performance',
        importNames: ['createPerformanceLayers'],
        message: performanceLayersMessage,
      }],
    }],
    // The import rule sees static imports. This one sees the factory taken from an `import()`.
    'no-restricted-properties': ['error', ...presetRestrictedProperties, { property: 'createPerformanceLayers', message: performanceLayersMessage }],
  },
}, {
  // The scene and the headless runner share one stage assembly. See docs/ai/adr/2026-12-24-mmd-stage-assembly.md.
  name: 'airi/mmd-stage-assembly',
  files: ['{apps,packages}/*/src/**/*.{ts,vue}'],
  ignores: [
    '**/*.{test,spec,story}.{ts,vue}',
    'packages/stage-ui-mmd/src/composables/mmd/{stage-assembly,stage-composition,body/fixture}.ts',
    ...keptFromUpstream,
  ],
  plugins: { airi: airiPlugin },
  rules: {
    'airi/mmd-stage-assembly': 'error',
  },
}, {
  // Two-way persistence of replicated state gives it a second writer. See docs/ai/context/state-persistence.md.
  name: 'airi/synced-persistence',
  files: ['{apps,packages}/*/src/**/*.{ts,vue}'],
  ignores: ['**/*.{test,spec,story}.{ts,vue}', ...keptFromUpstream],
  plugins: { airi: airiPlugin },
  rules: {
    'airi/synced-persistence': 'error',
  },
}, {
  // A wait between clearing a visible canvas and drawing it shows an empty frame.
  name: 'airi/canvas-frame',
  files: ['{apps,packages,plugins}/*/src/**/*.{ts,vue}', 'plugins/airi-plugin-web-extension/entrypoints/**/*.{ts,vue}'],
  ignores: ['**/*.{test,spec,story}.{ts,vue}', ...keptFromUpstream],
  plugins: { airi: airiPlugin },
  rules: {
    'airi/canvas-frame': 'error',
  },
}, {
  // A provider page previews with its own inputs. The module pages, which select, are outside this list.
  name: 'airi/preview-selection',
  files: [
    'packages/stage-pages/src/pages/settings/providers/{speech,transcription}/**/*.{ts,vue}',
    'packages/stage-ui/src/components/scenarios/providers/{speech-playground,speech-playground-openai-compatible,transcription-playground,voicevox-family-settings}.vue',
  ],
  ignores: ['**/*.{test,spec,story}.{ts,vue}'],
  plugins: { airi: airiPlugin },
  rules: {
    'airi/preview-selection': 'error',
  },
}, {
  // Upstream's tracker answers a touch at once. Under Natural, the scene and its model report it and the mind answers.
  name: 'airi/live2d-touch',
  files: ['packages/stage-ui-live2d/src/components/scenes/{Live2D,live2d/Model}.vue'],
  plugins: { airi: airiPlugin },
  rules: {
    'airi/live2d-touch': 'error',
  },
}, {
  name: 'airi/transient-model-state',
  files: ['packages/stage-ui-spine/src/stores/spine.ts', 'packages/stage-ui-three/src/components/Model/VRMModel.vue'],
  plugins: { airi: airiPlugin },
  rules: {
    // The live model flag stays in memory. A deep ref would unwrap the nested emote refs.
    'airi/vue-state': ['error', { isModelLoaded: ['ref', 'shallowRef'], vrmEmote: ['shallowRef'] }],
  },
}, {
  name: 'airi/expression-deciders',
  files: ['packages/stage-shared/src/expression-performance/index.ts'],
  rules: {
    'ts/no-restricted-imports': ['error', {
      patterns: [expressionTransportRestriction],
    }],
    'no-restricted-syntax': ['error', ...sharedRestrictedSyntax, localStorageRestriction, restrictDynamicImport(expressionTransportRestriction)],
  },
}, {
  name: 'airi/qa-dependencies',
  files: ['packages/qa-tools/**/*.{ts,vue}'],
  rules: {
    'ts/no-restricted-imports': ['error', {
      patterns: [labImportRestriction],
    }],
    'no-restricted-syntax': ['error', ...sharedRestrictedSyntax, restrictDynamicImport(labImportRestriction)],
  },
}, {
  name: 'airi/lab-public-imports',
  files: ['packages/lab-tools/src/**/*.ts'],
  rules: {
    'ts/no-restricted-imports': ['error', {
      patterns: [qaSourceRestriction],
    }],
    'no-restricted-syntax': ['error', ...sharedRestrictedSyntax, restrictDynamicImport(qaSourceRestriction)],
  },
}, {
  name: 'airi/renderer-entry',
  files: ['packages/electron-vueuse/src/**/*.ts'],
  ignores: ['**/main/**', '**/*.test.ts'],
  rules: {
    'ts/no-restricted-imports': ['error', {
      patterns: [{ ...electronMainRestriction, allowTypeImports: true }],
    }],
    'no-restricted-syntax': ['error', ...sharedRestrictedSyntax, restrictDynamicImport(electronMainRestriction)],
  },
}, {
  name: 'airi/minecraft-actions',
  files: ['integrations/minecraft/src/**/*.ts'],
  ignores: ['**/*.test.ts'],
  rules: {
    'no-restricted-syntax': ['error', ...sharedRestrictedSyntax, {
      // A use of the agent, not its name: an object key, a type member, or a read of either is ordinary data.
      selector: [
        `Identifier[name="actionAgent"]:not(:matches(Property, PropertyDefinition, MethodDefinition, TSPropertySignature, TSMethodSignature) > .key, MemberExpression > .property, ObjectPattern > Property > .value, MemberExpression:not(${actionAgentMethod}) > .object)`,
        `CallExpression > MemberExpression.callee${actionAgentMethod} > MemberExpression.object[property.name="actionAgent"]`,
      ].join(', '),
      message: 'Register actions with ActionRegistry.',
    }, {
      // An await in a callback that the hook registers runs after the hook, so only the hook's own awaits count.
      selector: `${minecraftHook} AwaitExpression:not(${minecraftHook} :function AwaitExpression) > CallExpression[callee.object.name="mineflayer"][callee.property.name="loadPlugin"]`,
      message: 'Awaiting plugin registration inside the serialized lifecycle deadlocks the queue.',
    }],
  },
}, {
  name: 'airi/window-features',
  files: ['apps/stage-tamagotchi/src/**/*.{ts,vue}'],
  plugins: { airi: airiPlugin },
  rules: {
    'airi/single-feature-switch': 'error',
  },
}, {
  name: 'airi/window-features/owner',
  files: ['apps/stage-tamagotchi/src/main/index.ts'],
  rules: {
    'airi/single-feature-switch': ['error', { owner: true }],
  },
}, {
  name: 'airi/window-context',
  files: ['apps/stage-tamagotchi/src/main/**/*.ts'],
  ignores: ['**/*.test.ts', '**/libs/electron/window-context.ts'],
  rules: {
    'no-restricted-imports': ['error', {
      paths: mainRestrictedImports,
    }],
    'no-restricted-properties': ['error', ...mainRestrictedProperties],
  },
}, {
  name: 'airi/stage-display-binding',
  files: ['apps/stage-tamagotchi/src/main/windows/stage/**/*.ts', 'apps/stage-tamagotchi/src/renderer/pages/stage.vue'],
  ignores: ['**/*.test.ts'],
  rules: {
    'no-restricted-properties': ['error', ...['setBounds', 'setContentBounds', 'setPosition'].map(property => ({
      property,
      message: 'Request a display through bindStageWindowToDisplay. Main confirms placement.',
    })), ...mainRestrictedProperties],
  },
}, {
  name: 'airi/linux-desktop-imports',
  files: [`${linuxDesktop}/**/*.ts`],
  ignores: [`${linuxDesktop}/index.ts`, `${linuxDesktop}/dbus/transport.ts`, '**/*.test.ts'],
  rules: {
    'no-restricted-imports': ['error', {
      paths: [...mainRestrictedImports, electronImport, dbusImport],
    }],
  },
}, {
  files: [`${linuxDesktop}/index.ts`],
  rules: {
    'no-restricted-imports': ['error', { paths: [...mainRestrictedImports, dbusImport] }],
  },
}, {
  files: [`${linuxDesktop}/dbus/transport.ts`],
  rules: {
    'no-restricted-imports': ['error', { paths: [...mainRestrictedImports, electronImport] }],
  },
}, {
  // Wayland detection has one owner: the host capability service resolves it once and publishes the snapshot.
  name: 'airi/host-capabilities',
  files: ['apps/stage-tamagotchi/src/**/*.{ts,vue}'],
  ignores: waylandOwners,
  rules: {
    'ts/no-restricted-imports': ['error', { patterns: [ozoneImportRestriction] }],
    'no-restricted-syntax': ['error', ...sharedRestrictedSyntax, localStorageRestriction, waylandDetectionRestriction],
  },
}, {
  files: [`${linuxDesktop}/backends/**/*.ts`],
  ignores: ['**/*.test.ts'],
  rules: {
    'no-restricted-syntax': ['error', ...sharedRestrictedSyntax, localStorageRestriction, waylandDetectionRestriction, {
      selector: 'MemberExpression[object.name="process"][property.name="env"]',
      message: 'The Linux desktop factory passes environment-dependent options to backends.',
    }],
  },
}, {
  files: ['server/apps/auth/src/**/*.ts'],
  ignores: ['**/*.test.ts'],
  rules: {
    'no-restricted-syntax': ['error', ...sharedRestrictedSyntax, honoJsonRestriction],
  },
}, {
  files: ['**/*.md'],
  rules: {
    // NOTICE:
    // These rules crash the whole lint run on a bare URL inside brackets.
    // The GFM autolink transform emits nodes without positions.
    // Source: https://github.com/eslint/markdown/issues/619
    // Removal condition: @eslint/markdown guards those nodes in these rules.
    'markdown/no-invalid-label-refs': 'off',
    'markdown/no-reference-like-urls': 'off',
    'markdown/no-space-in-emphasis': 'off',
  },
}, {
  // Runtime stores, services, and tools must resolve settings for the character of the turn
  // through `useCharacterRuntimeConfig()`, never by reading the global stage `activeCard` / `activeCardId`.
  // See docs/ai/adr/2026-12-17-character-scoped-runtime-and-window-selection.md.
  files: [
    'packages/stage-ui/src/stores/**/*.ts',
    'packages/stage-ui/src/services/**/*.ts',
    'packages/stage-ui/src/tools/**/*.ts',
    'apps/stage-tamagotchi/src/renderer/stores/**/*.ts',
    'apps/stage-tamagotchi-kirie/src-web/src/renderer/stores/**/*.ts',
  ],
  ignores: [
    '**/*.{test,spec,story}.ts',
    // Stage character owner and its explicit runtime/window bridges.
    'packages/stage-ui/src/stores/modules/airi-card.ts',
    'packages/stage-ui/src/stores/character/runtime-config.ts',
    'packages/stage-ui/src/stores/character/window-character.ts',
    'packages/stage-ui/src/stores/character/index.ts',
    'packages/stage-ui/src/stores/chat/session-store.ts',
    // Stage background store still reads the stage character until background ownership moves per character.
    'packages/stage-ui/src/stores/background.ts',
    // Her state is loaded for the character on stage before a turn needs it.
    'packages/stage-ui/src/stores/character-state.ts',
  ],
  rules: {
    'no-restricted-syntax': ['error', ...sharedRestrictedSyntax, localStorageRestriction, waylandDetectionRestriction, ...activeCardRuntimeRestrictions],
  },
}, {
  ignores: [
    '**/*.md',
  ],
  rules: {
    'perfectionist/sort-imports': [
      'error',
      {
        groups: [
          'type-builtin',
          'type-import',
          'type-internal',
          ['type-parent', 'type-sibling', 'type-index'],
          'default-value-builtin',
          'named-value-builtin',
          'value-builtin',
          'default-value-external',
          'named-value-external',
          'value-external',
          'default-value-internal',
          'named-value-internal',
          'value-internal',
          ['default-value-parent', 'default-value-sibling', 'default-value-index'],
          ['named-value-parent', 'named-value-sibling', 'named-value-index'],
          ['wildcard-value-parent', 'wildcard-value-sibling', 'wildcard-value-index'],
          ['value-parent', 'value-sibling', 'value-index'],
          'side-effect',
          'style',
        ],
        newlinesBetween: 1,
      },
    ],
  },
})
