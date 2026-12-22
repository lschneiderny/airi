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
import { useSituationStore } from './situation'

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

/** The Web Lock that each running import or undo shares, in every window. Deleting all data holds it alone. */
const importLock = 'airi:chat-import'

/** How long deleting all data waits for the running imports to stop. */
const importStopTimeoutMs = 30_000

/** All data was not deleted, because an import did not stop in time. */
export class ChatImportRunningError extends Error {
  constructor() {
    super('A chat import is still running, so nothing was deleted.')
    this.name = 'ChatImportRunningError'
  }
}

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
  const situation = useSituationStore()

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
    const batch: MigrationBatch = { id: nanoid(), ...origin, importedAt: Date.now(), characterIds: [], memoryIds: [] }
    try {
      await navigator.locks.request(importLock, { mode: 'shared' }, async () => {
        saveBatch(batch)
        await runPlan(plan, batch, onProgress)
      })
      return batch
    }
    catch (error) {
      // The leader takes the lock for this, so the import has released it before.
      if (!isListed(batch.id))
        await removeBatch(batch)
      throw error
    }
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
   * Deletes one import: its sessions and its memory entries go for good, and each character that it created and that
   * has no other chat goes to the recycle bin. A character that the owner used for new chats stays, with those chats.
   * When a step fails, the import stays in the list, and a second call deletes the rest.
   */
  async function remove(batchId: string) {
    const batch = batches.value.find(item => item.id === batchId)
    await removeBatch({ id: batchId, characterIds: batch?.characterIds ?? [], memoryIds: batch?.memoryIds ?? [] })
  }

  /** Deletes what an import added, in the leader, and then its record. See {@link removeContent}. */
  async function removeBatch({ id, characterIds, memoryIds }: MigrationContent) {
    // The ids can come from reactive state, which cannot leave this window.
    await useChatMigrationStore(pinia).removeContent({ id, characterIds: [...characterIds], memoryIds: [...memoryIds] })
    batches.value = batches.value.filter(item => item.id !== id)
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
   * another window just started. It shares the import lock itself, so a caller must not hold it.
   */
  async function removeContent(batch: MigrationContent) {
    await navigator.locks.request(importLock, { mode: 'shared' }, async () => {
      // Before the sessions load, every character looks unused.
      await sessions.initialize()

      for (const characterId of batch.characterIds) {
        // A chat that starts at this moment goes to the recycle bin with the character, and a restore brings back both.
        if (!hasOtherChat(characterId, batch.id))
          await cards.removeCard(characterId)
      }

      const imported = Object.values(sessions.sessionMetas).filter(meta => meta.imported?.batchId === batch.id)
      // The threads that the characters derived from the chats go before the first chat, because a second undo finds no chat.
      situation.forget({ scope: 'sessions', sessionIds: imported.map(meta => meta.sessionId) })
      const [listed, unlisted] = partition(imported, meta => cards.cards.has(meta.characterId))
      await chat.deleteSessions(listed.map(meta => meta.sessionId))
      // A character that is not in the list gets no new empty session.
      await chat.deleteSessions(unlisted.map(meta => meta.sessionId), { leaveEmpty: true })
      await memory.removeEntries(batch.memoryIds)
    })
  }

  /**
   * Stops the imports of every window, and runs `run` while no import or undo writes. Only deleting all data uses it.
   * Rejects with a {@link ChatImportRunningError} before `run` starts when an import does not stop in time. The list of
   * imports then stays as it was.
   */
  async function withImportsStopped(run: () => Promise<void>) {
    const listed = batches.value
    let stopped = false
    // Each running import finds its record gone and stops at its next step.
    batches.reset()
    try {
      await navigator.locks.request(importLock, { signal: AbortSignal.timeout(importStopTimeoutMs) }, async () => {
        stopped = true
        await run()
      })
    }
    catch (error) {
      if (stopped)
        throw error
      batches.value = [...listed.filter(batch => !isListed(batch.id)), ...batches.value]
      throw new ChatImportRunningError()
    }
  }

  /** Forgets the list of imports. Only deleting all data uses it, inside {@link withImportsStopped}. */
  function resetState() {
    batches.reset()
  }

  return {
    batches: computed(() => [...batches.value].sort((left, right) => right.importedAt - left.importedAt)),
    sessionCounts,
    chatCharacterIds,
    run,
    remove,
    removeContent,
    withImportsStopped,
    resetState,
  }
}, {
  synced: {
    actions: ['removeContent'],
    // Each window reads the list from localStorage.
    state: false,
  },
})
