import type { GoClient } from './opencode-go-client'

import {
  defineProfileSetting,
  flushClientStorageWrites,
  getProfileSettingValue,
  setProfileSettingValue,
} from '@proj-airi/stage-shared/storage'
import { isEqual, isPlainObject } from 'es-toolkit'
import { record, safeParse, string, unknown } from 'valibot'

// The settings that this module reads and writes. The provider store owns them and loads later.
defineProfileSetting('providers', 'configured', { syncGroup: 'providers', secret: true })
defineProfileSetting('providers', 'legacy-credentials', { syncGroup: 'none', secret: true })

/** The provider ids that a Go key had in the format before provider records. */
const legacyProviderIds = ['opencode-go', 'vision-opencode-go']

const snapshotSchema = record(string(), unknown())
const baseUrl = 'https://opencode.ai/inference/go/v1/'

function requireOfficialEndpoint(config: Record<string, unknown>) {
  if (config.baseUrl === undefined)
    return
  if (typeof config.baseUrl !== 'string')
    throw new TypeError('OpenCode Go endpoint must be a URL')
  const url = new URL(config.baseUrl)
  if (url.origin !== 'https://opencode.ai' || url.username || url.password || url.search || url.hash
    || !['/inference/go/v1', '/zen/go/v1'].includes(url.pathname.replace(/\/$/, ''))) {
    throw new Error('Re-enter the Go key in desktop settings before changing from a custom endpoint')
  }
}

/** Provider snapshots retain model choices, but never retain the main-owned key. */
export function toGoConfig(config: Record<string, unknown>, providerId: string, revision: number): Record<string, unknown> {
  const next: Record<string, unknown> = { ...config, credentialId: providerId, credentialRevision: revision, baseUrl }
  delete next.apiKey
  return next
}

/** The only failure text. A parse error or a validation issue quotes its input, which can hold a key. */
function transferError(): Error {
  return new Error('Some OpenCode Go keys were not transferred')
}

function readSnapshot(value: unknown): Record<string, unknown> {
  const result = safeParse(snapshotSchema, value ?? {})
  if (!result.success)
    throw transferError()
  return result.output
}

function readOldCopy(key: string): Record<string, unknown> {
  let value: unknown
  try {
    value = JSON.parse(localStorage.getItem(key) ?? '{}')
  }
  catch {
    throw transferError()
  }
  return readSnapshot(value)
}

function rawKey(config: Record<string, unknown>): string | undefined {
  return typeof config.apiKey === 'string' && config.apiKey.trim() ? config.apiKey : undefined
}

async function storeKey(client: GoClient, providerId: string, config: Record<string, unknown>, apiKey: string) {
  requireOfficialEndpoint(config)
  return await client.setConfiguration(providerId, apiKey)
}

/**
 * Moves the Go keys from the settings of the profile to the key store of the main process, and removes them from the
 * copies that the storage migrator left in `localStorage`.
 *
 * Expects:
 * - The client storage is open and no synchronized store exists yet. Only the leader window calls this.
 *
 * Main acknowledges a durable save before any copy of a key is removed. A key that main did not take stays in every
 * place, so the next start tries it again. The rejection then never contains stored text. Other providers stay intact.
 */
export async function migrateGoCredentials(client: GoClient): Promise<void> {
  const failed = new Set<string>()
  const savedConfigured = readSnapshot(getProfileSettingValue('providers.configured'))
  const savedLegacy = readSnapshot(getProfileSettingValue('providers.legacy-credentials'))
  const configured = { ...savedConfigured }
  const legacy = { ...savedLegacy }

  for (const [providerId, value] of Object.entries(savedConfigured)) {
    if (!isPlainObject(value) || value.definitionId !== 'opencode-go' || !isPlainObject(value.config))
      continue
    const apiKey = rawKey(value.config)
    try {
      const state = apiKey ? await storeKey(client, providerId, value.config, apiKey) : await client.getConfiguration(providerId)
      configured[providerId] = { ...value, config: toGoConfig(value.config, providerId, state.revision) }
      // The record above wins over the same provider in the older format.
      if (legacyProviderIds.includes(providerId))
        delete legacy[providerId]
    }
    catch {
      failed.add(providerId)
    }
  }

  for (const providerId of legacyProviderIds) {
    const value = legacy[providerId]
    if (failed.has(providerId) || !isPlainObject(value))
      continue
    const apiKey = rawKey(value)
    try {
      if (apiKey) {
        const state = await storeKey(client, providerId, value, apiKey)
        configured[providerId] = {
          id: providerId,
          definitionId: 'opencode-go',
          config: toGoConfig(value, providerId, state.revision),
          configuredBy: 'user',
          status: 'unconfigured',
        }
      }
      delete legacy[providerId]
    }
    catch {
      failed.add(providerId)
    }
  }

  if (!isEqual(configured, savedConfigured))
    setProfileSettingValue('providers.configured', configured)
  if (!isEqual(legacy, savedLegacy))
    setProfileSettingValue('providers.legacy-credentials', legacy)
  await flushClientStorageWrites()

  for (const key of ['settings/providers/configured', 'settings/credentials/providers']) {
    const copy = readOldCopy(key)
    let changed = false
    for (const [providerId, value] of Object.entries(copy)) {
      // The first copy nests the configuration in a record of the provider. The second one is the older format.
      const isRecord = key === 'settings/providers/configured'
      if (failed.has(providerId) || !isPlainObject(value) || !(isRecord ? value.definitionId === 'opencode-go' : legacyProviderIds.includes(providerId)))
        continue
      const config = isRecord ? value.config : value
      if (!isPlainObject(config))
        continue
      const apiKey = rawKey(config)
      if (!apiKey)
        continue
      try {
        // A revision tells that main saved or cleared a key of this provider, which is at least as new as this copy.
        if ((await client.getConfiguration(providerId)).revision === 0)
          await storeKey(client, providerId, config, apiKey)
        delete config.apiKey
        changed = true
      }
      catch {
        failed.add(providerId)
      }
    }
    if (changed)
      localStorage.setItem(key, JSON.stringify(copy))
  }

  if (failed.size > 0)
    throw transferError()
}
