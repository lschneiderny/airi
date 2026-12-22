import type { ChatSource } from '@proj-airi/chat-importers'

import type { MigrationCharacterKey, MigrationPlan } from '../libs/chat-migration'

import { useLocalStorageManualReset } from '@proj-airi/stage-shared/composables'
import { chunk, isEmptyObject, partition } from 'es-toolkit'
import { nanoid } from 'nanoid'
import { defineStore, getActivePinia } from 'pinia'
import { computed } from 'vue'

import { historyItemsOf } from '../libs/chat-migration'
import { useChatStore } from './chat'
import { useChatSessionStore } from './chat/session-store'
import { useMemoryStore } from './memory'
import { useAiriCardStore } from './modules/airi-card'
import { useTrashStore } from './trash'

/**
 * One import from another AI app, as the device records it. The sessions of the import carry its id in their
 * metadata, so the record lists only what has no such link.
 */
export interface MigrationBatch {
  id: string
  /** The app of the export. `paste` is an import of a pasted reply without a file. */
  source: ChatSource | 'paste'
  /** The product name that a pasted reply gives for itself, for example `Grok`. */
  sourceName?: string
  fileName?: string
  importedAt: number
  /** The characters that the import created. */
  characterIds: string[]
  /** The memory entries that the import added. */
  memoryIds: string[]
}

/** What an import added. Its sessions carry its id. */
type MigrationContent = Pick<MigrationBatch, 'id' | 'characterIds' | 'memoryIds'>

/** How far an import is, for a progress bar. `total` counts chats. */
export interface MigrationProgress {
  done: number
  total: number
}

/**
 * The sessions that one `addImportedSessions` call writes. The session store sends its state to every window
 * after each call, so a small group keeps each message small.
 */
const sessionsPerWrite = 50

/** The Web Lock that each running import or undo shares, in every window. Deleting all data takes it alone, so it waits for them. */
const importLock = 'airi:chat-import'

/**
 * Imports from other AI apps: runs an import plan, lists the imports of this device, and deletes one import.
 *
 * The list is in localStorage. Sessions, characters, and memory entries stay in their own stores.
 * See `docs/ai/adr/2026-12-05-migrate-from-other-ai-apps.md`.
 */
