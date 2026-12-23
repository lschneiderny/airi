import type { LeadershipMode, SyncedPiniaRuntime } from 'pinia-plugin-synced'

import type { ChatSessionMeta } from '../../types/chat-session'

import { seedCachedCharacters, seedProfileSetting } from '@proj-airi/stage-shared/storage'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { createSyncedPiniaPlugin } from 'pinia-plugin-synced'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h } from 'vue'
import { createI18n } from 'vue-i18n'

import { chatSessionsRepo } from '../../database/repos/chat-sessions.repo'
import { deserializeFollowerSnapshot } from '../../libs/pinia/replicated-chat-history'
import { useWindowCharacterStore } from '../character/window-character'
import { attribution, capturedReply, context, delivered } from '../fixtures/computer-use'
import { createLiveComputerUseReceipts } from '../live-computer-use-receipts'
import { useAiriCardStore } from '../modules/airi-card'

vi.mock('../../database/repos/chat-sessions.repo', () => ({
  chatSessionsRepo: {
    deleteSession: vi.fn().mockResolvedValue(undefined),
    getIndex: vi.fn().mockResolvedValue(null),
    getSession: vi.fn().mockResolvedValue(null),
    saveIndex: vi.fn().mockResolvedValue(undefined),
    saveSession: vi.fn().mockResolvedValue(undefined),
  },
}))

vi.mock('../../libs/product-signals', () => ({
  captureAnalyticsEvent: vi.fn(),
  enableAnalytics: vi.fn(() => false),
  getAnalytics: vi.fn(),
  getAnalyticsPrivacyPolicyUrl: vi.fn(),
  isAnalyticsAvailableInBuild: vi.fn(() => false),
}))

const { useChatSessionStore } = await import('./session-store')

const syncedContexts: Array<{
  pinia: ReturnType<typeof createPinia>
  runtime: SyncedPiniaRuntime
  app: ReturnType<typeof createApp>
  container: HTMLDivElement
}> = []

function createSyncedContext(namespace: string, leadership: LeadershipMode) {
  const pinia = createPinia()
  const runtime = createSyncedPiniaPlugin({
    callTimeout: 1000,
    leadership,
    namespace,
    ...(leadership === 'follower-only' ? { deserialize: deserializeFollowerSnapshot } : {}),
  })
  pinia.use(runtime.plugin)
  const card = {
    name: 'Character',
    version: '1.0',
    extensions: { airi: { agents: {}, modules: {
      consciousness: { provider: '', model: '' },
      vision: { provider: '', model: '' },
      speech: { provider: '', model: '', voice_id: '' },
    } } },
  }
  seedCachedCharacters([['default', card], ['background-character', card]])
  // A returning device opens the chat of its stored selection before the card store initializes.
  seedProfileSetting('card.active-id', 'default')
  const app = createApp(defineComponent({ setup() {
    useAiriCardStore()
    return () => h('div')
  } }))
  app.use(pinia).use(createI18n({ legacy: false, locale: 'en', messages: { en: {} }, missingWarn: false, fallbackWarn: false }))
  const container = document.createElement('div')
  document.body.append(container)
  app.mount(container)
  syncedContexts.push({ pinia, runtime, app, container })
  return { pinia, runtime }
}

afterEach(() => {
  for (const context of syncedContexts.splice(0)) {
    context.app.unmount()
    context.container.remove()
    context.runtime.dispose()
    disposePinia(context.pinia)
  }
  localStorage.clear()
})

