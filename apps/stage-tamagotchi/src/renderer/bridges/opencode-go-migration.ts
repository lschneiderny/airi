import type { GoClient } from './opencode-go-client'

import {
  defineProfileSetting,
  flushClientStorageWrites,
  getBootProfileId,
  getProfileSettingValue,
  profileDatabase,
  setProfileSettingValue,
} from '@proj-airi/stage-shared/storage'
import { isEqual, isPlainObject, omit } from 'es-toolkit'
import { record, safeParse, string, unknown } from 'valibot'

// The settings that this module reads and writes. The provider store owns them and loads later.
defineProfileSetting('providers', 'configured', { syncGroup: 'providers', secret: true })
defineProfileSetting('providers', 'legacy-credentials', { syncGroup: 'none', secret: true })

/** The provider ids that a Go key had in the format before provider records. */
const legacyProviderIds = ['opencode-go', 'vision-opencode-go']

const snapshotSchema = record(string(), unknown())
const baseUrl = 'https://opencode.ai/inference/go/v1/'

/** Main uses a key only with the official service, so the key of another endpoint must not go there. */
function hasOfficialEndpoint(config: Record<string, unknown>): boolean {
  if (config.baseUrl === undefined)
    return true
  if (typeof config.baseUrl !== 'string' || !URL.canParse(config.baseUrl))
    return false
  const url = new URL(config.baseUrl)
  return url.origin === 'https://opencode.ai' && !url.username && !url.password && !url.search && !url.hash
    && ['/inference/go/v1', '/zen/go/v1'].includes(url.pathname.replace(/\/$/, ''))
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

/** A copy that the storage migrator left in `localStorage`, or `undefined` when it is damaged. */
function readOldCopy(key: string): Record<string, unknown> | undefined {
  try {
    return readSnapshot(JSON.parse(localStorage.getItem(key) ?? '{}'))
  }
  catch {
    return undefined
  }
}

export function rawGoKey(config: Record<string, unknown> | undefined): string | undefined {
  return typeof config?.apiKey === 'string' && config.apiKey.trim() ? config.apiKey : undefined
}

type GoConfigEntry = [providerId: string, config: Record<string, unknown>]

/** The Go configurations in provider records, each of which nests its configuration. */
function recordConfigs(snapshot: Record<string, unknown> = {}): GoConfigEntry[] {
  return Object.entries(snapshot).flatMap(([providerId, value]): GoConfigEntry[] =>
    isPlainObject(value) && value.definitionId === 'opencode-go' && isPlainObject(value.config) ? [[providerId, value.config]] : [])
}

/** The Go configurations in the format before provider records. */
function legacyConfigs(snapshot: Record<string, unknown> = {}): GoConfigEntry[] {
  return Object.entries(snapshot).flatMap(([providerId, value]): GoConfigEntry[] =>
    legacyProviderIds.includes(providerId) && isPlainObject(value) ? [[providerId, value]] : [])
}

/** Removes the keys of the providers that `isSettled` names from the old copies. Their other fields stay for a repair. */
function scrubOldCopies(isSettled: (providerId: string) => boolean): void {
  for (const key of ['settings/providers/configured', 'settings/credentials/providers']) {
    const copy = readOldCopy(key)
    const configs = key === 'settings/providers/configured' ? recordConfigs(copy) : legacyConfigs(copy)
    const scrubbed = configs.filter(([providerId, config]) => isSettled(providerId) && rawGoKey(config))
    scrubbed.forEach(([, config]) => delete config.apiKey)
    if (scrubbed.length > 0)
      localStorage.setItem(key, JSON.stringify(copy))
  }
}

/** Whether a raw key of the provider is stored outside its provider record, which the provider store holds. */
export function hasOldGoKey(providerId: string): boolean {
  return [
    ...legacyConfigs(readSnapshot(getProfileSettingValue('providers.legacy-credentials'))),
    ...recordConfigs(readOldCopy('settings/providers/configured')),
    ...legacyConfigs(readOldCopy('settings/credentials/providers')),
  ].some(([id, config]) => id === providerId && rawGoKey(config))
}

/** Removes every raw key that {@link hasOldGoKey} finds. The user replaced or cleared the key of the provider. */
export function discardOldGoKey(providerId: string): void {
  const legacy = readSnapshot(getProfileSettingValue('providers.legacy-credentials'))
  if (legacyConfigs(legacy).some(([id]) => id === providerId))
    setProfileSettingValue('providers.legacy-credentials', omit(legacy, [providerId]))
  scrubOldCopies(id => id === providerId)
}

/** Removes the settled keys from the settings of the profile. It reads them again, because other windows run already. */
function scrubSettings(revisions: ReadonlyMap<string, number>): void {
  const savedConfigured = readSnapshot(getProfileSettingValue('providers.configured'))
  const savedLegacy = readSnapshot(getProfileSettingValue('providers.legacy-credentials'))
  const configured = { ...savedConfigured }
  const legacy = { ...savedLegacy }

  for (const [providerId, config] of recordConfigs(savedConfigured)) {
    const revision = revisions.get(providerId)
    if (revision !== undefined)
      configured[providerId] = { ...savedConfigured[providerId] as object, config: toGoConfig(config, providerId, revision) }
  }
  for (const [providerId, config] of legacyConfigs(savedLegacy)) {
    const revision = revisions.get(providerId)
    if (revision === undefined)
      continue
    // A provider record wins over the same provider in the older format.
    if (rawGoKey(config) && !configured[providerId]) {
      configured[providerId] = {
        id: providerId,
        definitionId: 'opencode-go',
        config: toGoConfig(config, providerId, revision),
        configuredBy: 'user',
        status: 'unconfigured',
      }
    }
    delete legacy[providerId]
  }

  if (!isEqual(configured, savedConfigured))
    setProfileSettingValue('providers.configured', configured)
  if (!isEqual(legacy, savedLegacy))
    setProfileSettingValue('providers.legacy-credentials', legacy)
}

/** The providers whose raw key the database of the profile still holds. */
async function storedRawKeys(): Promise<string[]> {
  const [configured, legacy] = await profileDatabase(getBootProfileId()).settings.bulkGet(['providers.configured', 'providers.legacy-credentials'])
  return [...recordConfigs(readSnapshot(configured?.value)), ...legacyConfigs(readSnapshot(legacy?.value))]
    .flatMap(([providerId, config]) => rawGoKey(config) ? [providerId] : [])
}

/**
 * Moves the Go keys from the settings of the profile to the key store of the main process, and removes them from the
 * copies that the storage migrator left in `localStorage`.
 *
 * Expects:
 * - The client storage is open, and no synchronized store of this window exists yet.
 * - One window at a time runs this. The windows after the first one normally find nothing to do.
 *
 * The newest place that knows a provider decides: its key goes to main, which takes it only while it never held one for
 * the provider. Every other raw key of the provider is only removed, so it replaces no newer key and undoes no clear.
 * Main acknowledges a durable save before any copy of a key is removed, and the old copies lose a key only after the
 * database holds none. A key that main did not take stays in every place, so the next start tries it again. The
 * rejection then never contains stored text. Other providers stay intact.
 */
export async function migrateGoCredentials(client: GoClient): Promise<void> {
  const oldRecords = readOldCopy('settings/providers/configured')
  const oldLegacy = readOldCopy('settings/credentials/providers')
  let complete = oldRecords !== undefined && oldLegacy !== undefined
  // Newest first: a later entry of the same provider does not replace the first one.
  const newest = new Map([
    ...recordConfigs(readSnapshot(getProfileSettingValue('providers.configured'))),
    ...legacyConfigs(readSnapshot(getProfileSettingValue('providers.legacy-credentials'))),
    ...recordConfigs(oldRecords),
    ...legacyConfigs(oldLegacy),
  ].toReversed())

  /** The revision in main of each provider whose raw keys can go. */
  const revisions = new Map<string, number>()
  for (const [providerId, config] of newest) {
    const apiKey = rawGoKey(config)
    if (!apiKey) {
      revisions.set(providerId, typeof config.credentialRevision === 'number' ? config.credentialRevision : 0)
      continue
    }
    try {
      // Without a key, main only answers whether it ever held one.
      const { revision } = await client.transferKey(providerId, hasOfficialEndpoint(config) ? apiKey : '')
      if (revision > 0)
        revisions.set(providerId, revision)
      else
        complete = false
    }
    catch {
      complete = false
    }
  }

  scrubSettings(revisions)
  await flushClientStorageWrites()
  // The flush also resolves after a failed write, so the database itself must show that the keys are gone.
  const kept = await storedRawKeys().catch(() => {
    throw transferError()
  })
  for (const providerId of kept) {
    revisions.delete(providerId)
    complete = false
  }
  scrubOldCopies(providerId => revisions.has(providerId))

  if (!complete)
    throw transferError()
}
