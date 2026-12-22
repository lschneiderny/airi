import indexedDbDriver from 'unstorage/drivers/indexedb'

import { DEFAULT_CHARACTER_PROFILE, initialCharacterState } from '@proj-airi/stage-shared/character-state'
import {
  bootstrapClientStorage,
  deleteIndexedDatabaseByName,
  getDeviceSettingValue,
  resetClientStorageForTesting,
  setActiveDisplayModelForSettings,
} from '@proj-airi/stage-shared/storage'
import { useMMD } from '@proj-airi/stage-ui-mmd/stores/mmd'
import { createPinia, disposePinia } from 'pinia'
import { createSyncedPiniaPlugin } from 'pinia-plugin-synced'
import { createStorage, normalizeKey } from 'unstorage'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp } from 'vue'
import { createI18n } from 'vue-i18n'

import { characterStateContext } from '../stores/character-state'
import { useChatSessionStore } from '../stores/chat/session-store'
import { useAiriCardStore } from '../stores/modules/airi-card'
import { useProviderStore } from '../stores/providers/provider'
import { analyticsConsentMirrorKey, useSettingsAnalytics } from '../stores/settings/analytics'
import { characterStateRepo } from './repos/character-state.repo'
import { stageItemsRepo } from './repos/stage-items.repo'

/** The databases of the release before the client databases that these tests fill. */
const oldDatabases = ['keyval-store', 'localforage']
const cleanups: Array<() => void> = []

async function seedOldDatabase(name: string, store: string, records: Array<[key: string, value: unknown]>) {
  const request = indexedDB.open(name, 1)
  request.onupgradeneeded = () => request.result.createObjectStore(store)
  await new Promise<void>((resolve, reject) => {
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const transaction = request.result.transaction(store, 'readwrite')
      for (const [key, value] of records)
        transaction.objectStore(store).put(value, key)
      transaction.oncomplete = () => resolve()
      transaction.onabort = () => reject(transaction.error)
    }
  })
  request.result.close()
}

/** Creates a window that owns its stores, as the stage window does after the storage has opened. */
async function openWindow() {
  const pinia = createPinia()
  const runtime = createSyncedPiniaPlugin({ namespace: `moved-state:${crypto.randomUUID()}`, leadership: 'leader-only' })
  pinia.use(runtime.plugin)
  const mirror = vi.fn(async (_optedIn: boolean) => {})
  const app = createApp({
    setup() {
      // Both take the translations of their component when they are created.
      useProviderStore()
      useAiriCardStore()
      return () => null
    },
  })
  app.provide(analyticsConsentMirrorKey, mirror)
    .use(pinia)
    .use(createI18n({ legacy: false, locale: 'en', messages: { en: {} }, missingWarn: false, fallbackWarn: false }))
    .mount(document.createElement('div'))
  cleanups.push(() => {
    app.unmount()
    runtime.dispose()
    disposePinia(pinia)
  })
  await vi.waitFor(() => expect(runtime.isLeader()).toBe(true))
  return { pinia, mirror }
}

async function clearStorage() {
  localStorage.clear()
  await Promise.all(oldDatabases.map(name => deleteIndexedDatabaseByName(name)))
  await resetClientStorageForTesting({ bootstrap: false })
}

beforeEach(clearStorage)

afterEach(async () => {
  cleanups.splice(0).reverse().forEach(cleanup => cleanup())
  await clearStorage()
})

