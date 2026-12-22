import type { ElectronRendererEmitOptions } from '@moeru/eventa/adapters/electron/renderer'

import type { GoConfiguration } from '../shared/eventa/opencode-go'

import { createContext, defineInvokeHandler } from '@moeru/eventa'
import {
  bootstrapClientStorage,
  closeAllClientDatabases,
  deviceDatabase,
  getProfileSettingValue,
  profileDatabase,
  resetClientStorageForTesting,
  V0_MIGRATED_AT_KEY,
} from '@proj-airi/stage-shared/storage'
import { flushEveryWindow } from '@proj-airi/stage-ui/persistence/window-flush'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { goTransferKey } from '../shared/eventa/opencode-go'
import { GoClient } from './bridges/opencode-go-client'
import { openClientData } from './client-data'

const oldConfigured = 'settings/providers/configured'
const oldCredentials = 'settings/credentials/providers'

beforeEach(async () => {
  localStorage.clear()
  await resetClientStorageForTesting({ bootstrap: false })
  localStorage.setItem(oldConfigured, JSON.stringify({
    'custom-go': { id: 'custom-go', definitionId: 'opencode-go', config: { apiKey: 'fixture-go-key', model: 'glm-5.3' } },
    'other': { id: 'other', definitionId: 'openai', config: { apiKey: 'other-key' } },
  }))
  localStorage.setItem(oldCredentials, JSON.stringify({ 'opencode-go': { apiKey: 'fixture-go-key-old' } }))
})

afterEach(async () => {
  vi.restoreAllMocks()
  localStorage.clear()
  await resetClientStorageForTesting({ bootstrap: false })
})

/** Main as the key transfer sees it: it takes a key only while it never held one, unless `transfer` answers instead. */
function mainKeyStore(transfer?: (input: { providerId: string, apiKey: string }) => GoConfiguration | Promise<GoConfiguration>) {
  const context = createContext<undefined, ElectronRendererEmitOptions>()
  const stored: Record<string, string> = {}
  const read = (providerId: string) => ({ configured: providerId in stored, revision: providerId in stored ? 1 : 0, keyPreview: '' })
  defineInvokeHandler(context, goTransferKey, transfer ?? (({ providerId, apiKey }) => {
    if (apiKey)
      stored[providerId] ??= apiKey
    return read(providerId)
  }))
  return { stored, client: new GoClient(context) }
}

const readLegacyArtistry = async () => null

/** Forgets what this page holds in memory. The databases stay, as they do between two starts. */
async function restart() {
  await resetClientStorageForTesting({ deleteDatabases: false, bootstrap: false })
  closeAllClientDatabases()
}

/** Every provider setting as the database holds it, read past the memory of the page. */
async function storedProviders(profileId: string) {
  return JSON.stringify(await profileDatabase(profileId).settings.where('namespace').equals('providers').toArray())
}

it('moves the old settings and leaves no raw Go key in the new database or the old copies', async () => {
  const main = mainKeyStore()

  const profile = await openClientData({ goClient: main.client, readLegacyArtistry })

  expect(main.stored).toEqual({ 'custom-go': 'fixture-go-key', 'opencode-go': 'fixture-go-key-old' })
  const stored = await storedProviders(profile.id)
  expect(stored).toContain('glm-5.3')
  expect(stored).toContain('other-key')
  expect(stored).not.toContain('fixture-go-key')
  expect(localStorage.getItem(oldConfigured)).toContain('other-key')
  expect(localStorage.getItem(oldConfigured)).not.toContain('fixture-go-key')
  expect(localStorage.getItem(oldCredentials)).not.toContain('fixture-go-key')
})

// ROOT CAUSE:
// Only the leader transferred the keys, and no other window waited for it. A window that opened meanwhile mounted its
// provider store on the raw keys. Both calls share the memory of this page, which stands for the memory of two windows.
it('lets a second window open its data only after the first one has transferred the keys', async () => {
  const entered = Promise.withResolvers<void>()
  const acknowledged = Promise.withResolvers<void>()
  const events: string[] = []
  const main = mainKeyStore(async () => {
    entered.resolve()
    await acknowledged.promise
    events.push('acknowledged')
    return { configured: true, revision: 1, keyPreview: '' }
  })
  const first = openClientData({ goClient: main.client, readLegacyArtistry })
  await entered.promise

  const second = openClientData({ goClient: main.client, readLegacyArtistry }).then(() => {
    events.push('second opened')
    return JSON.stringify(getProfileSettingValue('providers.configured'))
  })
  // The second window waits for the first one, or it has opened its data by now.
  await vi.waitFor(async () => expect(events.length + ((await navigator.locks.query()).pending?.length ?? 0)).toBeGreaterThan(0))
  acknowledged.resolve()

  expect(await second).not.toContain('fixture-go-key')
  expect(events.at(-1)).toBe('second opened')
  await first
})

