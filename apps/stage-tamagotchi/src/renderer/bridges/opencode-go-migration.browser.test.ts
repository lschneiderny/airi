import type { ElectronRendererEmitOptions } from '@moeru/eventa/adapters/electron/renderer'

import { createContext, defineInvokeHandler } from '@moeru/eventa'
import { getProfileSettingValue, resetClientStorageMemoryForTesting, seedProfileSetting } from '@proj-airi/stage-shared/storage'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { goGetConfiguration, goSetConfiguration } from '../../shared/eventa/opencode-go'
import { GoClient } from './opencode-go-client'
import { migrateGoCredentials } from './opencode-go-migration'

type Providers = Record<string, { id?: string, definitionId?: string, config: Record<string, unknown>, status?: string }>

const oldConfigured = 'settings/providers/configured'
const oldCredentials = 'settings/credentials/providers'

beforeEach(() => {
  resetClientStorageMemoryForTesting()
  localStorage.clear()
})

/** A key store of the main process that keeps what it receives, as the real one does. */
function keyStore(stored: Record<string, { key: string, revision: number }> = {}) {
  const context = createContext<undefined, ElectronRendererEmitOptions>()
  const read = (providerId: string) => ({
    configured: Boolean(stored[providerId]?.key),
    revision: stored[providerId]?.revision ?? 0,
    keyPreview: '',
  })
  const set = vi.fn(({ providerId, apiKey }: { providerId: string, apiKey: string }) => {
    stored[providerId] = { key: apiKey, revision: read(providerId).revision + 1 }
    return read(providerId)
  })
  defineInvokeHandler(context, goSetConfiguration, set)
  defineInvokeHandler(context, goGetConfiguration, ({ providerId }) => read(providerId))
  return { context, set, stored, client: new GoClient(context) }
}

/** The state right after the move: the new settings and the kept old copies hold the same records. */
function seedMovedSettings(configured: Providers, credentials: Record<string, Record<string, unknown>> = {}) {
  seedProfileSetting('providers.configured', configured)
  seedProfileSetting('providers.legacy-credentials', credentials)
  localStorage.setItem(oldConfigured, JSON.stringify(configured))
  localStorage.setItem(oldCredentials, JSON.stringify(credentials))
}

const go = (apiKey: string, extra: Record<string, unknown> = {}) => ({ definitionId: 'opencode-go', config: { apiKey, model: 'glm-5.3', ...extra } })
const other = { id: 'other', definitionId: 'openai', config: { apiKey: 'other-key' } }

function everyCopy() {
  return JSON.stringify([
    getProfileSettingValue('providers.configured'),
    getProfileSettingValue('providers.legacy-credentials'),
    localStorage.getItem(oldConfigured),
    localStorage.getItem(oldCredentials),
  ])
}

