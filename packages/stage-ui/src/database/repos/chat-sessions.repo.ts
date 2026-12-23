import type { CardPlace } from '../../libs/bubble-cards/card-ledger'
import type { TaskContextOwner } from '../../libs/task-context-storage'
import type { RequestComposition } from '../../stores/devtools/context-prompt-projection'
import type { ChatSessionRecord, ChatSessionsIndex } from '../../types/chat-session'

import { getBootProfileId, isIndexedDbAvailable, profileDatabase, rawLocalStorage } from '@proj-airi/stage-shared/storage'
import { omit } from 'es-toolkit'

import * as v from 'valibot'

import { movePart, removeRecords } from '../../libs/bubble-cards/card-ledger'
import { chatAssetIdsOf, extractInlineChatAssets } from '../../libs/chat-assets'
import { sessionTaskContextKey, taskScopeMarkerSchema } from '../../libs/task-context-storage'
import { withLock } from '../lock'
import { storage } from '../storage'
import { CardLedgerRepo } from './card-ledger.repo'
import { chatAssetsRepo } from './chat-assets.repo'

const taskScopeKey = (sessionId: string) => `local:chat/task-scope/${sessionId}`
const contextCompositionKey = (sessionId: string) => `local:chat/context-composition/${sessionId}`

/** Device-local send policy, independently durable from the optional UI sidecar and index snapshots. */
export interface ChatTaskScopeMarker {
  version: 1
  key: string
  incarnation: string
  enabled: boolean
}

/**
 * What the last request of a chat held, by name and size. The context panel reads it when the live projection is gone,
 * for example after a restart. It stays on this device.
 */
export interface ChatContextComposition extends RequestComposition {
  /** The round of the reply that the request made. A composition whose round is not the last one is out of date. */
  roundId: string
}

/** A card part whose records in the ledger go to a new part, in the turn `turn` of the ledger. */
export interface CardMove {
  from: CardPlace
  to: CardPlace
  characterId?: string
  turn: number
}

/**
 * What a move of a card did. `empty`: the ledger holds no timer and no question of the old part any more. `gone`: the
 * chat that the card goes to is not there. `stale`: another context took a newer turn of the ledger.
 */
export type CardMoveResult = 'moved' | 'empty' | 'gone' | 'stale'

/** Asset IDs that each session already owns in this window. A save adds the session as owner only for new IDs. */
const ownedAssets = new Map<string, Set<string>>()

async function retainAssets(sessionId: string, record: ChatSessionRecord) {
  const owned = ownedAssets.get(sessionId) ?? new Set<string>()
  const added = [...chatAssetIdsOf(record.messages)].filter(id => !owned.has(id))
  if (!added.length)
    return
  await chatAssetsRepo.retain(added, sessionId)
  added.forEach(id => owned.add(id))
  ownedAssets.set(sessionId, owned)
}

/** The migration of an old record and the deletion of the session exclude each other, so neither undoes the other. */
function withSessionLock<T>(sessionId: string, run: () => Promise<T>) {
  return withLock(`airi:chat-session:${sessionId}`, run)
}

