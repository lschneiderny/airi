import type { ImportedChat } from '@proj-airi/chat-importers'
import type { SyncedPiniaRuntime } from 'pinia-plugin-synced'

import type { MigrationPlan } from '../libs/chat-migration'
import type { MigrationBatch } from './chat-migration'

import { PiniaColada } from '@pinia/colada'
import { DEFAULT_CHARACTER_PROFILE, initialCharacterState } from '@proj-airi/stage-shared/character-state'
import { getBootProfileId, getProfileSettingValue, PROFILE_CHAT_SCOPE_ID, profileDatabaseName, resetClientStorageForTesting } from '@proj-airi/stage-shared/storage'
import { addDays, subDays } from 'date-fns'
import { createPinia, disposePinia } from 'pinia'
import { createSyncedPiniaPlugin } from 'pinia-plugin-synced'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, toRaw } from 'vue'

import { CardLedgerRepo } from '../database/repos/card-ledger.repo'
import { characterStateRepo } from '../database/repos/character-state.repo'
import { chatSessionsRepo } from '../database/repos/chat-sessions.repo'
import { memoryRepo } from '../database/repos/memory.repo'
import { recipesRepo } from '../database/repos/recipes.repo'
import { trashRepo, withTrashItemLock } from '../database/repos/trash.repo'
import { storage } from '../database/storage'
import { injectKeyPiniaSynced, syncedRoles } from '../libs/pinia/synced-context'
import { TRASH_RETENTION_DAYS } from '../libs/trash-retention'
import { endTenures, holdTenure } from '../test/leader-tenure'
import { characterStateContext, useCharacterStateStore } from './character-state'
import { useChatStore } from './chat'
import { useChatMigrationStore } from './chat-migration'
import { useCardRuntimeStore } from './chat/card-runtime'
import { useChatSessionStore } from './chat/session-store'
import { useMemoryStore } from './memory'
import { useAiriCardStore } from './modules/airi-card'
import { useRecipesStore } from './recipes'
import { useSituationStore } from './situation'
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
  const app = createApp({}).use(pinia).use(PiniaColada)
  // The cards and their timers run in the window that the coordination gives them to.
  app.provide(injectKeyPiniaSynced, runtime)
  // Every window of the app creates the chat store, because the window that speaks runs its actions.
  const chat = app.runWithContext(() => useChatStore(pinia))
  const situation = useSituationStore(pinia)
  cleanups.push(() => {
    chat.dispose()
    disposePinia(pinia)
    runtime.dispose()
  })
  const cards = useAiriCardStore(pinia)
  const characterState = useCharacterStateStore(pinia)
  holdTenure(runtime, characterState, situation)
  return {
    pinia,
    runtime,
    cards,
    characterState,
    situation,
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

/** Lets the character extract threads, with a chat of which it already read a message. */
function readThrough(window: Window, sessionIds: string[]) {
  const extractedThrough = sessionIds.map(sessionId => ({ sessionId, messageId: spoken.id }))
  localStorage.setItem('settings/situation-inner', JSON.stringify({ v: 1, threads: [], gate: null, extractedThrough, savedAtMs: Date.now() }))
  window.situation.setHostCapabilities({ unprompted: true })
}

/** The chats that thread extraction still knows. */
function readChats(): string[] {
  return JSON.parse(localStorage.getItem('settings/situation-inner')!).extractedThrough.map((entry: { sessionId: string }) => entry.sessionId)
}

/** The chats that thread extraction knows when the storage starts to delete the first chat. */
function readChatsAtFirstDeletion() {
  const known = Promise.withResolvers<string[]>()
  const deleteSession = chatSessionsRepo.deleteSession
  vi.spyOn(chatSessionsRepo, 'deleteSession').mockImplementation(async (sessionId, owner) => {
    known.resolve(readChats())
    await deleteSession(sessionId, owner)
  })
  return known.promise
}

async function memoriesOf(cardId: string) {
  return (await memoryRepo.list()).filter(entry => entry.persona === cardId).map(entry => entry.body)
}

/** The list of imports as another window of the app stores it, through a connection of its own on real storage. */
async function openStoredImports() {
  const opening = indexedDB.open(profileDatabaseName(getBootProfileId()))
  const connection = await new Promise<IDBDatabase>((resolve, reject) => {
    opening.onsuccess = () => resolve(opening.result)
    opening.onerror = () => reject(opening.error)
  })
  cleanups.push(() => connection.close())
  /** Changes the list in one transaction, which starts at the call. A window learns of it only from its next read. */
  return (change: (stored: MigrationBatch[]) => MigrationBatch[] = stored => stored, updatedAt?: number) => new Promise<MigrationBatch[]>((resolve, reject) => {
    const transaction = connection.transaction('settings', 'readwrite')
    const store = transaction.objectStore('settings')
    const reading = store.get('chat-migration.batches')
    let value: MigrationBatch[] = []
    reading.onsuccess = () => {
      value = change(reading.result.value)
      store.put({ ...reading.result, value, updatedAt: updatedAt ?? reading.result.updatedAt })
    }
    transaction.oncomplete = () => resolve(value)
    transaction.onabort = () => reject(transaction.error)
  })
}

const afterRetention = () => addDays(new Date(), TRASH_RETENTION_DAYS + 1)

async function clearStorage() {
  localStorage.clear()
  await Promise.all([characterStateRepo.clear(), memoryRepo.clear(), trashRepo.clear(), chatSessionsRepo.clear(PROFILE_CHAT_SCOPE_ID), recipesRepo.clear()])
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
    vi.restoreAllMocks()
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
  // The chats of a recycled character stay stored, so the timers of their cards still fired. A card that no list shows
  // could fetch, ask the model, and write into the storage of its recipe.
  it('stops the cards in its chats, and their timers go on after it comes back', async () => {
    // The card scripts load their WebAssembly runtime with `fetch`.
    vi.unstubAllGlobals()
    const load = globalThis.fetch
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (input, init) => String(input).includes('.wasm') ? load(input, init) : Response.json({ voices: [], recommended: {}, data: [], models: [] })))
    const { leader, settings } = await createWindows()
    cleanups.push(leader.runtime.addRole(syncedRoles.speechPlayer))
    const luna = await createLuna(leader)
    const recipes = useRecipesStore(leader.pinia)
    await recipes.add({ name: 'Timer', description: '', instructions: '', keywords: [], enabled: true, module: `export const cards = { timer: {
      view: () => ({ type: 'text', text: 'Timer' }),
      on: event => event.name === 'due' ? { update: { state: 'rang' }, report: 'Time is up.' } : { update: { state: 'armed' }, wake: { after: 1000, name: 'due' } },
    } }`, cards: [{ name: 'timer', example: { data: {}, text: 'Timer' } }] })
    const kind = `recipe/${recipes.recipes.find(recipe => recipe.name === 'Timer')!.id}/timer`
    await leader.sessions.storeMessage(luna.sessionId, { id: 'reply', role: 'assistant', content: '', slices: [{ type: 'part', id: 'part', kind, data: {}, text: '' }], tool_results: [], createdAt: 2 })
    const cardRuntime = useCardRuntimeStore(leader.pinia)
    const report = vi.fn()
    cardRuntime.onReport(report)
    // The cards run after the coordination of the windows gives them to one window.
    await vi.waitFor(() => expect(cardRuntime.timersReady).toBe(true))
    expect(await cardRuntime.dispatch({ sessionId: luna.sessionId, messageId: 'reply', partId: 'part', kind }, { name: 'press' }, 'hand')).toMatchObject({ status: 'done' })
    const state = async () => (await chatSessionsRepo.getSession(luna.sessionId))?.messages.flatMap(message => message.role === 'assistant' ? message.slices : []).map(slice => slice.type === 'part' && slice.state)

    await settings.cards.removeCard(luna.id)
    // The timer fires in the recycle bin.
    await new Promise(resolve => setTimeout(resolve, 1_300))

    expect(report).not.toHaveBeenCalled()
    expect(await state()).toEqual(['armed'])
    expect(await storage.getItem(`local:card-wakes/${PROFILE_CHAT_SCOPE_ID}`)).toMatchObject({ entries: [{ sessionId: luna.sessionId, stalled: 'character' }] })

    expect(await settings.trash.restore({ kind: 'character', itemId: luna.id })).toBe(true)

    // The timer comes back as a missed time: its event runs, and it makes up no call or report.
    await vi.waitFor(async () => expect(await state()).toEqual(['rang']))
    await vi.waitFor(() => expect(cardRuntime.timers).toMatchObject([{ name: 'due', stalled: 'missed' }]))
    expect(report).not.toHaveBeenCalled()
  })

  // ROOT CAUSE:
  // The character settings purge when they open the recycle bin. The settings window follows, and only the leader has
  // the listeners that forget the character state, so a purge there kept the state for good.
  it('is forgotten whole when the settings window purges it', async () => {
    const { leader, settings } = await createWindows()
    const luna = await createLuna(leader)
    const kept = await createLuna(leader)
    const cardRuntime = useCardRuntimeStore(leader.pinia)
    await vi.waitFor(() => expect(cardRuntime.timersReady).toBe(true))
    const recipes = useRecipesStore(leader.pinia)
    await recipes.add({ name: 'Timer', description: '', instructions: '', keywords: [], enabled: true, module: 'export const cards = {}', cards: [{ name: 'timer', example: { data: {}, text: 'Timer' } }] })
    const { id: recipeId, enabledId } = recipes.recipes.find(recipe => recipe.name === 'Timer')!
    const timer = { messageId: 'reply', partId: 'part', kind: `recipe/${recipeId}/timer`, enabledId, at: 1, stalled: 'missed' as const, text: 'private' }
    await new CardLedgerRepo().transact((ledger) => {
      ledger.entries = [
        { ...timer, name: 'chat', sessionId: luna.sessionId, characterId: luna.id },
        // The hidden chat of a background task went before, and its timer stayed.
        { ...timer, name: 'task', sessionId: 'finished-task', characterId: luna.id },
        { ...timer, name: 'kept', sessionId: kept.sessionId, characterId: kept.id },
      ]
    })
    await settings.cards.removeCard(luna.id)

    await settings.trash.purgeExpired(afterRetention())

    expect((await new CardLedgerRepo().read()).entries.map(entry => entry.name)).toEqual(['kept'])
    await vi.waitFor(() => expect(cardRuntime.timers.map(entry => entry.name)).toEqual(['kept']))
    expect(await characterStateRepo.load(luna.id)).toBeNull()
    expect(await chatSessionsRepo.getSession(luna.sessionId)).toBeNull()
    expect(await memoriesOf(luna.id)).toEqual([])
    expect(await trashRepo.list()).toEqual([])
    expect(await characterStateRepo.load(kept.id)).not.toBeNull()
    expect(await chatSessionsRepo.getSession(kept.sessionId)).not.toBeNull()
    expect(await memoriesOf(kept.id)).toHaveLength(1)
  })

  // ROOT CAUSE:
  // What the character derived from the chats went after them, in the window that speaks. A window that closed in between
  // left it for good, because a second purge finds no chat.
  it('takes along what the character derived from its chats', async () => {
    const { leader, settings } = await createWindows()
    const luna = await createLuna(leader)
    const kept = await createLuna(leader)
    readThrough(leader, [luna.sessionId, kept.sessionId])
    await settings.cards.removeCard(luna.id)
    const atFirstDeletion = readChatsAtFirstDeletion()

    await settings.trash.purgeExpired(afterRetention())

    expect(await atFirstDeletion).toEqual([kept.sessionId])
    expect(readChats()).toEqual([kept.sessionId])
  })

  it('stays in the recycle bin when the storage fails, and goes whole at the next purge', async () => {
    const { leader, settings } = await createWindows()
    const luna = await createLuna(leader)
    const secondChat = await chatWith(leader, luna.id)
    readThrough(leader, [luna.sessionId, secondChat])
    await settings.cards.removeCard(luna.id)
    vi.spyOn(chatSessionsRepo, 'deleteSession').mockRejectedValueOnce(new Error('The storage failed'))

    await settings.trash.purgeExpired(afterRetention())

    expect(await trashRepo.get('character', luna.id)).toBeDefined()
    expect(await chatSessionsRepo.getSession(luna.sessionId)).not.toBeNull()
    // A restart reads the stored index, so the next purge finds the chat that is still stored.
    expect(Object.keys((await chatSessionsRepo.getIndex(PROFILE_CHAT_SCOPE_ID))?.characters[luna.id]?.sessions ?? {})).toEqual([luna.sessionId])

    await settings.trash.purgeExpired(afterRetention())

    expect(await trashRepo.list()).toEqual([])
    expect(await chatSessionsRepo.getSession(luna.sessionId)).toBeNull()
    expect(await chatSessionsRepo.getSession(secondChat)).toBeNull()
    expect(await memoriesOf(luna.id)).toEqual([])
    await vi.waitFor(() => expect(readChats()).toEqual([]))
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

  // ROOT CAUSE:
  // The window that opened the list purged with its own copy of the cards, which can be older than the leader's. It then
  // deleted the chats, the memories, and the state of a character that the owner had just restored.
  it('keeps a restored character when the window that purges does not know yet that its card is back', async () => {
    const { leader, settings } = await createWindows()
    const luna = await createLuna(leader)
    await trashRepo.put({ kind: 'character', itemId: luna.id, name: 'Luna', deletedAt: 0, payload: structuredClone(toRaw(leader.cards.cards.get(luna.id)!)) })
    vi.spyOn(toRaw(settings.cards), 'cards', 'get').mockReturnValue(new Map())

    await settings.trash.purgeExpired()

    expect(leader.cards.cards.has(luna.id)).toBe(true)
    expect(await characterStateRepo.load(luna.id)).not.toBeNull()
    expect(await chatSessionsRepo.getSession(luna.sessionId)).not.toBeNull()
    expect(await memoriesOf(luna.id)).toHaveLength(1)
  })

  // ROOT CAUSE:
  // The purge read the time of the deletion only while it listed the items. An owner who restored the character and
  // deleted it again meanwhile lost it at once, instead of after the retention.
  it('stays when the owner deletes it again while the purge of its old record waits', async () => {
    const { leader, settings } = await createWindows()
    const luna = await createLuna(leader)
    await settings.cards.removeCard(luna.id)
    const deletedNow = (await trashRepo.get('character', luna.id))!
    await trashRepo.put({ ...deletedNow, deletedAt: 0 })
    const otherWork = Promise.withResolvers<void>()
    const held = withTrashItemLock('character', luna.id, () => otherWork.promise)

    const purge = settings.trash.purgeExpired()
    await vi.waitFor(async () => expect((await navigator.locks.query()).pending?.some(lock => lock.name?.includes(luna.id))).toBe(true))
    await trashRepo.put(deletedNow)
    otherWork.resolve()
    await Promise.all([held, purge])

    expect(await trashRepo.get('character', luna.id)).toBeDefined()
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

  // An import goes on only when the open databases stored its record.
  beforeEach(async () => {
    await resetClientStorageForTesting()
    await clearStorage()
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ voices: [], recommended: {}, data: [], models: [] })))
  })

  afterEach(async () => {
    endTenures()
    for (const cleanup of cleanups.splice(0).reverse())
      cleanup()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    await clearStorage()
  })

  it('moves the characters that it created to the recycle bin with what is their own, and keeps one with a new chat', async () => {
    const { leader, settings } = await createWindows()
    const batch = await settings.migration.run(plan, { source: 'chatgpt' })
    const [removed, talkedTo, binned] = batch.characterIds
    for (const id of batch.characterIds)
      await saveState(id)
    await leader.memory.write({ description: 'The trip', body: 'The owner went to the lake.' }, removed)
    const newChat = await chatWith(leader, talkedTo)
    await settings.cards.removeCard(binned)
    await vi.waitFor(() => expect(settings.sessions.sessionMetas[newChat]?.summary?.firstText).toBeTruthy())

    await settings.migration.remove(batch.id)

    expect([...leader.cards.cards.keys()].filter(id => batch.characterIds.includes(id))).toEqual([talkedTo])
    expect((await trashRepo.list()).map(item => item.itemId).sort()).toEqual([removed, binned].sort())
    for (const id of batch.characterIds)
      expect(await characterStateRepo.load(id)).not.toBeNull()
    expect(Object.values(leader.sessions.sessionMetas).filter(meta => batch.characterIds.includes(meta.characterId)).map(meta => meta.sessionId)).toEqual([newChat])
    expect((await memoryRepo.list()).map(entry => entry.body)).toEqual(['The owner went to the lake.'])
    expect(settings.migration.batches).toEqual([])
  })

  // ROOT CAUSE:
  // The window that ran the undo decided from its own copy of the chats, which can be older than the leader's, so the
  // character left the list although a new chat was with it.
  it('keeps a character whose new chat the window of the undo does not know yet', async () => {
    const { leader, settings } = await createWindows()
    const batch = await settings.migration.run(plan, { source: 'chatgpt' })
    const [talkedTo] = batch.characterIds
    await vi.waitFor(() => expect(Object.values(settings.sessions.sessionMetas).filter(meta => meta.imported)).toHaveLength(3))
    const before = { ...settings.sessions.sessionMetas }
    vi.spyOn(toRaw(settings.sessions), 'sessionMetas', 'get').mockReturnValue(before)
    const newChat = await chatWith(leader, talkedTo)

    await settings.migration.remove(batch.id)

    expect([...leader.cards.cards.keys()].filter(id => batch.characterIds.includes(id))).toEqual([talkedTo])
    expect((await chatSessionsRepo.getSession(newChat))?.messages).toMatchObject([{ content: spoken.content }])
  })

  it('takes a chat that starts while its character goes to the recycle bin, and a restore brings back both', async () => {
    const { leader, settings } = await createWindows()
    const batch = await settings.migration.run(plan, { source: 'chatgpt' })
    const [talkedTo] = batch.characterIds
    const put = trashRepo.put
    let newChat = ''
    vi.spyOn(trashRepo, 'put').mockImplementationOnce(async (item) => {
      newChat = await chatWith(leader, talkedTo)
      await put(item)
    })

    await settings.migration.remove(batch.id)

    expect(await trashRepo.get('character', talkedTo)).toBeDefined()
    expect(await settings.trash.restore({ kind: 'character', itemId: talkedTo })).toBe(true)
    expect(leader.cards.cards.has(talkedTo)).toBe(true)
    expect((await chatSessionsRepo.getSession(newChat))?.messages).toMatchObject([{ content: spoken.content }])
  })

  it('stays listed when the storage fails, and a second undo deletes the rest', async () => {
    const { leader, settings } = await createWindows()
    const cardIds = [...leader.cards.cards.keys()]
    const batch = await settings.migration.run(plan, { source: 'chatgpt' })
    const imported = Object.values(leader.sessions.sessionMetas).filter(meta => meta.imported).map(meta => meta.sessionId)
    vi.spyOn(chatSessionsRepo, 'deleteSession').mockRejectedValueOnce(new Error('The storage failed'))

    await expect(settings.migration.remove(batch.id)).rejects.toThrow('The storage failed')
    expect(settings.migration.batches.map(item => item.id)).toEqual([batch.id])

    await settings.migration.remove(batch.id)

    expect(settings.migration.batches).toEqual([])
    expect([...leader.cards.cards.keys()]).toEqual(cardIds)
    expect(await Promise.all(imported.map(id => chatSessionsRepo.getSession(id)))).toEqual([null, null, null])
    expect(await memoryRepo.list()).toEqual([])
  })

  // ROOT CAUSE:
  // What the characters derived from the chats went after them, so a window that closed in between left it for good.
  it('takes along what the characters derived from the imported chats', async () => {
    const { leader, settings } = await createWindows()
    const existing = leader.cards.activeCardId
    const ownChat = await chatWith(leader, existing)
    const batch = await settings.migration.run({ ...plan, existingTargetId: existing, characters: plan.characters.slice(1) }, { source: 'chatgpt' })
    const imported = Object.values(leader.sessions.sessionMetas).filter(meta => meta.imported?.batchId === batch.id).map(meta => meta.sessionId)
    expect(imported).toHaveLength(3)
    readThrough(leader, [ownChat, ...imported])
    const atFirstDeletion = readChatsAtFirstDeletion()

    await settings.migration.remove(batch.id)

    expect(await atFirstDeletion).toEqual([ownChat])
    expect(readChats()).toEqual([ownChat])
  })

  // ROOT CAUSE:
  // The undo read the record while the import still wrote. What the import added after that stayed, and its record was
  // gone, so the owner could not undo it any more.
  it.each(['after a group of chats', 'in the middle of the memories'] as const)('stops an import that still runs in another window, %s, and takes back all that it added', async (moment) => {
    const { leader, settings } = await createWindows()
    const cardIds = [...leader.cards.cards.keys()]
    let undo: Promise<void> | undefined
    const startUndo = () => undo = leader.migration.remove(settings.migration.batches[0]!.id)
    const add = memoryRepo.add
    vi.spyOn(memoryRepo, 'add').mockImplementationOnce(async (entries) => {
      if (moment === 'in the middle of the memories') {
        await vi.waitFor(() => expect(leader.migration.batches[0]?.memoryIds).toHaveLength(1))
        startUndo()
        // Without the lock, the undo ends here, before the memories are stored.
        await Promise.race([undo, vi.waitFor(async () => expect((await navigator.locks.query()).pending?.some(lock => lock.name?.startsWith('airi:chat-import:'))).toBe(true))])
      }
      await add(entries)
    })

    await expect(settings.migration.run(plan, { source: 'chatgpt' }, ({ done }) => {
      if (moment === 'after a group of chats' && done === 1)
        startUndo()
    })).rejects.toThrow('deleted while it ran')
    await undo

    expect(leader.migration.batches).toEqual([])
    await vi.waitFor(() => expect(settings.migration.batches).toEqual([]))
    expect([...leader.cards.cards.keys()]).toEqual(cardIds)
    expect(Object.values(leader.sessions.sessionMetas).filter(meta => meta.imported)).toEqual([])
    expect(await memoryRepo.list()).toEqual([])
  })

  // ROOT CAUSE:
  // The undo read the record from the copy of its window, which follows a deletion in another window only after an event.
  // It then stored a record of each deleted memory again.
  it('writes nothing for an import whose record another window just deleted', async () => {
    const changeElsewhere = await openStoredImports()
    const { settings } = await createWindows()
    const batch = await settings.migration.run(plan, { source: 'chatgpt' })
    await changeElsewhere(() => [])
    expect(settings.migration.batches).toHaveLength(1)
    const removeMemories = vi.spyOn(memoryRepo, 'remove')

    await settings.migration.remove(batch.id)

    expect(removeMemories).not.toHaveBeenCalled()
  })

  // ROOT CAUSE:
  // Each window wrote the whole list of imports from its own copy, which follows another window only after an event. An
  // import or an undo erased the record that another window had just written, so the owner could not undo that import.
  it('keeps the record that another window writes while an import runs, and while its undo runs', async () => {
    const changeElsewhere = await openStoredImports()
    const { settings } = await createWindows()
    const listed = async () => (await changeElsewhere()).map(item => item.id)
    const recordElsewhere = (id: string) => changeElsewhere(stored => [...stored, { id, source: 'claude', importedAt: 1, characterIds: ['luna'], memoryIds: [] }])

    let recorded: Promise<unknown> | undefined
    const batch = await settings.migration.run(plan, { source: 'chatgpt' }, ({ done }) => {
      if (done === 1)
        recorded = recordElsewhere('elsewhere')
    })
    await recorded
    expect((await listed()).sort()).toEqual([batch.id, 'elsewhere'].sort())

    await recordElsewhere('later')
    await settings.migration.remove(batch.id)
    expect(await listed()).toEqual(['elsewhere', 'later'])
  })

  // ROOT CAUSE:
  // The record named a character only after the leader had created it. When the window of the import closed before the
  // answer, the undo left the character behind.
  it('records each character before the leader creates it', async () => {
    const { settings } = await createWindows()
    const cards = toRaw(settings.cards)
    const addCard = cards.addCard
    const recorded: string[][] = []
    vi.spyOn(cards, 'addCard').mockImplementation(async (...args) => {
      recorded.push([...getProfileSettingValue<MigrationBatch[]>('chat-migration.batches')![0]!.characterIds])
      return await addCard(...args)
    })

    const { characterIds } = await settings.migration.run(plan, { source: 'chatgpt' })

    expect(recorded).toEqual([characterIds.slice(0, 1), characterIds.slice(0, 2), characterIds])
  })

  // ROOT CAUSE:
  // The storage engine logs a failed write of a setting and goes on. The import created a character that no stored
  // record named, so an undo could not find it.
  it.each([['its first record', 1], ['the record that names its first character', 2]])('creates nothing when the storage fails at %s', async (_record, failing) => {
    const { leader, settings } = await createWindows()
    const cardIds = [...leader.cards.cards.keys()]
    let writes = 0
    const put = IDBObjectStore.prototype.put
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value, key) {
      if (value.key === 'chat-migration.batches' && ++writes === failing)
        throw new DOMException('The storage is full', 'QuotaExceededError')
      return put.call(this, value, key)
    })

    await expect(settings.migration.run(plan, { source: 'chatgpt' })).rejects.toThrow('The storage is full')

    expect([...leader.cards.cards.keys()]).toEqual(cardIds)
    expect(Object.values(leader.sessions.sessionMetas).filter(meta => meta.imported)).toEqual([])
    expect(await memoryRepo.list()).toEqual([])
  })

  // ROOT CAUSE:
  // The storage engine drops a write that is older than the stored version. The clock of the device can go back, and
  // the list then never named the import.
  it('records an import when the stored list has a later time than the clock of the device', async () => {
    const changeElsewhere = await openStoredImports()
    const { settings } = await createWindows()
    const first = await settings.migration.run(plan, { source: 'chatgpt' })
    await changeElsewhere(stored => stored, addDays(new Date(), 1).getTime())

    const second = await settings.migration.run({ characters: [], chats: [], memories: [] }, { source: 'claude' })

    expect(await changeElsewhere()).toEqual([first, second])
    expect(settings.migration.batches.map(batch => batch.id).sort()).toEqual([first.id, second.id].sort())
  })
})
