import type { ImportedChat } from '@proj-airi/chat-importers'
import type { SyncedPiniaRuntime } from 'pinia-plugin-synced'

import type { MigrationPlan } from '../libs/chat-migration'

import { PiniaColada } from '@pinia/colada'
import { DEFAULT_CHARACTER_PROFILE, initialCharacterState } from '@proj-airi/stage-shared/character-state'
import { addDays, subDays } from 'date-fns'
import { createPinia, disposePinia } from 'pinia'
import { createSyncedPiniaPlugin } from 'pinia-plugin-synced'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, toRaw } from 'vue'

import { characterStateRepo } from '../database/repos/character-state.repo'
import { chatSessionsRepo } from '../database/repos/chat-sessions.repo'
import { memoryRepo } from '../database/repos/memory.repo'
import { trashRepo } from '../database/repos/trash.repo'
import { TRASH_RETENTION_DAYS } from '../libs/trash-retention'
import { endTenures, holdTenure } from '../test/leader-tenure'
import { characterStateContext, useCharacterStateStore } from './character-state'
import { useChatMigrationStore } from './chat-migration'
import { useChatSessionStore } from './chat/session-store'
import { useMemoryStore } from './memory'
import { useAiriCardStore } from './modules/airi-card'
import { useTrashStore } from './trash'

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ locale: { value: 'en' }, t: (key: string) => key }),
}))

const cleanups: Array<() => void> = []

/** One window with the stores that own the data of a character, on real storage. */
function createWindow(namespace: string, leadership: 'leader-only' | 'follower-only') {
  const runtime: SyncedPiniaRuntime = createSyncedPiniaPlugin({ namespace, leadership })
  const pinia = createPinia()
  pinia.use(runtime.plugin)
  createApp({}).use(pinia).use(PiniaColada)
  cleanups.push(() => {
    disposePinia(pinia)
    runtime.dispose()
  })
  const cards = useAiriCardStore(pinia)
  const characterState = useCharacterStateStore(pinia)
  holdTenure(runtime, characterState)
  return {
    runtime,
    cards,
    characterState,
    sessions: useChatSessionStore(pinia),
    memory: useMemoryStore(pinia),
    trash: useTrashStore(pinia),
    migration: useChatMigrationStore(pinia),
  }
}

type Window = ReturnType<typeof createWindow>

/** The window that leads the chat, and the settings window that the owner deletes and restores in. */
async function createWindows() {
  const namespace = `trash-${crypto.randomUUID()}`
  const leader = createWindow(namespace, 'leader-only')
  await vi.waitFor(() => expect(leader.runtime.isLeader()).toBe(true))
  await leader.cards.initialize()
  await leader.sessions.initialize()
  const settings = createWindow(namespace, 'follower-only')
  await vi.waitFor(() => expect(settings.runtime.getLeaderId()).toBe(leader.runtime.participantId))
  await vi.waitFor(() => expect(settings.cards.cards.size).toBe(leader.cards.cards.size))
  return { leader, settings }
}

const spoken = { id: 'hello', role: 'user' as const, content: 'Do you remember the lake?', createdAt: 1 }

async function chatWith(window: Window, characterId: string) {
  const sessionId = await window.sessions.createSession(characterId, { setActive: false })
  await window.sessions.commitUserMessage(sessionId, spoken)
  return sessionId
}

/** Saves a state from two days ago, so a test can tell it from the fresh state that a forgotten character gets. */
async function saveState(cardId: string) {
  const record = initialCharacterState(cardId, DEFAULT_CHARACTER_PROFILE, characterStateContext(subDays(new Date(), 2).getTime()))
  await characterStateRepo.save(record)
  return record.createdAtMs
}

/** A character with a chat, a memory, and a state of its own. */
async function createLuna(window: Window) {
  const id = await window.cards.addCard({ name: 'Luna', version: '1.0.0' }, 'scratch')
  const sessionId = await chatWith(window, id)
  await window.memory.write({ description: 'The trip', body: 'The owner went to the lake.' }, id)
  return { id, sessionId, stateSince: await saveState(id) }
}

async function memoriesOf(cardId: string) {
  return (await memoryRepo.list()).filter(entry => entry.persona === cardId).map(entry => entry.body)
}

const afterRetention = () => addDays(new Date(), TRASH_RETENTION_DAYS + 1)

async function clearStorage() {
  localStorage.clear()
  await Promise.all([characterStateRepo.clear(), memoryRepo.clear(), trashRepo.clear()])
}