describe('chat session synchronization', () => {
  it('keeps a message that the leader commits while a follower reads the session', async () => {
    // ROOT CAUSE:
    //
    // Reading an empty session wrote it. The follower then proposed its session state without the committed message,
    // and the leader applied that proposal after the commit.
    //
    // The fix makes reads pure. Source: upstream moeru-ai/airi#3097.
    const namespace = `chat-read:${crypto.randomUUID()}`
    const leaderContext = createSyncedContext(namespace, 'leader-only')
    await vi.waitFor(() => expect(leaderContext.runtime.isLeader()).toBe(true))
    setActivePinia(leaderContext.pinia)
    const leader = useChatSessionStore()
    await leader.initialize()

    const followerContext = createSyncedContext(namespace, 'follower-only')
    setActivePinia(followerContext.pinia)
    const follower = useChatSessionStore()
    await vi.waitFor(() => expect(followerContext.runtime.getLeaderId()).toBe(leaderContext.runtime.participantId))
    await follower.initialize()
    const sessionId = await follower.createSession('default')
    // A session whose history is still empty, such as one known from the index before its first stored message.
    leader.sessionMessages[sessionId] = []
    await vi.waitFor(() => expect(follower.sessionMessages[sessionId]).toEqual([]))

    expect(follower.getSessionMessages(sessionId)).toEqual([])
    expect(follower.getSessionGeneration(sessionId)).toBe(leader.getSessionGeneration(sessionId))
    await follower.commitUserMessage(sessionId, { id: 'user-1', role: 'user', content: 'hello', createdAt: 1 })
    await follower.storeMessage(sessionId, { id: 'assistant-1', role: 'assistant', content: 'hi', slices: [], tool_results: [], createdAt: 2 })
    // A retried store replaces the message, so the history keeps one copy.
    await follower.storeMessage(sessionId, { id: 'assistant-1', role: 'assistant', content: 'hi there', slices: [], tool_results: [], createdAt: 2 })

    const expected = [
      { id: 'user-1', role: 'user', content: 'hello', createdAt: 1 },
      { id: 'assistant-1', role: 'assistant', content: 'hi there', slices: [], tool_results: [], createdAt: 2 },
    ]
    // A leader-routed call from the follower arrives after any proposal that the follower sent before it,
    // so a stale proposal would already have reached the leader when this call resolves.
    await follower.loadSession(sessionId)
    await vi.waitFor(() => expect(follower.sessionMessages[sessionId]).toEqual(expected))
    expect(leader.sessionMessages[sessionId]).toEqual(expected)
  })

  // https://github.com/moeru-ai/airi/pull/3803
  // ROOT CAUSE:
  // The follower receives a new copy of all replies when any session changes.
  // A live receipt now tracks the unchanged reply across these snapshots, but stops when its reply disappears.
  it('keeps a live desktop receipt across unrelated session snapshots, but not after removal', async () => {
    const namespace = `chat-live-receipt:${crypto.randomUUID()}`
    const leaderContext = createSyncedContext(namespace, 'leader-only')
    await vi.waitFor(() => expect(leaderContext.runtime.isLeader()).toBe(true))
    const leader = useChatSessionStore(leaderContext.pinia)
    await leader.initialize()

    const followerContext = createSyncedContext(namespace, 'follower-only')
    const follower = useChatSessionStore(followerContext.pinia)
    await vi.waitFor(() => expect(followerContext.runtime.getLeaderId()).toBe(leaderContext.runtime.participantId))
    await follower.initialize()
    const sessionId = await leader.createSession('default')
    const other = await leader.createSession('default')
    const original = { ...capturedReply(), id: 'reply' }
    await leader.storeMessage(sessionId, original)

    const leadReceipts = createLiveComputerUseReceipts()
    const followReceipts = createLiveComputerUseReceipts()
    try {
      const turn = { ...context, sessionId }
      leadReceipts.begin(turn, 'request')
      leadReceipts.reserve('request', { ...attribution, sessionId })!('e1', true)
      leadReceipts.bind('request', turn, original, () => leader.getSessionMessagesIfLoaded(sessionId))
      const delivery = leadReceipts.end(sessionId, 'request', true)!
      leadReceipts.confirm(delivery)

      const history = () => follower.getSessionMessagesIfLoaded(sessionId)
      const reply = () => {
        const message = history()?.at(-1)
        if (message?.role === 'assistant')
          return message
      }
      await vi.waitFor(() => expect(reply()?.id).toBe(original.id))
      const firstCopy = reply()!
      followReceipts.follow(structuredClone(delivery), history)
      expect(delivered(firstCopy)).toBe(true)

      await follower.setSessionPinned(other, true)
      await vi.waitFor(() => {
        expect(reply()).not.toBe(firstCopy)
        expect(delivered(reply()!)).toBe(true)
      })
      expect(delivered(firstCopy)).toBe(false)

      await leader.clearSessionMessages(sessionId)
      await vi.waitFor(() => expect(history()).toEqual([]))
      await leader.storeMessage(sessionId, structuredClone(original))
      await vi.waitFor(() => expect(reply()?.id).toBe(original.id))
      expect(delivered(reply()!)).toBe(false)
    }
    finally {
      followReceipts.reset()
      leadReceipts.reset()
    }
  })

  it('recovers one persistent external session through the leader without changing local selection', async () => {
    const namespace = `chat-binding:${crypto.randomUUID()}`
    const leaderContext = createSyncedContext(namespace, 'leader-only')
    await vi.waitFor(() => expect(leaderContext.runtime.isLeader()).toBe(true))
    const leader = useChatSessionStore(leaderContext.pinia)
    await leader.initialize()

    const followerContext = createSyncedContext(namespace, 'follower-only')
    const follower = useChatSessionStore(followerContext.pinia)
    await vi.waitFor(() => expect(followerContext.runtime.getLeaderId()).toBe(leaderContext.runtime.participantId))
    await follower.initialize()
    const selected = follower.activeSessionId
    const [first, second] = await Promise.all([
      follower.ensureBoundSession('discord:channel:a'),
      follower.ensureBoundSession('discord:channel:a'),
    ])

    expect(first).toBe(second)
    expect(first).not.toBe(selected)
    expect(follower.activeSessionId).toBe(selected)
    expect(leader.sessionMetas[first]?.bindings).toEqual(['discord:channel:a'])
    expect(Object.values(leader.sessionMetas).filter(meta => meta.bindings?.includes('discord:channel:a'))).toHaveLength(1)

    const other = await follower.ensureBoundSession('discord:channel:b')
    expect(other).not.toBe(first)
    leader.appendSessionMessage(first, { id: 'external-input', role: 'user', content: 'hello from A' })
    await vi.waitFor(() => expect(follower.sessionMessages[first]?.at(-1)?.content).toBe('hello from A'))

    const fork = await follower.forkSession({ fromSessionId: first, reason: 'follow-up', hidden: true })
    expect(leader.sessionMetas[fork]?.parentSessionId).toBe(first)
    expect(leader.sessionMetas[fork]?.hidden).toBe(true)
    expect(leader.sessionMetas[fork]?.characterId).toBe('default')
  })

  // A background task keeps its status in its own session, so every window lists it and a restart still knows how it ended.
  it('records a background task status through the leader for every window', async () => {
    const namespace = `chat-task:${crypto.randomUUID()}`
    const leaderContext = createSyncedContext(namespace, 'leader-only')
    await vi.waitFor(() => expect(leaderContext.runtime.isLeader()).toBe(true))
    const leader = useChatSessionStore(leaderContext.pinia)
    await leader.initialize()

    const followerContext = createSyncedContext(namespace, 'follower-only')
    const follower = useChatSessionStore(followerContext.pinia)
    await vi.waitFor(() => expect(followerContext.runtime.getLeaderId()).toBe(leaderContext.runtime.participantId))
    await follower.initialize()

    const task = await follower.createSession('default', { setActive: false, hidden: true, recipeId: 'user:research', task: { status: 'running', startedAt: 1 } })
    expect(await follower.setSessionTask(task, { status: 'done' }, ['interrupted'])).toBe(false)

    // ROOT CAUSE:
    // A stop and a natural end both read `running` before either write landed, so a stopped task still reported done.
    // The check and the write now run in one step, so exactly one change wins.
    const [stopped, finished] = await Promise.all([
      follower.setSessionTask(task, { status: 'interrupted', endedAt: 2 }, ['running']),
      follower.setSessionTask(task, { status: 'done', endedAt: 3 }, ['running']),
    ])
    expect([stopped, finished].filter(Boolean)).toHaveLength(1)
    expect(leader.sessionMetas[task]?.task).toEqual(stopped ? { status: 'interrupted', startedAt: 1, endedAt: 2 } : { status: 'done', startedAt: 1, endedAt: 3 })
    await vi.waitFor(() => expect(follower.sessionMetas[task]?.task).toEqual(leader.sessionMetas[task]?.task))
    expect(await follower.setSessionTask('missing-session', { status: 'done' })).toBe(false)
  })

  it('gives a session its character member as persona, else the active card, else the default', async () => {
    const context = createSyncedContext(`chat-persona:${crypto.randomUUID()}`, 'leader-only')
    await vi.waitFor(() => expect(context.runtime.isLeader()).toBe(true))
    const store = useChatSessionStore(context.pinia)
    const cards = useAiriCardStore(context.pinia)
    await store.initialize()

    const member = await store.createSession('background-character', { setActive: false })
    cards.activeCardId = 'default'
    expect(store.personaOf(member)).toBe('background-character')

    cards.activeCardId = 'background-character'
    expect(store.personaOf('no-members')).toBe('background-character')

    cards.activeCardId = ''
    expect(store.personaOf('no-members')).toBe('default')
  })

  // ROOT CAUSE:
  // Background tasks were deleted through deleteSession, which moved the character's selected conversation to the first remaining session,
  // a hidden one included, and created a replacement when none remained.
  it('resolves the stage session from the character on stage, whatever chat the leader window shows', async () => {
    const context = createSyncedContext(`chat-stage-session:${crypto.randomUUID()}`, 'leader-only')
    await vi.waitFor(() => expect(context.runtime.isLeader()).toBe(true))
    const sessions = useChatSessionStore(context.pinia)
    const cards = useAiriCardStore(context.pinia)
    await sessions.initialize()
    const shown = sessions.activeSessionId
    expect(sessions.stageSessionId).toBe(shown)
    expect(sessions.isStageSession(shown)).toBe(true)

    // The new stage character has no conversation yet, and the open one is not hers.
    const nextId = await cards.addCard({ name: 'Next', version: '1.0.0' }, 'scratch')
    cards.activeCardId = nextId
    expect(sessions.stageSessionId).toBe('')
    expect(sessions.isStageSession(shown)).toBe(false)

    const created = await sessions.ensureStageSession()
    expect(sessions.stageSessionId).toBe(created)
    expect(sessions.characterMembersOf(created)).toEqual([nextId])
    expect(sessions.isStageSession(created)).toBe(true)
    expect(sessions.isStageSession('unknown-session')).toBe(false)
    expect(sessions.activeSessionId).toBe(shown)

    // A delete drops the card before the selection moves on.
    cards.cards.delete(nextId)
    expect(sessions.isStageSession(created)).toBe(false)
  })

  it('deletes a hidden task session without moving the selected conversation', async () => {
    const namespace = `chat-task-delete:${crypto.randomUUID()}`
    const leaderContext = createSyncedContext(namespace, 'leader-only')
    await vi.waitFor(() => expect(leaderContext.runtime.isLeader()).toBe(true))
    const store = useChatSessionStore(leaderContext.pinia)
    await store.initialize()

    const selected = store.activeSessionId
    const task = await store.createSession('default', { setActive: false, hidden: true, recipeId: 'user:check', task: { status: 'done', startedAt: 1 } })
    const sessionCount = Object.keys(store.sessionMetas).length

    expect(await store.deleteHiddenSession(selected)).toBe(false)
    expect(await store.deleteHiddenSession(task)).toBe(true)
    // The timers of its cards show in the chat of the character next, so they stay.
    expect(chatSessionsRepo.deleteSession).toHaveBeenLastCalledWith(task, expect.anything(), { keepTimers: true })

    expect(store.sessionMetas[task]).toBeUndefined()
    expect(Object.keys(store.sessionMetas)).toHaveLength(sessionCount - 1)
    expect(store.activeSessionId).toBe(selected)
    expect(store.index?.characters.default?.activeSessionId).toBe(selected)
  })

  it('never selects a hidden task session after the selected conversation is deleted', async () => {
    const namespace = `chat-delete-fallback:${crypto.randomUUID()}`
    const leaderContext = createSyncedContext(namespace, 'leader-only')
    await vi.waitFor(() => expect(leaderContext.runtime.isLeader()).toBe(true))
    const store = useChatSessionStore(leaderContext.pinia)
    await store.initialize()

    const selected = store.activeSessionId
    const task = await store.createSession('default', { setActive: false, hidden: true, recipeId: 'user:check', task: { status: 'done', startedAt: 1 } })
    await store.deleteSession(selected)

    expect(store.activeSessionId).not.toBe(task)
    expect(store.sessionMetas[store.activeSessionId]?.hidden).toBeFalsy()
    expect(store.index?.characters.default?.activeSessionId).toBe(store.activeSessionId)
  })

  // ROOT CAUSE:
  // Every deletion moved the character to its first conversation, also when the character opened another one.
  it('keeps the conversation that a character opens when another one is deleted', async () => {
    const namespace = `chat-delete-other:${crypto.randomUUID()}`
    const leaderContext = createSyncedContext(namespace, 'leader-only')
    await vi.waitFor(() => expect(leaderContext.runtime.isLeader()).toBe(true))
    const store = useChatSessionStore(leaderContext.pinia)
    await store.initialize()

    const opened = await store.createSession('default')
    const shown = await store.createSession('default', { setActive: false })
    await store.setActiveSession(shown)
    await store.deleteSession(shown)

    expect(store.index?.characters.default?.activeSessionId).toBe(opened)
    expect(store.activeSessionId).toBe(opened)
  })

  // ROOT CAUSE:
  // A fork had no bindings, so it read the owner's private scene from a channel history.
  it('adds imported chats through the leader without loading or selecting them', async () => {
    const namespace = `chat-import:${crypto.randomUUID()}`
    const leaderContext = createSyncedContext(namespace, 'leader-only')
    await vi.waitFor(() => expect(leaderContext.runtime.isLeader()).toBe(true))
    const leader = useChatSessionStore(leaderContext.pinia)
    await leader.initialize()

    const followerContext = createSyncedContext(namespace, 'follower-only')
    const follower = useChatSessionStore(followerContext.pinia)
    await vi.waitFor(() => expect(followerContext.runtime.getLeaderId()).toBe(leaderContext.runtime.participantId))
    await follower.initialize()
    const selected = leader.activeSessionId
    vi.mocked(chatSessionsRepo.saveSession).mockClear()

    const [older, newer] = await follower.addImportedSessions('background-character', { source: 'chatgpt', batchId: 'batch-1' }, [
      { title: 'Older chat', createdAt: 1000, updatedAt: 2000, messages: [{ role: 'user', content: 'An old question', createdAt: 1000 }] },
      { messages: [{ role: 'user', content: 'A new question', createdAt: 5000 }, { role: 'assistant', content: 'A new reply', slices: [], tool_results: [], createdAt: 6000 }] },
    ])

    expect(leader.sessionMetas[older]).toMatchObject({ characterId: 'background-character', title: 'Older chat', createdAt: 1000, updatedAt: 2000, imported: { source: 'chatgpt', batchId: 'batch-1' } })
    // A chat without times of its own takes them from its first and its last message.
    expect(leader.sessionMetas[newer]).toMatchObject({ createdAt: 5000, updatedAt: 6000, summary: { firstText: 'A new question', lastText: 'A new reply', lastAt: 6000 } })
    await vi.waitFor(() => expect(follower.sessionMetas[newer]?.imported?.batchId).toBe('batch-1'))

    expect(leader.getSessionMessagesIfLoaded(older)).toBeUndefined()
    expect(leader.activeSessionId).toBe(selected)
    // The character had no session, so its index session is the newest imported chat.
    expect(leader.index?.characters['background-character']?.activeSessionId).toBe(newer)

    const saved = vi.mocked(chatSessionsRepo.saveSession).mock.calls.filter(([sessionId]) => sessionId === older || sessionId === newer)
    expect(saved).toHaveLength(2)
    expect(saved[1][1].messages.every(message => typeof message.id === 'string')).toBe(true)
  })

  it('keeps the stored chats of an import in the index when a later write of the batch fails', async () => {
    const namespace = `chat-import-fail:${crypto.randomUUID()}`
    const leaderContext = createSyncedContext(namespace, 'leader-only')
    await vi.waitFor(() => expect(leaderContext.runtime.isLeader()).toBe(true))
    const store = useChatSessionStore(leaderContext.pinia)
    await store.initialize()
    const sessionCount = Object.keys(store.sessionMetas).length
    vi.mocked(chatSessionsRepo.saveSession).mockClear()
    vi.mocked(chatSessionsRepo.saveSession).mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('The storage is full'))
    vi.mocked(chatSessionsRepo.saveIndex).mockClear()

    await expect(store.addImportedSessions('background-character', { source: 'chatgpt', batchId: 'batch-3' }, [
      { title: 'Stored', messages: [{ role: 'user', content: 'First', createdAt: 1000 }] },
      { title: 'Not stored', messages: [{ role: 'user', content: 'Second', createdAt: 2000 }] },
    ])).rejects.toThrow('The storage is full')

    const imported = Object.values(store.sessionMetas).filter(meta => meta.imported?.batchId === 'batch-3')
    expect(imported.map(meta => meta.title)).toEqual(['Stored'])
    expect(Object.keys(store.sessionMetas)).toHaveLength(sessionCount + 1)
    expect(Object.keys(store.index?.characters['background-character']?.sessions ?? {})).toEqual([imported[0].sessionId])
    expect(vi.mocked(chatSessionsRepo.saveIndex)).toHaveBeenCalled()
  })

  it('deletes the imported chats of a character without a new empty session when the caller removes the character', async () => {
    const namespace = `chat-import-delete:${crypto.randomUUID()}`
    const leaderContext = createSyncedContext(namespace, 'leader-only')
    await vi.waitFor(() => expect(leaderContext.runtime.isLeader()).toBe(true))
    const store = useChatSessionStore(leaderContext.pinia)
    await store.initialize()

    const imported = await store.addImportedSessions('background-character', { source: 'claude', batchId: 'batch-2' }, [
      { messages: [{ role: 'user', content: 'A question', createdAt: 1000 }] },
    ])
    const sessionCount = Object.keys(store.sessionMetas).length

    await store.deleteSessions(imported, { leaveEmpty: true })

    expect(Object.keys(store.sessionMetas)).toHaveLength(sessionCount - 1)
    expect(store.index?.characters['background-character']).toBeUndefined()
  })

  // ROOT CAUSE:
  // The sessions left memory and the index before the storage deleted their records. After a storage failure a retry
  // found no session, so the records stayed on the device for good.
  it('keeps a chat whose deletion fails, so a retry and a restart still find it', async () => {
    const leaderContext = createSyncedContext(`chat-delete-fail:${crypto.randomUUID()}`, 'leader-only')
    await vi.waitFor(() => expect(leaderContext.runtime.isLeader()).toBe(true))
    const store = useChatSessionStore(leaderContext.pinia)
    await store.initialize()
    const chats = await store.addImportedSessions('background-character', { source: 'claude', batchId: 'batch-4' }, ['One', 'Two', 'Three'].map(content => ({
      messages: [{ role: 'user' as const, content, createdAt: 1000 }],
    })))
    const failing = chats[1]
    vi.mocked(chatSessionsRepo.deleteSession).mockClear()
    vi.mocked(chatSessionsRepo.deleteSession).mockImplementationOnce(async () => {}).mockRejectedValueOnce(new Error('The storage failed'))
    const storedIndex = () => Object.keys(vi.mocked(chatSessionsRepo.saveIndex).mock.lastCall?.[0].characters['background-character']?.sessions ?? {})

    await expect(store.deleteSessions(chats, { leaveEmpty: true })).rejects.toThrow('The storage failed')

    expect(chats.filter(id => store.sessionMetas[id])).toEqual([failing])
    // A restart reads this index, so it shows the chat that is still stored and no other.
    expect(storedIndex()).toEqual([failing])

    vi.mocked(chatSessionsRepo.deleteSession).mockClear()
    await store.deleteSessions(chats, { leaveEmpty: true })

    expect(vi.mocked(chatSessionsRepo.deleteSession).mock.calls).toEqual([[failing, expect.objectContaining({ createdAt: expect.any(Number) })]])
    expect(store.sessionMetas[failing]).toBeUndefined()
    expect(storedIndex()).toEqual([])
  })

  it('saves the index again when the retry of a deletion finds only the index stale', async () => {
    const leaderContext = createSyncedContext(`chat-delete-index:${crypto.randomUUID()}`, 'leader-only')
    await vi.waitFor(() => expect(leaderContext.runtime.isLeader()).toBe(true))
    const store = useChatSessionStore(leaderContext.pinia)
    await store.initialize()
    const chats = await store.addImportedSessions('background-character', { source: 'claude', batchId: 'batch-5' }, [
      { messages: [{ role: 'user', content: 'One', createdAt: 1000 }] },
    ])
    vi.mocked(chatSessionsRepo.saveIndex).mockRejectedValue(new Error('The storage failed'))
    await expect(store.deleteSessions(chats, { leaveEmpty: true })).rejects.toThrow('The storage failed')
    vi.mocked(chatSessionsRepo.saveIndex).mockReset().mockResolvedValue(undefined)

    await store.deleteSessions(chats, { leaveEmpty: true })

    expect(vi.mocked(chatSessionsRepo.saveIndex)).toHaveBeenCalled()
    expect(vi.mocked(chatSessionsRepo.saveIndex).mock.lastCall?.[0].characters['background-character']).toBeUndefined()
  })

  // The record of a deleted chat goes before the index saves, so a failed save leaves the chat in the stored index.
  it('shows a listed chat without a record as an empty chat after a restart, and deletes it', async () => {
    const context = createSyncedContext(`chat-without-record:${crypto.randomUUID()}`, 'leader-only')
    await vi.waitFor(() => expect(context.runtime.isLeader()).toBe(true))
    const meta: ChatSessionMeta = { sessionId: 'half-deleted', userId: 'profile', characterId: 'background-character', createdAt: 1, updatedAt: 1, summary: { firstText: 'Hi' } }
    vi.mocked(chatSessionsRepo.getIndex).mockResolvedValueOnce({ userId: 'profile', characters: { 'background-character': { activeSessionId: meta.sessionId, sessions: { [meta.sessionId]: meta } } } })
    const store = useChatSessionStore(context.pinia)
    await store.initialize()

    expect(await store.loadSession(meta.sessionId)).toBe(true)
    expect(store.getSessionMessages(meta.sessionId)).toEqual([])

    await store.deleteSessions([meta.sessionId], { leaveEmpty: true })

    expect(store.sessionMetas[meta.sessionId]).toBeUndefined()
    expect(vi.mocked(chatSessionsRepo.saveIndex).mock.lastCall?.[0].characters['background-character']).toBeUndefined()
  })

  it('does not save a chat again when its messages change while its record is deleted', async () => {
    const leaderContext = createSyncedContext(`chat-delete-race:${crypto.randomUUID()}`, 'leader-only')
    await vi.waitFor(() => expect(leaderContext.runtime.isLeader()).toBe(true))
    const store = useChatSessionStore(leaderContext.pinia)
    await store.initialize()
    const sessionId = await store.createSession('background-character', { setActive: false })
    const entered = Promise.withResolvers<void>()
    const deleted = Promise.withResolvers<void>()
    vi.mocked(chatSessionsRepo.deleteSession).mockImplementationOnce(() => {
      entered.resolve()
      return deleted.promise
    })
    const deleting = store.deleteSessions([sessionId], { leaveEmpty: true })
    await entered.promise
    vi.mocked(chatSessionsRepo.saveSession).mockClear()

    const saving = expect(store.commitUserMessage(sessionId, { id: 'late', role: 'user', content: 'Late' })).rejects.toThrow('changed before message persistence')
    await vi.waitFor(() => expect(store.getSessionMessages(sessionId)).toHaveLength(1))
    deleted.resolve()
    await Promise.all([deleting, saving])

    expect(vi.mocked(chatSessionsRepo.saveSession)).not.toHaveBeenCalled()
    expect(store.sessionMetas[sessionId]).toBeUndefined()
    expect(store.getSessionMessagesIfLoaded(sessionId)).toBeUndefined()
  })

  // Found in the review of https://github.com/moeru-ai/airi/pull/3723
  it('finds the stored chats of a deleted character before the index of this window loads', async () => {
    const namespace = `chat-character-delete:${crypto.randomUUID()}`
    const leaderContext = createSyncedContext(namespace, 'leader-only')
    await vi.waitFor(() => expect(leaderContext.runtime.isLeader()).toBe(true))
    const meta = (sessionId: string, characterId: string): ChatSessionMeta => ({ sessionId, userId: 'profile', characterId, createdAt: 1, updatedAt: 1 })
    vi.mocked(chatSessionsRepo.getIndex).mockClear()
    vi.mocked(chatSessionsRepo.getIndex).mockResolvedValueOnce({
      userId: 'profile',
      characters: {
        gone: { activeSessionId: 'gone-1', sessions: { 'gone-1': meta('gone-1', 'gone'), 'gone-2': meta('gone-2', 'gone') } },
        default: { activeSessionId: 'kept', sessions: { kept: meta('kept', 'default') } },
      },
    })
    vi.mocked(chatSessionsRepo.deleteSession).mockClear()
    const store = useChatSessionStore(leaderContext.pinia)

    await store.deleteSessions(await store.characterSessionIds('gone'), { leaveEmpty: true })

    expect(chatSessionsRepo.getIndex).toHaveBeenCalledWith('profile')
    expect(vi.mocked(chatSessionsRepo.deleteSession).mock.calls.map(([id]) => id).sort()).toEqual(['gone-1', 'gone-2'])
    expect(store.index?.characters.gone).toBeUndefined()
    expect(store.sessionMetas.kept).toBeDefined()
  })

  it('keeps forks in their scene and recovers a scene only into its root session', async () => {
    const namespace = `chat-binding:${crypto.randomUUID()}`
    const leaderContext = createSyncedContext(namespace, 'leader-only')
    await vi.waitFor(() => expect(leaderContext.runtime.isLeader()).toBe(true))
    const store = useChatSessionStore(leaderContext.pinia)
    await store.initialize()

    const root = await store.ensureBoundSession('discord:channel:a')
    store.appendSessionMessage(root, { id: 'question', role: 'user', content: 'hello' })
    store.appendSessionMessage(root, { id: 'answer', role: 'user', content: 'and you?', replyToMessageId: 'question' })
    const fork = await store.forkSession({ fromSessionId: root, hidden: true })

    expect(store.sessionMetas[fork]?.bindings).toEqual(['discord:channel:a'])
    expect(await store.ensureBoundSession('discord:channel:a')).toBe(root)
    // The account sync stores a message id in one chat, so a branch copies the messages with new ids.
    const rootIds = store.getSessionMessages(root).map(message => message.id)
    const forkIds = store.getSessionMessages(fork).map(message => message.id)
    expect(forkIds).toHaveLength(2)
    expect(forkIds.filter(id => rootIds.includes(id))).toEqual([])
    expect(store.getSessionMessages(fork)[1]?.replyToMessageId).toBe(forkIds[0])
    // The persisted meta must be a plain copy. IndexedDB refuses to clone a Vue proxy, and the repository mock never clones.
    const persisted = vi.mocked(chatSessionsRepo.saveSession).mock.lastCall?.[1]
    expect(() => structuredClone(persisted)).not.toThrow()
  })

  it('routes concurrent follower wake requests to one character session without navigating either window', async () => {
    const namespace = `chat-session:${crypto.randomUUID()}`
    const leader = createSyncedContext(namespace, 'leader-only')
    await vi.waitFor(() => expect(leader.runtime.isLeader()).toBe(true))
    setActivePinia(leader.pinia)
    const leaderStore = useChatSessionStore()
    await leaderStore.initialize()
    const foreground = leaderStore.activeSessionId
    const follower = createSyncedContext(namespace, 'follower-only')
    setActivePinia(follower.pinia)
    const followerStore = useChatSessionStore()
    await vi.waitFor(() => expect(follower.runtime.getLeaderId()).toBe(leader.runtime.participantId))
    await followerStore.initialize()
    const [first, second] = await Promise.all([
      followerStore.ensureCharacterSession('background-character'),
      followerStore.ensureCharacterSession('background-character'),
    ])
    expect(first).toBe(second)
    expect(leaderStore.sessionMetas[first]?.characterId).toBe('background-character')
    expect(leaderStore.activeSessionId).toBe(foreground)
    expect(followerStore.activeSessionId).toBe(foreground)
    await expect(followerStore.ensureCharacterSession('missing')).rejects.toThrow('unavailable')
  })

  it('persists follower interruption retries once and preserves the first control event', async () => {
    const namespace = `chat-session:${crypto.randomUUID()}`
    const leader = createSyncedContext(namespace, 'leader-only')
    await vi.waitFor(() => expect(leader.runtime.isLeader()).toBe(true))
    setActivePinia(leader.pinia)
    const leaderStore = useChatSessionStore()
    await leaderStore.initialize()
    const follower = createSyncedContext(namespace, 'follower-only')
    setActivePinia(follower.pinia)
    const followerStore = useChatSessionStore()
    await vi.waitFor(() => expect(follower.runtime.getLeaderId()).toBe(leader.runtime.participantId))
    await followerStore.initialize()
    const sessionId = followerStore.activeSessionId
    const before = leaderStore.getSessionMessages(sessionId).length
    const event = { eventId: 'interrupt-once', turn: { sessionId, turnId: 'reply' }, cause: 'button', playback: { groupId: 'audio', status: 'silent' as const, played: [] } }
    const persisted = Promise.withResolvers<void>()
    let cloneError: unknown
    vi.mocked(chatSessionsRepo.saveSession).mockImplementationOnce((_sessionId, record) => {
      try {
        structuredClone(record)
      }
      catch (error) {
        cloneError = error
      }
      return persisted.promise
    })
    let settled = false
    const receiving = followerStore.recordInterruption(event).then(() => {
      settled = true
    })
    await vi.waitFor(() => expect(leaderStore.sessionMetas[sessionId]?.controlEvents).toHaveLength(1))
    expect(settled).toBe(false)
    persisted.resolve()
    await receiving
    expect(cloneError).toBeUndefined()
    await followerStore.recordInterruption({ ...event, cause: 'retry' })
    expect(leaderStore.sessionMetas[sessionId]?.controlEvents).toEqual([event])
    expect(leaderStore.getSessionMessages(sessionId)).toHaveLength(before)
    await vi.waitFor(() => expect(followerStore.sessionMetas[sessionId]?.controlEvents).toEqual([event]))
  })

  it('records a follower unprompted decline once and keeps only the newest 10 declines, without evicting interruptions', async () => {
    const namespace = `chat-session:${crypto.randomUUID()}`
    const leader = createSyncedContext(namespace, 'leader-only')
    await vi.waitFor(() => expect(leader.runtime.isLeader()).toBe(true))
    setActivePinia(leader.pinia)
    const leaderStore = useChatSessionStore()
    await leaderStore.initialize()
    const follower = createSyncedContext(namespace, 'follower-only')
    setActivePinia(follower.pinia)
    const followerStore = useChatSessionStore()
    await vi.waitFor(() => expect(follower.runtime.getLeaderId()).toBe(leader.runtime.participantId))
    await followerStore.initialize()
    const sessionId = followerStore.activeSessionId
    const before = leaderStore.getSessionMessages(sessionId).length
    const decline = (index: number) => ({ eventId: `decline-${index}`, turn: { sessionId, turnId: `unprompted-${index}` }, topicKey: `topic-${index}`, atMs: 1000 + index })

    await followerStore.recordUnpromptedDecline(decline(0))
    await followerStore.recordUnpromptedDecline({ ...decline(0), topicKey: 'retry' })
    expect(leaderStore.sessionMetas[sessionId]?.controlEvents).toEqual([{ kind: 'unprompted-declined', ...decline(0) }])

    const interruption = { eventId: 'interrupt-kept', turn: { sessionId, turnId: 'reply' }, cause: 'button', playback: { groupId: 'audio', status: 'silent' as const, played: [] } }
    await leaderStore.recordInterruption(interruption)
    for (let index = 1; index <= 54; index++)
      await leaderStore.recordUnpromptedDecline(decline(index))

    // Declines are records that no prompt reads, so they stop growing the synced session at 10, and the interruption
    // that later voice requests read stays.
    const events = leaderStore.sessionMetas[sessionId]?.controlEvents ?? []
    expect(events).toEqual([interruption, ...Array.from({ length: 10 }, (_, offset) => ({ kind: 'unprompted-declined', ...decline(45 + offset) }))])
    // A decline adds no message. The runtime committed nothing for it.
    expect(leaderStore.getSessionMessages(sessionId)).toHaveLength(before)
    await vi.waitFor(() => expect(followerStore.sessionMetas[sessionId]?.controlEvents).toHaveLength(11))
  })

  it('acknowledges a follower submission after storage and deduplicates its retry', async () => {
    const namespace = `chat-session:${crypto.randomUUID()}`
    const leader = createSyncedContext(namespace, 'leader-only')
    await vi.waitFor(() => expect(leader.runtime.isLeader()).toBe(true))
    setActivePinia(leader.pinia)
    const leaderStore = useChatSessionStore()
    await leaderStore.initialize()
    const follower = createSyncedContext(namespace, 'follower-only')
    setActivePinia(follower.pinia)
    const followerStore = useChatSessionStore()
    await vi.waitFor(() => expect(follower.runtime.getLeaderId()).toBe(leader.runtime.participantId))
    await followerStore.initialize()
    const sessionId = followerStore.activeSessionId
    const stored = Promise.withResolvers<void>()
    const saving = vi.mocked(chatSessionsRepo.saveSession).mockImplementationOnce(async () => stored.promise)
    const priorWrites = saving.mock.calls.length
    const message = { id: 'voice-submission', role: 'user' as const, content: 'Voice message' }
    let acknowledged = false
    const request = followerStore.commitUserMessage(sessionId, message).then((receipt) => {
      acknowledged = true
      return receipt
    })
    try {
      await vi.waitFor(() => expect(saving.mock.calls.length).toBe(priorWrites + 1))
      expect(acknowledged).toBe(false)
    }
    finally {
      stored.resolve()
    }
    expect(await request).toEqual({ status: 'inserted', messageId: 'voice-submission' })
    expect(await followerStore.commitUserMessage(sessionId, message)).toEqual({ status: 'existing', messageId: 'voice-submission' })
    expect(leaderStore.getSessionMessages(sessionId).filter(item => item.id === message.id)).toHaveLength(1)
    await vi.waitFor(() => expect(followerStore.getSessionMessages(sessionId).filter(item => item.id === message.id)).toHaveLength(1))
  })

  it('rejects a storage receipt when its session is deleted during persistence', async () => {
    const context = createSyncedContext(`chat-session:${crypto.randomUUID()}`, 'leader-only')
    await vi.waitFor(() => expect(context.runtime.isLeader()).toBe(true))
    setActivePinia(context.pinia)
    const store = useChatSessionStore()
    await store.initialize()
    const sessionId = store.activeSessionId
    const entered = Promise.withResolvers<void>()
    const stored = Promise.withResolvers<void>()
    vi.mocked(chatSessionsRepo.saveSession).mockImplementationOnce(async () => {
      entered.resolve()
      await stored.promise
    })
    const committing = store.commitUserMessage(sessionId, { id: 'removed-input', role: 'user', content: 'Hello' })
    const rejected = expect(committing).rejects.toThrow('Chat session changed before message persistence completed')
    await entered.promise
    const deleting = store.deleteSession(sessionId)
    stored.resolve()
    await rejected
    await deleting
    expect(store.sessionMetas[sessionId]).toBeUndefined()
  })

  it('initializes a follower through the canonical session action', async () => {
    // ROOT CAUSE: Initialization before leader election left followers without a session. Initialization now invokes the synchronized session action and stores its canonical result as the local selection.
    const namespace = `chat-session:${crypto.randomUUID()}`
    const leaderContext = createSyncedContext(namespace, 'leader-only')
    await vi.waitFor(() => expect(leaderContext.runtime.isLeader()).toBe(true))

    setActivePinia(leaderContext.pinia)
    const leaderChatStore = useChatSessionStore()

    const followerContext = createSyncedContext(namespace, 'follower-only')
    setActivePinia(followerContext.pinia)
    const followerChatStore = useChatSessionStore()
    await vi.waitFor(() => expect(followerContext.runtime.getLeaderId()).toBe(leaderContext.runtime.participantId))

    await followerChatStore.initialize()

    expect(followerChatStore.activeSessionId).not.toBe('')
    expect(followerChatStore.activeSessionId).toBe(leaderChatStore.index?.characters.default?.activeSessionId)
    expect(followerChatStore.sessionMetas[followerChatStore.activeSessionId]).toBeDefined()
    expect(Object.keys(leaderChatStore.index?.characters.default?.sessions ?? {})).toHaveLength(1)
  })

  // ROOT CAUSE:
  //
  // The session action that resolves the canonical session runs in the leader, and it wrote the selection of the
  // leader window. A follower that initialized moved the leader window back to the index session of the character.
  // The action now returns the id only, and the window that asked selects it.
  it('keeps the session that the leader window shows when a follower initializes', async () => {
    const namespace = `chat-session:${crypto.randomUUID()}`
    const leaderContext = createSyncedContext(namespace, 'leader-only')
    await vi.waitFor(() => expect(leaderContext.runtime.isLeader()).toBe(true))

    setActivePinia(leaderContext.pinia)
    const leaderChatStore = useChatSessionStore()
    await leaderChatStore.initialize()
    const indexSessionId = leaderChatStore.activeSessionId
    const shownSessionId = await leaderChatStore.createSession('default', { setActive: false })
    await leaderChatStore.setActiveSession(shownSessionId)

    const followerContext = createSyncedContext(namespace, 'follower-only')
    setActivePinia(followerContext.pinia)
    const followerChatStore = useChatSessionStore()
    await vi.waitFor(() => expect(followerContext.runtime.getLeaderId()).toBe(leaderContext.runtime.participantId))

    await followerChatStore.initialize()

    expect(followerChatStore.activeSessionId).toBe(indexSessionId)
    expect(leaderChatStore.activeSessionId).toBe(shownSessionId)
  })

  it('keeps other windows and the desktop stage character unchanged when one window selects another character session', async () => {
    const namespace = `chat-session:${crypto.randomUUID()}`
    const leader = createSyncedContext(namespace, 'leader-only')
    await vi.waitFor(() => expect(leader.runtime.isLeader()).toBe(true))
    setActivePinia(leader.pinia)
    const leaderStore = useChatSessionStore()
    await leaderStore.initialize()
    const leaderInitialSessionId = leaderStore.activeSessionId

    const follower = createSyncedContext(namespace, 'follower-only')
    setActivePinia(follower.pinia)
    const followerStore = useChatSessionStore()
    await vi.waitFor(() => expect(follower.runtime.getLeaderId()).toBe(leader.runtime.participantId))
    await followerStore.initialize()

    const selectedSessionId = await followerStore.createSession('background-character', { setActive: false })
    await vi.waitFor(() => expect(followerStore.sessionMetas[selectedSessionId]).toBeDefined())

    await followerStore.setActiveSession(selectedSessionId)

    // Only the follower window switches to the selected session and character.
    expect(followerStore.activeSessionId).toBe(selectedSessionId)
    expect(useWindowCharacterStore(follower.pinia).windowCharacterId).toBe('background-character')
    // The leader window and the desktop stage character stay unchanged.
    expect(leaderStore.activeSessionId).toBe(leaderInitialSessionId)
    expect(useWindowCharacterStore(leader.pinia).windowCharacterId).toBe('default')
    expect(useAiriCardStore(leader.pinia).activeCardId).toBe('default')
    expect(useAiriCardStore(follower.pinia).activeCardId).toBe('default')
  })

  it('keeps an existing external bound session on its original character after the stage character changes', async () => {
    const context = createSyncedContext(`chat-session:${crypto.randomUUID()}`, 'leader-only')
    await vi.waitFor(() => expect(context.runtime.isLeader()).toBe(true))
    setActivePinia(context.pinia)
    const store = useChatSessionStore()
    await store.initialize()
    const cards = useAiriCardStore(context.pinia)

    const boundSessionId = await store.ensureBoundSession('discord:channel:alpha')
    expect(store.characterMembersOf(boundSessionId)).toEqual(['default'])

    await cards.activateCard('background-character')
    expect(cards.activeCardId).toBe('background-character')

    const recoveredSessionId = await store.ensureBoundSession('discord:channel:alpha')
    expect(recoveredSessionId).toBe(boundSessionId)
    expect(store.characterMembersOf(recoveredSessionId)).toEqual(['default'])
  })

  it('seeds the window-local character on initialize so a later stage change does not desync it from the open conversation', async () => {
    const context = createSyncedContext(`chat-session:${crypto.randomUUID()}`, 'leader-only')
    await vi.waitFor(() => expect(context.runtime.isLeader()).toBe(true))
    setActivePinia(context.pinia)
    const store = useChatSessionStore()
    const cards = useAiriCardStore(context.pinia)
    const windowCharacter = useWindowCharacterStore(context.pinia)

    await store.initialize()
    const initialSessionId = store.activeSessionId
    expect(windowCharacter.selectedCharacterId).toBe('default')

    await cards.activateCard('background-character')
    await vi.waitFor(() => expect(cards.activeCardId).toBe('background-character'))

    expect(store.activeSessionId).toBe(initialSessionId)
    expect(windowCharacter.windowCharacterId).toBe('default')
  })

  it('resolves the caller character instead of the leader character on follower initialize', async () => {
    const namespace = `chat-session:${crypto.randomUUID()}`
    const leader = createSyncedContext(namespace, 'leader-only')
    await vi.waitFor(() => expect(leader.runtime.isLeader()).toBe(true))
    setActivePinia(leader.pinia)
    const leaderStore = useChatSessionStore()
    await leaderStore.initialize()
    const leaderOtherSessionId = await leaderStore.createSession('background-character', { setActive: false })
    await leaderStore.setActiveSession(leaderOtherSessionId)
    expect(useWindowCharacterStore(leader.pinia).windowCharacterId).toBe('background-character')

    const follower = createSyncedContext(namespace, 'follower-only')
    setActivePinia(follower.pinia)
    const followerStore = useChatSessionStore()
    await vi.waitFor(() => expect(follower.runtime.getLeaderId()).toBe(leader.runtime.participantId))
    await followerStore.initialize()

    expect(followerStore.characterMembersOf(followerStore.activeSessionId)).toEqual(['default'])
    expect(useWindowCharacterStore(follower.pinia).windowCharacterId).toBe('default')
  })

  // https://github.com/moeru-ai/airi/pull/3514#discussion_r4565498350
  // ROOT CAUSE:
  //
  // A selection updated its character after the session loaded. A user who selected a second session during
  // the load must keep the window character of the newer selection.
  it('does not overwrite the window character with a session that the user left during its load', async () => {
    const context = createSyncedContext(`chat-session:${crypto.randomUUID()}`, 'leader-only')
    await vi.waitFor(() => expect(context.runtime.isLeader()).toBe(true))
    setActivePinia(context.pinia)
    const store = useChatSessionStore()
    await store.initialize()
    const cards = useAiriCardStore(context.pinia)
    const windowCharacter = useWindowCharacterStore(context.pinia)
    const leftSessionId = await store.ensureCharacterSession('background-character')
    const keptSessionId = await store.createSession('default', { setActive: false })
    const slowLoad = Promise.withResolvers<boolean>()
    vi.spyOn(store, 'loadSession').mockImplementationOnce(() => slowLoad.promise)

    const left = store.setActiveSession(leftSessionId)
    await store.setActiveSession(keptSessionId)
    slowLoad.resolve(true)
    await left

    expect(store.activeSessionId).toBe(keptSessionId)
    expect(windowCharacter.windowCharacterId).toBe('default')
    expect(cards.activeCardId).toBe('default')
  })

  it('keeps the active character when a window selects another session of that character', async () => {
    const context = createSyncedContext(`chat-session:${crypto.randomUUID()}`, 'leader-only')
    await vi.waitFor(() => expect(context.runtime.isLeader()).toBe(true))
    setActivePinia(context.pinia)
    const store = useChatSessionStore()
    await store.initialize()
    const cards = useAiriCardStore(context.pinia)
    const activation = vi.spyOn(cards, 'activateCard')
    const sessionId = await store.createSession('default', { setActive: false })

    await store.setActiveSession(sessionId)

    expect(store.activeSessionId).toBe(sessionId)
    expect(activation).not.toHaveBeenCalled()
  })

  // https://github.com/moeru-ai/airi/issues/2595
  it('keeps a new conversation selected after its first synchronized message for Issue #2595', async () => {
    // ROOT CAUSE:
    //
    // The leader creates the session while the caller selects it locally.
    // The first message then synchronizes a new index ref. An index watcher
    // treated that data update as navigation and restored the old session.
    // Shared index updates no longer control window-local navigation.
    const namespace = `chat-session:${crypto.randomUUID()}`
    const leaderContext = createSyncedContext(namespace, 'leader-only')
    await vi.waitFor(() => expect(leaderContext.runtime.isLeader()).toBe(true))

    setActivePinia(leaderContext.pinia)
    const leaderChatStore = useChatSessionStore()
    await leaderChatStore.initialize()
    const previousSessionId = leaderChatStore.activeSessionId

    const followerContext = createSyncedContext(namespace, 'follower-only')
    setActivePinia(followerContext.pinia)
    const followerChatStore = useChatSessionStore()
    await vi.waitFor(() => expect(followerContext.runtime.getLeaderId()).toBe(leaderContext.runtime.participantId))
    await followerChatStore.initialize()

    const newSessionId = await followerChatStore.createSession('default', { setActive: false })
    await followerChatStore.setActiveSession(newSessionId)
    followerChatStore.appendSessionMessage(newSessionId, {
      id: 'first-user-message',
      role: 'user',
      content: 'Hello',
    })

    // A session stores no system snapshot, so its first message is the user's.
    await vi.waitFor(() => expect(leaderChatStore.sessionMessages[newSessionId]).toHaveLength(1))
    await vi.waitFor(() => expect(followerChatStore.sessionMessages[newSessionId]).toHaveLength(1))

    expect(previousSessionId).not.toBe(newSessionId)
    expect(followerChatStore.activeSessionId).toBe(newSessionId)
  })
})