describe('go desktop credential transfer', () => {
  it('stores the keys in main and removes them from the settings and from the old copies', async () => {
    const main = keyStore()
    seedMovedSettings({ 'custom-go': go('newer-key'), other }, { 'opencode-go': { apiKey: 'older-key' }, 'other': { apiKey: 'other-key' } })

    await migrateGoCredentials(main.client)

    expect(main.stored).toEqual({ 'custom-go': { key: 'newer-key', revision: 1 }, 'opencode-go': { key: 'older-key', revision: 1 } })
    expect(everyCopy()).not.toContain('newer-key')
    expect(everyCopy()).not.toContain('older-key')
    const configured = getProfileSettingValue<Providers>('providers.configured')
    expect(configured?.['custom-go'].config).toEqual({
      model: 'glm-5.3',
      credentialId: 'custom-go',
      credentialRevision: 1,
      baseUrl: 'https://opencode.ai/inference/go/v1/',
    })
    expect(configured?.['opencode-go'].config.credentialId).toBe('opencode-go')
    expect(configured?.other).toEqual(other)
    expect(getProfileSettingValue('providers.legacy-credentials')).toEqual({ other: { apiKey: 'other-key' } })
    // The old copies stay for a repair, with every record except the key.
    expect(JSON.parse(localStorage.getItem(oldConfigured) ?? '')).toEqual({ 'custom-go': { definitionId: 'opencode-go', config: { model: 'glm-5.3' } }, other })
    expect(JSON.parse(localStorage.getItem(oldCredentials) ?? '')).toEqual({ 'opencode-go': {}, 'other': { apiKey: 'other-key' } })
  })

  it('keeps every copy until main acknowledges a durable save', async () => {
    const main = keyStore()
    seedMovedSettings({ 'custom-go': go('newer-key') })
    const entered = Promise.withResolvers<void>()
    const acknowledged = Promise.withResolvers<{ configured: boolean, revision: number, keyPreview: string }>()
    defineInvokeHandler(main.context, goSetConfiguration, () => {
      entered.resolve()
      return acknowledged.promise
    })
    const before = everyCopy()

    const transfer = migrateGoCredentials(main.client)
    await entered.promise
    expect(everyCopy()).toBe(before)

    acknowledged.resolve({ configured: true, revision: 1, keyPreview: '' })
    await transfer
    expect(getProfileSettingValue<Providers>('providers.configured')?.['custom-go'].config).not.toHaveProperty('apiKey')
  })

  it('keeps the key everywhere when main refuses it, and transfers it at the next start', async () => {
    const main = keyStore()
    seedMovedSettings({ 'custom-go': go('newer-key') }, { 'opencode-go': { apiKey: 'older-key' } })
    const before = everyCopy()
    defineInvokeHandler(main.context, goSetConfiguration, () => {
      throw new Error('Credential storage unavailable')
    })

    await expect(migrateGoCredentials(main.client)).rejects.toThrow('OpenCode Go keys were not transferred')
    expect(everyCopy()).toBe(before)

    const restarted = keyStore()
    await migrateGoCredentials(restarted.client)
    expect(restarted.stored['custom-go'].key).toBe('newer-key')
    expect(everyCopy()).not.toContain('newer-key')
    expect(everyCopy()).not.toContain('older-key')
  })

  it('does not send the key of a custom endpoint to the official service, and still transfers the other keys', async () => {
    const main = keyStore()
    seedMovedSettings({ 'proxy-go': go('proxy-key', { baseUrl: 'https://proxy.example/v1/' }), 'custom-go': go('newer-key') })

    await expect(migrateGoCredentials(main.client)).rejects.toThrow('OpenCode Go keys were not transferred')

    expect(main.stored).toEqual({ 'custom-go': { key: 'newer-key', revision: 1 } })
    expect(getProfileSettingValue<Providers>('providers.configured')?.['proxy-go'].config.apiKey).toBe('proxy-key')
    expect(localStorage.getItem(oldConfigured)).toContain('proxy-key')
    expect(everyCopy()).not.toContain('newer-key')
  })

  // A start that stopped after the settings were saved leaves the key in the old copies only.
  it('removes a key that only the old copies hold, and does not replace the newer key in main', async () => {
    const main = keyStore({ 'custom-go': { key: 'key-saved-later', revision: 2 } })
    seedProfileSetting('providers.configured', { 'custom-go': { definitionId: 'opencode-go', config: { credentialId: 'custom-go', credentialRevision: 2 } } })
    localStorage.setItem(oldConfigured, JSON.stringify({ 'custom-go': go('newer-key') }))

    await migrateGoCredentials(main.client)

    expect(main.stored['custom-go'].key).toBe('key-saved-later')
    expect(everyCopy()).not.toContain('newer-key')
  })

  it('stores a key that main never had before it removes the old copy', async () => {
    const main = keyStore()
    localStorage.setItem(oldConfigured, JSON.stringify({ 'custom-go': go('newer-key') }))

    await migrateGoCredentials(main.client)

    expect(main.stored['custom-go'].key).toBe('newer-key')
    expect(localStorage.getItem(oldConfigured)).not.toContain('newer-key')
  })

  it('reports a damaged copy without its text', async () => {
    const main = keyStore()
    localStorage.setItem(oldConfigured, 'newer-key {')

    const error = await migrateGoCredentials(main.client).catch((cause: unknown) => cause)

    expect(error).toBeInstanceOf(Error)
    expect(String(error)).not.toContain('newer-key')
    expect((error as Error).cause).toBeUndefined()
    expect(localStorage.getItem(oldConfigured)).toBe('newer-key {')
  })
})