// ROOT CAUSE:
// A flush resolves also after a failed write, so the old copies lost a key that the new database still held.
it('keeps the key in the old copies when the database does not store its removal', async () => {
  const main = mainKeyStore()
  const locked = mainKeyStore(() => ({ configured: false, revision: 0, keyPreview: '' }))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await openClientData({ goClient: locked.client, readLegacyArtistry })
  await restart()
  const put = IDBObjectStore.prototype.put
  const failing = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
    const request = put.apply(this, args)
    if (this.name === 'settings')
      this.transaction.abort()
    return request
  })

  const profile = await openClientData({ goClient: main.client, readLegacyArtistry })

  expect(await storedProviders(profile.id)).toContain('fixture-go-key')
  expect(localStorage.getItem(oldConfigured)).toContain('fixture-go-key')
  expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('transfer failed'))
  failing.mockRestore()
  await restart()

  await openClientData({ goClient: main.client, readLegacyArtistry })

  expect(await storedProviders(profile.id)).not.toContain('fixture-go-key')
  expect(localStorage.getItem(oldConfigured)).not.toContain('fixture-go-key')
})

// ROOT CAUSE:
// A window answered deletions only after its app mounted. One that read the databases before the sweep of another window
// held the deleted rows, and the deletion did not wait for it.
it('makes a deletion in another window wait until this one has opened its data', async () => {
  const reading = Promise.withResolvers<void>()
  const artistry = Promise.withResolvers<null>()
  const events: string[] = []
  const opening = openClientData({
    goClient: mainKeyStore().client,
    readLegacyArtistry: () => {
      reading.resolve()
      return artistry.promise
    },
  }).then(() => events.push('opened'))
  await reading.promise

  const flushing = flushEveryWindow().then(() => events.push('flushed'))
  // The deletion asked this window, or it is over by now.
  await vi.waitFor(async () => expect(events.length + ((await navigator.locks.query()).pending?.length ?? 0)).toBeGreaterThan(0))
  artistry.resolve(null)
  await Promise.all([opening, flushing])

  expect(events).toEqual(['opened', 'flushed'])
})

it('starts without the key store, logs no key, and transfers the key at the next start', async () => {
  const locked = mainKeyStore(({ apiKey }) => {
    throw new Error(`refused ${apiKey}`)
  })
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

  const profile = await openClientData({ goClient: locked.client, readLegacyArtistry })

  expect(warn).toHaveBeenCalled()
  expect(warn.mock.calls.flat().map(String).join(' ')).not.toContain('fixture-go-key')
  expect(await storedProviders(profile.id)).toContain('fixture-go-key')
  expect(localStorage.getItem(oldConfigured)).toContain('fixture-go-key')
  await restart()

  const main = mainKeyStore()
  await openClientData({ goClient: main.client, readLegacyArtistry })

  expect(main.stored['custom-go']).toBe('fixture-go-key')
  expect(await storedProviders(profile.id)).not.toContain('fixture-go-key')
  expect(localStorage.getItem(oldConfigured)).not.toContain('fixture-go-key')
})

it('keeps the old data and sends no key when the move fails, and finishes at the next start', async () => {
  const main = mainKeyStore()
  const before = [localStorage.getItem(oldConfigured), localStorage.getItem(oldCredentials)]
  const put = IDBObjectStore.prototype.put
  const failing = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
    const request = put.apply(this, args)
    if (this.name === 'settings')
      this.transaction.abort()
    return request
  })

  await expect(openClientData({ goClient: main.client, readLegacyArtistry })).rejects.toBeInstanceOf(Error)

  expect(main.stored).toEqual({})
  expect([localStorage.getItem(oldConfigured), localStorage.getItem(oldCredentials)]).toEqual(before)
  expect(await deviceDatabase().device_settings.get(V0_MIGRATED_AT_KEY)).toBeUndefined()
  failing.mockRestore()
  await restart()

  const profile = await openClientData({ goClient: main.client, readLegacyArtistry })

  expect(main.stored['custom-go']).toBe('fixture-go-key')
  expect(await storedProviders(profile.id)).toContain('glm-5.3')
  expect((await bootstrapClientStorage()).profile.id).toBe(profile.id)
})

it('holds each memory of the oldest list once when a move stopped after the memories and runs again', async () => {
  const main = mainKeyStore()
  localStorage.setItem('memory/entries', JSON.stringify([{ description: 'First', body: 'one' }, { description: 'Second', body: 'two' }]))
  const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
  const put = IDBObjectStore.prototype.put
  const failing = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
    const request = put.apply(this, args)
    if ((args[0] as { key?: string }).key === V0_MIGRATED_AT_KEY)
      this.transaction.abort()
    return request
  })
  await expect(openClientData({ goClient: main.client, readLegacyArtistry })).rejects.toBeInstanceOf(Error)
  failing.mockRestore()
  await restart()
  now.mockReturnValue(2_000)

  const profile = await openClientData({ goClient: main.client, readLegacyArtistry })

  const memories = await profileDatabase(profile.id).memories.toArray()
  expect(memories.map(({ value }) => (value as { body: string }).body).toSorted()).toEqual(['one', 'two'])
})
