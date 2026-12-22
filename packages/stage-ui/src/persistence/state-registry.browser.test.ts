import type { LeadershipMode } from 'pinia-plugin-synced'

import type { StateRegistration, StorageEntry, StorageLocation } from './state-registry'

import en from '@proj-airi/i18n/locales/en'

import { PiniaColada } from '@pinia/colada'
import { ANTI_FOUC_STORAGE_KEYS, blobsDatabase, DEVICE_DB_NAME, getBootProfileId, resetClientStorageForTesting, SCHEMA_VERSION_KEY, setActiveDisplayModelForSettings, SettingsRuntime, settingsRuntime } from '@proj-airi/stage-shared/storage'
import { createPinia, disposePinia } from 'pinia'
import { createSyncedPiniaPlugin } from 'pinia-plugin-synced'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'

import { useDataMaintenance } from '../composables/use-data-maintenance'
import { storage } from '../database/storage'
import { injectKeyPiniaSynced } from '../libs/pinia/synced-context'
import { useChatSessionStore } from '../stores/chat/session-store'
import { useModsServerChannelStore } from '../stores/mods/api/channel-server'
import { useAiriCardStore } from '../stores/modules/airi-card'
import { locationMatches, resetRegisteredState, stateRegistry, sweepLocations } from './state-registry'

// Keep the model runtime outside this test. Creating the speech store needs no model download.
vi.mock('../libs/inference/adapters/kokoro', () => {
  // The runtime lists voices only from an adapter whose manifest names the loaded model.
  const adapter = {
    state: 'ready',
    manifest: null as { quantization: string, device: string } | null,
    loadModel: async (quantization: string, device: string) => {
      adapter.manifest = { quantization, device }
    },
    getVoices: () => ({}),
  }
  return { getKokoroAdapter: async () => adapter }
})

interface ObservedWrite {
  entry: StorageEntry
  /** The first stack frame outside the test and the spies, for the failure message. */
  site: string
}

const registrations: readonly StateRegistration[] = stateRegistry
const cleanups: Array<() => void | Promise<void>> = []

function siteOfWrite(): string {
  const frames = new Error('write').stack?.split('\n').slice(1) ?? []
  return frames.find(frame => !frame.includes('state-registry.browser.test') && !frame.includes('node_modules/vitest') && !frame.includes('@vitest'))?.trim() ?? 'unknown'
}

/** Records every localStorage, sessionStorage, and IndexedDB write that `run` causes. */
async function captureWrites(run: () => Promise<void>): Promise<ObservedWrite[]> {
  const writes: ObservedWrite[] = []
  const setItem = Storage.prototype.setItem
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
    writes.push({ entry: { area: this === sessionStorage ? 'sessionStorage' : 'localStorage', key }, site: siteOfWrite() })
    setItem.call(this, key, value)
  })
  for (const method of ['put', 'add'] as const) {
    const original = IDBObjectStore.prototype[method]
    vi.spyOn(IDBObjectStore.prototype, method).mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      // A store with a key path, as in the client databases, takes the key from the record.
      const recordKey = typeof this.keyPath === 'string' ? Reflect.get(new Object(value), this.keyPath) : undefined
      writes.push({
        entry: { area: 'indexedDB', database: this.transaction.db.name, store: this.name, key: String(key ?? recordKey) },
        site: siteOfWrite(),
      })
      return original.call(this, value, key)
    })
  }
  try {
    await run()
  }
  finally {
    vi.restoreAllMocks()
  }
  return writes
}

