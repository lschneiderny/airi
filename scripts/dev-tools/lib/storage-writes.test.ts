import type { RegistrySource } from './storage-writes'

import { describe, expect, it } from 'vitest'

import { checkStorageWrites, findStorageWrites, readStateRegistry, storageWritesScanned } from './storage-writes'

const file = 'packages/stage-ui/src/stores/example.ts'

function keysOf(source: string, path = file, read?: (path: string) => string | undefined) {
  return findStorageWrites(path, source, read).map(site => site.key)
}

describe('findStorageWrites', () => {
  it('resolves literal, template, and same-file constant keys', () => {
    const source = [
      `const KEY = 'settings/example/a'`,
      `const prefix = 'settings/example'`,
      `useLocalStorage('settings/example/b', 1)`,
      `localStorage.setItem(\`expression-rest:\${modelId.value}\`, '1')`,
      `useLocalStorageManualReset(KEY, 1)`,
      `window.localStorage.setItem(\`\${prefix}/c\`, '1')`,
    ].join('\n')

    expect(keysOf(source)).toEqual([
      { exact: 'settings/example/b' },
      { prefix: 'expression-rest:' },
      { exact: 'settings/example/a' },
      { exact: 'settings/example/c' },
    ])
  })

  it('resolves a member of an `as const` table that a relative import names', () => {
    const constants = `export const speechStorageKeys = { voice: 'settings/speech/voice' } as const`
    const read = (path: string) => path === 'packages/stage-ui/src/constants/settings-storage.ts' ? constants : undefined
    const source = [
      `import { speechStorageKeys } from '../constants/settings-storage'`,
      `useLocalStorageManualReset(speechStorageKeys.voice, '')`,
    ].join('\n')

    expect(keysOf(source, file, read)).toEqual([{ exact: 'settings/speech/voice' }])
  })

  it('reads a per-model call by its unscoped key, and a loop or a helper parameter by each key it gets', () => {
    const source = [
      `useModelScopedLocalStorageManualReset('live2d', 'settings/live2d/scale', 1)`,
      `const legacy = { a: 'old/a', b: 'old/b' }`,
      `for (const key of Object.values(legacy)) localStorage.removeItem(key)`,
      `function setting(key: string) { return useLocalStorage(key, 1) }`,
      `setting('feed/speed')`,
    ].join('\n')

    expect(keysOf(source)).toEqual([
      { perModel: 'settings/live2d/scale' },
      { exact: 'old/a' },
      { exact: 'old/b' },
      { exact: 'feed/speed' },
    ])
  })

  it('resolves a name through its scope, so a parameter or loop variable hides a same-named constant', () => {
    const source = [
      `const key = 'settings/example/a'`,
      `function save(key: string) { localStorage.setItem(key, '1') }`,
      `save(makeKey())`,
      `function other() { const id = 'settings/example/b'; useLocalStorage(id, 1) }`,
      `for (const id of keys()) localStorage.removeItem(id)`,
      `useLocalStorage(key, 1)`,
    ].join('\n')

    expect(keysOf(source)).toEqual([
      { unresolved: 'key' },
      { exact: 'settings/example/b' },
      { unresolved: 'id' },
      { exact: 'settings/example/a' },
    ])
  })

  it('scans the script blocks of a `.vue` file with their line numbers', () => {
    const source = [
      '<template><div /></template>',
      '<script setup lang="ts">',
      `const mode = useLocalStorage('ui/chat/send-mode', 'enter')`,
      '</script>',
    ].join('\n')

    expect(findStorageWrites('packages/ui/src/example.vue', source)).toEqual([
      { file: 'packages/ui/src/example.vue', line: 3, area: 'localStorage', operation: 'write', key: { exact: 'ui/chat/send-mode' } },
    ])
  })

  it('reports a key it cannot resolve with its expression', () => {
    expect(keysOf(`sessionStorage.setItem(makeKey(), '1')`)).toEqual([{ unresolved: 'makeKey()' }])
  })
})

