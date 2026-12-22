import type { TrashItem } from '../types/trash'

import { errorMessageFrom } from '@moeru/std'
import { isAfter } from 'date-fns'
import { defineStore, getActivePinia } from 'pinia'
import { computed, onScopeDispose, ref } from 'vue'

import { withDataChange } from '../database/lock'
import { onTrashChanged, trashRepo, withTrashItemLock } from '../database/repos/trash.repo'
import { trashExpiresAt } from '../libs/trash-retention'
import { useChatStore } from './chat'
import { useChatSessionStore } from './chat/session-store'
import { useMemoryStore } from './memory'
import { useAiriCardStore } from './modules/airi-card'
import { useSituationStore } from './situation'

function isExpired(item: TrashItem, now: Date) {
  return !isAfter(trashExpiresAt(item), now)
}

/**
 * The recycle bin of this device. A deleted item stays here for `TRASH_RETENTION_DAYS` days, and the owner can
 * restore it. Each kind of item restores and purges through its owning store.
 *
 * Use when:
 * - Settings lists or restores recently deleted items.
 * - The leader purges expired items at start.
 *
 * Expects:
 * - The owning store puts an item in the recycle bin when it deletes the item. For a character, that is the card store.
 *
 * Returns:
 * - The items, the ids of deleted characters, and actions that load, restore, and purge items.
 */
export const useTrashStore = defineStore('trash', () => {
  const pinia = getActivePinia()
  const cardStore = useAiriCardStore()

  const items = ref<TrashItem[]>([])

  /** The ids of characters in the recycle bin, expired ones included until a purge ends. Their chats and memories stay stored, and lists hide them. */
  const deletedCharacterIds = computed(() => new Set(items.value.filter(item => item.kind === 'character').map(item => item.itemId)))

  let pendingLoad: Promise<unknown> = Promise.resolve()

  /** Reads the recycle bin again, after the reads that started before. An older read then cannot replace a newer list. */
  function load() {
    const next = pendingLoad.catch(() => {}).then(async () => {
      items.value = await trashRepo.list()
      return items.value
    })
    pendingLoad = next
    return next
  }

  /**
   * Brings an item back. Resolves to `false` when the recycle bin no longer has it, or when its retention ended: a purge
   * can have deleted a part of its data.
   */
  async function restore(item: Pick<TrashItem, 'kind' | 'itemId'>) {
    try {
      switch (item.kind) {
        case 'character':
          // A deletion of all data, or a purge of the same character, that already started finishes first.
          return await withDataChange(() => withTrashItemLock('character', item.itemId, async () => {
            const stored = await trashRepo.get('character', item.itemId)
            return !!stored && !isExpired(stored, new Date()) && await cardStore.restoreCardFromTrash(item.itemId)
          }))
      }
    }
    finally {
      await load()
    }
  }

  /**
   * Deletes a character for good: its chats, its memories, and its character state. A card that came back in the
   * meantime keeps them.
   *
   * It runs in the leader, whose list of cards is never behind. A record whose retention has not ended at `now` stays:
   * the owner can have deleted the character again after the caller listed it.
   */
  async function purgeCharacter(characterId: string, now: Date) {
    // A restore of the same character waits until the purge ends, so it cannot bring back a card without its data.
    await withTrashItemLock('character', characterId, async () => {
      // A restore, or a restore and a new deletion, can have finished while this purge waited for the lock.
      const item = await trashRepo.get('character', characterId)
      if (!item || !isExpired(item, now))
        return
      if (!cardStore.cards.has(characterId)) {
        // Only a purge needs the chats and memories. Pages that list the recycle bin must not start the chat sessions.
        const sessionIds = await useChatSessionStore(pinia).characterSessionIds(characterId)
        const memory = useMemoryStore(pinia)
        // The threads that the character derived from the chats go before the first chat, because a second purge finds no
        // chat. This window leads, so they are gone at once.
        useSituationStore(pinia).forget({ scope: 'sessions', sessionIds })
        // The chat store also stops the work of the chats.
        await useChatStore(pinia).deleteSessions(sessionIds, { leaveEmpty: true })

        await memory.ready()
        const memoryIds = memory.entries.filter(entry => entry.persona === characterId).map(entry => entry.id)
        await memory.removeEntries(memoryIds)
        await cardStore.notifyCardRemoval(characterId)
      }
      await trashRepo.remove('character', characterId)
    })
  }

  let purging: Promise<void> | undefined

  async function purgeExpiredItems(now: Date) {
    const expired = (await trashRepo.list()).filter(item => isExpired(item, now))
    for (const item of expired) {
      switch (item.kind) {
        case 'character':
          await withDataChange(() => purgeCharacter(item.itemId, now))
          break
      }
    }
  }

  /**
   * Deletes the items whose retention ended. A new leader calls it, and the character settings when they open the list.
   * Leader-routed.
   */
  function purgeExpired(now = new Date()) {
    purging ??= purgeExpiredItems(now)
      .catch(error => console.warn('[trash] Failed to purge expired items:', errorMessageFrom(error)))
      .then(async () => {
        await load()
      })
      .finally(() => {
        purging = undefined
      })
    return purging
  }

  /**
   * Leads for one term of the window's leader tenure: a character deleted 7 days ago goes for good now, with its chats
   * and memories. Start the term after the chat store's, so the session index is loaded.
   */
  function lead() {
    void purgeExpired()
  }

  /** Deletes every item. Only deleting all data uses it. Chats and memories are deleted by their own resets. */
  async function resetState() {
    await trashRepo.clear()
    await load()
  }

  function reload() {
    void load().catch(error => console.warn('[trash] Failed to read the recycle bin:', errorMessageFrom(error)))
  }
  // Another window can change the recycle bin. Read it again after each change.
  onScopeDispose(onTrashChanged(reload))
  reload()

  return {
    /** The items that the owner can still restore. */
    items: computed(() => items.value.filter(item => !isExpired(item, new Date()))),
    deletedCharacterIds,
    load,
    restore,
    purgeExpired,
    lead,
    resetState,
  }
}, {
  synced: {
    // What deletes for good runs in the leader. Its cards and chats are never behind, and it holds the character state.
    actions: ['purgeExpired'],
    state: false,
  },
})