/** Mounts a window with real stores and a separate synchronization runtime. */
function mountWindow(namespace: string, leadership: LeadershipMode) {
  const pinia = createPinia()
  const runtime = createSyncedPiniaPlugin({ namespace, leadership })
  pinia.use(runtime.plugin)
  // The chat store opens the module channel. Isolate the transport and close it before teardown.
  const channel = useModsServerChannelStore(pinia)
  void channel.initialize({ connector: () => ({
    connect: () => ({ send: vi.fn(), close: vi.fn() }),
  }) })
  // Some owner stores need a component context when they are created. `useDataMaintenance`, which runs the registry,
  // creates them in the setup of its component.
  const app = createApp({
    setup() {
      useDataMaintenance()
      return () => null
    },
  })
  app.provide(injectKeyPiniaSynced, runtime)
    .use(pinia)
    .use(PiniaColada)
    .use(createI18n({ legacy: false, locale: 'en', messages: { en } }))
    .mount(document.createElement('div'))
  cleanups.push(async () => {
    await nextTick()
    app.unmount()
    channel.dispose()
    disposePinia(pinia)
    runtime.dispose()
  })
  return { pinia, runtime }
}

/** Whether the storage engine itself wrote the entry: its bookkeeping rows, and the hints for the first paint of the page. */
function isEngineRow(entry: StorageEntry): boolean {
  if (entry.area === 'localStorage')
    return Object.values<string>(ANTI_FOUC_STORAGE_KEYS).includes(entry.key)
  if (entry.area !== 'indexedDB')
    return false
  return entry.database === DEVICE_DB_NAME
    ? entry.store === 'profiles' || entry.key.startsWith('meta/')
    : entry.database.startsWith('profile-') && entry.store === 'sync_meta' && entry.key === SCHEMA_VERSION_KEY
}

function isOwned(entry: StorageEntry): boolean {
  return isEngineRow(entry) || registrations.some(registration => registration.locations.some(
    location => (!('legacy' in location) || !location.legacy) && locationMatches(location, entry),
  ))
}

let observed: ObservedWrite[] = []

beforeAll(async () => {
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => Response.json({ voices: [], models: [], data: [] })))
  // The stores write to IndexedDB only while the client databases are open.
  await resetClientStorageForTesting()
  // Per-model settings resolve to the scoped key of an active model.
  for (const scope of ['live2d', 'three', 'mmd', 'spine', 'tachie'] as const)
    setActiveDisplayModelForSettings(scope, `registry-model-${scope}`)
  const namespace = `state-registry:${crypto.randomUUID()}`
  // Creating every owner store writes its defaults, and each reset exercises its owner, leader-routed ones included.
  observed = await captureWrites(async () => {
    const leader = mountWindow(namespace, 'leader-only')
    await vi.waitFor(() => expect(leader.runtime.isLeader()).toBe(true))
    const follower = mountWindow(namespace, 'follower-only')
    await vi.waitFor(() => expect(follower.runtime.getLeaderId()).toBe(leader.runtime.participantId))
    // The first character and its chat give the stores real records to write and to reset.
    await useAiriCardStore(leader.pinia).initialize()
    await useChatSessionStore(leader.pinia).initialize()
    await resetRegisteredState({ pinia: leader.pinia })
    await resetRegisteredState({ pinia: follower.pinia })
  })
}, 60_000)

afterAll(async () => {
  for (const cleanup of cleanups.splice(0).reverse())
    await cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
  sessionStorage.clear()
})

it('creates and resets every owner without writing storage that no registration owns', () => {
  expect(observed.length).toBeGreaterThan(0)
  expect(observed.filter(write => write.entry.area === 'indexedDB').length).toBeGreaterThan(0)
  const unowned = observed.filter(write => !isOwned(write.entry)).map(write => ({ ...write.entry, site: write.site }))
  expect(unowned).toEqual([])
})

/** Entries that a location matches: the key itself, one key under a prefix, and two model-scoped keys. */
function samplesOf(location: StorageLocation): StorageEntry[] {
  switch (location.area) {
    case 'localStorage':
      if ('key' in location)
        return [{ area: 'localStorage', key: location.key }]
      if ('prefix' in location)
        return [{ area: 'localStorage', key: `${location.prefix}sample` }]
      return [
        { area: 'localStorage', key: location.perModel },
        { area: 'localStorage', key: `settings/models/model-a/${location.perModel.replace(/^settings\//, '')}` },
      ]
    case 'sessionStorage':
      return [{ area: 'sessionStorage', key: location.key }]
    case 'indexedDB':
      return 'store' in location
        ? [{ area: 'indexedDB', database: location.database, store: location.store, key: `${location.prefix ?? ''}sample` }]
        : [{ area: 'indexedDB', database: location.database, store: 'any', key: 'sample' }]
    case 'client': {
      const database = location.database === 'profile' ? 'profile-k7x9m2q4p8n1' : location.database
      const keys = 'key' in location
        ? [location.key]
        : 'perModel' in location
          ? [`avatar-default.${location.perModel}`, `avatar-model.model-a.${location.perModel}`]
          : [`${'prefix' in location ? location.prefix : ''}sample`]
      return keys.map(key => ({ area: 'indexedDB', database, store: location.store, key }))
    }
    default:
      return []
  }
}