describe('a character in the recycle bin', () => {
  beforeEach(async () => {
    await clearStorage()
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ voices: [], recommended: {}, data: [], models: [] })))
  })

  afterEach(async () => {
    endTenures()
    for (const cleanup of cleanups.splice(0).reverse())
      cleanup()
    vi.unstubAllGlobals()
    await clearStorage()
  })

  it('comes back with its chats, its memories, and its character state', async () => {
    const { leader, settings } = await createWindows()
    const luna = await createLuna(leader)
    await leader.cards.activateCard(luna.id)
    await vi.waitFor(() => expect(leader.characterState.cardId).toBe(luna.id))

    expect(await settings.cards.removeCard(luna.id)).toBe(true)
    // The mind drops the state of a character that left, and the stored record stays.
    await vi.waitFor(() => expect(leader.characterState.cardId).toBe(leader.cards.activeCardId))
    expect(leader.cards.cards.has(luna.id)).toBe(false)
    expect(await characterStateRepo.load(luna.id)).toMatchObject({ createdAtMs: luna.stateSince })

    expect(await settings.trash.restore({ kind: 'character', itemId: luna.id })).toBe(true)

    expect(leader.cards.cards.get(luna.id)?.name).toBe('Luna')
    expect(Object.values(leader.sessions.sessionMetas).filter(meta => meta.characterId === luna.id).map(meta => meta.sessionId)).toContain(luna.sessionId)
    expect((await chatSessionsRepo.getSession(luna.sessionId))?.messages).toMatchObject([{ content: spoken.content }])
    expect(await memoriesOf(luna.id)).toEqual(['The owner went to the lake.'])
    await leader.cards.activateCard(luna.id)
    await vi.waitFor(() => expect(leader.characterState.leaderRecord?.cardId).toBe(luna.id))
    expect(leader.characterState.leaderRecord?.createdAtMs).toBe(luna.stateSince)
    expect(await trashRepo.list()).toEqual([])
  })

  // ROOT CAUSE:
  // The character settings purge when they open the recycle bin. The settings window follows, and only the leader has
  // the listeners that forget the character state, so a purge there kept the state for good.
  it('is forgotten whole when the settings window purges it', async () => {
    const { leader, settings } = await createWindows()
    const luna = await createLuna(leader)
    const kept = await createLuna(leader)
    await settings.cards.removeCard(luna.id)

    await settings.trash.purgeExpired(afterRetention())

    expect(await characterStateRepo.load(luna.id)).toBeNull()
    expect(await chatSessionsRepo.getSession(luna.sessionId)).toBeNull()
    expect(await memoriesOf(luna.id)).toEqual([])
    expect(await trashRepo.list()).toEqual([])
    expect(await characterStateRepo.load(kept.id)).not.toBeNull()
    expect(await chatSessionsRepo.getSession(kept.sessionId)).not.toBeNull()
    expect(await memoriesOf(kept.id)).toHaveLength(1)
  })

  it('keeps everything when a purge finds its card back in the list', async () => {
    const { leader, settings } = await createWindows()
    const luna = await createLuna(leader)
    await trashRepo.put({ kind: 'character', itemId: luna.id, name: 'Luna', deletedAt: 0, payload: structuredClone(toRaw(leader.cards.cards.get(luna.id)!)) })
    await vi.waitFor(() => expect(settings.cards.cards.has(luna.id)).toBe(true))

    await settings.trash.purgeExpired()

    expect(await trashRepo.list()).toEqual([])
    expect(await characterStateRepo.load(luna.id)).not.toBeNull()
    expect(await chatSessionsRepo.getSession(luna.sessionId)).not.toBeNull()
    expect(await memoriesOf(luna.id)).toHaveLength(1)
  })
})

describe('the undo of a chat import', () => {
  const chat: ImportedChat = { id: 'old-chat', title: 'Old chat', messages: [{ role: 'user', text: 'Hi' }] }
  const plan: MigrationPlan = {
    characters: [{ key: 'main', name: 'Main' }, { key: 'group:a', name: 'A' }, { key: 'group:b', name: 'B' }],
    chats: [{ character: 'main', chat }, { character: 'group:a', chat }, { character: 'group:b', chat }],
    memories: [{ character: 'main', description: 'Name', body: 'Imported fact.' }],
  }

  beforeEach(async () => {
    await clearStorage()
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ voices: [], recommended: {}, data: [], models: [] })))
  })

  afterEach(async () => {
    endTenures()
    for (const cleanup of cleanups.splice(0).reverse())
      cleanup()
    vi.unstubAllGlobals()
    await clearStorage()
  })

  // ROOT CAUSE:
  // The undo deleted the chats and memories of an imported character that the owner had put in the recycle bin, and left
  // its record and its state. A restore then brought back an empty character.
  it('forgets only the characters that it removes, and keeps one with a new chat', async () => {
    const { leader, settings } = await createWindows()
    const batch = await settings.migration.run(plan, { source: 'chatgpt' })
    const [removed, talkedTo, binned] = batch.characterIds
    for (const id of batch.characterIds)
      await saveState(id)
    const newChat = await chatWith(leader, talkedTo)
    await settings.cards.removeCard(binned)
    await vi.waitFor(() => expect(settings.sessions.sessionMetas[newChat]?.summary?.firstText).toBeTruthy())

    await settings.migration.remove(batch.id)

    expect(leader.cards.cards.has(removed)).toBe(false)
    expect(await characterStateRepo.load(removed)).toBeNull()
    expect(await trashRepo.list()).toEqual([])
    expect(await characterStateRepo.load(binned)).toBeNull()
    expect(leader.cards.cards.has(talkedTo)).toBe(true)
    expect(await characterStateRepo.load(talkedTo)).not.toBeNull()
    expect(Object.values(leader.sessions.sessionMetas).filter(meta => batch.characterIds.includes(meta.characterId)).map(meta => meta.sessionId)).toEqual([newChat])
    expect(await memoryRepo.list()).toEqual([])
    expect(settings.migration.batches).toEqual([])
  })

  // ROOT CAUSE:
  // Each step of an import saved its batch again, so an import that ran while the owner deleted all data put the batch,
  // with its characters and chats, back.
  it('leaves nothing of an import whose record is deleted while it runs', async () => {
    const { leader, settings } = await createWindows()
    const cardIds = [...leader.cards.cards.keys()]

    // The progress reports after the first group of chats is stored.
    const run = settings.migration.run(plan, { source: 'chatgpt' }, ({ done }) => {
      if (done === 1)
        settings.migration.resetState()
    })

    await expect(run).rejects.toThrow('deleted while it ran')
    expect(settings.migration.batches).toEqual([])
    expect(JSON.parse(localStorage.getItem('chat-migration/batches') ?? '[]')).toEqual([])
    expect([...leader.cards.cards.keys()]).toEqual(cardIds)
    expect(Object.values(leader.sessions.sessionMetas).filter(meta => meta.imported)).toEqual([])
    expect(await memoryRepo.list()).toEqual([])
  })
})
