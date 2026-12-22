import type { StateRegistration } from './state-registry'

import {
  ACTIVE_PROFILE_SETTING_KEY,
  BLOBS_DB_NAME,
  DEFAULT_PROFILE_DISPLAY_NAME,
  DEVICE_DB_NAME,
  DEVICE_STORES,
  deviceDatabase,
  getBootProfileId,
  legacyV0SettingTarget,
  PROFILE_STORES,
  profileDatabaseName,
  SCHEMA_VERSION_KEY,
  V0_MIGRATED_AT_KEY,
} from '@proj-airi/stage-shared/storage'

import { clearAndDeleteDatabase, clearDatabase, listDatabases } from './databases'
import { runEvery } from './run-every'
import { locationMatches, stateRegistry } from './state-registry'
import { sweepBetweenFlushes } from './window-flush'

const locations = (stateRegistry as readonly StateRegistration[]).flatMap(registration => registration.locations)

/** The databases of releases before the client databases. The migrator copied them and left them in place. */
const oldDatabases = [...new Set(locations.flatMap(location =>
  location.area === 'indexedDB' && 'legacy' in location && location.legacy ? [location.database] : []))]

/**
 * The device settings that the next start needs. Without the migration marker it would copy old records again, and
 * without the pointer it could open another profile.
 */
const deviceMarkers = new Set<string>([V0_MIGRATED_AT_KEY, SCHEMA_VERSION_KEY, ACTIVE_PROFILE_SETTING_KEY])

/** Whether a row stays: a marker of the storage engine, or a row that the registry marks `kept`. */
function isKeptRow(database: string, store: string, key: string): boolean {
  if (database === DEVICE_DB_NAME && store === DEVICE_STORES.deviceSettings && deviceMarkers.has(key))
    return true
  if (database !== DEVICE_DB_NAME && store === PROFILE_STORES.syncMeta && key === SCHEMA_VERSION_KEY)
    return true
  return locations.some(location => 'kept' in location && location.kept && locationMatches(location, { area: 'indexedDB', database, store, key }))
}

/** Empties the active profile, the device store, and the binary files, except the kept rows. Returns how many rows it deleted. */
async function clearClientDatabases(activeId: string): Promise<number> {
  const activeDatabase = profileDatabaseName(activeId)
  let count = 0
  await runEvery([
    async () => void (count += await clearDatabase(activeDatabase, (store, key) => isKeptRow(activeDatabase, store, key))),
    async () => void (count += await clearDatabase(DEVICE_DB_NAME, (store, key) => store === DEVICE_STORES.profiles || isKeptRow(DEVICE_DB_NAME, store, key))),
    async () => void (count += await clearDatabase(BLOBS_DB_NAME)),
  ])
  return count
}

/** Replaces the entry of the active profile with a fresh one that belongs to no account, and points the device at it. */
async function resetActiveProfile(id: string): Promise<void> {
  const device = deviceDatabase()
  const now = Date.now()
  await device.transaction('rw', device.profiles, device.device_settings, async () => {
    await device.profiles.put({ id, name: DEFAULT_PROFILE_DISPLAY_NAME, boundAccountId: null, createdAt: now, lastUsedAt: now })
    await device.device_settings.put({ key: ACTIVE_PROFILE_SETTING_KEY, namespace: 'meta', value: id, updatedAt: now })
  })
}

/** Empties and deletes the databases of the other profiles. A profile that is not empty keeps its entry for a retry. */
async function removeOtherProfiles(activeId: string): Promise<void> {
  const { profiles } = deviceDatabase()
  const databasePrefix = profileDatabaseName('')
  // A deletion that was interrupted can leave a database without an entry.
  const found = (await listDatabases()).filter(name => name.startsWith(databasePrefix)).map(name => name.slice(databasePrefix.length))
  const ids = new Set([...await profiles.toCollection().primaryKeys(), ...found])
  ids.delete(activeId)
  await runEvery([...ids].map(id => async () => {
    await clearAndDeleteDatabase(profileDatabaseName(id))
    await profiles.delete(id)
  }))
}

/** Removes the old localStorage keys that the migrator copied, also those of features that the registry does not know. */
function removeOldLocalStorage(): void {
  for (const key of Object.keys(localStorage)) {
    if (legacyV0SettingTarget(key))
      localStorage.removeItem(key)
  }
}

/**
 * The step of "Delete all data" after the state registry: empties the client databases as a whole, so that rows without a
 * registration go too. The migrator copies such rows for features that this client leaves out.
 *
 * It empties the active profile, the device store, and the binary files, removes the other profiles, and removes the
 * records of older releases. Only the rows of {@link isKeptRow} stay. Every step runs even when an earlier one failed,
 * and the first failure is thrown at the end. A database that could not be emptied is named in its error. The sweeps of the
 * open databases come last, so that they also delete what a window stores meanwhile.
 */
export async function wipeClientStorage(): Promise<void> {
  const activeId = getBootProfileId()
  await runEvery([
    // Before the other profiles, so a restart always opens the emptied profile, whatever fails below.
    () => resetActiveProfile(activeId),
    () => removeOtherProfiles(activeId),
    () => runEvery(oldDatabases.map(name => () => clearAndDeleteDatabase(name))),
    removeOldLocalStorage,
    () => sweepBetweenFlushes(() => clearClientDatabases(activeId)),
  ])
}