it('gives every registration a unique id, a location, and a writer', () => {
  const ids = registrations.map(registration => registration.id)
  expect(new Set(ids).size).toBe(ids.length)
  expect(registrations.filter(registration => registration.locations.length === 0 || registration.writers.length === 0)).toEqual([])
})

it('lets no two registrations claim the same storage', () => {
  const overlaps: string[] = []
  for (const owner of registrations) {
    for (const other of registrations) {
      if (other === owner)
        continue
      for (const location of owner.locations) {
        for (const sample of samplesOf(location)) {
          if (other.locations.some(candidate => locationMatches(candidate, sample)))
            overlaps.push(`${owner.id} and ${other.id}: ${JSON.stringify(sample)}`)
        }
      }
    }
  }
  const named = registrations.flatMap(registration => registration.locations.flatMap((location) => {
    if (location.area === 'opfs')
      return ['directory' in location ? `opfs:${location.directory}` : 'opfs:display-model-caches']
    return location.area === 'cacheStorage' ? [`cache:${location.cache}`] : []
  }))
  expect(overlaps).toEqual([])
  expect(new Set(named).size).toBe(named.length)
})

it('keeps only the voiceprint deletion time and the sticker copy marker through a sweep', () => {
  const kept = registrations.flatMap(registration => registration.locations
    .filter(location => 'kept' in location && location.kept)
    .map(location => ({ id: registration.id, location })))
  expect(kept).toEqual([
    { id: 'voiceprints', location: { area: 'client', database: 'device', store: 'device_settings', key: 'voiceprint.deleted-at', kept: true } },
    { id: 'stickers', location: { area: 'client', database: 'profile', store: 'assets_index', prefix: 'stickers:migrated-from:', kept: true } },
  ])
})

it('registers every unstorage mount', async () => {
  /** A key that a caller of the mount writes, for the mounts whose store several registrations share. */
  const sampleKeys: Record<string, string> = {
    'local:': 'chat:sessions:sample',
    'outbox:': 'sample',
    'memory:': 'sample',
    'recipes:': 'sample',
    'recipe-storage:': 'sample',
    'stickers:': 'entries:sample',
    'stickers:images:': 'sample',
    'trash:': 'sample',
    'device:': 'display-model-sample',
    'chat-assets:': 'sample',
    'character-state:': 'sample',
    'stage-items:': 'entries:sample',
  }
  // The root mount keeps nothing: its driver is memory, so a write that no mount takes would be lost at the next start.
  const mounts = storage.getMounts().map(({ base }) => base).filter(Boolean)
  expect(mounts.toSorted()).toEqual(Object.keys(sampleKeys).toSorted())

  for (const base of mounts) {
    const writes = await captureWrites(() => storage.setItemRaw(`${base}${sampleKeys[base]}`, { mount: base }))
    expect(writes, base).toHaveLength(1)
    expect(isOwned(writes[0].entry), JSON.stringify(writes[0].entry)).toBe(true)
    await storage.removeItem(`${base}${sampleKeys[base]}`)
  }
})

it('runs every cache registration after the durable owners', () => {
  const firstCache = registrations.findIndex(registration => registration.tier === 'cache')
  expect(firstCache).toBeGreaterThan(0)
  expect(registrations.slice(firstCache).every(registration => registration.tier === 'cache')).toBe(true)
})

