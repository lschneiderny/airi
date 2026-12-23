import type {} from 'pinia-plugin-synced'

import type { CardMove, CardMoveResult } from '../../database/repos/chat-sessions.repo'
import type { TaskContextOwner } from '../../libs/task-context-storage'
import type { ChatHistoryItem } from '../../types/chat'
import type { ChatSessionImportOrigin, ChatSessionMeta, ChatSessionRecord, ChatSessionsExport, ChatSessionsIndex, ChatSessionTask, StoredUnpromptedDecline, StoredVoiceInterruption } from '../../types/chat-session'

import { errorMessageFrom } from '@moeru/std'
import { PROFILE_CHAT_SCOPE_ID } from '@proj-airi/stage-shared/storage'
import { cloneDeep } from 'es-toolkit'
import { nanoid } from 'nanoid'
import { defineStore, getActivePinia, storeToRefs } from 'pinia'
import { computed, ref, toRaw, watch } from 'vue'

import { withDataChange } from '../../database/lock'
import { chatSessionsRepo } from '../../database/repos/chat-sessions.repo'
import { chatAssetIdsOf, inlineChatAssets } from '../../libs/chat-assets'
import { captureAnalyticsEvent } from '../../libs/product-signals'
import { taskContextOwner } from '../../libs/task-context-storage'
import { useWindowCharacterStore } from '../character/window-character'
import { useAiriCardStore } from '../modules/airi-card'
import { characterMembersOfMeta } from './session-members'
import { mergeLoadedSessionMessages } from './session-message-merge'
import { summarizeSessionMessages } from './session-summary'

/** Identifies one message that must be removed from a session. */
export interface DeleteChatMessagePayload {
  index?: number
  messageId?: string
  sessionId: string
}

/** A session keeps this many of its newest control events. */
const MAX_CONTROL_EVENTS = 50
/**
 * Of those, a session keeps this many of its newest unprompted declines. No prompt reads a decline, and situational
 * presence can record one every few minutes, so declines must neither grow the synced session nor push out the voice
 * interruptions that later requests read.
 */
const MAX_UNPROMPTED_DECLINES = 10

const useChatSessionSelectionStore = defineStore('chat-session-selection', () => {
  const activeSessionId = ref('')

  return { activeSessionId }
})

