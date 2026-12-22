import type { ChatSource } from '@proj-airi/chat-importers'

import type { MigrationCharacterKey, MigrationPlan } from '../libs/chat-migration'

import { defineEventa } from '@moeru/eventa'
import { createContext as createBroadcastChannelContext } from '@moeru/eventa/adapters/broadcast-channel'
import { defineProfileSetting, getBootProfileId, listProfileSettingsByNamespace, profileDatabase, profileSettingDefinition, settingsRuntime, useProfileSetting } from '@proj-airi/stage-shared/storage'
import { chunk, isEmptyObject, partition } from 'es-toolkit'
import { nanoid } from 'nanoid'
import { defineStore, getActivePinia } from 'pinia'
import { computed } from 'vue'

import { withDataChange, withLock } from '../database/lock'
import { historyItemsOf } from '../libs/chat-migration'
import { useChatStore } from './chat'
import { useChatSessionStore } from './chat/session-store'
import { useMemoryStore } from './memory'
import { useAiriCardStore } from './modules/airi-card'
import { useSituationStore } from './situation'

// The settings that this module reads and writes.
defineProfileSetting('chat-migration', 'batches', { syncGroup: 'none' })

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

/** The profile setting key of the list of imports. */
const batchesKey = 'chat-migration.batches'

/** The owner undoes an import that can still run, in any window. The event carries the id of the import. */
const importStopEvent = defineEventa<string>('eventa:chat-import:stop')

/** Stops each import that runs in this window, by its id. */
const runningImports = new Map<string, () => void>()
let stopContext: ReturnType<typeof createBroadcastChannelContext>['context'] | undefined

/** The channel to the other windows. It exists only where the runtime has `BroadcastChannel`. */
function getStopContext() {
  if (!stopContext && typeof BroadcastChannel !== 'undefined') {
    stopContext = createBroadcastChannelContext(new BroadcastChannel('proj-airi:chat-import')).context
    stopContext.on(importStopEvent, ({ body }) => body && runningImports.get(body)?.())
  }
  return stopContext
}

/** An import holds this lock while it writes, and its undo while it deletes, so the undo sees everything that was written. */
function withImportLock<T>(batchId: string, run: () => Promise<T>) {
  return withLock(`airi:chat-import:${batchId}`, run)
}

/**
 * Imports from other AI apps: runs an import plan, lists the imports of this device, and deletes one import.
 *
 * The list is a profile setting. Sessions, characters, and memory entries stay in their own stores.
 * See `docs/ai/adr/2026-12-05-migrate-from-other-ai-apps.md`.
 */