it('lists the chats of an older release, from before and after a sign-in', async () => {
  const chat = (owner: string, sessionId: string, updatedAt: number) => ({ sessionId, userId: owner, characterId: 'luna', createdAt: updatedAt, updatedAt })
  const index = (owner: string, sessionId: string, updatedAt: number) => ({
    userId: owner,
    characters: { luna: { activeSessionId: sessionId, sessions: { [sessionId]: chat(owner, sessionId, updatedAt) } } },
  })
  const session = (owner: string, sessionId: string, updatedAt: number) => ({
    meta: chat(owner, sessionId, updatedAt),
    messages: [{ id: `${sessionId}-1`, role: 'user', content: `Hello from ${sessionId}`, createdAt: updatedAt }],
  })
  // unstorage changed each `/` of a key to `:`, and the old driver put its base before the key.
  const oldKey = (key: string) => `airi-local:${normalizeKey(key)}`
  localStorage.setItem('airi-cards', JSON.stringify([['luna', { name: 'Luna', version: '1.0' }]]))
  localStorage.setItem('airi-card-active-id', 'luna')
  await seedOldDatabase('keyval-store', 'keyval', [
    [oldKey('chat/index/local'), index('local', 'before-sign-in', 10)],
    [oldKey('chat/index/account'), index('account', 'signed-in', 20)],
    [oldKey('chat/sessions/before-sign-in'), session('local', 'before-sign-in', 10)],
    [oldKey('chat/sessions/signed-in'), session('account', 'signed-in', 20)],
  ])
  await bootstrapClientStorage()

  const { pinia } = await openWindow()
  await useAiriCardStore(pinia).initialize()
  const sessions = useChatSessionStore(pinia)
  await sessions.initialize()

  expect(Object.keys(sessions.sessionMetas)).toEqual(expect.arrayContaining(['before-sign-in', 'signed-in']))
  await sessions.loadSession('before-sign-in')
  expect(JSON.stringify(sessions.getSessionMessages('before-sign-in'))).toContain('Hello from before-sign-in')
  // Saves run in order, so this one ends after those that the start queued.
  await sessions.persistSessionMessages('before-sign-in')
})

it('reads the motion files that an older release stored with the display models', async () => {
  const id = 'mmd-motion-wave'
  localStorage.setItem('settings/models/model-a/mmd/motions', JSON.stringify([{ id, name: 'wave' }]))
  await seedOldDatabase('localforage', 'keyvaluepairs', [[id, { id, name: 'wave', file: new File(['motion'], 'wave.vmd') }]])
  await bootstrapClientStorage()
  setActiveDisplayModelForSettings('mmd', 'model-a')

  const { pinia } = await openWindow()
  const motions = useMMD(pinia)

  expect(motions.availableMotions).toEqual([{ id, name: 'wave' }])
  expect(await (await motions.getMotionFile(id))?.text()).toBe('motion')
  await motions.removeMotion(id)
  expect(await motions.getMotionFile(id)).toBeUndefined()
})

it('reports nothing after the move of the old analytics switch, which was on by default', async () => {
  localStorage.setItem('settings/analytics/enabled', 'true')
  await bootstrapClientStorage()
  expect(getDeviceSettingValue('telemetry.analytics-enabled')).toBe(true)

  const { pinia, mirror } = await openWindow()
  const analytics = useSettingsAnalytics(pinia)
  await analytics.initialize()

  expect(analytics.analyticsEnabled).toBe(false)
  expect(mirror.mock.calls).toEqual([[false]])
})

it('keeps character state and stage items through a reload', async () => {
  const record = initialCharacterState('luna', DEFAULT_CHARACTER_PROFILE, characterStateContext(1))
  const item = { id: 'hat', name: 'hat.zip', importedAt: 1 }
  await characterStateRepo.save(record)
  // The entry is stored as given; its file details do not matter here.
  await stageItemsRepo.add(item as Parameters<typeof stageItemsRepo.add>[0], new Blob(['hat']), 10)

  // New connections read only what the database holds, as the next start does.
  const states = createStorage({ driver: indexedDbDriver({ dbName: 'airi-character-state', storeName: 'cards' }) })
  const items = createStorage({ driver: indexedDbDriver({ dbName: 'airi-stage-item-library', storeName: 'records' }) })

  expect(await states.getItemRaw('luna')).toEqual(record)
  expect(await items.getItemRaw('entries:hat')).toEqual(item)
  expect(await (await items.getItemRaw<Blob>('files:hat'))?.text()).toBe('hat')
  await characterStateRepo.clear()
  await stageItemsRepo.clear()
})
