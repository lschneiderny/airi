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

/**
 * Provider snapshots retain model choices, but never retain the main-owned key. A configuration that is no object is
 * dropped, because its text can be the key.
 */
export function toGoConfig(config: unknown, providerId: string, revision: number): Record<string, unknown> {
  const next: Record<string, unknown> = { ...(isPlainObject(config) ? config : {}), credentialId: providerId, credentialRevision: revision, baseUrl }
  delete next.apiKey
  return next
}

/** The only failure text. A parse error or a validation issue quotes its input, which can hold a key. */
function transferError(): Error {
  return new Error('Some OpenCode Go keys were not transferred')
}

/** The stored providers by id, or `undefined` when the value is damaged. */
function snapshotOf(value: unknown): Record<string, unknown> | undefined {
  const result = safeParse(snapshotSchema, value ?? {})
  return result.success ? result.output : undefined
}

function readSnapshot(value: unknown): Record<string, unknown> {
  const snapshot = snapshotOf(value)
  if (!snapshot)
    throw transferError()
  return snapshot
}

/** A copy that the storage migrator left in `localStorage`, or `undefined` when it is damaged. */
function readOldCopy(key: string): Record<string, unknown> | undefined {
  try {
    return snapshotOf(JSON.parse(localStorage.getItem(key) ?? '{}'))
  }
  catch {
    return undefined
  }
}

/** The settings in the format before provider records. The storage migrator moves a damaged old copy as it is. */
function readLegacySettings(): Record<string, unknown> | undefined {
  return snapshotOf(getProfileSettingValue('providers.legacy-credentials'))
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

/** The providers whose Go entry is there but cannot be read, so it can hold a key. A null entry is no entry. */
function unreadableGoIds(records: Record<string, unknown> = {}, legacy: Record<string, unknown> = {}): string[] {
  return [
    ...Object.entries(records).filter(([, value]) => isPlainObject(value) && value.definitionId === 'opencode-go' && value.config != null && !isPlainObject(value.config)),
    ...Object.entries(legacy).filter(([providerId, value]) => legacyProviderIds.includes(providerId) && value != null && !isPlainObject(value)),
  ].map(([providerId]) => providerId)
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

/**
 * Whether a raw key of the provider can be stored outside its provider record, which the provider store holds. A damaged
 * copy counts, and so does an entry of the provider that cannot be read, because nothing can tell what it holds.
 */
export function hasOldGoKey(providerId: string): boolean {
  const legacy = readLegacySettings()
  const oldRecords = readOldCopy('settings/providers/configured')
  const oldLegacy = readOldCopy('settings/credentials/providers')
  return !legacy || !oldRecords || !oldLegacy
    || [...unreadableGoIds(oldRecords, oldLegacy), ...unreadableGoIds(undefined, legacy)].includes(providerId)
    || [...legacyConfigs(legacy), ...recordConfigs(oldRecords), ...legacyConfigs(oldLegacy)]
      .some(([id, config]) => id === providerId && rawGoKey(config))
}

/**
 * Removes every raw key that {@link hasOldGoKey} finds, each unreadable entry of the provider, and each damaged copy as
 * a whole. The user replaced or cleared
 * the key of the provider. {@link isGoKeyStored} tells afterwards whether the database followed.
 */
export function discardOldGoKey(providerId: string): void {
  // Saved also without a change, because an earlier save can have failed after the memory of this window changed.
  if (getProfileSettingValue('providers.legacy-credentials') !== undefined)
    setProfileSettingValue('providers.legacy-credentials', omit(readLegacySettings() ?? {}, [providerId]))
  for (const key of ['settings/providers/configured', 'settings/credentials/providers']) {
    const copy = readOldCopy(key)
    if (!copy)
      localStorage.removeItem(key)
    else if ((key === 'settings/providers/configured' ? unreadableGoIds(copy) : unreadableGoIds(undefined, copy)).includes(providerId))
      localStorage.setItem(key, JSON.stringify(omit(copy, [providerId])))
  }
  scrubOldCopies(id => id === providerId)
}

/** Removes the settled keys from the settings of the profile. It reads them again, because other windows run already. */
function scrubSettings(revisions: ReadonlyMap<string, number>): void {
  const savedConfigured = readSnapshot(getProfileSettingValue('providers.configured'))
  const savedLegacy = readLegacySettings() ?? {}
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

/** The providers whose raw key or unreadable entry the database of the profile still holds, and whether a damaged row can hold another one. */
async function storedRawKeys(): Promise<{ providerIds: string[], damaged: boolean }> {
  const rows = await profileDatabase(getBootProfileId()).settings.bulkGet(['providers.configured', 'providers.legacy-credentials'])
  const [configured, legacy] = rows.map(row => snapshotOf(row?.value))
  return {
    providerIds: [
      ...[...recordConfigs(configured), ...legacyConfigs(legacy)].flatMap(([providerId, config]) => rawGoKey(config) ? [providerId] : []),
      ...unreadableGoIds(configured, legacy),
    ],
    damaged: !configured || !legacy,
  }
}

/** Whether the database can still hold a raw key of the provider. Await `flushEveryWindow` first. */
export async function isGoKeyStored(providerId: string): Promise<boolean> {
  const { providerIds, damaged } = await storedRawKeys()
  return damaged || providerIds.includes(providerId)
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
  const configured = readSnapshot(getProfileSettingValue('providers.configured'))
  const legacy = readLegacySettings()
  let complete = oldRecords !== undefined && oldLegacy !== undefined && legacy !== undefined
    && unreadableGoIds(configured, legacy).length + unreadableGoIds(oldRecords, oldLegacy).length === 0
  // Newest first: a later entry of the same provider does not replace the first one.
  const newest = new Map([
    ...recordConfigs(configured),
    ...legacyConfigs(legacy),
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
  const { providerIds } = await storedRawKeys().catch(() => {
    throw transferError()
  })
  for (const providerId of providerIds) {
    revisions.delete(providerId)
    complete = false
  }
  scrubOldCopies(providerId => revisions.has(providerId))

  if (!complete)
    throw transferError()
}
