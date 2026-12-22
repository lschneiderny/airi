import type { SettingRecord } from '@proj-airi/stage-shared/storage'

import type { StorageLocation } from './state-registry'

import { hydrateSettingsRuntime, parseLegacyLocalStorageValue, profileDatabase, profileSettingDefinition } from '@proj-airi/stage-shared/storage'

import { stateRegistry } from './state-registry'

/** Each per-model setting that a renderer still reads: its old unscoped key, and the row of its default. */
const moves = stateRegistry.flatMap(({ locations }: { locations: readonly StorageLocation[] }) => locations.flatMap((location) => {
  if (location.area !== 'client' || !('perModel' in location) || location.legacy)
    return []
  const oldKey = `settings/${location.perModel.replaceAll('.', '/')}`
  return locations.some(old => old.area === 'localStorage' && 'perModel' in old && old.perModel === oldKey)
    ? [{ oldKey, key: `avatar-default.${location.perModel}` }]
    : []
}))

/**
 * Copies the display settings that an older release stored for no model in particular, such as `settings/live2d/scale`,
 * to the defaults of the profile. The first model without a value of its own takes them, as it did in that release.
 * The storage migrator copies only the settings that name a model.
 *
 * Expects:
 * - The client storage is open, and no store of this window exists yet. Every window calls this before it mounts.
 *
 * A row that exists stays, also a deleted one: it tells that a model took the default already. So the old value, which
 * stays in `localStorage`, does not come back at a later start. A reset of all display settings removes both.
 */
export async function moveUnscopedModelSettings(profileId: string): Promise<void> {
  const now = Date.now()
  const records = moves.flatMap(({ oldKey, key }): SettingRecord[] => {
    const raw = localStorage.getItem(oldKey)
    if (raw === null)
      return []
    const { feature, syncGroup, secret } = profileSettingDefinition(key)
    return [{ key, namespace: feature, value: parseLegacyLocalStorageValue(raw), revision: 0, dirty: 1, syncGroup, secret, updatedAt: now, deletedAt: null }]
  })
  if (records.length === 0)
    return

  const { settings } = profileDatabase(profileId)
  // One transaction, so a window that starts at the same time cannot store a default that a model took meanwhile.
  const added = await settings.db.transaction('rw', settings, async () => {
    const stored = await settings.bulkGet(records.map(record => record.key))
    const missing = records.filter((_, index) => !stored[index])
    await settings.bulkAdd(missing)
    return missing.length
  })
  if (added > 0)
    await hydrateSettingsRuntime(profileId)
}