describe('checkStorageWrites', () => {
  const registry: RegistrySource[] = [{
    id: 'example',
    tier: 1,
    writers: [file],
    locations: [
      { area: 'localStorage', key: 'settings/example/a' },
      { area: 'localStorage', key: 'settings/example/old', legacy: true },
    ],
  }]
  const check = (source: string, path = file) => checkStorageWrites(findStorageWrites(path, source), registry, [])

  it('accepts a write of a registered key from one of its writers, and removing a legacy key', () => {
    expect(check(`localStorage.setItem('settings/example/a', '1')\nlocalStorage.removeItem('settings/example/old')`)).toEqual([])
  })

  it('fails on an unregistered key, a legacy write, and a write from a file outside `writers`', () => {
    expect(check(`localStorage.setItem('settings/example/unowned', '1')`)[0]).toContain(`'settings/example/unowned' matches no registration`)
    expect(check(`localStorage.setItem('settings/example/old', '1')`)[0]).toContain('matches a legacy location of example')
    expect(check(`localStorage.setItem('settings/example/a', '1')`, 'packages/stage-ui/src/other.ts')[0]).toContain('is not one of its writers')
  })

  it('fails on an unresolved site unless a dynamic site entry names its file and registration', () => {
    const sites = findStorageWrites(file, `localStorage.setItem(makeKey(), '1')`)

    expect(checkStorageWrites(sites, registry, [])[0]).toContain('unresolved key `makeKey()` matches no registration')
    expect(checkStorageWrites(sites, registry, [{ file, registration: 'example', reason: 'test' }])).toEqual([])
  })
})

describe('readStateRegistry', () => {
  it('reads literal registrations and rejects a computed location', () => {
    const registration = (location: string) => `export const stateRegistry = defineStateRegistry([{ id: 'a', owner: 'x', writers: ['w.ts'], tier: 1, locations: [${location}] }])`

    expect(readStateRegistry(registration(`{ area: 'localStorage', key: 'k', legacy: true }`))).toEqual([
      { id: 'a', tier: 1, writers: ['w.ts'], locations: [{ area: 'localStorage', key: 'k', legacy: true }] },
    ])
    expect(() => readStateRegistry(registration(`{ area: 'localStorage', key: KEY }`))).toThrow('is not a literal')
  })
})

describe('persistence ownership', () => {
  const upstream: RegistrySource = {
    id: 'upstream-settings',
    tier: 'plain',
    upstream: 'bd4f30391',
    writers: [file],
    locations: [{ area: 'localStorage', key: 'settings/example/enabled' }],
  }

  it('rejects fork plain state and open upstream prefixes', () => {
    expect(checkStorageWrites([], [{ ...upstream, upstream: undefined }], [])[0]).toContain('new fork state')
    expect(checkStorageWrites([], [{ ...upstream, upstream: undefined, exception: 'Fork state awaiting S2 migration' }], [])[0]).toContain('new fork state')
    expect(checkStorageWrites([], [{ ...upstream, locations: [{ area: 'localStorage', prefix: 'settings/example/' }] }], [])[0]).toContain('not an open prefix')
    expect(checkStorageWrites([], [{ ...upstream, upstream: 'main' }], [])[0]).toContain('pinned source revision')
  })

  it('rejects an extra key, an undeclared writer, and overlapping owners', () => {
    expect(checkStorageWrites(findStorageWrites(file, `useLocalStorage('settings/example/extra', true)`), [upstream], [])[0]).toContain('matches no registration')
    expect(checkStorageWrites(findStorageWrites('other.ts', `useLocalStorage('settings/example/enabled', true)`), [upstream], [])[0]).toContain('not one of its writers')
    expect(checkStorageWrites([], [upstream, { ...upstream, id: 'other' }], [])[0]).toContain('overlapping storage owners')
  })

  it('accepts legacy per-model removals and rejects both helper and literal writes', () => {
    const registry = [{
      id: 'retired',
      tier: 'plain',
      exception: 'Legacy sweep only',
      writers: [file],
      locations: [{ area: 'localStorage', perModel: 'settings/example/old', legacy: true }],
    }]
    for (const key of [`modelScopedStorageKey(modelId, 'settings/example/old')`, `'settings/models/model-a/example/old'`, `'settings/example/old'`]) {
      expect(checkStorageWrites(findStorageWrites(file, `localStorage.removeItem(${key})`), registry, [])).toEqual([])
      expect(checkStorageWrites(findStorageWrites(file, `localStorage.setItem(${key}, 'true')`), registry, [])[0]).toContain('matches a legacy location')
    }
  })

  it('bounds dynamic factory keys to their declared members', () => {
    const dynamic = [{ file, registration: upstream.id, reason: 'Synthetic parameterized factory.' }]
    const accepted = findStorageWrites(file, `useLocalStorage(\`settings/\${moduleName}/enabled\`, true)`)
    const unknown = findStorageWrites(file, `useLocalStorage(\`settings/\${moduleName}/extra\`, true)`)
    expect(checkStorageWrites(accepted, [upstream], dynamic)).toEqual([])
    expect(checkStorageWrites(unknown, [upstream], dynamic)[0]).toContain('no declared member')
    expect(checkStorageWrites(findStorageWrites(file, `useLocalStorage('settings/example/extra', true)`), [upstream], dynamic)[0]).toContain('matches no registration')
  })

  it('resolves direct-command template parameters through their callers', () => {
    const source = `function save(key: string) { localStorage.setItem(\`settings/example/\${key}\`, 'true') }\nsave('enabled')\nsave('extra')`
    expect(keysOf(source)).toEqual([{ exact: 'settings/example/enabled' }, { exact: 'settings/example/extra' }])
    expect(checkStorageWrites(findStorageWrites(file, source), [upstream], [])[0]).toContain('matches no registration')
  })

  it('reads ownership and legacy per-model flags from the single registration point', () => {
    const source = `defineStateRegistry([{ id: 'old', tier: 'plain', upstream: 'bd4f30391', writers: ['writer.ts'], locations: [{ area: 'localStorage', perModel: 'settings/example/old', legacy: true }] }])`
    expect(readStateRegistry(source)).toEqual([{
      id: 'old',
      tier: 'plain',
      upstream: 'bd4f30391',
      writers: ['writer.ts'],
      locations: [{ area: 'localStorage', perModel: 'settings/example/old', legacy: true }],
    }])
  })
})

