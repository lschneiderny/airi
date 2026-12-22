import Dexie from 'dexie'

import { afterEach, expect, it } from 'vitest'

import { clearDatabase, sweepObjectStores } from './databases'

const name = 'databases-test'

afterEach(() => Dexie.delete(name))

/** A deletion ends when a sweep finds nothing, so a count that is too low would end it before the last row is gone. */
it.each([
  ['clearing a database', () => clearDatabase(name)],
  ['sweeping selected rows', () => sweepObjectStores(name, new Map(['a', 'b', 'c'].map(store => [store, { keys: ['one', 'two'] }])))],
])('counts the rows of every table when %s', async (_, remove) => {
  const db = new Dexie(name)
  db.version(1).stores({ a: 'key', b: 'key', c: 'key' })
  await db.table('a').bulkPut([{ key: 'one' }, { key: 'two' }])
  await db.table('b').put({ key: 'one' })
  db.close()

  expect(await remove()).toBe(3)
  expect(await remove()).toBe(0)
})