export const chatSessionsRepo = {
  async getTaskScope(sessionId: string) {
    return await storage.getItemRaw<unknown>(taskScopeKey(sessionId))
  },

  /** Runs a write for the tasks of a stored session, apart from its deletion. It rejects for a session that is deleted. */
  async whileStored<T>(sessionId: string, write: () => T | Promise<T>): Promise<T> {
    return withSessionLock(sessionId, async () => {
      if (!await chatSessionsRepo.hasSession(sessionId))
        throw new Error('The chat of the task is deleted.')
      return write()
    })
  },

  /** Rejects for a session that is deleted, so its marker does not come back. */
  async saveTaskScope(sessionId: string, marker: ChatTaskScopeMarker) {
    await chatSessionsRepo.whileStored(sessionId, () => storage.setItemRaw(taskScopeKey(sessionId), marker))
  },

  async getContextComposition(sessionId: string) {
    return await storage.getItemRaw<ChatContextComposition>(contextCompositionKey(sessionId))
  },

  /**
   * Leaves out the text of each section. A copy of it here can outlive a deleted message, a memory, or a revoked
   * reference. A reply can end after its chat is deleted, also in another window, and then stores nothing.
   */
  async saveContextComposition(sessionId: string, composition: ChatContextComposition) {
    const sections = composition.breakdown.sections.map(section => omit(section, ['preview']))
    await withSessionLock(sessionId, async () => {
      if (await chatSessionsRepo.hasSession(sessionId))
        await storage.setItemRaw(contextCompositionKey(sessionId), { ...composition, breakdown: { ...composition.breakdown, sections } })
    })
  },

  async getIndex(userId: string) {
    const key = `local:chat/index/${userId}`
    return await storage.getItemRaw<ChatSessionsIndex>(key)
  },

  async saveIndex(index: ChatSessionsIndex) {
    const key = `local:chat/index/${index.userId}`
    await storage.setItemRaw(key, index)
  },

  /** A record that still holds image or audio bytes moves them into the asset store and is saved with references. */
  async getSession(sessionId: string) {
    return withSessionLock(sessionId, async () => {
      const record = await storage.getItemRaw<ChatSessionRecord>(`local:chat/sessions/${sessionId}`)
      if (!record)
        return record
      const messages = await extractInlineChatAssets(record.messages, sessionId)
      if (messages === record.messages)
        return record
      const migrated = { ...record, messages }
      await this.saveSession(sessionId, migrated)
      return migrated
    })
  },

  /** Whether the storage holds the session. It reads the key only, not the messages. */
  async hasSession(sessionId: string) {
    return await storage.hasItem(`local:chat/sessions/${sessionId}`)
  },

  /**
   * The messages of a stored session, for a search over conversations that are not loaded. It only reads: unlike
   * `getSession`, it does not move inline assets, so a search never writes a record.
   */
  async getSessionMessages(sessionId: string) {
    const record = await storage.getItemRaw<ChatSessionRecord>(`local:chat/sessions/${sessionId}`)
    return record?.messages
  },

  /**
   * The session becomes an owner of every asset that its messages reference.
   * A copied message, for example in a fork or an import, then keeps its asset after the source session is deleted.
   */
  async saveSession(sessionId: string, record: ChatSessionRecord) {
    const key = `local:chat/sessions/${sessionId}`
    await retainAssets(sessionId, record)
    await storage.setItemRaw(key, record)
  },

  /**
   * Saves a stored session with the new part of a card, and moves the records of the old part to it, in one transaction.
   * The deletion of either chat removes its records in its own transaction, so it comes before the move or after it.
   */
  async saveMovedCard(sessionId: string, record: ChatSessionRecord, { from, to, characterId, turn }: CardMove): Promise<CardMoveResult> {
    return withSessionLock(sessionId, async () => {
      if (!await chatSessionsRepo.hasSession(sessionId))
        return 'gone'
      await retainAssets(sessionId, record)
      const save = async () => {
        const result = await new CardLedgerRepo().transact((ledger): CardMoveResult => {
          if (ledger.epoch !== turn)
            return 'stale'
          return movePart(ledger, from, to, characterId) ? 'moved' : 'empty'
        })
        if (result === 'moved')
          await storage.setItemRaw(`local:chat/sessions/${sessionId}`, record)
        return result
      }
      if (!isIndexedDbAvailable())
        return save()
      const database = profileDatabase(getBootProfileId())
      return database.transaction('rw', database.sync_meta, save)
    })
  },

  /**
   * The session stops owning the listed assets, for example after one of its messages is deleted.
   * An asset that no other session owns is deleted.
   */
  async releaseAssets(sessionId: string, ids: Iterable<string>) {
    const released = [...ids]
    if (!released.length)
      return
    await chatAssetsRepo.release(released, sessionId)
    released.forEach(id => ownedAssets.get(sessionId)?.delete(id))
  },

  // Cleanup
  /**
   * Deletes only the stored conversation that the caller's owner and creation time name, with its task working set.
   * Assets that no other session owns are deleted with the session. The record, its task marker, and what the ledger of
   * the cards keeps of its parts go last and in one transaction, so a deletion that fails keeps a session that a second
   * call deletes. The marker without its working set refuses every send, so that session never sends its whole history to
   * a model. `keepTimers` leaves the ledger as it is, for a session that the owner did not delete, such as the one of a
   * finished background task. Its timers go on in the chat of the character.
   */
  async deleteSession(sessionId: string, owner: TaskContextOwner, options?: { keepTimers?: boolean }) {
    await withSessionLock(sessionId, async () => {
      const recordKey = `local:chat/sessions/${sessionId}`
      // Read the stored identity without getSession(), which can migrate inline message assets.
      const record = await storage.getItemRaw<Partial<Pick<ChatSessionRecord, 'meta'>>>(recordKey)
      if (record) {
        const key = sessionTaskContextKey(sessionId, owner)
        if (record.meta?.sessionId !== sessionId || sessionTaskContextKey(sessionId, record.meta) !== key)
          throw new Error('The stored chat does not match the deletion target.')

        const marker = await chatSessionsRepo.getTaskScope(sessionId)
        if (marker != null) {
          const parsed = v.safeParse(taskScopeMarkerSchema, marker)
          if (!parsed.success || parsed.output.key !== key)
            throw new Error('The stored task scope does not match the deletion target.')
        }

        try {
          const sidecars: Storage | undefined = rawLocalStorage()
          if (!sidecars && marker != null)
            throw new Error('Local task storage is unavailable.')
          sidecars?.removeItem(key)
        }
        catch (error) {
          // An anchored working set must keep its record and marker if removal fails.
          if (marker != null)
            throw error
          // Optional localStorage must not block deletion of an ordinary conversation.
        }
      }

      ownedAssets.delete(sessionId)
      await chatAssetsRepo.releaseOwner(sessionId)
      // A record that a crash left behind has no other owner, so it goes also when the session is gone already.
      await storage.removeItem(contextCompositionKey(sessionId))
      const remove = async () => {
        if (!options?.keepTimers)
          await new CardLedgerRepo().transact(ledger => removeRecords(ledger, place => place.sessionId === sessionId))
        if (!record)
          return
        await storage.removeItem(recordKey)
        await storage.removeItem(taskScopeKey(sessionId))
      }
      if (isIndexedDbAvailable()) {
        const database = profileDatabase(getBootProfileId())
        await database.transaction('rw', database.sync_meta, remove)
      }
      else {
        await remove()
      }
    })
  },

  async clear(userId: string) {
    const index = await this.getIndex(userId)
    if (index) {
      for (const [characterId, charIndex] of Object.entries(index.characters)) {
        for (const [sessionId, meta] of Object.entries(charIndex.sessions)) {
          if (meta.sessionId === sessionId && meta.userId === userId && meta.characterId === characterId)
            await this.deleteSession(sessionId, meta)
        }
      }
      await storage.removeItem(`local:chat/index/${userId}`)
    }
  },
}
