import type { CardLedger, CardStoreWrite } from '../../libs/bubble-cards/card-ledger'
import type { RecipeStorageRecord } from './recipe-storage.repo'

import { getBootProfileId, isIndexedDbAvailable, PROFILE_CHAT_SCOPE_ID, profileDatabase } from '@proj-airi/stage-shared/storage'

import { recipeStateRow, recipeStorageRepo } from './recipe-storage.repo'
import { recipesRepo } from './recipes.repo'

/**
 * The key of the ledger in `sync_meta`, as the `local` mount of the client storage writes it. It is the key of the index
 * of the timers before the ledger, under the one chat space of the profile, so the timers that it holds read on.
 */
const LEDGER_KEY = `local:card-wakes:${PROFILE_CHAT_SCOPE_ID}`

/** The ledger when the platform has no IndexedDB, for example in unit tests. */
let memoryLedger: CardLedger = { entries: [] }

/** Reads a stored ledger. The client storage keeps it as JSON text, and a migration of old data as an object. */
function parsed(value: unknown): CardLedger {
  const record = typeof value === 'string' ? JSON.parse(value) as Partial<CardLedger> : value as Partial<CardLedger> | undefined
  return { ...record, entries: record?.entries ?? [] }
}

/** The record of the storage of a recipe that a change keeps. */
function recordOf({ value, version, mixed }: CardStoreWrite): RecipeStorageRecord {
  return { value, version, updatedAt: Date.now(), ...(mixed ? { mixed } : {}) }
}

/**
 * Refuses the storage of a recipe that the owner removed, so an event on its way does not bring it back. The removal
 * takes the recipe before its storage, so a write that still finds the recipe is there when the storage goes.
 */
async function requireRecipe({ recipeId }: CardStoreWrite) {
  if (!await recipesRepo.has(recipeId))
    throw new Error('The recipe of the card is deleted.')
}

/**
 * The ledger of the timers of the profile (see `card-ledger.ts`), in the database of the profile. Every change runs in
 * one transaction of the database, so a change of another context does not land between the read and the write. Each
 * call reads the database again, so a context sees what another context wrote.
 */
export class CardLedgerRepo {
  async read(): Promise<CardLedger> {
    if (!isIndexedDbAvailable())
      return structuredClone(memoryLedger)
    const row = await profileDatabase(getBootProfileId()).sync_meta.get(LEDGER_KEY)
    return parsed(row?.value)
  }

  /**
   * Runs `change` on the ledger in one transaction and saves the ledger when `change` changed it. `change` runs at once
   * and awaits nothing, as a transaction of the database needs. It returns what `change` returns. `stores` gives the
   * storage of a recipe that the change keeps, for the result of `change`, and the same transaction writes it, so both
   * land or neither does. It rejects and keeps nothing when that recipe is gone, or when `needs` rejects, which runs in
   * the transaction before the change.
   */
  async transact<T>(change: (ledger: CardLedger) => T, stores?: (result: T) => CardStoreWrite | undefined, needs?: () => Promise<void>): Promise<T> {
    if (!isIndexedDbAvailable()) {
      await needs?.()
      const ledger = structuredClone(memoryLedger)
      const result = change(ledger)
      // The ledger takes the change after the storage kept its value, so both land or neither does.
      const store = stores?.(result)
      if (store) {
        await requireRecipe(store)
        await recipeStorageRepo.set(store.recipeId, store.userId, recordOf(store))
      }
      memoryLedger = ledger
      return result
    }
    const database = profileDatabase(getBootProfileId())
    const tables = stores ? [database.sync_meta, database.recipe_state, database.recipes] : [database.sync_meta]
    return database.transaction('rw', tables, async () => {
      await needs?.()
      const row = await database.sync_meta.get(LEDGER_KEY)
      const ledger = parsed(row?.value)
      const before = JSON.stringify(ledger)
      const result = change(ledger)
      const after = JSON.stringify(ledger)
      if (after !== before)
        await database.sync_meta.put({ key: LEDGER_KEY, value: after })
      const store = stores?.(result)
      if (store) {
        await requireRecipe(store)
        await database.recipe_state.put(recipeStateRow(store.recipeId, store.userId, recordOf(store)))
      }
      return result
    })
  }
}
