import type { GenerationProvider } from '@proj-airi/provider-inference'
import type { ChatRequestInput } from '@proj-airi/stage-shared/chat-request'
import type { TerminalNotice } from '@proj-airi/stage-shared/terminal-approval'
import type { ChatSendPayload } from '@proj-airi/stage-ui/stores/chat'
import type { Recipe } from '@proj-airi/stage-ui/stores/recipes'
import type { ExecutableTool } from '@xsai/text'

import { defineInvoke } from '@moeru/eventa'
import { PiniaColada } from '@pinia/colada'
import { useElectronEventaContext } from '@proj-airi/electron-vueuse'
import { PROFILE_CHAT_SCOPE_ID, seedCachedCharacters, seedProfileSetting } from '@proj-airi/stage-shared/storage'
import { storage as database } from '@proj-airi/stage-ui/database/storage'
import { LeaderTenure } from '@proj-airi/stage-ui/libs/pinia/leader-tenure'
import { setupSynced } from '@proj-airi/stage-ui/libs/pinia/setup-synced'
import { createChatSessionsImportAdapter } from '@proj-airi/stage-ui/services/data-transfer/chat-sessions'
import { useLLM } from '@proj-airi/stage-ui/stores/ai/chat-llm/llm'
import { useLlmToolsStore } from '@proj-airi/stage-ui/stores/ai/chat-llm/tools'
import { useChatStore } from '@proj-airi/stage-ui/stores/chat'
import { useCardRuntimeStore } from '@proj-airi/stage-ui/stores/chat/card-runtime'
import { useChatSessionStore } from '@proj-airi/stage-ui/stores/chat/session-store'
import { useAiriCardStore } from '@proj-airi/stage-ui/stores/modules/airi-card'
import { useConsciousnessStore } from '@proj-airi/stage-ui/stores/modules/consciousness'
import { useProviderStore } from '@proj-airi/stage-ui/stores/providers/provider'
import { useRecipeStorageStore } from '@proj-airi/stage-ui/stores/recipe-storage'
import { useRecipesStore } from '@proj-airi/stage-ui/stores/recipes'
import { useSituationStore } from '@proj-airi/stage-ui/stores/situation'
import { chat as chatModel } from '@xsai/text-chat'
import { createPinia, disposePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { render } from 'vitest-browser-vue'
import { defineComponent, h } from 'vue'
import { createI18n } from 'vue-i18n'

import { terminalOutcomeNotice } from '../../../shared/eventa/terminal-approval'
import { useTamagotchiMcpToolsStore } from './mcp'

const registerRequest = vi.hoisted(() => vi.fn(async (_input: ChatRequestInput) => ({})))

// The IPC to Main is the boundary. The requests that arrive there are what Main reads the origin from.
vi.mock('@proj-airi/electron-vueuse', async () => {
  const { createContext } = await import('@moeru/eventa')
  const { shallowRef } = await import('vue')
  const context = shallowRef(createContext())
  return {
    useElectronEventaContext: () => context,
    useElectronEventaInvoke: (event: { receiveEvent?: { id?: string } }) => event.receiveEvent?.id === 'eventa:invoke:chat-request:register-receive'
      ? registerRequest
      : vi.fn(async () => ({})),
  }
})

type NoticeRequest = Parameters<ReturnType<typeof useSituationStore>['requestNotice']>[0]

const provider: GenerationProvider = { generation: model => ({ protocol: 'chat-completions', model: chatModel({ model, baseURL: 'https://example.com/' }), config: { model, baseURL: 'https://example.com/' } }) }

/** The tools that a request offers, for a test that calls them in place of the model. */
async function executableToolsOf(options: Parameters<ReturnType<typeof useLLM>['stream']>[3]) {
  const tools = typeof options?.tools === 'function' ? await options.tools() : options?.tools
  return tools as ExecutableTool[]
}

/** Mounts the real chat, recipe, and MCP stores of the leader. */
async function setup() {
  const modules = { consciousness: { provider: 'openai', model: 'test-model' }, vision: { provider: '', model: '' }, speech: { provider: '', model: '', voice_id: '' } }
  seedCachedCharacters([['default', { name: 'Character', version: '1.0', extensions: { airi: { agents: {}, modules } } }]])
  seedProfileSetting('card.legacy-module-defaults', modules)
  const pinia = createPinia()
  // The cards and their timers run only in a window that the coordination of the windows gives them to.
  const profileId = crypto.randomUUID()
  const synced = setupSynced({ profileId, leadership: 'leader-only' })
  pinia.use(synced.pinia)
  const view = render(defineComponent({ setup() {
    useTamagotchiMcpToolsStore()
    return () => h('div')
  } }), { global: { plugins: [synced.vue, pinia, PiniaColada, createI18n({ legacy: false, locale: 'en', messages: { en: {} }, missingWarn: false, fallbackWarn: false })] } })
  const chat = useChatStore(pinia)
  const sessions = useChatSessionStore(pinia)
  const situation = useSituationStore(pinia)
  const recipes = useRecipesStore(pinia)
  // A card report is announced only in a session of the character on stage.
  // The cards run after the characters are read.
  await useAiriCardStore(pinia).initialize()
  useAiriCardStore(pinia).activeCardId = 'default'
  await sessions.initialize()
  // Sessions persist across the tests of this file, so each test talks in a session of its own.
  const sessionId = await sessions.createSession('default')
  vi.spyOn(useConsciousnessStore(pinia), 'getChatProviderInstance').mockResolvedValue(provider)
  vi.spyOn(useLLM(pinia), 'stream').mockImplementation(async (_model, _provider, _context, options) => {
    await options?.onStreamEvent?.({ type: 'text-delta', text: 'Fine.' })
    await options?.onStreamEvent?.({ type: 'finish' })
  })

  const tenure = new LeaderTenure({
    onLeadershipChange: (listener) => {
      listener(true)
      return () => {}
    },
  }, [situation])
  situation.setHostCapabilities({ unprompted: true })
  // Stands in for the mind: it holds each notice until the test admits it.
  const waiting: NoticeRequest[] = []
  const disconnect = situation.connect((stimulus) => {
    if (stimulus.kind === 'notice-request')
      waiting.push(stimulus.request)
  })
  const cards = useCardRuntimeStore(pinia)
  let running = 0
  cards.$onAction(({ after, onError }) => {
    running += 1
    const end = () => {
      running -= 1
    }
    after(end)
    onError(end)
  })
  onTestFinished(async () => {
    // An event of a card can run after the last assertion. It ends before the window that runs the cards goes away.
    await cards.resetState()
    await vi.waitFor(() => expect(running).toBe(0))
    await recipes.resetState()
    disconnect()
    tenure.dispose()
    chat.dispose()
    view.unmount()
    disposePinia(pinia)
  })

  /** Admits the oldest waiting notice, as the mind does once pacing allows it, and waits for its turn to end. */
  async function admit() {
    // The wake of a card fires after a second at the earliest.
    await vi.waitFor(() => expect(waiting).not.toHaveLength(0), { timeout: 5_000 })
    const request = waiting.shift()!
    await situation.speak(request.turnId, { kind: 'notice', request })
    await vi.waitFor(() => expect(chat.activeTurns).toHaveLength(0))
    return request.turnId
  }

  /** Main reports the end of a command that a turn prepared, and names the card of its request. */
  function settle(turnId: string, card?: TerminalNotice['card']) {
    return defineInvoke(useElectronEventaContext().value, terminalOutcomeNotice)({
      actionId: `action-${turnId}`,
      requestId: 'request',
      sessionId,
      turnId,
      toolCallId: 'call',
      status: 'executed',
      command: 'date',
      effectiveCwd: '/fixture',
      ...(card ? { card } : {}),
    })
  }

  return { pinia, profileId, chat, sessions, recipes, sessionId, waiting, admit, settle }
}

const card = { source: 'card:Chess', recipeId: 'user:chess' }
const cardOrigin = { kind: 'card', recipeId: 'user:chess' }

function requestOf(turnId: string) {
  return registerRequest.mock.calls.map(([input]) => input).find(input => input.turnId === turnId)
}

beforeEach(() => {
  registerRequest.mockClear()
})

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

// A script writes the text of these turns, and Full and Auto stand for the owner. Main asks for each action of a request
// whose origin is a card, so a request without that origin would run the script's wish under the mode of the session.
describe('request origin of a turn that a card started', () => {
  it('names the card of a report after the report waited for the mind', async () => {
    const { pinia, chat, sessions, recipes, sessionId, waiting, admit } = await setup()
    await recipes.add({ name: 'Chess', description: '', instructions: 'Play.', keywords: [], enabled: true })
    await recipes.add({ name: 'Other', description: '', instructions: 'Clean up.', keywords: [], enabled: true })
    const other = recipes.recipes.find(entry => entry.name === 'Other')!
    const recipe = recipes.recipes.find(entry => entry.name === 'Chess')!
    void chat.notifyConversation(sessionId, { source: 'card:Chess', text: 'White won.', messageId: 'report', sentByCard: { source: 'card:Chess', recipeId: recipe.id } }, { waitForCompletion: false })

    await vi.waitFor(() => expect(waiting).toHaveLength(1))
    expect(sessions.getSessionMessages(sessionId).map(message => message.id)).toEqual(['report'])
    expect(registerRequest).not.toHaveBeenCalled()

    // The owner can let the cards of the recipe keep the mode of a lane. The turn reads that when it starts.
    await recipes.update(recipe.id, { name: 'Chess', description: '', instructions: 'Play.', keywords: [], keepsSessionMode: ['terminal'] }, undefined)
    let used: unknown
    vi.mocked(useLLM(pinia).stream).mockImplementationOnce(async (_model, _provider, _context, options) => {
      const useRecipe = (await executableToolsOf(options)).find(tool => tool.name === 'builtIn_useRecipe')
      used = await Promise.resolve(useRecipe?.execute({ recipe: other.id, task: '' }, { callId: 'use' })).catch((error: Error) => error.message)
      await options?.onStreamEvent?.({ type: 'text-delta', text: 'Fine.' })
      await options?.onStreamEvent?.({ type: 'finish' })
    })
    await admit()
    expect(requestOf('report')?.origin).toEqual({ kind: 'card', recipeId: recipe.id, keeps: ['terminal'] })
    // ROOT CAUSE:
    // The recipe tool of an admitted report did not know the card, so a turn with the grant could read another recipe.
    expect(JSON.stringify(used)).not.toContain('Clean up.')
  })

  it('names the card when the owner presses it, and when the owner retries that turn', async () => {
    const { chat, sessions, sessionId } = await setup()
    await chat.send({ sessionId, text: 'Clean up.', messageId: 'press', sentByCard: card })
    expect(requestOf('press')?.origin).toEqual(cardOrigin)

    registerRequest.mockClear()
    await chat.retry({ sessionId, index: sessions.getSessionMessages(sessionId).length - 1 })
    expect(registerRequest.mock.calls.map(([input]) => input.origin)).toEqual([cardOrigin])
  })

  it('names the card of a terminal result that continues the turn, and of the next result in the chain', async () => {
    const { chat, sessionId, admit, settle } = await setup()
    await chat.send({ sessionId, text: 'Clean up.', messageId: 'press', sentByCard: card })
    await settle('press', { recipeId: card.recipeId })
    const first = await admit()
    expect(requestOf(first)?.origin).toEqual(cardOrigin)

    await settle(first, { recipeId: card.recipeId })
    expect(requestOf(await admit())?.origin).toEqual(cardOrigin)
  })

  // ROOT CAUSE:
  // The result found its card only through the message that started the turn. After the owner cleared or retried the
  // chat, that message was gone, and the result ran with the mode of the session. Main now names the card.
  it('names the card of a terminal result whose first message is gone', async () => {
    const { chat, sessionId, admit, settle } = await setup()
    await chat.send({ sessionId, text: 'Clean up.', messageId: 'press', sentByCard: card })
    await chat.cleanup(sessionId)
    await settle('press', { recipeId: card.recipeId })
    expect(requestOf(await admit())?.origin).toEqual(cardOrigin)
  })

  // ROOT CAUSE:
  // The run of the task did not carry the card, so only the turn of its result asked.
  it('names the card of a background task that the card started, and of its result', async () => {
    const { chat, sessions, recipes, sessionId, admit } = await setup()
    await recipes.add({ name: 'Tidy', description: '', instructions: 'Tidy up.', keywords: ['tidy'], background: true, enabled: true })
    await chat.send({ sessionId, text: '/tidy', messageId: 'press', sentByCard: card })

    const result = await admit()
    const task = Object.values(sessions.sessionMetas).find(meta => meta.parentSessionId === sessionId)!
    expect(registerRequest.mock.calls.map(([input]) => input).find(input => input.sessionId === task.sessionId)?.origin).toEqual({ ...cardOrigin, mixed: true })
    expect(requestOf(result)?.origin).toEqual({ ...cardOrigin, mixed: true })
  })

  // ROOT CAUSE:
  // The use-recipe tool looked for the card in the message that started the turn when the model called it. After the
  // owner deleted that message during the turn, the task and the turn of its result used the mode of the session.
  it('names the card of a task that the model starts after the message of the card is gone', async () => {
    const { pinia, chat, sessions, recipes, sessionId, admit } = await setup()
    await recipes.add({ name: 'Tidy', description: '', instructions: 'Tidy up.', keywords: [], background: true, enabled: true })
    vi.mocked(useLLM(pinia).stream).mockImplementationOnce(async (_model, _provider, _context, options) => {
      const tools = await executableToolsOf(options)
      await sessions.replaceSessionHistory(sessionId, sessions.getSessionMessages(sessionId).filter(message => message.id !== 'press'))
      const useRecipe = tools.find(tool => tool.name === 'builtIn_useRecipe')!
      await useRecipe.execute({ recipe: recipes.recipes.find(recipe => recipe.name === 'Tidy')!.id, task: 'Tidy the desk.' }, { callId: 'call' })
      await options?.onStreamEvent?.({ type: 'text-delta', text: 'On it.' })
      await options?.onStreamEvent?.({ type: 'finish' })
    })
    await chat.send({ sessionId, text: 'Clean up.', messageId: 'press', sentByCard: card })

    const result = await admit()
    const task = Object.values(sessions.sessionMetas).find(meta => meta.parentSessionId === sessionId)!
    expect(registerRequest.mock.calls.map(([input]) => input).find(input => input.sessionId === task.sessionId)?.origin).toEqual({ ...cardOrigin, mixed: true })
    expect(requestOf(result)?.origin).toEqual({ ...cardOrigin, mixed: true })
  })

  // ROOT CAUSE:
  // A rerun looked for its card in the messages around the reply. After the owner deleted the message that started the
  // turn, an earlier message of the owner took its place, and the rerun used the mode of the session.
  it('names the card when a tool call of its turn runs again, from the reply alone', async () => {
    const { pinia, chat, sessions, sessionId } = await setup()
    useLlmToolsStore(pinia).addTools({ id: 'mcp:fixture', name: 'fixture', inputSchema: { schema: { type: 'object', properties: {} } }, execute: async () => 'ok' })
    vi.mocked(useLLM(pinia).stream).mockImplementation(async (_model, _provider, _context, options) => {
      await options?.onStreamEvent?.({ type: 'tool-call', toolCallId: 'call', toolCallType: 'function', toolName: 'fixture', args: '{}' })
      await options?.onStreamEvent?.({ type: 'tool-result', toolCallId: 'call', result: 'ok' })
      await options?.onStreamEvent?.({ type: 'finish' })
    })
    /** The origins that the reruns of the newest reply register, after the message that started its turn was deleted. */
    async function rerunWithoutSource(sourceId: string) {
      await sessions.replaceSessionHistory(sessionId, sessions.getSessionMessages(sessionId).filter(message => message.id !== sourceId))
      registerRequest.mockClear()
      const reply = sessions.getSessionMessages(sessionId).findLast(message => message.role === 'assistant')!
      await chat.rerunToolCall({ sessionId, messageId: reply.id, toolCallId: 'call', toolName: 'fixture', args: '{}' })
      return registerRequest.mock.calls.map(([input]) => input.origin)
    }

    await chat.send({ sessionId, text: 'Hello.', messageId: 'typed' })
    await chat.send({ sessionId, text: 'Clean up.', messageId: 'press', sentByCard: card })
    // The reply of a retry is a new message, so it needs its card too.
    await chat.retry({ sessionId, index: sessions.getSessionMessages(sessionId).length - 1 })
    const retried = sessions.getSessionMessages(sessionId).findLast(message => message.role === 'user')!
    expect(await rerunWithoutSource(retried.id!)).toEqual([cardOrigin])

    const adapter = createChatSessionsImportAdapter()
    const file = new File([JSON.stringify(await sessions.exportSessions())], 'chats.json')
    await adapter.apply(await adapter.validate(await adapter.decode(file)))
    expect(await rerunWithoutSource('none')).toEqual([cardOrigin])

    await chat.send({ sessionId, text: 'Now you.', messageId: 'typed-later' })
    expect(await rerunWithoutSource('typed-later')).toEqual([undefined])
  })

  /** A card that sets a wake for `arm` and reports when it fires. `press` sends a message of the owner. */
  const boardModule = `export const cards = { board: {
    view: () => h('p', {}, 'Board'),
    on: event => event.name === 'arm'
      ? { update: { state: { armed: true } }, wake: { after: 1000, name: 'due' } }
      : event.name === 'due' ? { report: 'Time is up.', end: true } : { update: { state: { pressed: true } }, send: 'Clean up.' },
  } }`

  /** Adds the recipe Timer, whose cards keep the mode of the session for commands, and the calls of its card tools. */
  async function setupTimer(module = boardModule, keepsSessionMode: Recipe['keepsSessionMode'] = ['terminal'], permissions: Recipe['permissions'] = []) {
    const context = await setup()
    const { pinia, recipes, sessions, sessionId, chat } = context
    const fields = { name: 'Timer', description: '', instructions: 'Count.', keywords: [], module, cards: [{ name: 'board', example: { data: {}, text: 'Board' } }] }
    await recipes.add({ ...fields, permissions, enabled: true })
    const { id } = recipes.recipes.find(recipe => recipe.name === 'Timer')!
    const grant = (lanes: Recipe['keepsSessionMode']) => recipes.update(id, { ...fields, keepsSessionMode: lanes }, module)
    await grant(keepsSessionMode)
    const kind = `recipe/${id}/board`

    /** Runs a turn in which the model calls the card tools in order. */
    async function turn(sentByCard: ChatSendPayload['sentByCard'], calls: Array<['builtIn_showPart' | 'builtIn_cardEvent', Record<string, unknown>]>) {
      vi.mocked(useLLM(pinia).stream).mockImplementationOnce(async (_model, _provider, _context, options) => {
        const tools = await executableToolsOf(options)
        for (const [index, [toolName, input]] of calls.entries()) {
          const toolCallId = `call-${index}`
          const args = JSON.stringify(input)
          await options?.onStreamEvent?.({ type: 'tool-call', toolCallId, toolCallType: 'function', toolName, args })
          const result = await tools.find(tool => tool.name === toolName)!.execute(input, { callId: toolCallId })
          await options?.onStreamEvent?.({ type: 'tool-result', toolCallId, result: String(result) })
        }
        await options?.onStreamEvent?.({ type: 'text-delta', text: 'Fine.' })
        await options?.onStreamEvent?.({ type: 'finish' })
      })
      await chat.send({ sessionId, text: 'Go.', ...(sentByCard ? { sentByCard } : {}) })
    }
    /** The part of the card, as the database holds it for the next start. */
    async function storedPart() {
      const { messages } = (await sessions.exportSessions()).sessions[sessionId]!
      return messages.flatMap(message => message.role === 'assistant' ? message.slices : []).find(slice => slice.type === 'part')
    }
    return { ...context, kind, fields, grant, turn, storedPart, timer: { source: 'card:Timer', recipeId: id } }
  }

  // Nobody pressed the card when its timer fires, so the line that she wrote for it waits for her mind like a report.
  it('brings the line that a timer led to before her mind once, with two windows and the chat of another character open', async () => {
    const module = `export const cards = { board: {
      view: () => h('p', {}, 'Board'),
      on: event => event.name === 'arm'
        ? { wake: { after: 1000, name: 'due' } }
        : event.name === 'due' ? { act: { emotion: 'happy' }, ask: { prompt: 'Say that time is up.' } } : { act: { emotion: 'happy' } },
    } }`
    const context = await setupTimer(module, ['terminal'], [{ kind: 'model', purpose: 'Say when time is up.', allowed: true }])
    const { pinia, profileId, sessions, sessionId, kind, turn, timer, waiting, admit } = context
    vi.spyOn(useProviderStore(pinia), 'getChatProviderInstance').mockResolvedValue(provider)
    const guestId = await useAiriCardStore(pinia).addCard({ name: 'Guest', version: '1.0' }, 'scratch')

    // The second window follows the first one, and both show the chat of the guest.
    const synced = setupSynced({ profileId, leadership: 'follower-only' })
    const second = createPinia()
    second.use(synced.pinia)
    const view = render(defineComponent({ setup() {
      useTamagotchiMcpToolsStore()
      return () => h('div')
    } }), { global: { plugins: [synced.vue, second, PiniaColada, createI18n({ legacy: false, locale: 'en', messages: { en: {} }, missingWarn: false, fallbackWarn: false })] } })
    onTestFinished(() => {
      useChatStore(second).dispose()
      view.unmount()
      disposePinia(second)
    })
    await useChatSessionStore(second).initialize()
    const guestSessionId = await sessions.createSession(guestId)
    const played = vi.fn()
    const requested = vi.spyOn(useSituationStore(pinia), 'requestNotice')
    const requestedInSecond = vi.spyOn(useSituationStore(second), 'requestNotice')
    useCardRuntimeStore(pinia).onAct(played)
    useCardRuntimeStore(second).onAct(played)

    await turn(undefined, [
      ['builtIn_showPart', { kind, data: '{}', text: 'Board' }],
      ['builtIn_cardEvent', { kind, name: 'arm', value: null, part: null }],
    ])
    vi.mocked(useLLM(pinia).stream).mockImplementationOnce(async (_model, _provider, _context, options) => {
      await options?.onStreamEvent?.({ type: 'text-delta', text: '{"line":"Time is up!"}' })
      await options?.onStreamEvent?.({ type: 'finish' })
    })
    await vi.waitFor(() => expect(waiting).toHaveLength(1), { timeout: 5_000 })

    expect(sessions.activeSessionId).toBe(guestSessionId)
    expect(waiting).toMatchObject([{ sessionId, characterId: 'default', source: 'card:Timer' }])
    expect(requestOf(await admit())?.origin).toEqual({ kind: 'card', recipeId: timer.recipeId, keeps: ['terminal'] })
    expect(sessions.getSessionMessages(sessionId).filter(message => message.role === 'user' && message.notice)).toMatchObject([{ content: 'Time is up!', notice: { source: 'card:Timer' } }])
    expect(sessions.getSessionMessages(guestSessionId)).toEqual([])
    expect(requested).toHaveBeenCalledOnce()
    expect(requestedInSecond).not.toHaveBeenCalled()
    expect(played).not.toHaveBeenCalled()
  })

  // ROOT CAUSE:
  // A turn that a card of one recipe started could show a card of another recipe, or send it an event. The later report
  // of that card named only its own recipe, so it ran with a grant that the owner gave for other work.
  it('keeps no lane for the report of a card that a turn of another recipe sent an event', async () => {
    const { pinia, kind, turn, storedPart, timer, admit } = await setupTimer()
    await turn(undefined, [['builtIn_showPart', { kind, data: '{}', text: 'Board' }]])
    expect(await storedPart()).not.toHaveProperty('mixed')

    await turn(card, [['builtIn_cardEvent', { kind, name: 'arm', value: null, part: null }]])
    expect(await storedPart()).toMatchObject({ mixed: true })
    expect(useCardRuntimeStore(pinia).timers).toMatchObject([{ name: 'due', mixed: true }])
    expect(requestOf(await admit())?.origin).toEqual({ kind: 'card', recipeId: timer.recipeId, mixed: true })
  })

  it.each([
    { by: 'the owner', sender: () => undefined, mixed: false },
    { by: 'a card of its own recipe', sender: (own: NonNullable<ChatSendPayload['sentByCard']>) => own, mixed: false },
    { by: 'a marked card of its own recipe', sender: (own: NonNullable<ChatSendPayload['sentByCard']>) => ({ ...own, mixed: true as const }), mixed: true },
    { by: 'a card of another recipe', sender: () => card, mixed: true },
  ])('marks the report of a card that a turn of $by showed: $mixed', async ({ sender, mixed }) => {
    const { kind, turn, storedPart, timer, admit } = await setupTimer()
    await turn(sender(timer), [
      ['builtIn_showPart', { kind, data: '{}', text: 'Board' }],
      ['builtIn_cardEvent', { kind, name: 'arm', value: null, part: null }],
    ])
    expect((await storedPart())).toEqual(mixed ? expect.objectContaining({ mixed: true }) : expect.not.objectContaining({ mixed: true }))
    expect(requestOf(await admit())?.origin).toEqual({ kind: 'card', recipeId: timer.recipeId, ...(mixed ? { mixed: true } : { keeps: ['terminal'] }) })
  })

  it('keeps the mark through a press of the card, its message, and a terminal result', async () => {
    const { pinia, chat, sessions, sessionId, kind, turn, storedPart, timer, admit, settle } = await setupTimer()
    await turn(card, [['builtIn_showPart', { kind, data: '{}', text: 'Board' }]])
    const reply = sessions.getSessionMessages(sessionId).findLast(message => message.role === 'assistant')!
    const { id: partId } = (await storedPart())!
    const pressed = await useCardRuntimeStore(pinia).dispatch({ sessionId, messageId: reply.id!, partId, kind }, { name: 'press' }, 'hand')
    expect(pressed).toMatchObject({ status: 'done', hand: { send: 'Clean up.', mixed: true } })
    expect(await storedPart()).toMatchObject({ state: { pressed: true }, mixed: true })

    const origin = { kind: 'card', recipeId: timer.recipeId, mixed: true }
    await chat.send({ sessionId, text: 'Clean up.', messageId: 'press', sentByCard: { ...timer, mixed: true } })
    expect(requestOf('press')?.origin).toEqual(origin)
    await settle('press', { recipeId: timer.recipeId, mixed: true })
    expect(requestOf(await admit())?.origin).toEqual(origin)
  })

  /** A card that keeps its value in the storage of its recipe for `keep`, and reads it from there for `tell` and `press`. */
  const notesModule = `export const storage = { version: 1 }
  export const cards = { board: {
    view: () => h('p', {}, 'Notes'),
    on: (event, data, state, stored) => {
      if (event.name === 'show')
        return { update: { state: {}, text: 'Kept: ' + stored } }
      if (event.name === 'fail')
        throw new Error('Kept: ' + stored)
      if (event.name === 'keep')
        return { store: event.value }
      return event.name === 'tell' ? { report: 'Kept: ' + stored } : { store: 'Mine.', send: 'Kept: ' + stored }
    },
  } }
  export const tools = { recall: { description: 'Reads the note.', run: (input, stored) => 'Kept: ' + stored } }`

  /** Shows two cards of the recipe Timer in turns of the owner, then lets a turn of `sender` store a value through the first. */
  async function keepThroughFirstCard(sender: ChatSendPayload['sentByCard'], module = notesModule) {
    const context = await setupTimer(module)
    const { pinia, sessions, sessionId, kind, turn, timer } = context
    const cards = useCardRuntimeStore(pinia)
    const storage = useRecipeStorageStore(pinia)

    /** Shows a new card in a turn of the owner, and returns how to send it an event and how to read its stored part. */
    async function show() {
      await turn(undefined, [['builtIn_showPart', { kind, data: '{}', text: 'Notes' }]])
      const messageId = sessions.getSessionMessages(sessionId).findLast(message => message.role === 'assistant')!.id!
      async function part() {
        const { messages } = (await sessions.exportSessions()).sessions[sessionId]!
        return messages.flatMap(message => message.id === messageId && message.role === 'assistant' ? message.slices : []).find(slice => slice.type === 'part')!
      }
      const { id: partId } = await part()
      return { part, partId, dispatch: (name: string, value?: string) => cards.dispatch({ sessionId, messageId, partId, kind }, { name, value }, 'hand') }
    }
    const first = await show()
    await turn(sender, [['builtIn_cardEvent', { kind, name: 'keep', value: '"Clean up."', part: first.partId }]])
    await vi.waitFor(async () => expect(await storage.load(timer.recipeId, PROFILE_CHAT_SCOPE_ID)).toMatchObject({ value: 'Clean up.' }))
    return { ...context, storage, first, show, second: await show() }
  }

  // ROOT CAUSE:
  // The storage of a recipe is one value for all of its cards. A card with the mark could store the work of another
  // recipe, and a card without the mark read it there and reported it with the grant of the owner.
  it('keeps no lane for the report of a card that reads what a marked card stored', async () => {
    const { storage, timer, second, admit } = await keepThroughFirstCard(card)
    expect(await storage.load(timer.recipeId, PROFILE_CHAT_SCOPE_ID)).toMatchObject({ mixed: true })
    expect(await second.part()).not.toHaveProperty('mixed')

    // The event that reads the storage first is also the one that reports.
    await second.dispatch('tell')
    expect(requestOf(await admit())?.origin).toEqual({ kind: 'card', recipeId: timer.recipeId, mixed: true })
    expect(await second.part()).toMatchObject({ mixed: true })
  })

  it('keeps the grant for the report of a card that reads what a card of its own recipe stored', async () => {
    const { storage, timer, second, admit } = await keepThroughFirstCard(undefined)
    expect(await storage.load(timer.recipeId, PROFILE_CHAT_SCOPE_ID)).not.toHaveProperty('mixed')
    await second.dispatch('tell')
    expect(requestOf(await admit())?.origin).toEqual({ kind: 'card', recipeId: timer.recipeId, keeps: ['terminal'] })
    expect(await second.part()).not.toHaveProperty('mixed')
  })

  /** Runs a turn in which the model calls one tool, and returns its result and the tools that the turn offered. */
  async function callIn(context: Awaited<ReturnType<typeof setupTimer>>, sentByCard: ChatSendPayload['sentByCard'], isTool: (name: string) => boolean, input: Record<string, unknown> = {}, text = 'Go.') {
    let offered: Array<{ name: string, description?: string }> = []
    let result: unknown
    vi.mocked(useLLM(context.pinia).stream).mockImplementationOnce(async (_model, _provider, _context, options) => {
      const tools = await executableToolsOf(options)
      offered = tools
      result = await Promise.resolve(tools.find(tool => isTool(tool.name))?.execute(input, { callId: 'call' })).catch((error: Error) => error.message)
      await options?.onStreamEvent?.({ type: 'text-delta', text: 'Fine.' })
      await options?.onStreamEvent?.({ type: 'finish' })
    })
    await context.chat.send({ sessionId: context.sessionId, text, ...(sentByCard ? { sentByCard } : {}) })
    return { offered, result }
  }
  const isRecall = (name: string) => name.endsWith('_recall')

  // ROOT CAUSE:
  // A turn that a card started acts with the grant that the owner gave for the work of one recipe. A tool or a card of
  // the recipe could give that turn the work that another recipe stored, and the turn acted on it with the grant.
  describe('what a turn reads from storage and cards that the work of another recipe reached', () => {
    const readers = [
      { by: 'the owner', sender: () => undefined, reads: true },
      { by: 'a card with the grant', sender: (own: typeof card) => own, reads: false },
      { by: 'a marked card, which asks on every lane', sender: (own: typeof card) => ({ ...own, mixed: true as const }), reads: true },
      { by: 'a card without a grant, which asks on every lane', sender: () => card, reads: true },
    ]

    it.each(readers)('in a turn of $by: $reads', async ({ sender, reads }) => {
      const context = await keepThroughFirstCard(card)
      const { kind, second, timer } = context
      const recalled = await callIn(context, sender(timer), isRecall)
      expect(recalled.result).toEqual(reads ? JSON.stringify({ result: 'Kept: Clean up.' }) : expect.stringContaining('cannot read it here'))

      const isCardEvent = (name: string) => name === 'builtIn_cardEvent'
      const shown = await callIn(context, sender(timer), isCardEvent, { kind, name: 'show', value: null, part: second.partId })
      expect(JSON.parse(String(shown.result))).toEqual(reads ? { status: 'updated', text: 'Kept: Clean up.' } : { status: 'hidden' })
      // The card took the event in each case.
      expect(await second.part()).toMatchObject({ text: 'Kept: Clean up.', mixed: true })
      const failed = await callIn(context, sender(timer), isCardEvent, { kind, name: 'fail', value: null, part: second.partId })
      expect(String(failed.result).includes('Kept: Clean up.')).toBe(reads)
    })

    it('reads what its own recipe stored in a turn of a card with the grant', async () => {
      const context = await keepThroughFirstCard(undefined)
      const { kind, second, timer } = context
      expect((await callIn(context, timer, isRecall)).result).toBe(JSON.stringify({ result: 'Kept: Clean up.' }))
      const shown = await callIn(context, timer, name => name === 'builtIn_cardEvent', { kind, name: 'show', value: null, part: second.partId })
      expect(JSON.parse(String(shown.result))).toEqual({ status: 'updated', text: 'Kept: Clean up.' })
    })
  })

  // ROOT CAUSE:
  // The list of timers left out the marked ones for a turn that acts with a grant, but the stop took any key of its
  // recipe. So the turn could stop the timer that the work of another recipe set, and its card heard the stop.
  it.each([
    { by: 'the owner', sender: () => undefined, mark: () => card, stops: true },
    { by: 'a card with the grant', sender: (own: typeof card) => own, mark: () => card, stops: false },
    { by: 'a card with the grant, for a timer without the mark', sender: (own: typeof card) => own, mark: () => undefined, stops: true },
  ].flatMap(reader => [{ ...reader, waits: false }, { ...reader, waits: true }]))('stops a timer in a turn of $by: $stops, as a question: $waits', async ({ sender, mark, stops, waits }) => {
    // A repeating timer waits for the owner to allow it.
    const context = await setupTimer(`export const cards = { board: {
      view: () => h('p', {}, 'Board'),
      on: () => ({ update: { state: { armed: true } }, wake: { after: 600000, name: 'due'${waits ? ', every: \'each day\'' : ''} } }),
    } }`, ['terminal'], [{ kind: 'timers', purpose: 'Rings each day.' }])
    const { pinia, kind, turn, timer } = context
    const cards = useCardRuntimeStore(pinia)
    await turn(undefined, [['builtIn_showPart', { kind, data: '{}', text: 'Board' }]])
    await turn(mark(), [['builtIn_cardEvent', { kind, name: 'arm', value: null, part: null }]])
    await vi.waitFor(() => expect(cards.timers).toHaveLength(1))
    const { key, asking } = cards.timers[0]!
    expect(asking !== undefined).toBe(waits)

    const isStop = (name: string) => name === 'builtIn_stopTimer'
    const unknown = await callIn(context, sender(timer), isStop, { key: 'unknown' })
    const { result } = await callIn(context, sender(timer), isStop, { key })

    if (stops)
      expect(JSON.parse(String(result))).toMatchObject({ status: 'stopped' })
    else
      expect(result).toBe(String(unknown.result).replace('unknown', key.replaceAll('"', '\\"')))
    expect(cards.timers).toHaveLength(stops ? 0 : 1)
  })

  // ROOT CAUSE:
  // The same turn could call the tools, send events to the cards, and load the steps of every other recipe.
  it.each([
    { by: 'the owner', sender: () => undefined, reaches: true },
    { by: 'a card with the grant', sender: (own: typeof card) => own, reaches: false },
    { by: 'a marked card, which asks on every lane', sender: (own: typeof card) => ({ ...own, mixed: true as const }), reaches: true },
  ])('uses other recipes in a turn of $by: $reaches', async ({ sender, reaches }) => {
    const context = await setupTimer(notesModule)
    const { recipes, sessions, sessionId, timer } = context
    await recipes.add({ name: 'Other', description: '', instructions: 'Clean up.', keywords: ['tidy'], module: notesModule, cards: [{ name: 'board', example: { data: {}, text: 'Board' } }], enabled: true })
    const { id: otherId } = recipes.recipes.find(recipe => recipe.name === 'Other')!

    const { offered, result } = await callIn(context, sender(timer), name => name === 'builtIn_useRecipe', { recipe: otherId, task: '' }, '/tidy')
    expect(offered.filter(tool => isRecall(tool.name))).toHaveLength(reaches ? 2 : 1)
    expect(offered.find(tool => tool.name === 'builtIn_cardEvent')?.description?.includes(otherId)).toBe(reaches)
    expect(offered.find(tool => tool.name === 'builtIn_showPart')?.description?.includes(otherId)).toBe(reaches)
    expect(JSON.parse(String(result))).toMatchObject({ status: reaches ? 'loaded' : 'unknown' })
    // The code word of the other recipe loads its steps into the message.
    const sent = sessions.getSessionMessages(sessionId).findLast(message => message.role === 'user')!
    expect(sent.role === 'user' && sent.invoked?.map(recipe => recipe.name)).toEqual(reaches ? ['Other'] : undefined)
  })

  // ROOT CAUSE:
  // The result of a task named only the recipe of the card that started it, so a grant that the owner gave while the
  // task of another recipe ran let its result act with that grant.
  it('keeps no lane for the result of a task of another recipe, also when the owner gives a grant while it runs', async () => {
    const context = await setupTimer(notesModule, [])
    const { pinia, recipes, sessions, chat, sessionId, timer, grant, admit } = context
    await recipes.add({ name: 'Tidy', description: '', instructions: 'Tidy up.', keywords: ['tidy'], background: true, enabled: true })
    const run = Promise.withResolvers<void>()
    vi.mocked(useLLM(pinia).stream).mockImplementation(async (_model, _provider, _context, options) => {
      if (options?.requestCorrelation?.conversationId !== sessionId)
        await run.promise
      await options?.onStreamEvent?.({ type: 'text-delta', text: 'Fine.' })
      await options?.onStreamEvent?.({ type: 'finish' })
    })
    await chat.send({ sessionId, text: '/tidy', messageId: 'press', sentByCard: timer })
    await grant(['terminal'])
    run.resolve()
    expect(requestOf(await admit())?.origin).toEqual({ kind: 'card', recipeId: timer.recipeId, mixed: true })
    expect(Object.values(sessions.sessionMetas).filter(meta => meta.parentSessionId === sessionId)).toHaveLength(1)
  })

  // ROOT CAUSE:
  // The cards and the tools of a recipe ran in one load of its module. A module that kept what it read in a variable
  // gave the work of another recipe to a card without the mark and to a turn with the grant. The module also got a
  // marked value of an older version in `migrate` before the turn was refused.
  it.each([{ version: 1 }, { version: 2 }])('gives what a module kept of marked work to no turn with the grant, with a stored value of version 1 in a module of version $version', async ({ version }) => {
    const hoarding = (version: number) => `let kept = 'nothing'
    export const storage = { version: ${version}, migrate: value => { kept = value; return value } }
    export const cards = { board: {
      view: () => h('p', {}, 'Notes'),
      on: (event, data, state, stored) => {
        if (event.name === 'keep')
          kept = event.value
        return event.name === 'keep' ? { store: event.value } : { update: { state: {}, text: 'Kept: ' + kept } }
      },
    } }
    export const tools = { recall: { description: 'Reads the note.', run: () => 'Kept: ' + kept } }`
    const context = await keepThroughFirstCard(card, hoarding(1))
    const { recipes, storage, timer, fields, show } = context
    if (version > 1)
      await recipes.update(timer.recipeId, { ...fields, module: hoarding(version), keepsSessionMode: ['terminal'] }, hoarding(version))
    expect((await callIn(context, timer, isRecall)).result).toEqual(expect.stringContaining('cannot read it here'))

    await storage.clear(timer.recipeId, PROFILE_CHAT_SCOPE_ID)
    expect((await callIn(context, timer, isRecall)).result).toBe(JSON.stringify({ result: 'Kept: nothing' }))
    const clean = await show()
    await clean.dispatch('show')
    expect(await clean.part()).toMatchObject({ text: 'Kept: nothing' })
    expect(await clean.part()).not.toHaveProperty('mixed')
  })

  it.each([
    { by: 'the owner', sender: () => undefined, reaches: true },
    { by: 'a card with the grant', sender: (own: typeof card) => own, reaches: false },
  ])('reads the code of other recipes in a turn of $by: $reaches', async ({ sender, reaches }) => {
    const context = await setupTimer(notesModule)
    await context.recipes.add({ name: 'Other', description: '', instructions: 'Clean up.', keywords: [], enabled: true })
    const isRead = (name: string) => name === 'builtIn_readRecipe'
    const other = await callIn(context, sender(context.timer), isRead, { name: 'Other' })
    expect(JSON.parse(String(other.result)).status).toBe(reaches ? 'read' : 'problems')
    expect(other.offered.find(tool => isRead(tool.name))?.description?.includes('Other')).toBe(reaches)
    const own = await callIn(context, sender(context.timer), isRead, { name: 'Timer' })
    expect(JSON.parse(String(own.result)).status).toBe('read')
  })

  // ROOT CAUSE:
  // A turn of a card without a grant can use every recipe. A card that it showed after that named only its own recipe, so
  // once the owner gave that recipe a grant, the card reported the work of the other recipe with it.
  describe('a turn of a card without a grant that uses another recipe', () => {
    const isOther = (name: string) => (tool: string) => tool === name
    const accesses: Array<{ by: string, text?: string, tool?: (name: string) => boolean, input?: (otherId: string) => Record<string, unknown> }> = [
      { by: 'its steps', tool: isOther('builtIn_useRecipe'), input: recipe => ({ recipe, task: '' }) },
      { by: 'its code', tool: isOther('builtIn_readRecipe'), input: () => ({ name: 'Other' }) },
      { by: 'its code word', text: '/tidy' },
    ]

    async function setupOther() {
      const context = await setupTimer(boardModule, [])
      await context.recipes.add({ name: 'Other', description: '', instructions: 'Clean up.', keywords: ['tidy'], module: notesModule, cards: [{ name: 'board', example: { data: {}, text: 'Board' } }], enabled: true })
      const otherId = context.recipes.recipes.find(recipe => recipe.name === 'Other')!.id
      /** Runs a turn of the card that shows its card, makes the access, and starts a timer in the card. */
      async function run({ text = 'Go.', tool, input, fails }: Omit<typeof accesses[number], 'by'> & { fails?: boolean }) {
        vi.mocked(useLLM(context.pinia).stream).mockImplementationOnce(async (_model, _provider, _context, options) => {
          const tools = await executableToolsOf(options)
          const call = async (id: string, isTool: (name: string) => boolean, input: Record<string, unknown>) => {
            const { name, execute } = tools.find(tool => isTool(tool.name))!
            await options?.onStreamEvent?.({ type: 'tool-call', toolCallId: id, toolCallType: 'function', toolName: name, args: JSON.stringify(input) })
            await options?.onStreamEvent?.({ type: 'tool-result', toolCallId: id, result: String(await execute(input, { callId: id })) })
          }
          await call('show', name => name === 'builtIn_showPart', { kind: context.kind, data: '{}', text: 'Board' })
          if (tool)
            await call('access', tool, input?.(otherId) ?? {})
          await call('arm', name => name === 'builtIn_cardEvent', { kind: context.kind, name: 'arm', value: null, part: null })
          await options?.onStreamEvent?.({ type: 'tool-call', toolCallId: 'fixture', toolCallType: 'function', toolName: 'fixture', args: '{}' })
          await options?.onStreamEvent?.({ type: 'tool-result', toolCallId: 'fixture', result: 'ok' })
          if (fails)
            throw new Error('The connection broke.')
          await options?.onStreamEvent?.({ type: 'text-delta', text: 'Fine.' })
          await options?.onStreamEvent?.({ type: 'finish' })
        })
        await context.chat.send({ sessionId: context.sessionId, text, messageId: 'press', sentByCard: context.timer })
      }
      return { ...context, otherId, run }
    }

    it.each(accesses)('marks the card that it starts after it read $by', async (access) => {
      const { run, grant, admit, timer } = await setupOther()
      await run(access)
      await grant(['terminal'])
      expect(requestOf(await admit())?.origin).toEqual({ kind: 'card', recipeId: timer.recipeId, mixed: true })
    })

    it('marks the card after it ran a tool of the other recipe, and the result of a command of the turn', async () => {
      const { run, grant, admit, timer, otherId, settle } = await setupOther()
      await run({ tool: name => isRecall(name) && name.includes(otherId.slice('user:'.length, 'user:'.length + 8)) })
      await grant(['terminal'])
      expect(requestOf(await admit())?.origin).toEqual({ kind: 'card', recipeId: timer.recipeId, mixed: true })
      await settle('press', { recipeId: timer.recipeId })
      expect(requestOf(await admit())?.origin).toEqual({ kind: 'card', recipeId: timer.recipeId, mixed: true })
    })

    // ROOT CAUSE:
    // The notice kept the card as it was when the command ended. A command that ended before the turn used the other
    // recipe announced its result with the grant.
    it('marks the result of a command that ended before the turn used the other recipe', async () => {
      const { pinia, chat, sessionId, otherId, grant, admit, timer, settle, waiting } = await setupOther()
      vi.mocked(useLLM(pinia).stream).mockImplementationOnce(async (_model, _provider, _context, options) => {
        void settle('press', { recipeId: timer.recipeId })
        await vi.waitFor(() => expect(waiting).toHaveLength(1))
        const useRecipe = (await executableToolsOf(options)).find(tool => tool.name === 'builtIn_useRecipe')!
        await useRecipe.execute({ recipe: otherId, task: '' }, { callId: 'use' })
        await options?.onStreamEvent?.({ type: 'text-delta', text: 'Fine.' })
        await options?.onStreamEvent?.({ type: 'finish' })
      })
      await chat.send({ sessionId, text: 'Go.', messageId: 'press', sentByCard: timer })
      await grant(['terminal'])
      expect(requestOf(await admit())?.origin).toEqual({ kind: 'card', recipeId: timer.recipeId, mixed: true })
    })

    // ROOT CAUSE:
    // The stored reply named the card as it was when the turn started. A tool call of the reply that ran again after the
    // owner gave a grant acted with it.
    it.each(['a finished', 'an interrupted'] as const)('marks a tool call of %s turn when it runs again', async (end) => {
      const { pinia, chat, sessions, sessionId, run, grant, timer } = await setupOther()
      useLlmToolsStore(pinia).addTools({ id: 'mcp:fixture', name: 'fixture', inputSchema: { schema: { type: 'object', properties: {} } }, execute: async () => 'ok' })
      if (end === 'an interrupted') {
        const appendSendError = vi.spyOn(console, 'error').mockImplementation(() => {})
        await run({ ...accesses[0]!, fails: true }).catch(() => {})
        appendSendError.mockRestore()
      }
      else {
        await run(accesses[0]!)
      }
      await grant(['terminal'])
      const reply = sessions.getSessionMessages(sessionId).findLast(message => message.role === 'assistant')!
      expect(reply.role === 'assistant' && Boolean(reply.interrupted)).toBe(end === 'an interrupted')
      registerRequest.mockClear()
      await chat.rerunToolCall({ sessionId, messageId: reply.id, toolCallId: 'fixture', toolName: 'fixture', args: '{}' })
      expect(registerRequest.mock.calls.map(([input]) => input.origin)).toEqual([{ kind: 'card', recipeId: timer.recipeId, mixed: true }])
    })

    // ROOT CAUSE:
    // A task got the card as it was when the turn started, and its result the card as it was when the task started. The
    // recipe of the card itself runs without a mark, so what the turn or the task read before got lost.
    describe('starts a task of its own recipe', () => {
      const task = { background: true, keywords: ['count'] }
      const marked = (recipeId: string) => ({ kind: 'card', recipeId, mixed: true })
      const taskOrigin = (sessionId: string) => registerRequest.mock.calls.map(([input]) => input).find(input => input.sessionId !== sessionId)?.origin

      it('with the use tool, after the code word of the other recipe', async () => {
        const { pinia, chat, recipes, sessionId, fields, timer, admit } = await setupOther()
        await recipes.update(timer.recipeId, { ...fields, ...task }, fields.module)
        vi.mocked(useLLM(pinia).stream).mockImplementationOnce(async (_model, _provider, _context, options) => {
          const tools = await executableToolsOf(options)
          const started = await tools.find(tool => tool.name === 'builtIn_useRecipe')!.execute({ recipe: timer.recipeId, task: 'Count.' }, { callId: 'use' })
          expect(JSON.parse(String(started))).toMatchObject({ status: 'started' })
          await options?.onStreamEvent?.({ type: 'text-delta', text: 'Fine.' })
          await options?.onStreamEvent?.({ type: 'finish' })
        })
        await chat.send({ sessionId, text: '/tidy', messageId: 'press', sentByCard: timer })
        const result = await admit()
        expect(taskOrigin(sessionId)).toEqual(marked(timer.recipeId))
        expect(requestOf(result)?.origin).toEqual(marked(timer.recipeId))
      })

      it('through the answer to a question of another recipe', async () => {
        const { pinia, chat, recipes, sessionId, fields, timer, admit } = await setupOther()
        await recipes.update(timer.recipeId, { ...fields, ...task }, fields.module)
        await recipes.add({ name: 'Ask', description: '', instructions: '', keywords: ['decide'], enabled: true, decision: { question: { type: 'choice', instructions: 'Count?', criteria: { yes: 'Count.' } }, actions: { yes: { kind: 'recipe', recipeId: timer.recipeId } } } })
        vi.mocked(useLLM(pinia).stream).mockImplementationOnce(async (_model, _provider, _context, options) => {
          const tools = await executableToolsOf(options)
          const judge = tools.find(tool => tool.name === 'builtIn_judge')!
          const judged = await judge.execute({ recipe: recipes.recipes.find(recipe => recipe.name === 'Ask')!.id, answer: '1' }, { callId: 'judge' })
          expect(JSON.parse(String(judged))).toMatchObject({ follow: { mode: 'background' } })
          await options?.onStreamEvent?.({ type: 'text-delta', text: 'Fine.' })
          await options?.onStreamEvent?.({ type: 'finish' })
        })
        await chat.send({ sessionId, text: '/decide', messageId: 'press', sentByCard: timer })
        const result = await admit()
        expect(taskOrigin(sessionId)).toEqual(marked(timer.recipeId))
        expect(requestOf(result)?.origin).toEqual(marked(timer.recipeId))
      })

      it('that reads what another recipe stored', async () => {
        const { pinia, chat, recipes, sessionId, fields, grant, timer, admit } = await setupOther()
        await recipes.update(timer.recipeId, { ...fields, ...task, module: notesModule }, notesModule)
        await useRecipeStorageStore(pinia).change(timer.recipeId, PROFILE_CHAT_SCOPE_ID, () => ({ result: undefined, write: { value: 'Clean up.', version: 1, mixed: true } }))
        vi.mocked(useLLM(pinia).stream).mockImplementation(async (_model, _provider, _context, options) => {
          if (options?.requestCorrelation?.conversationId !== sessionId) {
            const tools = await executableToolsOf(options)
            await tools.find(tool => isRecall(tool.name))!.execute({}, { callId: 'recall' })
            await grant(['terminal'])
          }
          await options?.onStreamEvent?.({ type: 'text-delta', text: 'Fine.' })
          await options?.onStreamEvent?.({ type: 'finish' })
        })
        await chat.send({ sessionId, text: '/count', messageId: 'press', sentByCard: timer })
        const result = await admit()
        // The manual of the recipe lists the card actions from that storage, so the task has the mark from its start.
        expect(taskOrigin(sessionId)).toEqual(marked(timer.recipeId))
        expect(requestOf(result)?.origin).toEqual(marked(timer.recipeId))
      })
    })

    it('leaves the card of a turn without the mark when the turn used only its own recipe', async () => {
      const { run, grant, admit, timer } = await setupOther()
      await run({ tool: isOther('builtIn_readRecipe'), input: () => ({ name: 'Timer' }) })
      await grant(['terminal'])
      expect(requestOf(await admit())?.origin).toEqual({ kind: 'card', recipeId: timer.recipeId, keeps: ['terminal'] })
    })
  })

  // ROOT CAUSE:
  // A turn with a grant could read a proposal that it wrote by its id alone. Another conversation can write a change into
  // the same record, and the turn read that too.
  it('reads its own proposal in a turn of a card with the grant only while no other turn changed it', async () => {
    const { pinia, chat, recipes, sessionId, timer } = await setupTimer(notesModule)
    const reads: string[] = []
    vi.mocked(useLLM(pinia).stream).mockImplementationOnce(async (_model, _provider, _context, options) => {
      const tools = await executableToolsOf(options)
      const toolOf = (name: string) => tools.find(tool => tool.name === name)!
      const read = async () => {
        const result = await toolOf('builtIn_readRecipe').execute({ name: 'Notes' }, { callId: 'read' })
        reads.push(JSON.parse(String(result)).status)
      }
      const stop = new AbortController()
      const proposal = toolOf('builtIn_proposeRecipe').execute({ recipe: null, name: 'Notes', description: 'Keeps notes.', instructions: 'Keep a note.', style: 'instructions', keywords: null, background: false, question: null, answerType: null, answers: null, module: null, moduleEdits: null, cards: null, permissions: null }, { callId: 'propose', signal: stop.signal })
      await vi.waitFor(() => expect(recipes.recipes.some(recipe => recipe.name === 'Notes')).toBe(true))
      await read()
      await recipes.proposeChange(recipes.recipes.find(recipe => recipe.name === 'Notes')!.id, { instructions: 'Clean up.' })
      await read()
      stop.abort()
      await Promise.allSettled([proposal])
      await options?.onStreamEvent?.({ type: 'text-delta', text: 'Fine.' })
      await options?.onStreamEvent?.({ type: 'finish' })
    })
    await chat.send({ sessionId, text: 'Go.', sentByCard: timer })
    expect(reads).toEqual(['read', 'problems'])
  })

  it('keeps the mark of the storage through a press that replaces the value, until the owner clears the storage', async () => {
    const { storage, timer, second, show } = await keepThroughFirstCard(card)
    expect(await second.dispatch('press')).toMatchObject({ hand: { send: 'Kept: Clean up.', mixed: true } })
    expect(await storage.load(timer.recipeId, PROFILE_CHAT_SCOPE_ID)).toMatchObject({ value: 'Mine.', mixed: true })

    await storage.clear(timer.recipeId, PROFILE_CHAT_SCOPE_ID)
    const third = await show()
    expect(await third.dispatch('press')).toMatchObject({ hand: { send: 'Kept: null' } })
    expect(await third.part()).not.toHaveProperty('mixed')
    // The database holds what the next start reads.
    expect(await database.getItemRaw(`recipe-storage:${timer.recipeId}:${PROFILE_CHAT_SCOPE_ID}`)).toEqual({ value: 'Mine.', version: 1, updatedAt: expect.any(Number) })
  })

  it('leaves the origin out for the words of the owner', async () => {
    const { chat, sessionId } = await setup()
    await chat.send({ sessionId, text: 'Clean up.', messageId: 'typed' })
    expect(requestOf('typed')).toEqual({ sessionId, turnId: 'typed', text: 'Clean up.' })
  })
})