export const useChatSessionStore = defineStore('chat-session', () => {
  // A watcher or an await runs outside the setup of this store. The active
  // Pinia can then be another one, so keep the Pinia that owns this store.
  const pinia = getActivePinia()
  const cards = useAiriCardStore()
  const windowCharacter = useWindowCharacterStore()
  const { activeCardId } = storeToRefs(cards)

  const chatSessionSelection = useChatSessionSelectionStore()
  // The selected conversation belongs to one window. Expose it through the
  // existing chat-session API as a computed property so synchronized session
  // data never makes another window navigate to the same conversation.
  const activeSessionId = computed({
    get: () => chatSessionSelection.activeSessionId,
    set: value => chatSessionSelection.activeSessionId = value,
  })
  const sessionMessages = ref<Record<string, ChatHistoryItem[]>>({})
  const sessionMetas = ref<Record<string, ChatSessionMeta>>({})
  const sessionGenerations = ref<Record<string, number>>({})
  /** Canonical session index replicated so each window can derive its local selection. */
  const index = ref<ChatSessionsIndex | null>(null)

  const ready = ref(false)
  const isReady = computed(() => ready.value)
  const initializing = ref(false)
  let initializePromise: Promise<void> | null = null
  const ensureActivePromises = new Map<string, Promise<string>>()
  const characterSessionRequests = new Map<string, Promise<string>>()
  let persistQueue = Promise.resolve()
  /** Counts the resets of all sessions. See `enqueuePersist`. */
  let resets = 0
  /** The reset of all sessions that runs now. */
  let resetting: Promise<void> | undefined
  const loadedSessions = new Set<string>()
  const staleSessions = new Set<string>()
  const loadingSessions = new Map<string, Promise<boolean>>()

  function getCurrentCharacterId() {
    return windowCharacter.windowCharacterId || activeCardId.value
  }

  /** The ids of the characters that are members of a session. See {@link characterMembersOfMeta}. */
  function characterMembersOf(sessionId: string) {
    return characterMembersOfMeta(sessionMetas.value[sessionId])
  }

  /** The persona of a session. A session without one uses the selected card. */
  function personaOf(sessionId: string) {
    const [characterId] = characterMembersOf(sessionId)
    return characterId || cards.activeCardId || 'default'
  }

  /**
   * Whether a session is a stage session: the character on stage is one of its members. Only such a session feeds her
   * mind and her state, moves her body, and carries her situation in its prompt. The answer changes when another
   * character takes the stage, so a caller asks again after it waited. A character whose card is gone is not on stage,
   * also while the selection still points at her.
   */
  function isStageSession(sessionId: string): boolean {
    const stageCharacterId = cards.activeCardId
    return cards.getCard(stageCharacterId) !== undefined && characterMembersOf(sessionId).includes(stageCharacterId)
  }

  /**
   * The conversation that a line she starts herself goes to: the open one of the character on stage, whatever chat a
   * window shows. Empty before she has one; {@link ensureStageSession} creates it.
   */
  const stageSessionId = computed(() => getCharacterIndex(cards.activeCardId)?.activeSessionId ?? '')

  /**
   * Append a write task to the persist queue. Tasks always run sequentially
   * regardless of whether prior tasks rejected — but rejections propagate to
   * the awaiting caller AND are surfaced via console for debugging. The
   * previous `then(task, task)` form silently swallowed prior rejections by
   * running the next task as the rejection handler, which masked IDB failures.
   *
   * A reset of all sessions drops the tasks that waited for it. They hold sessions that no longer exist.
   */
  function enqueuePersist(task: () => Promise<void>): Promise<void> {
    const queuedAt = resets
    const next = persistQueue.then(async () => {
      if (queuedAt === resets)
        await task()
    })
    // Keep the queue alive after a rejection but log it so silent IDB
    // failures (quota, corruption) surface during dev.
    persistQueue = next.then(
      () => undefined,
      (err) => {
        console.warn('[chat-session] persist task failed:', errorMessageFrom(err))
      },
    )
    return next
  }

  function snapshotMessages(messages: ChatHistoryItem[]) {
    return cloneDeep(messages)
  }

  function ensureSessionMessageIds(sessionId: string) {
    const current = sessionMessages.value[sessionId] ?? []
    let changed = false
    const next = current.map((message) => {
      if (message.id)
        return message
      changed = true
      return {
        ...message,
        id: nanoid(),
      }
    })

    if (changed)
      sessionMessages.value[sessionId] = next

    return next
  }

  function ensureGeneration(sessionId: string) {
    if (sessionGenerations.value[sessionId] === undefined)
      sessionGenerations.value[sessionId] = 0
  }

  /** Reads the index of this profile. Every chat of the profile is in it, so no reader filters by a user id. */
  async function loadStoredIndex() {
    const stored = await chatSessionsRepo.getIndex(PROFILE_CHAT_SCOPE_ID)
    index.value = stored ?? {
      userId: PROFILE_CHAT_SCOPE_ID,
      characters: {},
    }
    // Hydrate `sessionMetas` from the index so consumers like the sessions
    // drawer can list every owned session without having to `loadSession`
    // each one (which would pull every messages payload from IndexedDB).
    // Existing entries win to preserve any in-memory mutations the store
    // performed before the index landed.
    if (index.value) {
      for (const character of Object.values(index.value.characters)) {
        for (const [sessionId, meta] of Object.entries(character.sessions)) {
          if (!sessionMetas.value[sessionId])
            sessionMetas.value[sessionId] = meta
        }
      }
    }
    void backfillSessionSummaries(index.value)
  }

  /**
   * Writes the summary of each session that has none, from its stored record.
   *
   * Sessions saved before the summary existed have none, and the conversation list shows only their time. The fill
   * keeps `updatedAt`, so the order of the list and the sync do not change. A session without a stored record keeps
   * no summary until its messages save.
   */
  async function backfillSessionSummaries(target: ChatSessionsIndex | null) {
    if (!target)
      return
    const missing = Object.values(target.characters)
      .flatMap(character => Object.values(character.sessions))
      .filter(meta => meta.summary === undefined)
    if (missing.length === 0)
      return

    await enqueuePersist(async () => {
      let changed = false
      for (const meta of missing) {
        const stored = await chatSessionsRepo.getSession(meta.sessionId)
        if (!stored)
          continue
        const summary = summarizeSessionMessages(stored.messages)
        const filled = { ...cloneDeep(toRaw(meta)), summary }
        target.characters[meta.characterId].sessions[meta.sessionId] = filled
        const current = sessionMetas.value[meta.sessionId]
        if (index.value === target && current && current.summary === undefined)
          sessionMetas.value[meta.sessionId] = { ...current, summary }
        await chatSessionsRepo.saveSession(meta.sessionId, { meta: filled, messages: stored.messages })
        changed = true
      }
      if (changed)
        await chatSessionsRepo.saveIndex(cloneDeep(target))
    })
  }

  function getCharacterIndex(characterId: string) {
    if (!index.value)
      return null
    return index.value.characters[characterId] ?? null
  }

  async function persistIndex() {
    // An account change replaces the index while the save waits in the queue, so the save keeps the index of the call.
    // The copy happens when the save runs. Thus it also has the changes of the saves that queued before it.
    const target = index.value
    await enqueuePersist(async () => {
      if (target)
        await chatSessionsRepo.saveIndex(cloneDeep(target))
    })
  }

  /** The record of a session with `messages`, as the storage keeps it now. */
  function sessionRecord(meta: ChatSessionMeta, messages: ChatHistoryItem[]): ChatSessionRecord {
    return {
      // Nested meta fields, such as the bindings, are reactive proxies. IndexedDB cannot clone them, so the record stores a plain copy.
      // The summary changes with the messages, so each save of the messages writes it.
      meta: { ...cloneDeep(meta), summary: summarizeSessionMessages(messages), updatedAt: Date.now() },
      messages,
    }
  }

  function showSessionMeta(meta: ChatSessionMeta) {
    sessionMetas.value[meta.sessionId] = meta
    const characterIndex = index.value?.characters[meta.characterId]
    if (characterIndex)
      characterIndex.sessions[meta.sessionId] = meta
  }

  async function persistSession(sessionId: string) {
    await enqueuePersist(async () => {
      const meta = sessionMetas.value[sessionId]
      if (!meta)
        return

      const record = sessionRecord(meta, snapshotMessages(ensureSessionMessageIds(sessionId)))
      showSessionMeta(record.meta)

      await chatSessionsRepo.saveSession(sessionId, record)

      if (index.value) {
        const snapshot = cloneDeep(index.value)
        await chatSessionsRepo.saveIndex(snapshot)
      }
    })
  }

  /** Persists metadata without loading message state into memory. */
  async function persistSessionMeta(sessionId: string) {
    await persistSessionMetas([sessionId])
  }

  /**
   * Persists the metadata of several sessions without loading their messages. Each record saves, then the index saves
   * once, so a batch action writes the index one time. A session that another window deleted is skipped.
   *
   * Like the index save, the save keeps the state of the account that called it, and it reads that state when it runs.
   */
  async function persistSessionMetas(sessionIds: string[]) {
    const metas = sessionMetas.value
    const target = index.value
    await enqueuePersist(async () => {
      const updatedAt = Date.now()
      let changed = false
      for (const sessionId of sessionIds) {
        const meta = metas[sessionId]
        if (!meta)
          continue

        const updatedMeta = { ...cloneDeep(meta), updatedAt }
        metas[sessionId] = updatedMeta
        const characterIndex = target?.characters[meta.characterId]
        if (characterIndex)
          characterIndex.sessions[sessionId] = updatedMeta
        changed = true

        const stored = await chatSessionsRepo.getSession(sessionId)
        if (stored) {
          await chatSessionsRepo.saveSession(sessionId, {
            meta: updatedMeta,
            messages: stored.messages,
          })
        }
      }

      if (changed && target)
        await chatSessionsRepo.saveIndex(cloneDeep(target))
    })
  }

  function persistSessionMessages(sessionId: string) {
    return persistSession(sessionId)
  }

  function replaceSessionMessages(sessionId: string, next: ChatHistoryItem[], options?: { persist?: boolean }) {
    sessionMessages.value[sessionId] = next

    if (options?.persist !== false)
      void persistSession(sessionId)
  }

  function setSessionMessages(sessionId: string, next: ChatHistoryItem[]) {
    replaceSessionMessages(sessionId, next)
  }

  function appendSessionMessage(sessionId: string, message: ChatHistoryItem) {
    ensureSession(sessionId)
    replaceSessionMessages(sessionId, [
      ...(sessionMessages.value[sessionId] ?? []),
      message,
    ])
  }

  /** Acknowledge a user message only after storage succeeds. Retries use its stable identity. */
  async function commitUserMessage(sessionId: string, message: Extract<ChatHistoryItem, { role: 'user' }> & { id: string }) {
    if (!sessionMetas.value[sessionId])
      throw new Error('Cannot commit a message to an unknown session')
    const generation = getSessionGeneration(sessionId)
    const messages = ensureSessionMessageIds(sessionId)
    const existing = messages.find(item => item.id === message.id)
    if (existing && existing.role !== 'user')
      throw new Error('Message identity belongs to another message type')
    if (!existing)
      replaceSessionMessages(sessionId, [...messages, message], { persist: false })
    try {
      await persistSession(sessionId)
      if (getSessionGeneration(sessionId) !== generation || !sessionMetas.value[sessionId]
        || !sessionMessages.value[sessionId]?.some(item => item.id === message.id)) {
        throw new Error('Chat session changed before message persistence completed')
      }
    }
    catch (error) {
      if (!existing) {
        const current = sessionMessages.value[sessionId]
        if (current)
          replaceSessionMessages(sessionId, current.filter(item => item.id !== message.id), { persist: false })
      }
      throw error
    }
    return { status: existing ? 'existing' as const : 'inserted' as const, messageId: message.id }
  }

  /**
   * Stores a message by identity. It replaces the stored message with the same id, or appends the message.
   * Resolves after durable storage, so a retried store does not append the message twice.
   */
  async function storeMessage(sessionId: string, message: ChatHistoryItem & { id: string }) {
    if (!sessionMetas.value[sessionId])
      throw new Error('Cannot store a message in an unknown session')
    const messages = ensureSessionMessageIds(sessionId)
    const index = messages.findIndex(item => item.id === message.id)
    replaceSessionMessages(sessionId, index < 0 ? [...messages, message] : messages.with(index, message), { persist: false })
    await persistSession(sessionId)
  }

  /**
   * Adds the message of a card that moves here from another part, together with its records in the ledger. The message
   * shows only after both are stored. It runs in the queue of the saves, so no older copy of the chat lands after it.
   */
  async function receiveCard(message: ChatHistoryItem & { id: string }, move: CardMove): Promise<CardMoveResult> {
    const { sessionId } = move.to
    let result = 'gone' as CardMoveResult
    await enqueuePersist(async () => {
      const meta = sessionMetas.value[sessionId]
      if (!meta || !sessionMessages.value[sessionId])
        return
      const record = sessionRecord(meta, snapshotMessages([...ensureSessionMessageIds(sessionId), message]))
      result = await chatSessionsRepo.saveMovedCard(sessionId, record, move)
      if (result !== 'moved')
        return
      const latest = sessionMetas.value[sessionId]
      if (!latest)
        return
      // A title, a pin, or a message that came meanwhile stays, and has a save of its own in the queue.
      showSessionMeta({ ...latest, summary: record.meta.summary, updatedAt: record.meta.updatedAt })
      replaceSessionMessages(sessionId, [...(sessionMessages.value[sessionId] ?? []), message], { persist: false })
    })
    // The card moved already. An index that did not save is saved with the next change of a chat.
    if (result === 'moved')
      await persistIndex().catch(error => console.warn('[chat-session] The list of chats did not save after a card moved:', errorMessageFrom(error)))
    return result
  }

  /** Replaces fields of one stored user message. It ignores a message that the session no longer has. */
  async function updateUserMessage(sessionId: string, messageId: string, fields: Partial<Pick<Extract<ChatHistoryItem, { role: 'user' }>, 'audioTranscripts' | 'imageDescriptions'>>) {
    const messages = sessionMessages.value[sessionId]
    const index = messages?.findIndex(message => message.id === messageId) ?? -1
    const message = messages?.[index]
    if (!messages || message?.role !== 'user')
      return
    // Spreading a reactive message copies its nested arrays as proxies, which `structuredClone` rejects later.
    replaceSessionMessages(sessionId, toRaw(messages).with(index, { ...toRaw(message), ...fields }), { persist: false })
    await persistSession(sessionId)
  }

  /**
   * Stores what a card wrote back to one part of a stored reply. `partId` names the part as the bubble reads it: the id
   * of a part slice, or `slice:<index>` for a stored shape of today. The questions of today keep the state as their
   * answers. `ended` marks the part as ended, and `mixed` sets the mark that no later call removes.
   *
   * A write of the card runtime names its version `rev` and the version `after` that its event read. The part takes it
   * only on that version, so an older write never lands after a newer one.
   *
   * Resolves to `stored` after durable storage, also of a write that landed in memory before, to `stale` when the part is
   * on another version, to `gone` when the session, the reply, or the part is not there, and to `unloaded` when the
   * messages of a known session are not read yet, so the caller can try again.
   */
  async function storePartState(sessionId: string, messageId: string, partId: string, state: unknown, text: string, change?: { ended?: true, mixed?: true, rev?: string, after?: string }): Promise<'stored' | 'stale' | 'gone' | 'unloaded'> {
    if (!sessionMetas.value[sessionId])
      return 'gone'
    const messages = sessionMessages.value[sessionId]
    if (!messages)
      return 'unloaded'
    const index = messages.findIndex(message => message.id === messageId)
    const message = messages[index]
    if (message?.role !== 'assistant' || !message.slices)
      return 'gone'
    const position = partId.startsWith('slice:') ? Number(partId.slice('slice:'.length)) : -1
    const part = message.slices.find(slice => slice.type === 'part' && slice.id === partId)
    if (change?.rev && part?.type === 'part') {
      // The write is in memory already, and its save can have failed, so it saves again before it counts as stored.
      if (part.rev === change.rev) {
        await persistSession(sessionId)
        return 'stored'
      }
      if (part.rev !== change.after)
        return 'stale'
    }
    let changed = false
    const slices = toRaw(message.slices).map((slice, sliceIndex) => {
      if (slice.type === 'part' && slice.id === partId) {
        changed = true
        return {
          ...toRaw(slice),
          state,
          text,
          ...(change?.ended ? { ended: true as const } : {}),
          ...(change?.mixed ? { mixed: true as const } : {}),
          ...(change?.rev ? { rev: change.rev } : {}),
        }
      }
      if (slice.type === 'choices' && sliceIndex === position && Array.isArray(state) && state.every(answer => typeof answer === 'string')) {
        changed = true
        return { ...toRaw(slice), answers: [...state] }
      }
      return slice
    })
    if (!changed)
      return 'gone'
    // Spreading a reactive message copies its nested arrays as proxies, which `structuredClone` rejects later.
    replaceSessionMessages(sessionId, toRaw(messages).with(index, { ...toRaw(message), slices }), { persist: false })
    await persistSession(sessionId)
    return 'stored'
  }

  /** Replaces the history of a loaded session. Resolves after durable storage. */
  async function replaceSessionHistory(sessionId: string, next: ChatHistoryItem[]) {
    if (!sessionMetas.value[sessionId])
      throw new Error('Cannot replace the history of an unknown session')
    replaceSessionMessages(sessionId, next, { persist: false })
    await persistSession(sessionId)
  }

  /**
   * Persists a control event under its turn's session. Retries retain the original event identity, so an event that is
   * already stored is not added again. The session keeps the newest {@link MAX_CONTROL_EVENTS} events, and of them the
   * newest {@link MAX_UNPROMPTED_DECLINES} declines.
   */
  async function recordControlEvent(event: StoredVoiceInterruption | StoredUnpromptedDecline) {
    const sessionId = event.turn.sessionId
    if (!await loadSession(sessionId))
      throw new Error('Cannot record a control event for an unknown session')
    const generation = getSessionGeneration(sessionId)
    const meta = sessionMetas.value[sessionId]
    if (!meta.controlEvents?.some(record => record.eventId === event.eventId)) {
      const events = [...(meta.controlEvents ?? []), event]
      let excessDeclines = events.filter(record => 'kind' in record).length - MAX_UNPROMPTED_DECLINES
      meta.controlEvents = events
        .filter(record => !('kind' in record) || excessDeclines-- <= 0)
        .slice(-MAX_CONTROL_EVENTS)
    }
    await persistSession(sessionId)
    if (generation !== getSessionGeneration(sessionId) || !sessionMetas.value[sessionId])
      throw new Error('Session changed before control event persistence completed')
    return { status: 'queued' as const }
  }

  /** Persists a voice interruption. Later voice requests of the session read it. */
  async function recordInterruption(event: StoredVoiceInterruption) {
    return recordControlEvent(event)
  }

  /** Persists that an unprompted turn was declined. The runtime committed nothing, so no message is removed. */
  async function recordUnpromptedDecline(event: Omit<StoredUnpromptedDecline, 'kind'>) {
    return recordControlEvent({ kind: 'unprompted-declined', ...event })
  }

  /** Removes one message by stable id or by its current history index. */
  async function deleteMessage(payload: DeleteChatMessagePayload): Promise<void> {
    if (!await loadSession(payload.sessionId))
      throw new Error('Failed to load the target chat session')

    const currentMessages = getSessionMessages(payload.sessionId)
    const nextMessages = currentMessages.filter((message, messageIndex) => {
      if (payload.messageId)
        return message.id !== payload.messageId
      if (payload.index !== undefined)
        return messageIndex !== payload.index
      return true
    })

    setSessionMessages(payload.sessionId, nextMessages)
    await releaseRemovedAssets(payload.sessionId, currentMessages, nextMessages)
  }

  /**
   * Releases the images and recordings that `previous` referenced and `next` no longer does.
   * The release queues after the save of `next`, so a stored message never references a deleted asset.
   */
  async function releaseRemovedAssets(sessionId: string, previous: readonly ChatHistoryItem[], next: readonly ChatHistoryItem[]) {
    const kept = chatAssetIdsOf(next)
    const removed = [...chatAssetIdsOf(previous)].filter(id => !kept.has(id))
    if (removed.length)
      await enqueuePersist(() => chatSessionsRepo.releaseAssets(sessionId, removed))
  }

  /**
   * Hydrate a single session's messages from IDB into memory. Idempotent —
   * subsequent calls for the same id are no-ops.
   *
   * Use when:
   * - The drawer is opening, the user is switching to a session, or any
   *   caller needs the full message list (not just the meta record).
   *
   * Expects:
   * - `sessionId` exists either in `sessionMetas` or in IDB.
   *
   * Returns:
   * - `true` when the session is in memory, or `false` when hydration failed.
   *   On IDB error, removes the id
   *   from the loading map so subsequent calls can retry rather than wedge
   *   on a stale promise. Errors are intentionally not rethrown — the
   *   failing session is simply absent from local state and the next
   *   loadSession call will retry.
   */
  async function loadSession(sessionId: string): Promise<boolean> {
    if (loadedSessions.has(sessionId) && !staleSessions.has(sessionId)) {
      return true
    }
    // A synchronized snapshot already carries the canonical hydrated
    // messages. Trust it instead of letting this follower merge an older IDB
    // record and publish that stale full-store proposal back to the leader.
    if (Object.hasOwn(sessionMessages.value, sessionId) && hasKnownSession(sessionId) && !staleSessions.has(sessionId)) {
      loadedSessions.add(sessionId)
      return true
    }
    if (loadingSessions.has(sessionId)) {
      return await loadingSessions.get(sessionId)!
    }

    const loadPromise = (async () => {
      try {
        if (!loadedSessions.has(sessionId) || staleSessions.has(sessionId)) {
          const metaBeforeRead = sessionMetas.value[sessionId]
          const stored = await chatSessionsRepo.getSession(sessionId)
          // Re-check existence after the IDB read. Deletion can remove this session while the read is pending.
          if (!sessionMetas.value[sessionId])
            return false
          if (staleSessions.has(sessionId) && !stored)
            return false
          if (stored) {
            const currentMessages = sessionMessages.value[sessionId] ?? []
            const mergedMessages = mergeLoadedSessionMessages(stored.messages, currentMessages)

            // A change of the metadata during the read is newer than the record, for example a pin while the
            // conversation list loads. It stays, and its own save writes it.
            if (sessionMetas.value[sessionId] === metaBeforeRead)
              sessionMetas.value[sessionId] = stored.meta
            replaceSessionMessages(sessionId, mergedMessages, { persist: false })
            ensureGeneration(sessionId)

            if (mergedMessages !== stored.messages)
              await persistSession(sessionId)
          }
          staleSessions.delete(sessionId)
          loadedSessions.add(sessionId)
        }

        // Missing IDB payloads still need a valid canonical conversation.
        // This action runs in the elected leader, so the initialized history
        // is published once rather than independently by every follower.
        ensureSession(sessionId)

        return true
      }
      catch (err) {
        // Do NOT add to loadedSessions on failure — the next call should
        // retry rather than fast-return on stale "already loaded" state.
        console.warn('[chat-session] loadSession failed for', sessionId, errorMessageFrom(err))
        return false
      }
    })()

    loadingSessions.set(sessionId, loadPromise)
    try {
      return await loadPromise
    }
    finally {
      // Always drain the loading map so a transient failure does not leave
      // a permanent wedge entry.
      loadingSessions.delete(sessionId)
    }
  }

  /** Forces the next session load to merge the latest IndexedDB record into memory. */
  async function refreshSession(sessionId: string): Promise<boolean> {
    staleSessions.add(sessionId)
    loadedSessions.delete(sessionId)
    return loadSession(sessionId)
  }

  /**
   * Mint a new session for `characterId`, optionally seeding it with messages
   * and / or a title. Persists the new session and its index entry.
   *
   * Use when:
   * - The drawer's "+ New" button fires, the active card changes and the
   *   user has no session for that card yet, or `forkSession` needs a new
   *   destination.
   *
   * Expects:
   * - The store is initialized (or being initialized via `initialize()`).
   *
   * Returns:
   * - The new session id. When `setActive` is not `false` the session is
   *   also made the active one.
   *
   * `setActive` writes two things: the session that the index records for the character, and the selection of the
   * window that runs this action. The synchronization leader runs this action for every window, so that window is
   * the leader. A caller that resolves a session for another window passes `selectInWindow: false` and selects the
   * returned id itself.
   */
  async function createSession(characterId: string, options?: {
    setActive?: boolean
    /** @default the value of `setActive` */
    selectInWindow?: boolean
    messages?: ChatHistoryItem[]
    title?: string
    bindings?: string[]
    parentSessionId?: string
    hidden?: boolean
    recipeId?: string
    task?: ChatSessionTask
  }) {
    // A chat belongs to one character. A device without characters has no chat to open.
    if (!characterId)
      throw new Error('A chat session needs a character')
    // A new chat that the owner starts during a reset opens after it. A chat that comes from a deleted one, such as a copy
    // or a background task, does not start, and none with a character that the deletion of all data took along.
    if (resetting) {
      await resetting.catch(() => {})
      if (options?.messages?.length || options?.parentSessionId || !cards.cards.has(characterId))
        throw new Error('All chats were deleted before this chat could start')
    }
    const sessionId = nanoid()
    const now = Date.now()
    const meta: ChatSessionMeta = {
      sessionId,
      userId: PROFILE_CHAT_SCOPE_ID,
      characterId,
      title: options?.title,
      // A caller can pass reactive bindings, such as a parent session's. IndexedDB stores only a plain copy.
      bindings: options?.bindings ? [...options.bindings] : undefined,
      parentSessionId: options?.parentSessionId,
      hidden: options?.hidden,
      recipeId: options?.recipeId,
      task: options?.task ? { ...options.task } : undefined,
      createdAt: now,
      updatedAt: now,
    }

    const initialMessages = options?.messages?.length ? cloneDeep(options.messages) : []

    sessionMetas.value[sessionId] = meta
    replaceSessionMessages(sessionId, initialMessages, { persist: false })
    loadedSessions.add(sessionId)
    ensureGeneration(sessionId)

    if (!index.value)
      index.value = { userId: PROFILE_CHAT_SCOPE_ID, characters: {} }

    const characterIndex = index.value.characters[characterId] ?? {
      activeSessionId: sessionId,
      sessions: {},
    }
    characterIndex.sessions[sessionId] = meta
    // `setActive: false` keeps the selection of the window. A character without an opened session still opens this
    // one, so a later call reuses it and creates no second conversation.
    const characterHasNoSession = !sessionMetas.value[characterIndex.activeSessionId]
    if (options?.setActive !== false || (characterHasNoSession && opensByDefault(meta) && !meta.bindings?.length && !meta.recipeId))
      characterIndex.activeSessionId = sessionId
    index.value.characters[characterId] = characterIndex

    const record: ChatSessionRecord = { meta, messages: initialMessages }
    await enqueuePersist(() => chatSessionsRepo.saveSession(sessionId, record))
    await persistIndex()

    if (options?.selectInWindow ?? options?.setActive !== false)
      activeSessionId.value = sessionId

    captureAnalyticsEvent('conversation_created', {
      conversation_id: sessionId,
      source: options?.messages?.length ? 'fork' : 'new_session',
      character_id: characterId,
    })

    return sessionId
  }

  /**
   * Adds the chats of an import from another AI app as sessions of `characterId`. Resolves to the new session ids.
   *
   * The call writes the records and the metadata. It does not keep the messages in memory, so an import of a long
   * history does not hold every message. `loadSession` reads a session when the user opens it. The call selects no
   * session. A character without sessions gets the newest chat of the call as its index session.
   *
   * A session keeps the times of the other app. A message without an id gets one.
   */
  async function addImportedSessions(
    characterId: string,
    origin: ChatSessionImportOrigin,
    chats: Array<{ title?: string, createdAt?: number, updatedAt?: number, messages: ChatHistoryItem[] }>,
  ) {
    if (!ready.value)
      await initialize()

    const now = Date.now()
    if (!index.value)
      index.value = { userId: PROFILE_CHAT_SCOPE_ID, characters: {} }
    const characterIndex = index.value.characters[characterId] ?? { activeSessionId: '', sessions: {} }

    const records: ChatSessionRecord[] = chats.map((chat) => {
      const messages = chat.messages.map(message => message.id ? message : { ...message, id: nanoid() })
      const summary = summarizeSessionMessages(messages)
      const createdAt = chat.createdAt ?? messages.find(message => message.createdAt !== undefined)?.createdAt ?? now
      return {
        meta: {
          sessionId: nanoid(),
          userId: PROFILE_CHAT_SCOPE_ID,
          characterId,
          title: chat.title,
          createdAt,
          updatedAt: chat.updatedAt ?? summary.lastAt ?? createdAt,
          summary,
          imported: { ...origin },
        },
        messages,
      }
    })

    for (const { meta } of records) {
      sessionMetas.value[meta.sessionId] = meta
      characterIndex.sessions[meta.sessionId] = meta
      ensureGeneration(meta.sessionId)
    }
    if (!characterIndex.activeSessionId && records.length)
      characterIndex.activeSessionId = records.reduce((newest, record) => record.meta.updatedAt > newest.meta.updatedAt ? record : newest).meta.sessionId
    index.value.characters[characterId] = characterIndex

    // A write can fail in the middle of the batch, for example on a full device. The sessions without a record then
    // leave the state, and the index still saves, so the owner can delete each stored record with its import.
    const stored = new Set<string>()
    try {
      await enqueuePersist(async () => {
        for (const record of records) {
          await chatSessionsRepo.saveSession(record.meta.sessionId, cloneDeep(record))
          stored.add(record.meta.sessionId)
        }
      })
    }
    catch (error) {
      for (const { meta } of records) {
        if (stored.has(meta.sessionId))
          continue
        delete sessionMetas.value[meta.sessionId]
        delete characterIndex.sessions[meta.sessionId]
        if (characterIndex.activeSessionId === meta.sessionId)
          characterIndex.activeSessionId = ''
      }
      await persistIndex()
      throw error
    }
    await persistIndex()

    return records.map(record => record.meta.sessionId)
  }

  /** Sets the title that the user gave a session. An empty title removes it. */
  async function renameSession(sessionId: string, title: string): Promise<boolean> {
    const meta = sessionMetas.value[sessionId]
    if (!meta)
      return false

    sessionMetas.value[sessionId] = { ...meta, title: title.trim() || undefined }
    await persistSessionMeta(sessionId)

    return true
  }

  /**
   * Changes the metadata of each known session, then saves it. A session that another window deleted is skipped.
   * Every change reaches memory before the first wait, so an action that runs during the writes sees all of them.
   */
  async function updateSessionMetas(sessionIds: string[], change: (meta: ChatSessionMeta) => ChatSessionMeta) {
    const changedIds: string[] = []
    for (const sessionId of sessionIds) {
      const meta = sessionMetas.value[sessionId]
      if (!meta)
        continue
      sessionMetas.value[sessionId] = change(meta)
      changedIds.push(sessionId)
    }
    await persistSessionMetas(changedIds)
  }

  /** Pins or unpins a conversation. The conversation list shows pinned conversations first. */
  async function setSessionPinned(sessionId: string, pinned: boolean) {
    await updateSessionMetas([sessionId], meta => ({ ...meta, pinnedAt: pinned ? Date.now() : undefined }))
  }

  /**
   * Whether a character can open the conversation without a choice of the user, for example after a deletion. A hidden
   * conversation is the own space of a background task. An archived one is read-only.
   */
  function opensByDefault(meta: ChatSessionMeta | undefined) {
    return !!meta && !meta.hidden && meta.archivedAt === undefined
  }

  /**
   * The conversation that a character opens without a choice of the user: its index session while that one opens by
   * default, else its first one that does.
   */
  function defaultSessionOf(characterId: string) {
    const characterIndex = getCharacterIndex(characterId)
    if (!characterIndex)
      return undefined
    return [characterIndex.activeSessionId, ...Object.keys(characterIndex.sessions)]
      .find(sessionId => opensByDefault(sessionMetas.value[sessionId]))
  }

  /**
   * Archives or restores conversations. An archived conversation leaves the conversation list and loses its pin.
   *
   * A character does not open an archived conversation on its own. When the conversation that a character opens is
   * archived, the character opens its first conversation that is not archived, or a new one, as after a deletion.
   *
   * @returns The conversation that each character of the conversations opens now. A window that shows an archived
   * conversation moves to it.
   */
  async function setSessionsArchived(sessionIds: string[], archived: boolean): Promise<Record<string, string>> {
    const archivedAt = Date.now()
    await updateSessionMetas(sessionIds, meta => archived
      ? { ...meta, archivedAt, pinnedAt: undefined }
      : { ...meta, archivedAt: undefined })

    const opened: Record<string, string> = {}
    const characterIds = new Set(sessionIds
      .map(sessionId => sessionMetas.value[sessionId]?.characterId)
      .filter(characterId => characterId !== undefined))
    for (const characterId of characterIds) {
      const characterIndex = index.value?.characters[characterId]
      if (!characterIndex)
        continue
      if (archived && sessionMetas.value[characterIndex.activeSessionId]?.archivedAt !== undefined) {
        const fallbackId = defaultSessionOf(characterId)
        if (fallbackId) {
          characterIndex.activeSessionId = fallbackId
          await persistIndex()
        }
        else {
          const replacementSessionId = await createSession(characterId, { setActive: false })
          const replacementCharacterIndex = index.value?.characters[characterId]
          if (replacementCharacterIndex) {
            replacementCharacterIndex.activeSessionId = replacementSessionId
            await persistIndex()
          }
        }
      }
      const openedSessionId = index.value?.characters[characterId]?.activeSessionId
      if (openedSessionId)
        opened[characterId] = openedSessionId
    }
    return opened
  }

  /**
   * The ids of every session of a character, hidden and archived ones included, so a purge of the recycle bin deletes
   * all of them.
   *
   * It reads the stored index first. A device without a selected character does not load the index at start, and
   * the sessions of the character must still go.
   */
  async function characterSessionIds(characterId: string): Promise<string[]> {
    if (!index.value || index.value.userId !== PROFILE_CHAT_SCOPE_ID)
      await loadStoredIndex()
    const sessionIds = new Set(Object.keys(index.value?.characters[characterId]?.sessions ?? {}))
    for (const meta of Object.values(sessionMetas.value)) {
      if (meta.characterId === characterId)
        sessionIds.add(meta.sessionId)
    }
    return [...sessionIds]
  }

  /**
   * Permanently removes one local session and its assets.
   * See {@link deleteSessions}.
   */
  async function deleteSession(sessionId: string) {
    await deleteSessions([sessionId])
  }

  /**
   * Permanently removes local sessions and their assets.
   *
   * A character whose index session is removed gets another one only after all removals. A
   * batch never loads or creates a session that a later id in it removes.
   * A window that shows a removed session moves to the index session.
   *
   * By default, a character that loses its last session gets a new empty one. With `leaveEmpty`, it gets none.
   * A caller that removes the character after its sessions uses this option.
   *
   * Rejects when a record or the index did not change in storage. A session whose record is still stored stays in
   * memory and in the index, so a restart shows it and another call deletes it.
   */
  async function deleteSessions(sessionIds: string[], options?: { leaveEmpty?: boolean }) {
    const ids = new Set(sessionIds)
    // Keep a monotonic tombstone in memory so queued and streaming sends that
    // captured the previous generation cannot become current again after the
    // session record is removed.
    for (const sessionId of ids)
      bumpSessionGeneration(sessionId)

    // Each character that lost a session. The value is true when this window displayed one of the removed sessions.
    const affectedCharacters = new Map<string, boolean>()
    const failures: unknown[] = []

    // One task of the queue, so no `persistSession` runs between the deletion of a record and the removal from memory.
    // One that waits in the queue finds no metadata afterwards, so it cannot bring the record back.
    await enqueuePersist(async () => {
      for (const sessionId of ids) {
        const stored = sessionMetas.value[sessionId]
        if (!stored)
          continue
        try {
          await chatSessionsRepo.deleteSession(sessionId, taskContextOwner(stored))
        }
        catch (error) {
          failures.push(error)
          continue
        }

        // The session leaves the memory before the next record goes, so nothing speaks for it while the batch runs.
        const meta = sessionMetas.value[sessionId]
        // Another action, such as an import of chats, can have replaced the sessions meanwhile.
        if (!meta)
          continue
        captureAnalyticsEvent('conversation_deleted', {
          conversation_id: sessionId,
          message_count: (sessionMessages.value[sessionId] ?? []).length,
        })

        const wasActive = activeSessionId.value === sessionId
        affectedCharacters.set(meta.characterId, (affectedCharacters.get(meta.characterId) ?? false) || wasActive)

        delete sessionMetas.value[sessionId]
        delete sessionMessages.value[sessionId]
        loadedSessions.delete(sessionId)
        staleSessions.delete(sessionId)
        loadingSessions.delete(sessionId)

        const characterIndex = index.value?.characters[meta.characterId]
        if (characterIndex) {
          delete characterIndex.sessions[sessionId]
          if (characterIndex.activeSessionId === sessionId)
            characterIndex.activeSessionId = ''
        }
      }
    })
    // It also saves when no session was left to delete: an earlier call can have failed after it deleted the records.
    await persistIndex().catch(error => failures.push(error))

    for (const [characterId, wasActive] of affectedCharacters) {
      const characterIndex = index.value?.characters[characterId]
      const fallbackId = defaultSessionOf(characterId)

      // Persisted character fallback is shared, but live selection is local to
      // the window that was displaying the deleted session.
      if (fallbackId && characterIndex) {
        characterIndex.activeSessionId = fallbackId
        if (wasActive) {
          activeSessionId.value = fallbackId
          await loadSession(fallbackId)
        }
        await persistIndex()
        continue
      }
      if (options?.leaveEmpty) {
        if (characterIndex && Object.keys(characterIndex.sessions).length === 0)
          delete index.value?.characters[characterId]
        await persistIndex()
        continue
      }

      const replacementSessionId = await createSession(characterId, { setActive: wasActive })
      if (!wasActive) {
        // The synchronized leader may be displaying a different character, but
        // this replacement is still the canonical fallback for the character
        // whose final session was deleted. Persist that index choice without
        // navigating the leader's window-local selection.
        const replacementCharacterIndex = index.value?.characters[characterId]
        if (replacementCharacterIndex) {
          replacementCharacterIndex.activeSessionId = replacementSessionId
          await persistIndex()
        }
      }
    }

    if (failures.length > 0)
      throw failures[0]
  }

  /**
   * Load the local index, pick (or mint) the active session for a
   * character, and hydrate it into memory. Reentrant: concurrent
   * callers for one character share a single in-flight promise so a rapid
   * character change burst does not produce duplicate sessions.
   *
   * A window passes its own character. Without one, the character of the window that runs the call applies.
   */
  async function ensureActiveSessionForCharacter(requestedCharacterId = ''): Promise<string> {
    const existing = ensureActivePromises.get(requestedCharacterId)
    if (existing)
      return existing
    const pending = (async () => {
      // The index loads without a character too, because an export reads every stored session from it.
      if (!index.value || index.value.userId !== PROFILE_CHAT_SCOPE_ID)
        await loadStoredIndex()

      // Read after the load: the first character can be selected while it runs.
      const characterId = requestedCharacterId || getCurrentCharacterId()
      // The card store selects a character in `initialize`. Before that, no conversation is open.
      if (!characterId)
        return ''

      // This function resolves the session for the window that asked, and that window selects the returned id.
      // It runs in the leader, so it must not write the selection here: the leader window can show another session.
      const characterIndex = getCharacterIndex(characterId)
      if (!characterIndex)
        return createSession(characterId, { selectInWindow: false })

      if (!characterIndex.activeSessionId)
        return createSession(characterId, { selectInWindow: false })

      // Use the public action so follower hydration is routed to the elected
      // leader instead of becoming a stale full-state proposal.
      await useChatSessionStore(pinia).loadSession(characterIndex.activeSessionId)
      return characterIndex.activeSessionId
    })()
    ensureActivePromises.set(requestedCharacterId, pending)
    try {
      return await pending
    }
    finally {
      ensureActivePromises.delete(requestedCharacterId)
    }
  }

  /** Resolves the canonical local session through the elected renderer. */
  async function ensureCurrentSession(characterId?: string): Promise<string> {
    return ensureActiveSessionForCharacter(characterId)
  }

  /** Wake routing resolves a character's conversation without navigating any window or draft. */
  async function ensureCharacterSession(characterId: string): Promise<string> {
    if (!ready.value || !index.value || index.value.userId !== PROFILE_CHAT_SCOPE_ID)
      throw new Error('Chat sessions are not ready')
    if (!cards.getCard(characterId))
      throw new Error('The requested character is unavailable')
    const key = characterId
    const existing = characterSessionRequests.get(key)
    if (existing)
      return existing
    const pending = (async () => {
      const sessionId = getCharacterIndex(characterId)?.activeSessionId || await createSession(characterId, { setActive: false })
      if (!await loadSession(sessionId))
        throw new Error('Failed to load the character session')
      return sessionId
    })()
    characterSessionRequests.set(key, pending)
    try {
      return await pending
    }
    finally {
      if (characterSessionRequests.get(key) === pending)
        characterSessionRequests.delete(key)
    }
  }

  /** Resolves {@link stageSessionId}, and creates and loads that conversation when the character on stage has none. */
  function ensureStageSession(): Promise<string> {
    return useChatSessionStore(pinia).ensureCharacterSession(cards.activeCardId)
  }

  function seedWindowCharacterFromSession(sessionId: string) {
    if (!sessionId)
      return
    const [characterId] = characterMembersOf(sessionId)
    if (characterId && cards.getCard(characterId))
      windowCharacter.selectWindowCharacter(characterId)
  }

  async function initialize() {
    if (ready.value) {
      return
    }
    if (initializePromise) {
      return initializePromise
    }
    initializing.value = true
    initializePromise = (async () => {
      const sessionId = await useChatSessionStore(pinia).ensureCurrentSession(getCurrentCharacterId())
      if (sessionId)
        activeSessionId.value = sessionId
      else
        selectWindowSessionFromIndex()
      seedWindowCharacterFromSession(activeSessionId.value)

      ready.value = true
    })()

    try {
      await initializePromise
    }
    finally {
      initializePromise = null
      initializing.value = false
    }
  }

  function ensureSession(sessionId: string) {
    ensureGeneration(sessionId)
    if (!sessionMessages.value[sessionId] || sessionMessages.value[sessionId].length === 0) {
      replaceSessionMessages(sessionId, [], { persist: false })
    }
  }

  function hasKnownSession(sessionId: string) {
    return !!sessionMetas.value[sessionId]
      || !!Object.values(index.value?.characters ?? {}).some(character => character.sessions[sessionId])
  }

  /** Selects the persisted session for this window without changing synchronized session data. */
  function selectWindowSessionFromIndex() {
    if (!index.value || index.value.userId !== PROFILE_CHAT_SCOPE_ID) {
      activeSessionId.value = ''
      return
    }

    activeSessionId.value = getCharacterIndex(getCurrentCharacterId())?.activeSessionId ?? ''
  }

  const messages = computed<ChatHistoryItem[]>({
    get: () => {
      if (!activeSessionId.value) {
        return []
      }
      if (!loadedSessions.has(activeSessionId.value) && !sessionMessages.value[activeSessionId.value] && hasKnownSession(activeSessionId.value)) {
        return []
      }
      return sessionMessages.value[activeSessionId.value] ?? []
    },
    set: (value) => {
      if (!activeSessionId.value)
        return
      replaceSessionMessages(activeSessionId.value, value)
    },
  })

  /**
   * Selects and hydrates one conversation only in the current window.
   *
   * Window character selection stays local to this window so switching
   * conversations never moves other windows or swaps the desktop stage pet.
   * See `docs/ai/adr/2026-12-17-character-scoped-runtime-and-window-selection.md`.
   */
  async function setActiveSession(sessionId: string) {
    activeSessionId.value = sessionId

    const [knownCharacterId] = characterMembersOf(sessionId)
    if (knownCharacterId && cards.getCard(knownCharacterId))
      windowCharacter.selectWindowCharacter(knownCharacterId)

    if (!ready.value) {
      if (!hasKnownSession(sessionId))
        ensureSession(sessionId)
      return
    }

    await useChatSessionStore(pinia).loadSession(sessionId)
    if (activeSessionId.value !== sessionId)
      return

    const [characterId] = characterMembersOf(sessionId)
    if (characterId && cards.getCard(characterId))
      windowCharacter.selectWindowCharacter(characterId)
  }

  function applyRemoteSnapshot(snapshot: {
    activeSessionId: string
    sessionMessages: Record<string, ChatHistoryItem[]>
    sessionMetas: Record<string, ChatSessionMeta>
    index?: ChatSessionsIndex | null
  }) {
    activeSessionId.value = snapshot.activeSessionId
    sessionMessages.value = cloneDeep(snapshot.sessionMessages)
    sessionMetas.value = cloneDeep(snapshot.sessionMetas)
    if (snapshot.index !== undefined) {
      index.value = cloneDeep(snapshot.index)
    }
    sessionGenerations.value = Object.fromEntries(
      Object.keys(snapshot.sessionMessages).map(sessionId => [sessionId, sessionGenerations.value[sessionId] ?? 0]),
    )
    loadedSessions.clear()
    staleSessions.clear()
    for (const sessionId of Object.keys(snapshot.sessionMessages)) {
      loadedSessions.add(sessionId)
    }
  }

  function getSnapshot() {
    return {
      activeSessionId: activeSessionId.value,
      sessionMessages: cloneDeep(sessionMessages.value),
      sessionMetas: cloneDeep(sessionMetas.value),
      index: cloneDeep(index.value),
    }
  }

  function cleanupMessages(sessionId = activeSessionId.value) {
    return clearSessionMessages(sessionId)
  }

  /**
   * Resets a session to its system message and rejects its queued sends. Resolves after durable storage.
   * The system message stays, because a send reads the persona from history.
   */
  async function clearSessionMessages(sessionId: string) {
    ensureGeneration(sessionId)
    sessionGenerations.value[sessionId] += 1
    const previous = sessionMessages.value[sessionId] ?? []
    replaceSessionMessages(sessionId, [], { persist: false })
    await persistSession(sessionId)
    await releaseRemovedAssets(sessionId, previous, [])
  }

  function getAllSessions() {
    return cloneDeep(sessionMessages.value)
  }

  async function resetAllSessions() {
    const characterId = getCurrentCharacterId()

    // One task of the queue deletes the records and the state. What is queued meanwhile, such as a save or a pin, is
    // dropped, so it does not bring back a record or a title that is already deleted.
    resetting = enqueuePersist(async () => {
      const sessions = new Map<string, TaskContextOwner>()
      if (index.value?.userId === PROFILE_CHAT_SCOPE_ID) {
        for (const character of Object.values(index.value.characters)) {
          for (const [sessionId, meta] of Object.entries(character.sessions))
            sessions.set(sessionId, taskContextOwner(meta))
        }
      }
      for (const [sessionId, owner] of sessions)
        await chatSessionsRepo.deleteSession(sessionId, owner)

      sessionMessages.value = {}
      sessionMetas.value = {}
      sessionGenerations.value = {}
      loadedSessions.clear()
      staleSessions.clear()
      loadingSessions.clear()

      index.value = {
        userId: PROFILE_CHAT_SCOPE_ID,
        characters: {},
      }
      resets += 1
    })
    try {
      await resetting
    }
    finally {
      resetting = undefined
    }

    // A device without characters keeps no conversation after the reset.
    if (characterId)
      await createSession(characterId)
  }

  /** Returns the messages of a session. It does not write, because the store can be synchronized from another context. */
  function getSessionMessages(sessionId: string) {
    return sessionMessages.value[sessionId] ?? []
  }

  /** Returns persisted/in-memory messages without creating an unloaded session fallback. */
  function getSessionMessagesIfLoaded(sessionId: string) {
    return sessionMessages.value[sessionId]
  }

  /** Returns the generation of a session. It does not write, for the same reason as `getSessionMessages`. */
  function getSessionGeneration(sessionId: string) {
    return sessionGenerations.value[sessionId] ?? 0
  }

  function bumpSessionGeneration(sessionId: string) {
    ensureGeneration(sessionId)
    sessionGenerations.value[sessionId] += 1
    return sessionGenerations.value[sessionId]
  }

  function getSessionGenerationValue(sessionId?: string) {
    const target = sessionId ?? activeSessionId.value
    return getSessionGeneration(target)
  }

  /**
   * Recovers one external scene without changing any window's selected conversation.
   * An existing root session for the binding keeps its character even when the stage
   * or chat windows switch characters. Only a brand-new binding (or one whose character
   * was deleted) starts a new root session.
   */
  async function ensureBoundSession(binding: string, options?: { characterId?: string }): Promise<string> {
    if (!binding.trim())
      throw new Error('An external session binding must not be empty')
    if (!ready.value)
      await initialize()

    const existing = Object.values(sessionMetas.value)
      .filter(meta => !meta.parentSessionId
        && meta.bindings?.includes(binding)
        && Boolean(cards.getCard(meta.characterId)))
      .sort((left, right) => right.updatedAt - left.updatedAt)[0]
    if (existing) {
      if (!await loadSession(existing.sessionId))
        throw new Error('Failed to recover the bound chat session')
      return existing.sessionId
    }

    const characterId = options?.characterId || activeCardId.value
    // An external input has no character to talk to on a device without characters.
    if (!characterId || !cards.getCard(characterId))
      throw new Error('No character can take this input')

    return createSession(characterId, { setActive: false, bindings: [binding] })
  }

  /**
   * Records the status of the background task that a session runs, in the session record and the index.
   * With `from`, the change applies only while the task is in one of those statuses. The check and the write run in one step after loading, so two changes never overwrite each other.
   *
   * Returns:
   * - Whether the change applied. False when the session is gone, cannot load, or left the expected statuses.
   */
  async function setSessionTask(sessionId: string, change: Partial<ChatSessionTask>, from?: ChatSessionTask['status'][]) {
    if (!sessionMetas.value[sessionId] || !await loadSession(sessionId))
      return false
    const meta = sessionMetas.value[sessionId]
    if (!meta?.task || (from && !from.includes(meta.task.status)))
      return false
    sessionMetas.value[sessionId] = { ...meta, task: { ...meta.task, ...change } }
    await persistSession(sessionId)
    return true
  }

  /**
   * Deletes a hidden session, such as a finished background task.
   * Unlike {@link deleteSession}, it never moves a character's selected conversation and never creates a replacement, because nobody selects a hidden session.
   */
  async function deleteHiddenSession(sessionId: string) {
    const meta = sessionMetas.value[sessionId]
    if (!meta?.hidden)
      return false
    bumpSessionGeneration(sessionId)
    delete sessionMetas.value[sessionId]
    delete sessionMessages.value[sessionId]
    loadedSessions.delete(sessionId)
    staleSessions.delete(sessionId)
    loadingSessions.delete(sessionId)
    const characterIndex = index.value?.characters[meta.characterId]
    if (characterIndex)
      delete characterIndex.sessions[sessionId]
    // The owner still waits for the timers that a task set, so they show in the chat of the character next.
    await enqueuePersist(() => chatSessionsRepo.deleteSession(sessionId, taskContextOwner(meta), { keepTimers: true }))
    await persistIndex()
    return true
  }

  async function forkSession(options: { fromSessionId: string, atIndex?: number, reason?: string, hidden?: boolean }) {
    if (!await loadSession(options.fromSessionId))
      throw new Error('Failed to load the parent chat session')
    const parentMeta = sessionMetas.value[options.fromSessionId]
    const characterId = parentMeta.characterId
    const parentMessages = getSessionMessages(options.fromSessionId)
    const forkIndex = options.atIndex ?? parentMessages.length
    // A message id belongs to one chat, so the copies of a branch get their own ids and reply links.
    const copiedIds = new Map(parentMessages.slice(0, forkIndex).flatMap(message => message.id ? [[message.id, nanoid()] as const] : []))
    const nextMessages = parentMessages.slice(0, forkIndex).map(message => ({
      ...message,
      ...(message.id ? { id: copiedIds.get(message.id) } : {}),
      ...(message.replyToMessageId ? { replyToMessageId: copiedIds.get(message.replyToMessageId) ?? message.replyToMessageId } : {}),
    }))
    // A branch keeps its parent's scene. Recovery never treats it as the scene's root session.
    return await createSession(characterId, {
      setActive: false,
      messages: nextMessages,
      bindings: parentMeta.bindings,
      parentSessionId: options.fromSessionId,
      hidden: options.hidden,
    })
  }

  async function exportSessions(): Promise<ChatSessionsExport> {
    if (!ready.value)
      await initialize()

    if (!index.value) {
      return {
        format: 'chat-sessions-index:v1',
        index: { userId: PROFILE_CHAT_SCOPE_ID, characters: {} },
        sessions: {},
      }
    }

    const sessions: Record<string, ChatSessionRecord> = {}
    for (const character of Object.values(index.value.characters)) {
      for (const sessionId of Object.keys(character.sessions)) {
        // An export leaves the device, so it carries the bytes of each image and recording in place of asset references.
        const stored = await chatSessionsRepo.getSession(sessionId)
        if (stored) {
          sessions[sessionId] = { ...stored, messages: await inlineChatAssets(stored.messages) }
          continue
        }
        const meta = sessionMetas.value[sessionId]
        const messages = sessionMessages.value[sessionId]
        if (meta && messages)
          sessions[sessionId] = { meta, messages: await inlineChatAssets(messages) }
      }
    }

    return {
      format: 'chat-sessions-index:v1',
      index: cloneDeep(index.value),
      sessions: cloneDeep(sessions),
    }
  }

  /** Replaces every session with those of a backup. While all chats or all data are deleted, it waits. */
  async function importSessions(payload: ChatSessionsExport) {
    await withDataChange(() => replaceSessions(payload))
  }

  async function replaceSessions(payload: ChatSessionsExport) {
    // A backup from before the profile databases names another owner, and a start reads only the index of the profile.
    const restoredIndex = { ...cloneDeep(payload.index), userId: PROFILE_CHAT_SCOPE_ID }
    for (const character of Object.values(restoredIndex.characters)) {
      for (const meta of Object.values(character.sessions))
        meta.userId = PROFILE_CHAT_SCOPE_ID
    }
    index.value = restoredIndex
    sessionMessages.value = {}
    sessionMetas.value = {}
    sessionGenerations.value = {}
    loadedSessions.clear()
    staleSessions.clear()
    loadingSessions.clear()

    await enqueuePersist(() => chatSessionsRepo.saveIndex(cloneDeep(restoredIndex)))

    for (const [sessionId, record] of Object.entries(payload.sessions)) {
      record.meta.userId = PROFILE_CHAT_SCOPE_ID
      record.meta.summary = summarizeSessionMessages(record.messages)
      sessionMetas.value[sessionId] = cloneDeep(record.meta)
      sessionMessages.value[sessionId] = cloneDeep(record.messages)
      ensureGeneration(sessionId)
      await enqueuePersist(() => chatSessionsRepo.saveSession(sessionId, {
        meta: cloneDeep(record.meta),
        messages: cloneDeep(record.messages),
      }))
    }

    // An import replaces every session, so the window that runs it shows the session of the current character.
    const sessionId = await ensureActiveSessionForCharacter()
    if (sessionId)
      activeSessionId.value = sessionId
  }

  let lastActiveSessionMeta: ChatSessionMeta | undefined

  // Session data is synchronized, but selection belongs to this window. If
  // another window deletes the selected session, repair this window locally
  // instead of leaving it pointed at an ID that can no longer hydrate.
  watch([
    activeSessionId,
    () => Object.values(sessionMetas.value),
    () => hasKnownSession(activeSessionId.value),
  ], ([sessionId, metas, isKnown]) => {
    const meta = metas.find(candidate => candidate.sessionId === sessionId)
    if (meta) {
      lastActiveSessionMeta = meta
      return
    }
    if (!sessionId || isKnown)
      return

    const characterId = lastActiveSessionMeta?.sessionId === sessionId
      ? lastActiveSessionMeta.characterId
      : getCurrentCharacterId()
    const fallbackSessionId = defaultSessionOf(characterId)

    if (fallbackSessionId) {
      void setActiveSession(fallbackSessionId)
    }
    // If no fallback exists yet, wait for the synchronized delete action.
    // Its elected leader creates the single replacement; creating here in
    // every follower would fan one deletion out into several empty chats.
  })

  // Keep each window on its own character when the stage character changes.
  // Repair this window only when all characters are deleted, this window's
  // character is deleted, or this window had no session yet.
  // The leader deletes a card in place, so the size tells it of a deletion that replaces no map.
  watch([() => cards.cards, () => cards.cards.size, activeCardId], async () => {
    if (!ready.value)
      return

    const currentCharacterId = getCurrentCharacterId()
    if (!currentCharacterId) {
      activeSessionId.value = ''
      windowCharacter.resetWindowCharacter()
      return
    }

    const [openSessionCharacterId] = activeSessionId.value ? characterMembersOf(activeSessionId.value) : []
    if (openSessionCharacterId && cards.getCard(openSessionCharacterId))
      return

    try {
      const sessionId = await useChatSessionStore(pinia).ensureCharacterSession(currentCharacterId)
      if (sessionId) {
        activeSessionId.value = sessionId
        windowCharacter.selectWindowCharacter(currentCharacterId)
      }
    }
    catch (error) {
      console.error('[chat-session] Failed to repair the session for the current window character:', error)
    }
  })

  return {
    isReady,
    initialize,

    activeSessionId,
    messages,

    setActiveSession,
    applyRemoteSnapshot,
    getSnapshot,
    cleanupMessages,
    clearSessionMessages,
    getAllSessions,
    resetAllSessions,

    ensureSession,
    deleteMessage,
    setSessionMessages,
    appendSessionMessage,
    commitUserMessage,
    storeMessage,
    receiveCard,
    storePartState,
    updateUserMessage,
    replaceSessionHistory,
    recordInterruption,
    recordUnpromptedDecline,
    persistSessionMessages,
    getSessionMessages,
    getSessionMessagesIfLoaded,
    sessionMessages,
    sessionMetas,
    characterMembersOf,
    personaOf,
    isStageSession,
    stageSessionId,
    getSessionGeneration,
    bumpSessionGeneration,
    getSessionGenerationValue,
    // Pinia can synchronize only refs returned by a setup store.
    index,

    forkSession,
    exportSessions,
    importSessions,
    addImportedSessions,
    createSession,
    ensureBoundSession,
    setSessionTask,
    deleteHiddenSession,
    loadSession,
    refreshSession,
    renameSession,
    setSessionPinned,
    setSessionsArchived,
    deleteSession,
    deleteSessions,
    characterSessionIds,
    ensureCurrentSession,
    ensureCharacterSession,
    ensureStageSession,
  }
}, {
  synced: {
    actions: [
      'addImportedSessions',
      'clearSessionMessages',
      'commitUserMessage',
      'replaceSessionHistory',
      'storeMessage',
      'receiveCard',
      'storePartState',
      'updateUserMessage',
      'recordInterruption',
      'recordUnpromptedDecline',
      'createSession',
      'deleteMessage',
      'deleteSession',
      'deleteSessions',
      'characterSessionIds',
      'ensureCurrentSession',
      'ensureBoundSession',
      'ensureCharacterSession',
      'exportSessions',
      'forkSession',
      'importSessions',
      'loadSession',
      'refreshSession',
      'renameSession',
      'setSessionPinned',
      'setSessionsArchived',
      'resetAllSessions',
      'setSessionTask',
      'deleteHiddenSession',
    ],
    state: true,
  },
})