export const useChatMigrationStore = defineStore('chat-migration', () => {
  const batches = useProfileSetting<MigrationBatch[]>(batchesKey, [])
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

  /** The list as it is stored. The copy of this window follows another window only some time after its write. */
  async function storedBatches(): Promise<MigrationBatch[]> {
    const stored = (await listProfileSettingsByNamespace('chat-migration')).find(record => record.key === batchesKey)
    return (stored?.value as MigrationBatch[] | undefined) ?? []
  }

  /**
   * Changes the stored list, and resolves once it is stored. Two windows can change different imports at the same time,
   * so each change starts from the stored list, in one transaction.
   *
   * It writes the row itself, because a setting only logs a failed write, and drops one that is older than the stored
   * version. Here the failure goes to the caller, so an import never creates what the stored list does not name.
   */
  async function updateBatches(change: (stored: MigrationBatch[]) => MigrationBatch[]) {
    const table = profileDatabase(getBootProfileId()).settings
    await table.db.transaction('rw', table, async () => {
      const stored = await table.get(batchesKey)
      const { feature, syncGroup, secret } = profileSettingDefinition(batchesKey)
      await table.put({
        key: batchesKey,
        namespace: feature,
        value: change((stored?.value as MigrationBatch[] | null | undefined) ?? []),
        revision: stored?.revision ?? 0,
        dirty: 1,
        syncGroup,
        secret,
        updatedAt: Math.max(Date.now(), (stored?.updatedAt ?? 0) + 1),
        deletedAt: null,
      })
    })
    // The copy of this window follows before the import goes on.
    await settingsRuntime.settled()
  }

  /** Records a batch, and resolves once it is stored. */
  function saveBatch(batch: MigrationBatch) {
    const record = { ...batch, characterIds: [...batch.characterIds], memoryIds: [...batch.memoryIds] }
    return updateBatches(stored => [...stored.filter(item => item.id !== batch.id), record])
  }

  /**
   * Runs a plan: creates its characters, writes its chats, and adds its memory entries.
   *
   * The batch is recorded before the first write, and again after each step. When a step fails, the error
   * goes to the caller, and the batch lists what the import added until then. The owner can delete that batch.
   *
   * The owner can also delete the batch while the import runs, in any window. The import then stops at its next step and
   * rejects, and the deletion removes what it added.
   */
  async function run(plan: MigrationPlan, origin: Pick<MigrationBatch, 'source' | 'sourceName' | 'fileName'>, onProgress?: (progress: MigrationProgress) => void) {
    const batch: MigrationBatch = { id: nanoid(), ...origin, importedAt: Date.now(), characterIds: [], memoryIds: [] }
    const stop = new AbortController()
    getStopContext()
    runningImports.set(batch.id, () => stop.abort(new Error('The import was deleted while it ran.')))
    try {
      await withDataChange(() => withImportLock(batch.id, async () => {
        await saveBatch(batch)
        await runPlan(plan, batch, stop.signal, onProgress)
      }))
      return batch
    }
    finally {
      runningImports.delete(batch.id)
    }
  }

  async function runPlan(plan: MigrationPlan, batch: MigrationBatch, stop: AbortSignal, onProgress?: (progress: MigrationProgress) => void) {
    const characterIds = new Map<MigrationCharacterKey, string>()
    if (plan.existingTargetId)
      characterIds.set('main', plan.existingTargetId)
    for (const character of plan.characters) {
      // The record names the character before the leader creates it, so an undo finds it also when this window closes.
      const id = nanoid()
      batch.characterIds.push(id)
      await saveBatch(batch)
      stop.throwIfAborted()
      await cards.addCard({
        name: character.name,
        version: '1.0.0',
        description: character.description ?? '',
        systemPrompt: character.systemPrompt ?? '',
      }, 'migration', undefined, id)
      characterIds.set(character.key, id)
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
        stop.throwIfAborted()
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
      return saveBatch(batch)
    })
    stop.throwIfAborted()
  }

  /**
   * Deletes one import: its sessions and its memory entries go for good, and each character that it created and that
   * has no other chat goes to the recycle bin. A character that the owner used for new chats stays, with those chats.
   * When a step fails, the import stays in the list, and a second call deletes the rest. An import that still runs stops
   * first.
   */
  async function remove(batchId: string) {
    runningImports.get(batchId)?.()
    getStopContext()?.emit(importStopEvent, batchId)
    await withDataChange(() => withImportLock(batchId, async () => {
      // The record is read only now: the import can have added to it until it stopped, and a deletion of all data that
      // ran before took it, with everything that it names.
      const batch = (await storedBatches()).find(item => item.id === batchId)
      if (!batch)
        return
      await useChatMigrationStore(pinia).removeContent({ id: batchId, characterIds: batch.characterIds, memoryIds: batch.memoryIds })
      await updateBatches(stored => stored.filter(item => item.id !== batchId))
    }))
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
    await withDataChange(async () => {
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

  /** Forgets the list of imports. Only deleting all data uses it, while no import runs. */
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
    resetState,
  }
}, {
  synced: {
    actions: ['removeContent'],
    // Each window reads the list from the profile settings.
    state: false,
  },
})