export const useChatMigrationStore = defineStore('chat-migration', () => {
  const batches = useLocalStorageManualReset<MigrationBatch[]>('chat-migration/batches', [])
  const pinia = getActivePinia()
  const chat = useChatStore()
  const sessions = useChatSessionStore()
  const memory = useMemoryStore()
  const cards = useAiriCardStore()
  const trash = useTrashStore()

  /** The count of sessions that each import still has. */
  const sessionCounts = computed(() => {
    const counts: Record<string, number> = {}
    for (const meta of Object.values(sessions.sessionMetas)) {
      if (meta.imported)
        counts[meta.imported.batchId] = (counts[meta.imported.batchId] ?? 0) + 1
    }
    return counts
  })

  /** The ids of the characters that hold the sessions of each import, so a page can tell where the chats are. */
  const chatCharacterIds = computed(() => {
    const ids: Record<string, string[]> = {}
    for (const meta of Object.values(sessions.sessionMetas)) {
      if (!meta.imported)
        continue
      const list = ids[meta.imported.batchId] ??= []
      if (!list.includes(meta.characterId))
        list.push(meta.characterId)
    }
    return ids
  })

  function saveBatch(batch: MigrationBatch) {
    batches.value = [...batches.value.filter(item => item.id !== batch.id), { ...batch }]
  }

  function isListed(batchId: string) {
    return batches.value.some(item => item.id === batchId)
  }

  /** Stops an import whose batch left the list while it ran, so no later step puts the batch or its content back. */
  function requireListed(batchId: string) {
    if (!isListed(batchId))
      throw new Error('The import was deleted while it ran.')
  }

  /**
   * Runs a plan: creates its characters, writes its chats, and adds its memory entries.
   *
   * The batch is recorded before the first write, and again after each step. When a step fails, the error
   * goes to the caller, and the batch lists what the import added until then. The owner can delete that batch.
   *
   * The owner can also delete the batch, or all data, while the import runs, in any window. The import then stops,
   * removes what it added, and rejects.
   */
  async function run(plan: MigrationPlan, origin: Pick<MigrationBatch, 'source' | 'sourceName' | 'fileName'>, onProgress?: (progress: MigrationProgress) => void) {
    return navigator.locks.request(importLock, { mode: 'shared' }, async () => {
      const batch: MigrationBatch = { id: nanoid(), ...origin, importedAt: Date.now(), characterIds: [], memoryIds: [] }
      saveBatch(batch)
      try {
        await runPlan(plan, batch, onProgress)
        return batch
      }
      catch (error) {
        if (!isListed(batch.id))
          await removeInLeader(batch)
        throw error
      }
    })
  }

  async function runPlan(plan: MigrationPlan, batch: MigrationBatch, onProgress?: (progress: MigrationProgress) => void) {
    const update = () => {
      requireListed(batch.id)
      saveBatch(batch)
    }

    const characterIds = new Map<MigrationCharacterKey, string>()
    if (plan.existingTargetId)
      characterIds.set('main', plan.existingTargetId)
    for (const character of plan.characters) {
      const id = await cards.addCard({
        name: character.name,
        version: '1.0.0',
        description: character.description ?? '',
        systemPrompt: character.systemPrompt ?? '',
      }, 'migration')
      characterIds.set(character.key, id)
      batch.characterIds.push(id)
      update()
    }

    const total = plan.chats.length
    let done = 0
    onProgress?.({ done, total })
    for (const [key, characterId] of characterIds) {
      const chats = plan.chats.filter(item => item.character === key).map(item => item.chat)
      for (const group of chunk(chats, sessionsPerWrite)) {
        await sessions.addImportedSessions(characterId, { source: batch.source, batchId: batch.id }, group.map(chat => ({
          title: chat.title,
          createdAt: chat.createdAt,
          updatedAt: chat.updatedAt,
          messages: historyItemsOf(chat),
        })))
        done += group.length
        onProgress?.({ done, total })
        requireListed(batch.id)
      }
    }

    // The batch records the memory ids before the write, so the deletion of a failed import removes each stored entry.
    await memory.addEntries(plan.memories.map(entry => ({
      description: entry.description,
      body: entry.body,
      persona: entry.character ? characterIds.get(entry.character) : undefined,
      date: entry.date,
    })), (ids) => {
      batch.memoryIds = ids
      update()
    })
    requireListed(batch.id)
  }

  /**
   * Deletes one import: its sessions, its memory entries, and each character that it created and that has no
   * other chat. A character that the owner used for new chats stays, with those chats. When a step fails, the import
   * stays in the list, and a second call deletes the rest.
   */
  async function remove(batchId: string) {
    // An undo can write a new empty session or bring a character back, so deleting all data waits for it too.
    await navigator.locks.request(importLock, { mode: 'shared' }, async () => {
      const batch = batches.value.find(item => item.id === batchId)
      await removeInLeader({ id: batchId, characterIds: batch?.characterIds ?? [], memoryIds: batch?.memoryIds ?? [] })
      batches.value = batches.value.filter(item => item.id !== batchId)
    })
  }

  /** Deletes what an import added, in the leader. See {@link removeContent}. */
  function removeInLeader({ id, characterIds, memoryIds }: MigrationContent) {
    // The ids can come from reactive state, which cannot leave this window.
    return useChatMigrationStore(pinia).removeContent({ id, characterIds: [...characterIds], memoryIds: [...memoryIds] })
  }

  /**
   * Whether a character holds a chat that is not of the import. An empty chat does not count. A chat whose content is
   * not known yet counts, so the character stays.
   */
  function hasOtherChat(characterId: string, batchId: string) {
    return Object.values(sessions.sessionMetas).some((meta) => {
      if (meta.characterId !== characterId || meta.imported?.batchId === batchId)
        return false
      const loaded = sessions.getSessionMessagesIfLoaded(meta.sessionId)
      return loaded ? loaded.length > 0 : !meta.summary || !isEmptyObject(meta.summary)
    })
  }

  /**
   * Deletes what an import added. See {@link remove}. Leader-routed: only the leader knows every chat, also one that
   * another window just started.
   */
  async function removeContent(batch: MigrationContent) {
    // Before the sessions load, every character looks unused.
    await sessions.initialize()

    for (const characterId of batch.characterIds) {
      if (hasOtherChat(characterId, batch.id))
        continue
      // The character leaves the list first, so no window can start a chat with it while its data goes. A chat that
      // started just before brings it back. The owner can also have put it in the recycle bin after the import.
      const removed = await cards.removeCard(characterId)
      if (!hasOtherChat(characterId, batch.id))
        await trash.purge({ kind: 'character', itemId: characterId })
      else if (removed)
        await trash.restore({ kind: 'character', itemId: characterId })
    }

    const imported = Object.values(sessions.sessionMetas).filter(meta => meta.imported?.batchId === batch.id)
    const [listed, unlisted] = partition(imported, meta => cards.cards.has(meta.characterId))
    await chat.deleteSessions(listed.map(meta => meta.sessionId))
    // A character that is not in the list gets no new empty session.
    await chat.deleteSessions(unlisted.map(meta => meta.sessionId), { leaveEmpty: true })
    await memory.removeEntries(batch.memoryIds)
  }

  /**
   * Forgets the list of imports, and resolves when no import or undo writes any more, in any window. Only deleting all
   * data uses it, before it deletes what the imports added through the stores that own it.
   */
  async function resetState() {
    // Each running import finds its record gone and stops at its next step.
    batches.reset()
    // An import can have saved its record again before it saw the change.
    await navigator.locks.request(importLock, () => batches.reset())
  }

  return {
    batches: computed(() => [...batches.value].sort((left, right) => right.importedAt - left.importedAt)),
    sessionCounts,
    chatCharacterIds,
    run,
    remove,
    removeContent,
    resetState,
  }
}, {
  synced: {
    actions: ['removeContent'],
    // Each window reads the list from localStorage.
    state: false,
  },
})