describe('client databases', () => {
  const clientModule = `import { BLOB_KEY_PREFIXES, blobsDatabase } from '@proj-airi/stage-shared/storage'`
  const read = (path: string) => ({
    'packages/stage-shared/src/storage/index.ts': `export { BLOB_KEY_PREFIXES, blobsDatabase } from './client-db'`,
    'packages/stage-shared/src/storage/client-db.ts': `export const BLOB_KEY_PREFIXES = { device: 'device:' } as const`,
  })[path]
  const sitesOf = (...source: string[]) => findStorageWrites(file, source.join('\n'), read)
    .map(({ operation, client, key }) => ({ operation, row: `${client?.database}/${client?.store}`, key }))
  const registration = (locations: RegistrySource['locations'], more: Partial<RegistrySource> = {}): RegistrySource => ({
    id: 'moved',
    tier: 'plain',
    upstream: '7b174d15e',
    writers: [file],
    locations,
    ...more,
  })
  const check = (source: string, registry: RegistrySource[], path = file) => checkStorageWrites(findStorageWrites(path, source, read), registry, [])

  it('reads the declarations of settings and the calls that take their keys', () => {
    expect(sitesOf(
      `const MODE = defineProfileSetting('chat', 'send-mode', { syncGroup: 'preferences' })`,
      `useProfileSetting(MODE, 'enter')`,
      `useDeviceSetting<boolean>('mcp.connected', false)`,
      `useDeviceSetting(defineDeviceSetting('chat-window', 'folded'), true)`,
      `useModelScopedSetting('live2d', 'live2d.scale', 1)`,
      `softDeleteProfileSetting(MODE)`,
      `writeCachedToolCards(next)`,
    )).toEqual([
      { operation: 'declare', row: 'profile/settings', key: { exact: 'chat.send-mode' } },
      { operation: 'write', row: 'profile/settings', key: { exact: 'chat.send-mode' } },
      { operation: 'write', row: 'device/device_settings', key: { exact: 'mcp.connected' } },
      { operation: 'write', row: 'device/device_settings', key: { exact: 'chat-window.folded' } },
      { operation: 'declare', row: 'device/device_settings', key: { exact: 'chat-window.folded' } },
      { operation: 'write', row: 'profile/settings', key: { perModel: 'live2d.scale' } },
      { operation: 'remove', row: 'profile/settings', key: { exact: 'chat.send-mode' } },
      { operation: 'write', row: 'profile/tool_cards', key: { unresolved: 'writeCachedToolCards(next)' } },
    ])
  })

  it('reads the keys of a family by the parts that are constant', () => {
    expect(sitesOf(
      `const optionKey = defineProfileSettingFamily('consciousness', { syncGroup: 'preferences' })`,
      `export function save(key: string, value: unknown) { setProfileSettingValue(optionKey(key), value) }`,
      `export function factory(moduleName: string) {`,
      `  const settingKey = defineDeviceSettingFamily(moduleName)`,
      `  useDeviceSetting(settingKey('enabled'), false)`,
      `}`,
    )).toEqual([
      { operation: 'declare', row: 'profile/settings', key: { prefix: 'consciousness.' } },
      { operation: 'write', row: 'profile/settings', key: { prefix: 'consciousness.' } },
      { operation: 'declare', row: 'device/device_settings', key: { unresolved: 'moduleName' } },
      { operation: 'write', row: 'device/device_settings', key: { prefix: '', suffix: '.enabled' } },
    ])
  })

  it('reads the unstorage mounts and the rows that a table write passes', () => {
    expect(sitesOf(
      clientModule,
      `function mount(target: Storage, resolveProfileId: () => string) {`,
      `  const profileTable = (storeName: ProfileValueStore) => () => profileDatabase(resolveProfileId())[storeName] as Table<ValueRow, string>`,
      `  const blobsTable = () => blobsDatabase().files as Table<ValueRow, string>`,
      `  target.mount('local', createClientDbDriver({ table: profileTable('sync_meta'), keyField: 'key', keyPrefix: 'local:' }, 'sync_meta'))`,
      `  target.mount('memory', createClientDbDriver({ table: profileTable('memories'), keyField: 'id' }, 'memories'))`,
      `  target.mount('device', createClientDbDriver({ table: blobsTable, keyField: 'key', keyPrefix: BLOB_KEY_PREFIXES.device }, 'files'))`,
      `}`,
      `blobsDatabase().files.put({ key: \`\${BLOB_KEY_PREFIXES.device}\${motion.id}\`, value: motion })`,
      `profileDatabase(id).characters.bulkPut([{ id: 'card-a' }, { id: 'card-b' }])`,
      `blobsDatabase().files.clear()`,
    )).toEqual([
      { operation: 'open', row: 'profile/sync_meta', key: { prefix: 'local:' } },
      { operation: 'open', row: 'profile/memories', key: { prefix: '' } },
      { operation: 'open', row: 'blobs/files', key: { prefix: 'device:' } },
      { operation: 'write', row: 'blobs/files', key: { prefix: 'device:' } },
      { operation: 'write', row: 'profile/characters', key: { exact: 'card-a' } },
      { operation: 'write', row: 'profile/characters', key: { exact: 'card-b' } },
      { operation: 'remove', row: 'blobs/files', key: { unresolved: 'clear()' } },
    ])
  })

  it('reads the tables that a `const` takes out of a database, also under another name', () => {
    expect(sitesOf(
      `const { profiles } = deviceDatabase()`,
      `async function save(id: string) {`,
      `  const database = profileDatabase(id)`,
      `  const { settings, tool_cards: toolCards } = database`,
      `  await settings.put({ key: 'example.enabled', value: true })`,
      `  await toolCards.bulkDelete(keys)`,
      `  await profiles.delete(id)`,
      `}`,
      `function other({ settings }: { settings: Set<string> }) { settings.clear() }`,
    )).toEqual([
      { operation: 'write', row: 'profile/settings', key: { exact: 'example.enabled' } },
      { operation: 'remove', row: 'profile/tool_cards', key: { unresolved: 'keys' } },
      { operation: 'remove', row: 'device/profiles', key: { unresolved: 'id' } },
    ])
  })

  it('lets a dynamic site reach only a location of the same store', () => {
    const dynamic = [{ file, registration: 'moved', reason: 'The rows come from a list.' }]
    const sites = findStorageWrites(file, `profileDatabase(id).settings.bulkAdd(rows)`)
    const inStore = (store: string) => checkStorageWrites(sites, [registration([{ area: 'client', database: 'profile', store, key: 'example.a' }], { tier: 4 })], dynamic)

    expect(inStore('settings')).toEqual([])
    expect(inStore('chats')[0]).toContain(`no client location in store 'settings' of the profile database`)
  })

  it('owns moved state at its new location and rejects a write to the old one', () => {
    const registry = [registration([
      { area: 'localStorage', key: 'settings/example/enabled', legacy: true },
      { area: 'client', database: 'profile', store: 'settings', key: 'example.enabled' },
      { area: 'client', database: 'profile', store: 'settings', key: 'example.old', legacy: true },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'live2d.scale' },
    ])]

    expect(check(`useProfileSetting('example.enabled', true)\nuseModelScopedSetting('live2d', 'live2d.scale', 1)`, registry)).toEqual([])
    expect(check(`useProfileSetting('avatar-model.model-a.live2d.scale', 1)`, registry)).toEqual([])
    expect(check(`defineProfileSetting('example', 'old', {})\nsoftDeleteProfileSetting('example.old')\nlocalStorage.removeItem('settings/example/enabled')`, registry)).toEqual([])
    expect(check(`useLocalStorage('settings/example/enabled', true)`, registry)[0]).toContain('matches a legacy location of moved')
    expect(check(`setProfileSettingValue('example.old', true)`, registry)[0]).toContain('matches a legacy location of moved')
    expect(check(`useDeviceSetting('example.enabled', true)`, registry)[0]).toContain(`in store 'device_settings' of the device database matches no registration`)
    expect(check(`defineProfileSetting('example', 'extra', {})`, registry)[0]).toContain('matches no registration')
  })

  it('lets any file declare a registered setting, and only a writer write it', () => {
    const registry = [registration([{ area: 'client', database: 'profile', store: 'settings', key: 'app.language' }])]

    expect(check(`defineProfileSetting('app', 'language', {})`, registry, 'other.ts')).toEqual([])
    expect(check(`setProfileSettingValue('app.language', 'en')`, registry, 'other.ts')[0]).toContain('is not one of its writers')
  })

  it('owns rows whose key is not a constant only through a location that covers them', () => {
    const rows = `blobsDatabase().files.put({ key: \`chat-assets:\${id}\`, value })`

    expect(check(rows, [registration([{ area: 'client', database: 'blobs', store: 'files', prefix: 'chat-assets:' }], { tier: 4 })])).toEqual([])
    expect(check(`writeCachedToolCards(next)`, [registration([{ area: 'client', database: 'profile', store: 'tool_cards' }])])).toEqual([])
    expect(check(rows, [registration([{ area: 'client', database: 'blobs', store: 'files', key: 'chat-assets:a' }], { tier: 4 })])[0]).toContain('matches no registration')
  })

  it('rejects overlapping rows, new fork settings, and an open upstream settings location', () => {
    const settings = { area: 'client', database: 'profile', store: 'settings' }
    const overlap = (left: object, right: object) => checkStorageWrites([], [registration([{ ...settings, ...left }]), registration([{ ...settings, ...right }], { id: 'other' })], [])

    expect(overlap({ key: 'example.a' }, { key: 'example.b' })).toEqual([])
    expect(overlap({ perModel: 'live2d.scale' }, { key: 'avatar-default.live2d.scale' })[0]).toContain('overlapping storage owners')
    expect(overlap({ key: 'example.a' }, {}).join()).toContain('overlapping storage owners')
    expect(checkStorageWrites([], [registration([{ ...settings, key: 'example.a' }], { upstream: undefined })], [])[0]).toContain('new fork state')
    expect(checkStorageWrites([], [registration([{ ...settings, prefix: 'example.' }])], [])[0]).toContain('not an open prefix')
    expect(checkStorageWrites([], [registration([settings])], [])[0]).toContain('not an open prefix')
  })

  it('lets a dynamic site write under a prefix that its registration narrows', () => {
    const dynamic = [{ file, registration: 'moved', reason: 'The record id carries the rest of the prefix.' }]
    const sites = findStorageWrites(file, `${clientModule}\nblobsDatabase().files.put({ key: \`\${BLOB_KEY_PREFIXES.device}\${motion.id}\`, value: motion })`, read)
    const files = (prefix: string) => [registration([{ area: 'client', database: 'blobs', store: 'files', prefix }], { tier: 4 })]

    expect(checkStorageWrites(sites, files('device:mmd-motion-'), dynamic)).toEqual([])
    expect(checkStorageWrites(sites, files('device:mmd-motion-'), [])[0]).toContain('matches no registration')
    expect(checkStorageWrites(sites, files('chat-assets:'), dynamic)[0]).toContain('no declared member')
  })

  it('rejects a dynamic write whose declared members are all legacy', () => {
    const dynamic = [{ file, registration: 'moved', reason: 'Synthetic family of settings.' }]
    const registry = [registration([
      { area: 'localStorage', key: 'settings/example/enabled', legacy: true },
      { area: 'client', database: 'profile', store: 'settings', key: 'example.enabled' },
    ])]
    const problems = (source: string) => checkStorageWrites(findStorageWrites(file, source), registry, dynamic)

    expect(problems(`const settingKey = defineProfileSettingFamily('example', {})\nsetProfileSettingValue(settingKey(name), 1)`)).toEqual([])
    expect(problems(`localStorage.setItem(\`settings/example/\${name}\`, '1')`)[0]).toContain('which has no localStorage location')
  })
})

describe('storageWritesScanned', () => {
  it('takes renderer sources and leaves main-process files out', () => {
    expect(storageWritesScanned.test('apps/stage-tamagotchi/src/renderer/pages/chat.vue')).toBe(true)
    expect(storageWritesScanned.test('apps/stage-tamagotchi/src/main/index.ts')).toBe(false)
  })
})