it('splits mixed owners without repeating their reset or changing its order', () => {
  for (const [ownerId, splitIds] of [
    ['memory', ['memory-settings']],
    ['mmd', ['mmd-motion-files', 'mmd-clip-metadata-legacy']],
    ['layout-backgrounds', ['layout-background-settings']],
    ['stickers', ['sticker-settings']],
  ] as const) {
    const ownerIndex = registrations.findIndex(registration => registration.id === ownerId)
    for (const id of splitIds) {
      const splitIndex = registrations.findIndex(registration => registration.id === id)
      expect(splitIndex).toBeGreaterThan(ownerIndex)
      expect(registrations[splitIndex].reset).toBeUndefined()
    }
  }
})

describe('client databases', () => {
  /** Two profiles that are not open here, with the stores that these tests use and their key paths. */
  const databases = {
    'profile-k7x9m2q4p8n1': { settings: 'key', characters: 'id', sync_meta: 'key' },
    'profile-a1b2c3d4e5f6': { settings: 'key', characters: 'id', sync_meta: 'key' },
  }

  function settled<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  }

  async function createDatabase(name: string, stores: Record<string, string>) {
    const request = indexedDB.open(name, 10)
    request.onupgradeneeded = () => Object.entries(stores).forEach(([store, keyPath]) => request.result.createObjectStore(store, { keyPath }))
    ;(await settled(request)).close()
  }

  async function withStore<T>(database: string, store: string, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    const db = await settled(indexedDB.open(database))
    try {
      return await settled(run(db.transaction(store, 'readwrite').objectStore(store)))
    }
    finally {
      db.close()
    }
  }

  const putRow = (database: string, store: string, row: object) => withStore(database, store, target => target.put(row))
  const keysOf = (database: string, store: string) => withStore(database, store, target => target.getAllKeys())

  beforeEach(async () => {
    // Creates the device and the blob database. The sweep reaches these through the storage engine.
    await resetClientStorageForTesting()
    await blobsDatabase().open()
    for (const [name, stores] of Object.entries(databases))
      await createDatabase(name, stores)
  })

  afterEach(async () => {
    for (const name of Object.keys(databases))
      await settled(indexedDB.deleteDatabase(name))
  })

  it('matches the rows of a store by key, prefix, model, or as a whole, in the database of any profile', () => {
    const row = (database: string, store: string, key: string): StorageEntry => ({ area: 'indexedDB', database, store, key })
    const language: StorageLocation = { area: 'client', database: 'profile', store: 'settings', key: 'app.language' }
    const scale: StorageLocation = { area: 'client', database: 'profile', store: 'settings', perModel: 'live2d.scale' }
    const images: StorageLocation = { area: 'client', database: 'blobs', store: 'files', prefix: 'chat-assets:' }
    const characters: StorageLocation = { area: 'client', database: 'profile', store: 'characters' }

    expect(locationMatches(language, row('profile-k7x9m2q4p8n1', 'settings', 'app.language'))).toBe(true)
    expect(locationMatches(language, row('profile-a1b2c3d4e5f6', 'settings', 'app.language'))).toBe(true)
    expect(locationMatches(language, row('profile-k7x9m2q4p8n1', 'settings', 'app.language-old'))).toBe(false)
    expect(locationMatches(language, row('profile-k7x9m2q4p8n1', 'sync_meta', 'app.language'))).toBe(false)
    expect(locationMatches(language, row('device', 'settings', 'app.language'))).toBe(false)
    expect(locationMatches(scale, row('profile-k7x9m2q4p8n1', 'settings', 'avatar-model.model-a.live2d.scale'))).toBe(true)
    expect(locationMatches(scale, row('profile-k7x9m2q4p8n1', 'settings', 'avatar-default.live2d.scale'))).toBe(true)
    expect(locationMatches(scale, row('profile-k7x9m2q4p8n1', 'settings', 'avatar-model.live2d.scale'))).toBe(false)
    expect(locationMatches(scale, row('profile-k7x9m2q4p8n1', 'settings', 'avatar-model.model-a.three.scale'))).toBe(false)
    expect(locationMatches(images, row('blobs', 'files', 'chat-assets:a'))).toBe(true)
    expect(locationMatches(images, row('blobs', 'files', 'device:a'))).toBe(false)
    expect(locationMatches(characters, row('profile-k7x9m2q4p8n1', 'characters', 'any'))).toBe(true)
  })

  it('captures a row by the key inside the record', async () => {
    const writes = await captureWrites(async () => {
      await putRow('profile-k7x9m2q4p8n1', 'settings', { key: 'app.language', value: 'en' })
      await putRow('profile-k7x9m2q4p8n1', 'characters', { id: 'card-a', card: {} })
    })

    expect(writes.map(write => write.entry)).toEqual([
      { area: 'indexedDB', database: 'profile-k7x9m2q4p8n1', store: 'settings', key: 'app.language' },
      { area: 'indexedDB', database: 'profile-k7x9m2q4p8n1', store: 'characters', key: 'card-a' },
    ])
  })

  // ROOT CAUSE:
  // The storage engine logs a failed write and keeps the row in memory. The sweep deleted, and announced, only the keys
  // that it found in the table, so the row stayed in memory and its next change could store it.
  it('makes every window forget the matching rows whose write failed', async () => {
    const profileId = getBootProfileId()
    // One runtime is this window, and the other one stands for another window.
    const windows = [settingsRuntime, new SettingsRuntime()]
    await windows[1].hydrate(profileId)
    const model = 'avatar-model.model-a.live2d.scale'
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('The disk is full', 'QuotaExceededError')
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const window of windows) {
      window.setProfileValue('hearing.auto-send-delay', 1234)
      window.setProfileValue(model, 2)
      await window.flush()
      expect(window.getProfileValue(model)).toBe(2)
    }
    vi.restoreAllMocks()
    expect(await keysOf(`profile-${profileId}`, 'settings')).toEqual([])

    await sweepLocations([
      { area: 'client', database: 'profile', store: 'settings', key: 'hearing.auto-send-delay' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'live2d.scale' },
    ])

    for (const window of windows) {
      await window.settled()
      expect(window.getProfileValue('hearing.auto-send-delay')).toBeUndefined()
      expect(window.getProfileValue(model)).toBeUndefined()
    }
    windows[1].reset()
  })

  it('sweeps moved state from its old key and from the rows of every profile, and nothing else', async () => {
    localStorage.setItem('example/moved', '1')
    for (const profile of ['profile-k7x9m2q4p8n1', 'profile-a1b2c3d4e5f6']) {
      for (const key of ['example.moved', 'example.other', 'avatar-default.live2d.scale', 'avatar-model.model-a.live2d.scale'])
        await putRow(profile, 'settings', { key })
      await putRow(profile, 'characters', { id: 'card-a' })
      await putRow(profile, 'sync_meta', { key: 'local:chat' })
    }
    await putRow('device', 'device_settings', { key: 'example.deleted-at' })
    await putRow('blobs', 'files', { key: 'chat-assets:a' })
    await putRow('blobs', 'files', { key: 'device:a' })

    await sweepLocations([
      { area: 'localStorage', key: 'example/moved', legacy: true },
      { area: 'client', database: 'profile', store: 'settings', key: 'example.moved' },
      { area: 'client', database: 'profile', store: 'settings', perModel: 'live2d.scale' },
      { area: 'client', database: 'profile', store: 'characters' },
      { area: 'client', database: 'device', store: 'device_settings', key: 'example.deleted-at', kept: true },
      { area: 'client', database: 'blobs', store: 'files', prefix: 'chat-assets:' },
    ])

    expect(localStorage.getItem('example/moved')).toBeNull()
    for (const profile of ['profile-k7x9m2q4p8n1', 'profile-a1b2c3d4e5f6']) {
      expect(await keysOf(profile, 'settings')).toEqual(['example.other'])
      expect(await keysOf(profile, 'characters')).toEqual([])
      expect(await keysOf(profile, 'sync_meta')).toEqual(['local:chat'])
    }
    expect(await keysOf('device', 'device_settings')).toContain('example.deleted-at')
    expect(await keysOf('blobs', 'files')).toEqual(['device:a'])
  })
})
