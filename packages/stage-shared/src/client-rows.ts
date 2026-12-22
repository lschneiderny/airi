/**
 * Reads and writes rows of the client databases from outside the app: a test or a QA run that drives a page.
 *
 * Each function returns a JavaScript expression for the page to evaluate. It is text, not a function, because a bundler
 * can add helpers to a function that the page does not have. The expression waits until the app has created its databases
 * and moved the state of an older release into them. The app keeps settings and characters in memory, so reload the page
 * after a write. Only a disposable profile may receive one.
 */

/** A store of the device or the file database, or of the database of the active local profile. */
export interface ClientStore {
  database: 'device' | 'blobs' | 'profile'
  store: string
}

/** Settings by key, such as `speech.enabled`. The values are stored as they are, not as text. */
export interface ClientSettings {
  device?: Record<string, unknown>
  profile?: Record<string, unknown>
}

/**
 * The onboarding steps that a seeded profile has passed. It repeats the IDs and versions of `sharedOnboardingSteps` in
 * `packages/stage-ui`, which cannot be imported without the stores. The onboarding test there fails when they differ.
 */
export const seededOnboardingSteps: readonly { id: string, version: number }[] = [
  { id: 'welcome', version: 1 },
  { id: 'provider-selection', version: 1 },
  { id: 'provider-configuration', version: 1 },
  { id: 'model-selection', version: 1 },
  { id: 'permissions', version: 1 },
]

/** The profile settings with which the app starts without the onboarding window. */
export function completedOnboardingSettings(outcome: 'done' | 'later' = 'done'): Record<string, unknown> {
  const at = Date.now()
  return { 'onboarding.steps': Object.fromEntries(seededOnboardingSteps.map(({ id, version }) => [id, { version, outcome, at }])) }
}

const page = `
  const answer = request => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const allOf = async (name, store, method) => {
    // Opening a database that does not exist would create it without its stores.
    if (!(await indexedDB.databases()).some(database => database.name === name))
      return []
    const database = await answer(indexedDB.open(name))
    try {
      return database.objectStoreNames.contains(store) ? await answer(database.transaction(store).objectStore(store)[method]()) : []
    }
    finally {
      database.close()
    }
  }
  const rowsOf = (name, store) => allOf(name, store, 'getAll')
  const change = async (name, store, run) => {
    const database = await answer(indexedDB.open(name))
    try {
      const transaction = database.transaction(store, 'readwrite')
      const done = new Promise((resolve, reject) => {
        transaction.oncomplete = () => resolve()
        transaction.onabort = () => reject(transaction.error)
      })
      run(transaction.objectStore(store))
      await done
    }
    finally {
      database.close()
    }
  }
  const put = (name, store, rows) => change(name, store, target => rows.forEach(row => target.put(row)))
  const nameOf = async (database) => {
    const deadline = Date.now() + 30000
    for (;;) {
      const settings = await rowsOf('device', 'device_settings')
      const profile = settings.find(row => row.key === 'meta/active-profile-id')
      if (profile && settings.some(row => row.key === 'meta/v0-migrated-at'))
        return database === 'profile' ? 'profile-' + profile.value : database
      if (Date.now() > deadline)
        throw new Error('The app did not open its client databases')
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
`

/** Evaluates to every row of the store, deleted settings and characters left out. */
export function readClientRowsExpression({ database, store }: ClientStore): string {
  return `(async () => {${page}
    const rows = await rowsOf(await nameOf(${JSON.stringify(database)}), ${JSON.stringify(store)})
    return rows.filter(row => !row.deletedAt)
  })()`
}

/** Evaluates to the key of every row of the store, for a store whose rows hold files. */
export function readClientKeysExpression({ database, store }: ClientStore): string {
  return `(async () => {${page}
    return await allOf(await nameOf(${JSON.stringify(database)}), ${JSON.stringify(store)}, 'getAllKeys')
  })()`
}

/** Removes the rows with these keys from the store. */
export function removeClientRowsExpression({ database, store }: ClientStore, keys: readonly string[]): string {
  return `(async () => {${page}
    await change(await nameOf(${JSON.stringify(database)}), ${JSON.stringify(store)}, target => ${JSON.stringify(keys)}.forEach(key => target.delete(key)))
  })()`
}

/** Puts whole rows into the store. Each row holds its own key. */
export function writeClientRowsExpression({ database, store }: ClientStore, rows: readonly object[]): string {
  return `(async () => {${page}
    await put(await nameOf(${JSON.stringify(database)}), ${JSON.stringify(store)}, ${JSON.stringify(rows)})
  })()`
}

/** Evaluates to the settings of the device and the profile by key: the named ones that exist, or all of them. */
export function readClientSettingsExpression(keys?: readonly string[]): string {
  return `(async () => {${page}
    const rows = [...await rowsOf('device', 'device_settings'), ...await rowsOf(await nameOf('profile'), 'settings')]
    const keys = ${JSON.stringify(keys ?? null)}
    return Object.fromEntries(rows.filter(row => !row.deletedAt && (!keys || keys.includes(row.key))).map(row => [row.key, row.value]))
  })()`
}

/** Puts the settings with the current time, so they are newer than what the page holds. */
export function writeClientSettingsExpression({ device = {}, profile = {} }: ClientSettings): string {
  return `(async () => {${page}
    const rows = settings => Object.entries(settings).map(([key, value]) => ({ key, namespace: key.split('.')[0], value, updatedAt: Date.now() }))
    await put(await nameOf('device'), 'device_settings', rows(${JSON.stringify(device)}))
    await put(await nameOf('profile'), 'settings', rows(${JSON.stringify(profile)})
      .map(row => ({ ...row, revision: 0, dirty: 0, syncGroup: 'none', secret: false, deletedAt: null })))
  })()`
}
