import type { Table } from 'dexie'

import Dexie from 'dexie'

import { errorMessageFrom } from '@moeru/std'

/** A database that a deletion could not empty. The message names it. */
export class DatabaseNotClearedError extends Error {
  constructor(readonly database: string, cause: unknown) {
    super(`The database "${database}" could not be cleared: ${errorMessageFrom(cause) ?? 'unknown error'}`, { cause })
    this.name = 'DatabaseNotClearedError'
  }
}

/** Databases that this window emptied and whose deletion waits until another connection closes. */
const waitingDeletions = new Set<string>()

/** The databases that hold data. One whose deletion waits is empty, and opening it would wait for the other connection. */
export async function listDatabases(): Promise<string[]> {
  const databases = await indexedDB.databases()
  return databases.flatMap(({ name }) => name && !waitingDeletions.has(name) ? [name] : [])
}

/** How long a database may take to open. Behind a deletion that another window left waiting, it would never open. */
const OPEN_TIMEOUT_MS = 10_000

async function openDatabase(name: string): Promise<Dexie> {
  // Without a declared version, Dexie opens the stores that the database has, also those that this release does not know.
  const db = new Dexie(name)
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('It did not open in time.')), OPEN_TIMEOUT_MS)
  })
  try {
    await Promise.race([db.open(), timeout])
    return db
  }
  catch (error) {
    db.close()
    throw error
  }
  finally {
    clearTimeout(timer)
  }
}

/**
 * Deletes rows of an existing database in one transaction, which another open connection does not block.
 *
 * It goes through Dexie, because Dexie tells every window which rows are gone. A window that keeps a copy of a table in
 * memory then drops the rows. After a raw deletion it would keep them, and its next change would write them back.
 */
async function deleteRows(name: string, deleteFrom: (table: Table<unknown, unknown>) => Promise<void>): Promise<void> {
  if (!(await listDatabases()).includes(name))
    return
  try {
    const db = await openDatabase(name)
    try {
      if (db.tables.length > 0)
        await db.transaction('rw', db.tables, async () => void await Promise.all(db.tables.map(deleteFrom)))
    }
    finally {
      db.close()
    }
  }
  catch (error) {
    // Another window can have deleted the database meanwhile.
    if ((await listDatabases()).includes(name))
      throw new DatabaseNotClearedError(name, error)
  }
}

/** Which rows of a table to delete: the `keys`, and every key that `matches`. */
export interface RowSelection {
  keys?: readonly string[]
  matches?: (key: string) => boolean
}

/**
 * Deletes the selected rows of a table, or all of them. It also makes every window drop its copy of a selected row that
 * is not in the table, because its write failed. The next change of such a row would store it. Returns how many rows the
 * table held.
 */
export async function deleteTableRows(table: Table<unknown, unknown>, rows?: RowSelection): Promise<number> {
  if (!rows) {
    const count = await table.count()
    await table.clear()
    return count
  }
  const { keys, matches } = rows
  let count = 0
  // Dexie announces a deleted key also when the table does not have it.
  if (keys?.length) {
    count += await table.where(':id').anyOf([...keys]).count()
    await table.bulkDelete([...keys])
  }
  if (!matches)
    return count
  const stored = (await table.toCollection().primaryKeys()).filter(key => typeof key === 'string' && matches(key))
  await table.bulkDelete(stored)
  // The keys of rows that only a window holds are unknown here. Dexie announces a deleted range, even one that holds no
  // string key as this one, and each window then compares its whole copy with the table.
  await table.where(':id').below('').delete()
  return count + stored.length
}

/**
 * Deletes the selected records of the object stores in `stores`, all of them for a store without a selection. Returns how
 * many there were.
 */
export async function sweepObjectStores(database: string, stores: ReadonlyMap<string, RowSelection | undefined>): Promise<number> {
  let count = 0
  await deleteRows(database, async (table) => {
    if (!stores.has(table.name))
      return
    // The tables run at once, and `count += await` would overwrite what the others added meanwhile.
    const deleted = await deleteTableRows(table, stores.get(table.name))
    count += deleted
  })
  return count
}

/** Empties every store of a database, except the rows that `keeps` names. Returns how many rows it deleted. */
export async function clearDatabase(name: string, keeps: (store: string, key: string) => boolean = () => false): Promise<number> {
  let count = 0
  await deleteRows(name, async (table) => {
    const keys = await table.toCollection().primaryKeys()
    const keepsRow = (key: unknown) => typeof key === 'string' && keeps(table.name, key)
    const deleted = await deleteTableRows(table, keys.some(keepsRow) ? { matches: key => !keepsRow(key) } : undefined)
    count += deleted
  })
  return count
}

/**
 * Empties a database and then deletes it. Another open connection can delay the deletion until it closes, which may be
 * never for a window that stays open. The database is empty by then, so this call does not wait for it.
 */
export async function clearAndDeleteDatabase(name: string): Promise<void> {
  if (!(await listDatabases()).includes(name))
    return
  await clearDatabase(name)
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(name)
    request.onsuccess = () => {
      waitingDeletions.delete(name)
      resolve()
    }
    request.onerror = () => {
      waitingDeletions.delete(name)
      reject(request.error)
    }
    request.onblocked = () => {
      waitingDeletions.add(name)
      resolve()
    }
  })
}
