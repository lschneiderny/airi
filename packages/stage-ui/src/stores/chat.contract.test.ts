import type { ChatOrchestratorSessionPort, Conversation, Message, StreamOptions, Turn } from '@proj-airi/core-agent'
import type { GenerationProvider } from '@proj-airi/provider-inference'
import type { TraceRecord, TraceSpanBegin, TraceSpanEnd } from '@proj-airi/trace-kit'
import type { Tool, ToolExecuteOptions } from '@xsai/text'
import type { SyncedPiniaRuntime } from 'pinia-plugin-synced'

import type { ChatTurnControls } from '../test/chat-controls'
import type { McpExecutionOptions } from '../tools/mcp'
import type { ChatHistoryItem, StreamingAssistantMessage } from '../types/chat'
import type { ChatSessionMeta } from '../types/chat-session'
import type { LlmStreamOptions } from './ai/chat-llm/llm'

import en from '@proj-airi/i18n/locales/en'

import { errorMessageFrom, errorNameFrom } from '@moeru/std'
import { conversationToChatMessages, streamFrom } from '@proj-airi/core-agent'
import { createOpenAICompatibleProvider } from '@proj-airi/provider-inference'
import { applyEvent, DEFAULT_CHARACTER_PROFILE, initialCharacterState, readCharacter, renderCharacterContext } from '@proj-airi/stage-shared/character-state'
import { ASCII_FACES, renderRegisterSection } from '@proj-airi/stage-shared/conversation-register'
import { notifyTopicKey } from '@proj-airi/stage-shared/situation'
import { CODE_BLOCK_SYSTEM_PROMPT, MATH_SYNTAX_SYSTEM_PROMPT, REPLY_MAX_TOKENS } from '@proj-airi/stage-shared/stage-contract'
import { useDesktopActivityStore } from '@proj-airi/stage-shared/stores/desktop-activity'
import { useForegroundWindowStore } from '@proj-airi/stage-shared/stores/foreground-window'
import { ATTR_GEN_AI_CONVERSATION_ID, ATTR_GEN_AI_OPERATION_NAME, ATTR_GEN_AI_TOOL_NAME } from '@proj-airi/trace-kit'
import { AgentAttributes, AgentIdKeys, AgentNames } from '@proj-airi/trace-kit/agent'
import { VoiceIdKeys } from '@proj-airi/trace-kit/voice'
import { HttpError } from '@xsai/shared'
import { chat } from '@xsai/text-chat'
import { createPinia, defineStore, disposePinia, setActivePinia } from 'pinia'
import { createSyncedPiniaPlugin } from 'pinia-plugin-synced'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { computed, createApp, nextTick, reactive, ref, toRaw } from 'vue'
import { useI18n } from 'vue-i18n'

import * as coreAgent from '@proj-airi/core-agent'

import { useStageContractPrompt } from '../composables/use-airi-runtime-prompt'
import { configureTraceTransport } from '../composables/use-trace'
import { characterStateRepo } from '../database/repos/character-state.repo'
import { memoryRepo } from '../database/repos/memory.repo'
import { recipesRepo } from '../database/repos/recipes.repo'
import { useCharacterBehaviorSettings } from '../features/character-behavior/settings'
import { useConversationSettings } from '../features/conversation/settings'
import { usePerformanceRuntimeState } from '../features/performance/runtime-state'
import { useExpressionPerformanceSettings } from '../features/performance/settings'
import { CONVERSATION_COMPACT_FLAG } from '../libs/feature-flags'
import { getAnalytics } from '../libs/product-signals'
import { getSpeechBusContext, voiceGenerationEnded } from '../services/speech/bus'
import { captureChatControls } from '../test/chat-controls'
import { connectMind } from '../test/connect-mind'
import { holdTenure } from '../test/leader-tenure'
import { composeAskQuestionsPrompt } from '../tools/ask-questions'
import { composeDrawCardPrompt } from '../tools/draw-card'
import { composeMemoryPrompt } from '../tools/memory'
import { composeRecipeProposalPrompt } from '../tools/propose-recipe'
import { resolveCustomTools } from './ai/chat-llm/tool-resolver'
import { characterStateContext, useCharacterStateStore } from './character-state'
import { useChatStore } from './chat'
import { useCardRuntimeStore } from './chat/card-runtime'
import { characterMembersOfMeta } from './chat/session-members'
import { useContextObservabilityStore } from './devtools/context-observability'
import { useSituationObservabilityStore } from './devtools/situation-observability'
import { useFeatureFlagsStore } from './feature-flags'
import { useMemoryStore } from './memory'
import { useConsciousnessSettingsStore } from './modules/consciousness-settings'
import { useStickersStore } from './modules/stickers'
import { useProviderConfigStore } from './providers/config'
import { useRecipesStore } from './recipes'
import { useSituationStore } from './situation'

vi.hoisted(() => {
  ;(globalThis as any).window = {
    // The working sets of tasks follow the storage events of the other windows.
    addEventListener: () => {},
    removeEventListener: () => {},
    location: {
      origin: 'http://localhost',
    },
  }
})

const traceRecords: TraceRecord[] = []
let stopTraceTransport: (() => void) | undefined

function spanBegins(name: string) {
  return traceRecords.filter((record): record is TraceSpanBegin => record.type === 'span.begin' && record.name === name)
}

function spanEnds(spanId: string) {
  return traceRecords.filter((record): record is TraceSpanEnd => record.type === 'span.end' && record.spanId === spanId)
}

const llmStreamMock = vi.fn()
const trackFirstMessageMock = vi.fn()
const chatAnalyticsMocks = vi.hoisted(() => ({
  trackMessageRound: vi.fn(),
  trackMessageRoundFailed: vi.fn(),
}))
const redundantChatAnalyticsMocks = vi.hoisted(() => ({
  trackAssistantResponseCompleted: vi.fn(),
  trackChatFailed: vi.fn(),
  trackChatStarted: vi.fn(),
  trackFeatureUsed: vi.fn(),
}))
const getContextsSnapshotMock = vi.fn()
const persistSessionMessagesMock = vi.fn()
const persistAssistantMessageMock = vi.fn()
const forkSessionMock = vi.fn()
const createSessionMock = vi.fn()
const loadSessionMock = vi.fn()
const deleteSessionsMock = vi.fn()
const initializeSessionMock = vi.fn()
const getChatProviderInstanceMock = vi.fn()
/** Control records that the chat store asked the session store to persist. */
const controlRecords: unknown[] = []
const getToolsByNamesMock = vi.fn<(names: string[]) => Tool[]>()
const visionMocks = vi.hoisted(() => ({ configured: false, model: 'system', runInference: vi.fn(), useForToolImages: true }))
/** A catalog model can omit its abilities, as most provider catalogs do. */
interface CatalogModel { id: string, inputModalities?: string[], contextLength?: number, metadata: { abilities?: { vision: boolean }, maxOutput?: number } }
const consciousnessModels = vi.hoisted(() => ({ value: [{ id: 'gpt-test', metadata: { abilities: { vision: false } } }] as CatalogModel[] }))

const activeSessionIdRef = ref('session-1')
/** The card of the character on stage. */
const stageCard = ref('alice')
/** The open conversation of each character, as the session index holds it. */
const OPEN_SESSIONS: Record<string, string> = { alice: 'session-1', bob: 'session-2' }
const activeProviderRef = ref('mock-provider')
const cardSelections = new Map<string, { provider: string, model: string }>()
/** Card temperatures by card id. A card without one is not in the card store, as in every other test. */
const cardTemperatures = new Map<string, number>()
/** The temperature of the Consciousness settings while its override is enabled. */
const consciousnessTemperature: { value: number | undefined } = { value: undefined }
/** Character prompts by card id. A card without one has the prompt `system prompt`, like the stored system message. */
const cardPrompts = new Map<string, string>()
/** The stage contract of this renderer, which ends the character part of every system prompt. */
const stageContract = {
  get value() {
    return useStageContractPrompt().value
  },
}
/** The register section of the conversation settings, which follows the character prompt. */
const registerPrompt = {
  get value() {
    const settings = useConversationSettings().document
    return renderRegisterSection(settings.register, settings.textingFlavor, useI18n().t)
  },
}
/** The toolset segment of an owner session: the toolset prompt, then when to draw a card, ask, and propose a recipe. */
const TOOLSET_SEGMENT = `Plugin toolset guidance.\n\n${composeDrawCardPrompt('medium', { askQuestions: true }).trim()}\n\n${composeAskQuestionsPrompt().trim()}\n\n${composeRecipeProposalPrompt().trim()}`
/** System prompt prefix of a chat turn: format rules, the character prompt, then the contract. */
function systemPrefixOf(characterPrompt: string, contract: string) {
  return `${CODE_BLOCK_SYSTEM_PROMPT}${MATH_SYNTAX_SYSTEM_PROMPT}${characterPrompt}\n\n${contract}`
}
const activeModelRef = ref('gpt-test')
const chatReadyRef = computed(() => !!activeProviderRef.value && !!activeModelRef.value)
const streamingMessageRef = ref<StreamingAssistantMessage>({ role: 'assistant', content: '', slices: [], tool_results: [] })
// The chat session store keeps messages in reactive state, so the mock does too.
const sessionMessages = reactive<Record<string, ChatHistoryItem[]>>({})
const sessionMetas = reactive<Record<string, ChatSessionMeta>>({})
let currentGeneration = 1

vi.mock('../composables', () => ({
  getConversationAnalyticsSurface: () => 'web',
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({
    locale: ref('en'),
    t: (key: string, params?: Record<string, unknown>) => params ? `${key} ${JSON.stringify(params)}` : key,
    te: () => true,
  }),
}))

vi.mock('./chat/context-store', () => ({
  useChatContextStore: () => ({
    initialize: vi.fn(),
    dispose: vi.fn(),
    getContextsSnapshot: getContextsSnapshotMock,
  }),
}))

// IndexedDB is a browser boundary. Browser tests exercise the real sticker and recipe repositories.
vi.mock('../database/repos/chat-assets.repo')
vi.mock('../database/repos/chat-sessions.repo', () => ({
  chatSessionsRepo: { getTaskScope: vi.fn(async () => null), saveContextComposition: vi.fn(async () => {}) },
}))
vi.mock('../database/repos/memory.repo')
vi.mock('../database/repos/character-state.repo')
vi.mock('../database/repos/recipes.repo')

vi.mock('../database/repos/stickers.repo', () => ({
  stickersRepo: { read: async () => ({ records: [], images: [] }) },
}))

vi.mock('./modules/vision', () => ({
  useVisionStore: () => ({
    get configured() {
      return visionMocks.configured
    },
    get enabled() {
      return visionMocks.configured
    },
    activeProvider: 'apple-vision',
    get activeModel() {
      return visionMocks.model
    },
    useForChat: true,
    get useForToolImages() {
      return visionMocks.useForToolImages
    },
  }),
}))

vi.mock('../composables/vision/use-vision-inference', () => ({
  useVisionInference: () => ({ runVisionInference: visionMocks.runInference }),
}))

vi.mock('./chat/session-store', () => ({
  useChatSessionStore: defineStore('chat-session', () => ({
    activeSessionId: activeSessionIdRef,
    sessionMessages,
    sessionMetas,
    characterMembersOf: (sessionId: string) => characterMembersOfMeta(sessionMetas[sessionId]),
    // The real store falls back to the active card.
    personaOf: (sessionId: string) => characterMembersOfMeta(sessionMetas[sessionId])[0] || stageCard.value,
    isStageSession: (sessionId: string) => characterMembersOfMeta(sessionMetas[sessionId]).includes(stageCard.value),
    stageSessionId: computed(() => OPEN_SESSIONS[stageCard.value] ?? ''),
    ensureStageSession: async () => OPEN_SESSIONS[stageCard.value],
    storeMessage: async (sessionId: string, message: ChatHistoryItem & { id: string }) => {
      if (message.role === 'assistant')
        await persistAssistantMessageMock(sessionId, message)
      const messages = sessionMessages[sessionId] ?? []
      const index = messages.findIndex(item => item.id === message.id)
      sessionMessages[sessionId] = index < 0 ? [...messages, message] : messages.with(index, message)
    },
    updateUserMessage: async (sessionId: string, messageId: string, fields: Partial<ChatHistoryItem>) => {
      sessionMessages[sessionId] = (sessionMessages[sessionId] ?? []).map(message => message.id === messageId ? { ...toRaw(message), ...fields } as ChatHistoryItem : message)
    },
    replaceSessionHistory: async (sessionId: string, messages: ChatHistoryItem[]) => {
      sessionMessages[sessionId] = messages
      await persistSessionMessagesMock(sessionId)
    },
    commitUserMessage: (async (sessionId, message) => {
      sessionMessages[sessionId] ??= []
      const existing = sessionMessages[sessionId].some(item => item.id === message.id)
      if (!existing)
        sessionMessages[sessionId].push(message)
      await persistSessionMessagesMock(sessionId)
      return { status: existing ? 'existing' : 'inserted', messageId: message.id }
    }) satisfies ChatOrchestratorSessionPort['commitUserMessage'],
    clearSessionMessages: async (sessionId: string) => {
      sessionMessages[sessionId] = []
    },
    getSessionMessages: (sessionId: string) => sessionMessages[sessionId] ?? [],
    getSessionMessagesIfLoaded: (sessionId: string) => sessionMessages[sessionId],
    loadSession: loadSessionMock,
    deleteSessions: deleteSessionsMock,
    initialize: initializeSessionMock,
    persistSessionMessages: persistSessionMessagesMock,
    getSessionGeneration: () => currentGeneration,
    setSessionMessages: (sessionId: string, messages: ChatHistoryItem[]) => {
      sessionMessages[sessionId] = messages
    },
    forkSession: forkSessionMock,
    createSession: createSessionMock,
    deleteMessage: async ({ sessionId, messageId }: { sessionId: string, messageId: string }) => {
      sessionMessages[sessionId] = (sessionMessages[sessionId] ?? []).filter(message => message.id !== messageId)
    },
    recordInterruption: async (event: unknown) => {
      controlRecords.push(event)
      return { status: 'queued' }
    },
    recordUnpromptedDecline: async (event: unknown) => {
      controlRecords.push(event)
      return { status: 'queued' }
    },
  })),
}))

vi.mock('./chat/stream-store', () => ({
  useChatStreamStore: defineStore('chat-stream', () => ({
    streamingMessage: streamingMessageRef,
    activeTurns: [],
    updateActiveTurns: vi.fn(),
  })),
}))

vi.mock('./ai/chat-llm/llm', () => ({
  useLLM: () => ({
    stream: llmStreamMock,
  }),
}))

vi.mock('./ai/chat-llm/tools', () => ({
  useLlmToolsStore: () => ({
    activeTools: [],
    getToolsByNames: (...names: string[]) => getToolsByNamesMock(names),
    tools: [{ name: 'computer_use', inputSchema: { schema: { type: 'object', properties: {} } }, requiresExplicitSelection: true }],
  }),
}))

vi.mock('./ai/chat-llm/toolset-prompts', () => ({
  useLlmToolsetPromptsStore: () => ({
    activeToolsetPrompt: 'Plugin toolset guidance.',
  }),
}))

// The chat vision decision reads the catalog of the chat provider of the session character.
vi.mock('./providers/provider', async (importOriginal) => {
  const original = await importOriginal<typeof import('./providers/provider')>()
  return { ...original, useProviderStore: () => ({ getModelsForProvider: () => consciousnessModels.value }) }
})

vi.mock('./modules/consciousness', () => ({
  useConsciousnessStore: defineStore('consciousness', () => ({
    activeModel: activeModelRef,
    activeProvider: activeProviderRef,
    get activeTemperature() {
      return consciousnessTemperature.value
    },
    chatReady: chatReadyRef,
    providerModels: consciousnessModels.value,
    getModelsForProvider: async () => consciousnessModels.value,
    getChatProviderInstance: (providerId: string) => getChatProviderInstanceMock(providerId, {
      reasoning: useConsciousnessSettingsStore().reasoning ? 'enabled' : 'disabled',
    }),
    replyMaxTokens: () => REPLY_MAX_TOKENS,
  })),
}))

const hearingMocks = vi.hoisted(() => ({ enabled: false, configured: true, transcribe: vi.fn() }))

vi.mock('./modules/hearing', () => ({
  useHearingStore: () => ({
    get enabled() { return hearingMocks.enabled },
    get configured() { return hearingMocks.configured },
    activeTranscriptionProvider: 'speech-provider',
    activeTranscriptionModel: 'whisper',
    createTranscriber: () => ({ transcribe: hearingMocks.transcribe }),
  }),
}))

const cardPrompt = vi.hoisted(() => ({ value: 'system prompt' }))

vi.mock('./modules/airi-card', () => ({
  useAiriCardStore: () => ({
    activeCard: undefined,
    get activeCardId() { return stageCard.value },
    // No card carries a character profile, so the character-state store uses the default one.
    cards: new Map(),
    // A leading character-state store subscribes to card deletion; no test here deletes a card.
    onCardRemoval: () => () => {},
    ensureLive2DModelControlsForCharacter: async () => {},
    getCard: (id: string) => ({ extensions: { airi: cardTemperatures.has(id) ? { temperature: cardTemperatures.get(id) } : {} } }),
    getSystemPrompt: (id: string) => cardPrompts.get(id) ?? cardPrompt.value,
    getModules: (id: string) => ({
      consciousness: cardSelections.get(id) ?? { provider: activeProviderRef.value, model: activeModelRef.value },
      vision: { provider: visionMocks.configured ? 'vision-provider' : '', model: visionMocks.configured ? visionMocks.model : '' },
    }),
  }),
}))

vi.mock('./modules/artistry-autonomous', () => ({
  useAutonomousArtistryStore: () => ({
    runArtistTask: vi.fn(),
  }),
}))

// The chat orchestrator instantiates the web-search store for its side effect
// (registering the web-search toolset prompt); stub it so the contract test does
// not pull in the real store's toolset-prompt watcher.
vi.mock('./modules/web-search', () => ({
  useWebSearchStore: () => ({}),
}))

const provider: GenerationProvider = {
  generation: model => ({ protocol: 'chat-completions', model: chat({ baseURL: 'https://example.com/', model }), config: { model, baseURL: 'https://example.com/' } }),
}

function nativeCompactFixture(prefix = 'fixture'): Conversation {
  return {
    turns: ['old', 'retained-a', 'retained-b'].map(id => ({
      type: 'assistant',
      id: `${prefix}-${id}`,
      status: 'completed',
      rounds: [{
        id: `${prefix}-${id}-round`,
        content: [{ type: 'text', text: id === 'old' ? 'Earlier synthetic observation. '.repeat(9500) : id }],
        toolInvocations: [],
        projectionIssues: [],
      }],
    })),
  }
}

/** An assistant message whose stored tool result holds an original screenshot. */
function storedToolImageMessage(): ChatHistoryItem {
  return {
    role: 'assistant',
    id: 'assistant-1',
    content: '',
    createdAt: 3,
    slices: [],
    tool_results: [],
    generationTranscript: {
      type: 'assistant',
      id: 'assistant-1',
      status: 'completed',
      rounds: [{
        id: 'round-1',
        content: [{ type: 'tool', invocationId: 'invocation-1' }],
        projectionIssues: [],
        toolInvocations: [{ id: 'invocation-1', callId: 'call-1', name: 'computer_use_read_image', arguments: '{}', execution: { status: 'succeeded', output: [{ type: 'image', url: 'data:image/png;base64,aW1hZ2U=' }] } }],
      }],
    },
  }
}

/** The leader's inner state lives in localStorage, which the Node project does not provide. */
class MemoryStorage implements Storage {
  readonly values = new Map<string, string>()

  get length() {
    return this.values.size
  }

  clear() {
    this.values.clear()
  }

  getItem(key: string) {
    return this.values.get(key) ?? null
  }

  key(index: number) {
    return [...this.values.keys()][index] ?? null
  }

  removeItem(key: string) {
    this.values.delete(key)
  }

  setItem(key: string, value: string) {
    this.values.set(key, value)
  }
}

/**
 * A fixed gate seed: its first urge threshold is high, so the gate fires only when a test evaluates it now, and the
 * reason roll of that first fire picks the first reason by key.
 */
const SITUATION_GATE_SEED = 497396

/** Makes this window the situation leader for one test, so requests carry the situation block. */
function leadSituation() {
  vi.stubGlobal('localStorage', new MemoryStorage())
  const store = useSituationStore()
  const tenure = holdTenure(createLeaderRuntime(), store)
  connectMind(store, SITUATION_GATE_SEED)
  // The leader owns a 1 s ticker; stop it even when an assertion fails.
  onTestFinished(() => {
    tenure.dispose()
    vi.unstubAllGlobals()
  })
}

/** The text of one runtime context of the last request, as devtools record it. */
function contextTextOf(contextId: string): string | undefined {
  return useContextObservabilityStore().lastPromptProjection?.contexts[contextId]?.[0]?.text
}

/** A leader whose mind sees a quiet, present user, so only the voice policy decides whether a line starts. */
function leadQuietSituation() {
  leadSituation()
  const situation = useSituationStore()
  situation.setHostCapabilities({ unprompted: true })
  situation.setStageVisible(true)
  reportQuietDesktop()
}

/** The readings of a host whose user is present in an ordinary app. The mind takes them as fresh for a few seconds. */
function reportQuietDesktop() {
  useDesktopActivityStore().setSnapshot({ idleSeconds: 0, locked: false, suspendedAtMs: null, resumedAtMs: null, unlockedAtMs: null, systemAudioLevel: null, screenChange: null, sampledAtMs: Date.now() })
  useForegroundWindowStore().setSample({ exePath: 'C:\\Windows\\notepad.exe', exeName: 'notepad.exe', title: 'notes.txt - Notepad', pid: 7, ownProcess: false, busy: 'accepts', sampledAtMs: Date.now() })
}

/** A synced runtime in which this window leads. */
function createLeaderRuntime(): SyncedPiniaRuntime {
  return {
    addRole: vi.fn(() => vi.fn()),
    dispose: vi.fn(),
    getLeaderId: vi.fn(),
    getParticipantCount: vi.fn(() => 1),
    getParticipants: vi.fn(() => []),
    getRoles: vi.fn(() => []),
    isLeader: vi.fn(() => true),
    onCoordinationChange: vi.fn(() => vi.fn()),
    onLeadershipChange: vi.fn((listener: (isLeader: boolean) => void) => {
      listener(true)
      return vi.fn()
    }),
    participantId: 'chat-situation-test',
    plugin: vi.fn(),
  }
}

describe('chat store contract', () => {
  it('projects old MCP schemas before the production request budget without editing tool receipts', async () => {
    const schema = JSON.stringify([{ serverName: 'fixture', name: 'fixture::read', toolName: 'read', inputSchema: { type: 'object', description: 'schema detail '.repeat(5000) } }])
    const context: Conversation = { turns: [
      { type: 'assistant', id: 'catalog-run', status: 'completed', rounds: [{
        id: 'catalog-run/0',
        content: [{ type: 'tool', invocationId: 'catalog' }],
        projectionIssues: [],
        toolInvocations: [{ id: 'catalog', callId: 'catalog-call', name: 'builtIn_mcpListTools', arguments: '{}', execution: { status: 'succeeded', output: [{ type: 'text', text: schema }] } }],
      }] },
      { type: 'user', id: 'notice', notice: { source: 'host' }, content: [{ type: 'text', text: 'status=unknown; noNewDispatch=false' }] },
    ] }
    const original = structuredClone(context)
    llmStreamMock.mockImplementation(async (model: string, provider: GenerationProvider, _conversation: Conversation, options: LlmStreamOptions) => {
      const projected = await options.prepareConversation!(context, { model, request: provider.generation(model), scope: model, measureContextBytes: value => new TextEncoder().encode(JSON.stringify(value)).byteLength })
      expect(JSON.stringify(projected)).toContain('schemasOmitted')
      expect(JSON.stringify(projected)).not.toContain('schema detail')
      expect(JSON.stringify(projected)).toContain('status=unknown; noNewDispatch=false')
      expect(context).toEqual(original)
      await options.onStreamEvent?.({ type: 'finish' })
    })
    await useChatStore().send({ sessionId: 'session-1', text: 'Continue the fixture.' })
    expect(llmStreamMock).toHaveBeenCalledOnce()
  })

  let activePinia: ReturnType<typeof createPinia> | undefined

  beforeEach(async () => {
    await memoryRepo.clear()
    await recipesRepo.clear()
    activePinia = createPinia()
    setActivePinia(activePinia)
    await memoryRepo.clear()
    useMemoryStore().enabled = false
    cardPrompt.value = 'system prompt'
    vi.spyOn(getAnalytics(), 'emit').mockImplementation((event, properties) => {
      switch (event.name) {
        case 'message_round':
          chatAnalyticsMocks.trackMessageRound(properties)
          break
        case 'message_round_failed':
          chatAnalyticsMocks.trackMessageRoundFailed(properties)
          break
        default:
          return false
      }
      return true
    })
    vi.spyOn(getAnalytics(), 'recordFirstMessage').mockImplementation(trackFirstMessageMock)
    llmStreamMock.mockReset()
    hearingMocks.enabled = false
    hearingMocks.configured = true
    hearingMocks.transcribe.mockReset()
    trackFirstMessageMock.mockReset()
    for (const analyticsMock of Object.values(chatAnalyticsMocks))
      analyticsMock.mockReset()
    redundantChatAnalyticsMocks.trackAssistantResponseCompleted.mockReset()
    redundantChatAnalyticsMocks.trackChatFailed.mockReset()
    redundantChatAnalyticsMocks.trackChatStarted.mockReset()
    redundantChatAnalyticsMocks.trackFeatureUsed.mockReset()
    getContextsSnapshotMock.mockReset()
    getContextsSnapshotMock.mockReturnValue({})
    persistSessionMessagesMock.mockReset()
    persistAssistantMessageMock.mockReset()
    forkSessionMock.mockReset()
    loadSessionMock.mockReset().mockResolvedValue(true)
    createSessionMock.mockReset().mockImplementation(async (characterId: string, options: Partial<ChatSessionMeta>) => {
      const sessionId = `created-${createSessionMock.mock.calls.length}`
      sessionMetas[sessionId] = { sessionId, userId: 'local', characterId, createdAt: 1, updatedAt: 1, ...options }
      sessionMessages[sessionId] = []
      return sessionId
    })
    deleteSessionsMock.mockReset().mockResolvedValue(undefined)
    initializeSessionMock.mockReset().mockResolvedValue(undefined)
    getChatProviderInstanceMock.mockReset().mockResolvedValue(provider)
    controlRecords.length = 0
    getToolsByNamesMock.mockReset().mockImplementation(names => names.map(name => ({
      name,
      inputSchema: { schema: { type: 'object', properties: {} } },
      execute: vi.fn(async () => 'ok'),
    })))
    visionMocks.configured = false
    visionMocks.model = 'system'
    visionMocks.useForToolImages = true
    visionMocks.runInference.mockReset()
    consciousnessModels.value = [{ id: 'gpt-test', metadata: { abilities: { vision: false } } }]
    stopTraceTransport?.()
    traceRecords.length = 0
    stopTraceTransport = configureTraceTransport({ source: 'test', clock: 'mono:test', runtime: 'test', send: record => traceRecords.push(record) })
    activeSessionIdRef.value = 'session-1'
    stageCard.value = 'alice'
    activeProviderRef.value = 'mock-provider'
    cardSelections.clear()
    cardTemperatures.clear()
    consciousnessTemperature.value = undefined
    cardPrompts.clear()
    streamingMessageRef.value = { role: 'assistant', content: '', slices: [], tool_results: [] }
    currentGeneration = 1

    for (const key of Object.keys(sessionMessages)) {
      delete sessionMessages[key]
    }
    for (const key of Object.keys(sessionMetas)) {
      delete sessionMetas[key]
    }
    // Voice sends read the character of their session.
    for (const [sessionId, characterId] of [['session-1', 'alice'], ['session-2', 'bob'], ['session-b', 'bob'], ['session-forked', 'alice']])
      sessionMetas[sessionId] = { sessionId, userId: 'local', characterId, createdAt: 1, updatedAt: 1 }

    sessionMessages['session-1'] = [{ role: 'system', content: 'system prompt', createdAt: 1, id: 'system' }]
  })

  afterEach(() => {
    if (activePinia) {
      disposePinia(activePinia)
      activePinia = undefined
    }
  })

  it('starts an existing background Compact only after the foreground tool receipt and history settle', async () => {
    const flags = useFeatureFlagsStore()
    flags.setVariant(CONVERSATION_COMPACT_FLAG.key, 'background')
    flags.setPreference(CONVERSATION_COMPACT_FLAG.key, true)

    const history = nativeCompactFixture()
    const original = structuredClone(history)
    const receiptPending = Promise.withResolvers<void>()
    const settleReceipt = Promise.withResolvers<void>()
    const historyWritePending = Promise.withResolvers<void>()
    const settleHistoryWrite = Promise.withResolvers<void>()
    let summaryRequests = 0
    let foregroundRequests = 0
    let nextProjection: Conversation | undefined
    persistAssistantMessageMock.mockImplementationOnce(async () => {
      historyWritePending.resolve()
      await settleHistoryWrite.promise
    })
    llmStreamMock.mockImplementation(async (model: string, provider: GenerationProvider, _context: Conversation, options: LlmStreamOptions) => {
      if (options.taskTools) {
        summaryRequests++
        await options.onStreamEvent?.({ type: 'text-delta', text: 'compact-fixture-note' })
        return
      }
      const prepared = await options.prepareConversation!(history, {
        model,
        providerId: options.providerId,
        request: provider.generation(model),
        scope: 'native-compact',
        measureContextBytes: value => new TextEncoder().encode(JSON.stringify(value)).byteLength,
      })
      if (++foregroundRequests === 1) {
        await options.onStreamEvent?.({ type: 'tool-call', toolCallId: 'fixture-call', toolCallType: 'function', toolName: 'fixture', args: '{}' })
        receiptPending.resolve()
        await settleReceipt.promise
        await options.onStreamEvent?.({ type: 'tool-result', toolCallId: 'fixture-call', result: 'exact local receipt' })
      }
      else {
        nextProjection = prepared
      }
      await options.onStreamEvent?.({ type: 'text-delta', text: 'Foreground answer.' })
      await options.onStreamEvent?.({ type: 'finish' })
    })

    const chat = useChatStore()
    const first = chat.send({ sessionId: 'session-1', text: 'Start one ordinary chat turn.' })
    try {
      await receiptPending.promise
      // Give the background scheduler its full quiet window: the unresolved receipt must still win.
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(summaryRequests).toBe(0)

      settleReceipt.resolve()
      await historyWritePending.promise
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(summaryRequests).toBe(0)

      settleHistoryWrite.resolve()
      await first
      await vi.waitFor(() => expect(summaryRequests).toBe(1))
      await chat.send({ sessionId: 'session-1', text: 'Continue from that native Compact summary.' })
      expect(JSON.stringify(nextProjection)).toContain('compact-fixture-note')
      expect(summaryRequests).toBe(1)
    }
    finally {
      settleReceipt.resolve()
      settleHistoryWrite.resolve()
      await first
      flags.setPreference(CONVERSATION_COMPACT_FLAG.key, undefined)
    }

    expect(history).toEqual(original)
  })

  it.each(['off', 'synchronous'] as const)('keeps native Compact %s with a regular ingest', async (mode) => {
    const flags = useFeatureFlagsStore()
    expect(flags.isEnabled(CONVERSATION_COMPACT_FLAG.key)).toBe(false)
    if (mode === 'synchronous')
      flags.setPreference(CONVERSATION_COMPACT_FLAG.key, true)
    let summaries = 0
    llmStreamMock.mockImplementation(async (model: string, provider: GenerationProvider, _context: Conversation, options: LlmStreamOptions) => {
      if (options.taskTools) {
        summaries++
        await options.onStreamEvent?.({ type: 'text-delta', text: 'synchronous fixture summary' })
        return
      }
      const projection = await options.prepareConversation!(nativeCompactFixture(), {
        model,
        request: provider.generation(model),
        scope: 'native-mode',
        measureContextBytes: value => new TextEncoder().encode(JSON.stringify(value)).byteLength,
      })
      expect(summaries).toBe(mode === 'off' ? 0 : 1)
      expect(JSON.stringify(projection).includes('synchronous fixture summary')).toBe(mode === 'synchronous')
      await options.onStreamEvent?.({ type: 'finish' })
    })

    try {
      await useChatStore().ingest('Regular chat without a task flag.', { model: 'gpt-test', chatProvider: provider })
      expect(llmStreamMock).toHaveBeenCalledTimes(mode === 'off' ? 1 : 2)
    }
    finally {
      flags.setPreference(CONVERSATION_COMPACT_FLAG.key, undefined)
    }
  })

  it('does not dispatch a cancelled summary or release another while the actual aborted stream is still open', async () => {
    const flags = useFeatureFlagsStore()
    flags.setVariant(CONVERSATION_COMPACT_FLAG.key, 'background')
    flags.setPreference(CONVERSATION_COMPACT_FLAG.key, true)
    const firstProjected = Promise.withResolvers<void>()
    const releaseActualStream = Promise.withResolvers<void>()
    const summaryPrompts: string[] = []
    llmStreamMock.mockImplementation(async (model: string, provider: GenerationProvider, context: Conversation, options: LlmStreamOptions) => {
      if (options.taskTools) {
        summaryPrompts.push(JSON.stringify(context))
        await options.onStreamEvent?.({ type: 'text-delta', text: 'fixture note' })
        return
      }
      const session = options.requestCorrelation?.conversationId ?? ''
      await options.prepareConversation!(nativeCompactFixture(session), {
        model,
        request: provider.generation(model),
        scope: 'native-cancel',
        measureContextBytes: value => new TextEncoder().encode(JSON.stringify(value)).byteLength,
      })
      if (session === 'session-1') {
        firstProjected.resolve()
        // This fake transport deliberately ignores cancellation until it really returns.
        await releaseActualStream.promise
      }
      await options.onStreamEvent?.({ type: 'finish' })
    })

    const chat = useChatStore()
    const sendA = chat.send({ sessionId: 'session-1', messageId: 'cancelled', text: 'Open foreground on A.' })
    try {
      await firstProjected.promise
      await chat.send({ sessionId: 'session-2', text: 'Finish foreground on B.' })
      await chat.cancelPendingSends('session-1')
      await sendA
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(summaryPrompts).toEqual([])
      releaseActualStream.resolve()
      await vi.waitFor(() => expect(summaryPrompts).toHaveLength(1))
      expect(summaryPrompts[0]).toContain('session-2')
      expect(summaryPrompts[0]).not.toContain('session-1')
    }
    finally {
      releaseActualStream.resolve()
      await sendA
      flags.setPreference(CONVERSATION_COMPACT_FLAG.key, undefined)
    }
  })

  it('frees a cancelled preparing send without waiting for its blocked session read', async () => {
    const flags = useFeatureFlagsStore()
    flags.setVariant(CONVERSATION_COMPACT_FLAG.key, 'background')
    flags.setPreference(CONVERSATION_COMPACT_FLAG.key, true)
    const readStarted = Promise.withResolvers<void>()
    const finishRead = Promise.withResolvers<boolean>()
    let foregrounds = 0
    let summaries = 0
    llmStreamMock.mockImplementation(async (model: string, provider: GenerationProvider, _context: Conversation, options: LlmStreamOptions) => {
      if (options.taskTools) {
        summaries++
        await options.onStreamEvent?.({ type: 'text-delta', text: 'fixture note' })
        return
      }
      foregrounds++
      await options.prepareConversation!(nativeCompactFixture(), {
        model,
        request: provider.generation(model),
        scope: 'native-paused-read',
        measureContextBytes: value => new TextEncoder().encode(JSON.stringify(value)).byteLength,
      })
      await options.onStreamEvent?.({ type: 'finish' })
    })

    const chat = useChatStore()
    await chat.send({ sessionId: 'session-1', text: 'Queue a background snapshot.' })
    loadSessionMock.mockImplementationOnce(() => {
      readStarted.resolve()
      return finishRead.promise
    })
    const second = chat.send({ sessionId: 'session-2', text: 'A send still preparing.' }).catch(error => error)
    try {
      await readStarted.promise
      await new Promise(resolve => setTimeout(resolve, 100))
      expect(summaries).toBe(0)
      await chat.cancelPendingSends('session-2')
      // This assertion completes while the cancelled read is still held.
      await vi.waitFor(() => expect(summaries).toBe(1))
      finishRead.resolve(true)
      expect(await second).toMatchObject({ name: 'AbortError' })
      expect(foregrounds).toBe(1)
    }
    finally {
      finishRead.resolve(true)
      await second
      flags.setPreference(CONVERSATION_COMPACT_FLAG.key, undefined)
    }
  })

  it('samples direct ingest sticker eligibility before the caller can change it', async () => {
    const chat = useChatStore()
    const stickers = useStickersStore()
    const prompts: string[] = []
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, context: Conversation, options: LlmStreamOptions) => {
      prompts.push(JSON.stringify(context))
      await options.onStreamEvent?.({ type: 'finish' })
    })

    stickers.enabled = false
    stickers.frequency = 100
    try {
      const first = chat.ingest('Send while stickers are disabled.', { model: 'gpt-test', chatProvider: provider })
      stickers.enabled = true
      await first
      await chat.ingest('Send after enabling stickers.', { model: 'gpt-test', chatProvider: provider })
      expect(prompts).toHaveLength(2)
      expect(prompts[0]).not.toContain('<|STICKER')
      expect(prompts[1]).toContain('<|STICKER')
    }
    finally {
      stickers.resetState()
    }
  })

  it('stops a Host notice cancelled while its target is loading before storage', async () => {
    const held = Promise.withResolvers<boolean>()
    const started = Promise.withResolvers<void>()
    loadSessionMock.mockImplementationOnce(async () => {
      started.resolve()
      return await held.promise
    })
    const store = useChatStore()
    const control = new AbortController()
    const queued = store.notifyConversation('session-1', { source: 'airi:terminal-settlement', text: 'Controlled execution result.', messageId: 'terminal:queued-action' }, { waitForCompletion: false, signal: control.signal })
    await started.promise
    control.abort(new Error('The original request was cancelled.'))
    held.resolve(true)
    expect(await queued).toBeUndefined()
    expect(llmStreamMock).not.toHaveBeenCalled()
    expect(sessionMessages['session-1'].some(message => message.id === 'terminal:queued-action')).toBe(false)
  })

  it('takes the report of a card as a notice that names the card, not as a message of the owner', async () => {
    const onReport = vi.spyOn(useCardRuntimeStore(), 'onReport')
    const store = useChatStore()
    const answering: boolean[] = []
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _messages: Conversation, options: StreamOptions) => {
      answering.push(store.stageAnswering)
      await options.onStreamEvent?.({ type: 'finish' })
    })
    leadQuietSituation()
    const seen: ChatHistoryItem[] = []
    onTestFinished(store.onBeforeSend(async (_text, context) => {
      seen.push(context.message)
    }))
    onReport.mock.calls[0][0]({ sessionId: 'session-1', recipe: 'Chess', recipeId: 'user:chess', text: 'White won.', mixed: false })

    const report = { role: 'user', content: 'White won.', notice: { source: 'card:Chess' }, sentByCard: { source: 'card:Chess', recipeId: 'user:chess' } }
    await vi.waitFor(() => expect(sessionMessages['session-1']).toContainEqual(expect.objectContaining(report)))
    // The Host reads the card here and asks for each action of the turn.
    await vi.waitFor(() => expect(seen).toEqual([expect.objectContaining({ notice: report.notice, sentByCard: report.sentByCard })]))
    await vi.waitFor(() => expect(store.activeTurns).toHaveLength(0))
    // The user waits for no answer here, so she shows no thinking.
    expect(answering).toEqual([false])
  })

  it('stores the report of a card during do-not-disturb, and answers it once the mind admits it', async () => {
    const onReport = vi.spyOn(useCardRuntimeStore(), 'onReport')
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _messages: Conversation, options: StreamOptions) => {
      await options.onStreamEvent?.({ type: 'finish' })
    })
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const store = useChatStore()
    const behavior = useCharacterBehaviorSettings()
    await behavior.update({ speaking: { dontDisturb: true } })
    onTestFinished(async () => {
      await behavior.update({ speaking: { dontDisturb: false } })
    })
    leadQuietSituation()
    const requestNotice = vi.spyOn(useSituationStore(), 'requestNotice')
    const sent = Promise.withResolvers<ChatHistoryItem>()
    onTestFinished(store.onBeforeSend(async (_text, context) => sent.resolve(context.message)))

    onReport.mock.calls[0][0]({ sessionId: 'session-1', recipe: 'Chess', recipeId: 'user:chess', text: 'White won.', mixed: false })
    await vi.waitFor(() => expect(requestNotice).toHaveBeenCalledOnce())
    expect(sessionMessages['session-1']).toContainEqual(expect.objectContaining({ content: 'White won.', notice: { source: 'card:Chess' } }))
    // The gate of the mind ticks every 2 s, so it looks at the waiting report twice here.
    for (let second = 0; second < 5; second++) {
      reportQuietDesktop()
      await vi.advanceTimersByTimeAsync(1_000)
    }
    expect(store.activeTurns).toHaveLength(0)
    expect(llmStreamMock).not.toHaveBeenCalled()

    await behavior.update({ speaking: { dontDisturb: false } })
    reportQuietDesktop()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await sent.promise).toMatchObject({ content: 'White won.', sentByCard: { recipeId: 'user:chess' } })
    await vi.waitFor(() => expect(store.activeTurns).toHaveLength(0))
    expect(llmStreamMock).toHaveBeenCalledOnce()
  })

  it('announces a result in a conversation of the character on stage that no window shows', async () => {
    const store = useChatStore()
    leadQuietSituation()
    activeSessionIdRef.value = 'session-2'
    sessionMetas['older-session'] = { sessionId: 'older-session', userId: 'local', characterId: 'alice', createdAt: 1, updatedAt: 1 }

    await store.notifyConversation('older-session', { source: 'host:task', text: 'A task result.', messageId: 'older-result' })

    expect(sessionMessages['older-session'].some(message => message.id === 'older-result')).toBe(true)
    expect(llmStreamMock).toHaveBeenCalledOnce()
  })

  it('stores a result for a character who is not on stage, also in the open chat, and starts no reply', async () => {
    const store = useChatStore()
    leadQuietSituation()
    activeSessionIdRef.value = 'session-2'

    const receipt = await store.notifyConversation('session-2', { source: 'host:task', text: 'A task result.', messageId: 'guest-result' })

    expect(receipt).toEqual({ sessionId: 'session-2', messageId: 'guest-result' })
    expect(sessionMessages['session-2']).toContainEqual(expect.objectContaining({ id: 'guest-result', content: 'A task result.' }))
    expect(llmStreamMock).not.toHaveBeenCalled()
  })

  it('keeps a result that is pending during a stage switch in its session, unannounced, also after she returns', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const behavior = useCharacterBehaviorSettings()
    await behavior.update({ speaking: { dontDisturb: true } })
    onTestFinished(async () => {
      await behavior.update({ speaking: { dontDisturb: false } })
    })
    const store = useChatStore()
    leadQuietSituation()
    const requestNotice = vi.spyOn(useSituationStore(), 'requestNotice')
    const pending = store.notifyConversation('session-1', { source: 'host:task', text: 'A task result.', messageId: 'pending-result' })
    await vi.waitFor(() => expect(requestNotice).toHaveBeenCalledOnce())

    stageCard.value = 'bob'
    await behavior.update({ speaking: { dontDisturb: false } })
    for (const next of ['bob', 'alice']) {
      stageCard.value = next
      for (let second = 0; second < 4; second++) {
        reportQuietDesktop()
        await vi.advanceTimersByTimeAsync(1_000)
      }
    }

    expect(await pending).toEqual({ sessionId: 'session-1', messageId: 'pending-result' })
    expect(sessionMessages['session-1'].filter(message => message.id === 'pending-result')).toHaveLength(1)
    expect(sessionMessages['session-2'] ?? []).toEqual([])
    expect(llmStreamMock).not.toHaveBeenCalled()
  })

  it('leaves an admitted result unanswered when its character leaves the stage while the turn is prepared', async () => {
    const store = useChatStore()
    leadQuietSituation()
    const preparing = Promise.withResolvers<boolean>()
    // The first load belongs to the storage of the result, the second one to the preparation of its reply.
    loadSessionMock.mockResolvedValueOnce(true).mockImplementationOnce(() => preparing.promise)
    const delivered = store.notifyConversation('session-1', { source: 'host:task', text: 'A task result.', messageId: 'late-result' })
    await vi.waitFor(() => expect(loadSessionMock).toHaveBeenCalledTimes(2))

    stageCard.value = 'bob'
    preparing.resolve(true)
    await delivered

    expect(sessionMessages['session-1'].some(message => message.id === 'late-result')).toBe(true)
    expect(llmStreamMock).not.toHaveBeenCalled()
  })

  it('acknowledges a stored Host notice without tying the new generation to delivery cleanup', async () => {
    const held = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    let generationSignal: AbortSignal | undefined
    llmStreamMock.mockImplementationOnce(async (_model: string, _provider: GenerationProvider, _messages: Conversation, options: StreamOptions) => {
      generationSignal = options.abortSignal
      started.resolve()
      await held.promise
      await options.onStreamEvent?.({ type: 'finish' })
    })
    const store = useChatStore()
    leadQuietSituation()
    const control = new AbortController()
    const receipt = await store.notifyConversation('session-1', { source: 'airi:terminal-settlement', text: 'Controlled execution result.', messageId: 'terminal:stored-action' }, { waitForCompletion: false, signal: control.signal })
    await started.promise
    control.abort(new Error('The Main delivery context has finished.'))
    expect(receipt).toEqual({ sessionId: 'session-1', messageId: 'terminal:stored-action' })
    expect(generationSignal?.aborted).toBe(false)
    const finished = store.notifyConversation('session-1', { source: 'airi:terminal-settlement', text: 'Controlled execution result.', messageId: 'terminal:stored-action' })
    held.resolve()
    await finished
    expect(store.activeTurns).toHaveLength(0)
    expect(sessionMessages['session-1'].find(message => message.id === receipt?.messageId)).toMatchObject({ notice: { source: 'airi:terminal-settlement' } })
    expect(llmStreamMock).toHaveBeenCalledOnce()
  })

  it('keeps the existing default of awaiting a notice generation before returning', async () => {
    const held = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    llmStreamMock.mockImplementationOnce(async () => {
      started.resolve()
      await held.promise
    })
    const store = useChatStore()
    leadQuietSituation()
    let finished = false
    const delivery = store.notifyConversation('session-1', { source: 'background-task', text: 'Controlled task result.' }).then((receipt) => {
      finished = true
      return receipt
    })
    await started.promise
    expect(finished).toBe(false)
    held.resolve()
    expect(await delivery).toMatchObject({ sessionId: 'session-1' })
    expect(finished).toBe(true)
  })

  it('answers a repeated terminal delivery with one receipt, one stored notice, and one announcement', async () => {
    const store = useChatStore()
    leadQuietSituation()
    const notice = { source: 'airi:terminal-settlement', text: 'Controlled execution result.', messageId: 'terminal:repeated-action' }
    const [first, second] = await Promise.all([
      store.notifyConversation('session-1', notice, { waitForCompletion: false }),
      store.notifyConversation('session-1', notice, { waitForCompletion: false }),
    ])
    expect(first).toEqual({ sessionId: 'session-1', messageId: notice.messageId })
    expect(second).toEqual(first)
    await store.notifyConversation('session-1', notice)
    expect(await store.notifyConversation('session-1', notice, { waitForCompletion: false })).toEqual(first)
    expect(sessionMessages['session-1'].filter(message => message.id === notice.messageId)).toHaveLength(1)
    expect(llmStreamMock).toHaveBeenCalledOnce()
  })

  it('keeps a notice store-only when no leader mind can admit its announcement', async () => {
    const store = useChatStore()
    const notice = { source: 'host:task', text: 'A task result.', messageId: 'notice-without-mind' }
    expect(await store.notifyConversation('session-1', notice)).toEqual({ sessionId: 'session-1', messageId: notice.messageId })
    expect(sessionMessages['session-1'].filter(message => message.id === notice.messageId)).toHaveLength(1)
    expect(llmStreamMock).not.toHaveBeenCalled()
  })

  it('stores a notice while another generation holds the conversation FIFO', async () => {
    const held = Promise.withResolvers<void>()
    const started = Promise.withResolvers<void>()
    llmStreamMock.mockImplementationOnce(async () => {
      started.resolve()
      await held.promise
    })
    const store = useChatStore()
    leadQuietSituation()
    const first = store.send({ sessionId: 'session-1', text: 'An owner request.' })
    await started.promise
    const notice = { source: 'host:task', text: 'A task result.', messageId: 'notice-during-generation' }
    expect(await store.notifyConversation('session-1', notice, { waitForCompletion: false })).toEqual({ sessionId: 'session-1', messageId: notice.messageId })
    expect(sessionMessages['session-1'].filter(message => message.id === notice.messageId)).toHaveLength(1)
    expect(llmStreamMock).toHaveBeenCalledOnce()
    const completed = store.notifyConversation('session-1', notice)
    held.resolve()
    await first
    // The generating owner turn held the announcement; the next voice tick admits it.
    expect(await useSituationObservabilityStore().evaluateGate()).toMatchObject({ status: 'evaluated', decision: { fire: false, reason: 'voice-priority' } })
    await completed
    expect(llmStreamMock).toHaveBeenCalledTimes(2)
    expect(sessionMessages['session-1'].filter(message => message.id === notice.messageId)).toHaveLength(1)
  })

  it('cancels a named submission while session preparation is pending', async () => {
    const loading = Promise.withResolvers<boolean>()
    loadSessionMock.mockReturnValueOnce(loading.promise)
    const store = useChatStore()
    const submission = store.submit({ sessionId: 'session-1', messageId: 'pending-input', text: 'Stop this request' })
    const rejected = expect(submission).rejects.toThrow('Chat turn cancelled')
    await store.cancelTurn({ sessionId: 'session-1', turnId: 'pending-input' })
    loading.resolve(true)
    await rejected
    expect(llmStreamMock).not.toHaveBeenCalled()
    expect(sessionMessages['session-1'].some(message => message.id === 'pending-input')).toBe(false)
  })

  it('gives an owner send its character and general memory index and all three memory tools', async () => {
    const memory = useMemoryStore()
    memory.enabled = true
    const own = await memory.write({ description: 'Alice fact', body: 'Alice memory body' }, 'alice')
    const shared = await memory.write({ description: 'General fact', body: 'General memory body' }, 'alice')
    await memory.makeGeneral(shared!)
    const other = await memory.write({ description: 'Bob fact', body: 'Bob memory body' }, 'bob')
    const index = memory.indexFor('alice')
    const runtimeFactory = vi.spyOn(coreAgent, 'createChatOrchestratorRuntime')
    onTestFinished(() => runtimeFactory.mockRestore())
    const store = useChatStore()
    const runtime: ReturnType<typeof coreAgent.createChatOrchestratorRuntime> = runtimeFactory.mock.results[0].value
    const submit = vi.spyOn(runtime, 'submit')
    const resolvedToolNames: string[][] = []
    const prompts: string[] = []
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: StreamOptions) => {
      resolvedToolNames.push((await resolveCustomTools(options.tools)).map(tool => tool.name))
      prompts.push((await options.resolveStep!()).systemPrompt)
      await options.onStreamEvent?.({ type: 'finish' })
    })

    await store.send({ sessionId: 'session-1', text: 'Recall what you know' })

    const prepared = submit.mock.calls[0][1]
    expect((await prepared.resolveStep!()).systemPrompt).toContain(composeMemoryPrompt(index, { approvals: true, recipes: true }))
    // The owner's chat also gets the recipe tools, and the card tool with its icon search, which are on by default.
    expect(resolvedToolNames).toEqual([[
      'configure_wake_words',
      'builtIn_readMemory',
      'builtIn_writeMemory',
      'builtIn_forgetMemory',
      'builtIn_shareMemory',
      'builtIn_changeGeneralMemory',
      'builtIn_useRecipe',
      'builtIn_proposeRecipe',
      'builtIn_readRecipe',
      'builtIn_drawCard',
      'builtIn_searchIcons',
      'builtIn_askQuestions',
    ]])
    expect(prompts[0]).toContain(composeMemoryPrompt(index, { approvals: true, recipes: true }))
    expect(prompts[0]).toContain(`- ${own!.id}: Alice fact`)
    expect(prompts[0]).toContain(`- ${shared!.id} (general): General fact`)
    expect(prompts[0]).not.toContain(other!.id)
    expect(prompts[0]).not.toContain('Bob fact')
    expect(prepared.toolReferences).toBeUndefined()
  })

  it('gives direct ingest the memory index in its prompt and the reply cap, without memory tools', async () => {
    const memory = useMemoryStore()
    memory.enabled = true
    await memory.write({ description: 'Alice fact', body: 'Alice memory body' }, 'alice')
    const index = memory.indexFor('alice')
    const steps: Awaited<ReturnType<NonNullable<StreamOptions['resolveStep']>>>[] = []
    const toolNames: string[][] = []
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: StreamOptions) => {
      steps.push(await options.resolveStep!())
      toolNames.push((await resolveCustomTools(options.tools)).map(tool => tool.name))
      await options.onStreamEvent?.({ type: 'finish' })
    })

    await useChatStore().ingest('Recall what you know', { model: 'gpt-test', chatProvider: provider })

    expect(steps).toHaveLength(1)
    expect(steps[0].systemPrompt).toContain(composeMemoryPrompt(index, { recipes: true }))
    expect(steps[0].maxTokens).toBe(REPLY_MAX_TOKENS)
    expect(toolNames.flat().filter(name => name.startsWith('builtIn_') && name.endsWith('Memory'))).toEqual([])
  })

  it('shows the sent system prompt, memory index included, in the prompt projection', async () => {
    const memory = useMemoryStore()
    memory.enabled = true
    const own = await memory.write({ description: 'Alice fact', body: 'Alice memory body' }, 'alice')
    const sent: string[] = []
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: StreamOptions) => {
      // The provider adapter sends the resolved step prompt in place of the system message.
      sent.push((await options.resolveStep!()).systemPrompt)
      await options.onStreamEvent?.({ type: 'finish' })
    })

    await useChatStore().send({ sessionId: 'session-1', text: 'Recall what you know' })

    const projection = useContextObservabilityStore().lastPromptProjection?.composedMessage ?? []
    expect(sent).toHaveLength(1)
    expect(sent[0]).toContain(`Memory index:\n- ${own!.id}: Alice fact`)
    expect(projection.filter(message => message.role === 'system')).toEqual([{ role: 'system', content: sent[0] }])
  })

  it('shows a card edited after the session started in the prompt projection', async () => {
    // The stored system message still holds the card text of the session start.
    sessionMessages['session-1'] = [{ role: 'system', content: 'Original Alice card', createdAt: 1, id: 'system' }]
    cardPrompts.set('alice', 'Edited Alice card')
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: StreamOptions) => {
      await options.onStreamEvent?.({ type: 'finish' })
    })

    await useChatStore().send({ sessionId: 'session-1', text: 'Hello' })

    const system = JSON.stringify(useContextObservabilityStore().lastPromptProjection?.composedMessage?.filter(message => message.role === 'system'))
    expect(system).toContain('Edited Alice card')
    expect(system).not.toContain('Original Alice card')
  })

  it('omits memory tools and the memory prompt when memory is disabled', async () => {
    const memory = useMemoryStore()
    memory.enabled = true
    const entry = await memory.write({ description: 'Remembered fact', body: 'Memory body' }, 'alice')
    memory.enabled = false
    const resolvedToolNames: string[][] = []
    const prompts: string[] = []
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: StreamOptions) => {
      resolvedToolNames.push((await resolveCustomTools(options.tools)).map(tool => tool.name))
      prompts.push((await options.resolveStep!()).systemPrompt)
      await options.onStreamEvent?.({ type: 'finish' })
    })

    await useChatStore().send({ sessionId: 'session-1', text: 'Hello' })

    expect(resolvedToolNames).toEqual([['configure_wake_words', 'builtIn_useRecipe', 'builtIn_proposeRecipe', 'builtIn_readRecipe', 'builtIn_drawCard', 'builtIn_searchIcons', 'builtIn_askQuestions']])
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).not.toContain('Long-term memory.')
    expect(prompts[0]).not.toContain(entry!.id)
  })

  it('passes only read memory through both unprompted tool gates with the memory index', async () => {
    const memory = useMemoryStore()
    memory.enabled = true
    await memory.write({ description: 'Alice fact', body: 'Alice memory body' }, 'alice')
    const index = memory.indexFor('alice')
    const runtimeFactory = vi.spyOn(coreAgent, 'createChatOrchestratorRuntime')
    onTestFinished(() => runtimeFactory.mockRestore())
    const chat = captureChatControls()
    useChatStore()
    const runtime: ReturnType<typeof coreAgent.createChatOrchestratorRuntime> = runtimeFactory.mock.results[0].value
    const submit = vi.spyOn(runtime, 'submit')
    // Keep both production tool gates; only the provider transport is mocked in this case.
    const { useLLM } = await vi.importActual<typeof import('./ai/chat-llm/llm')>('./ai/chat-llm/llm')
    llmStreamMock.mockImplementation(useLLM().stream)
    const requests: { messages: Message[], tools?: { function: { name: string } }[] }[] = []
    const fetch = async (request: Request) => {
      requests.push(await request.json())
      return new Response('data: {"choices":[{"index":0,"delta":{"content":"<|SILENT|>"},"finish_reason":"stop"}]}\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    }
    getChatProviderInstanceMock.mockResolvedValue(createOpenAICompatibleProvider({ baseURL: 'https://example.com/v1/', fetch }))

    const result = await chat.submitUnprompted({ topicKey: 'memory', topicText: 'Recall Alice fact' })

    expect(result.status).toBe('declined')
    const prepared = submit.mock.calls[0][1]
    expect((await resolveCustomTools(prepared.unpromptedTools)).map(tool => tool.name)).toEqual(['builtIn_readMemory'])
    expect(llmStreamMock).toHaveBeenCalledOnce()
    const options: StreamOptions = llmStreamMock.mock.calls[0][3]
    expect((await resolveCustomTools(options.tools)).map(tool => tool.name)).toEqual(['builtIn_readMemory'])
    const { systemPrompt } = await options.resolveStep!()
    expect(systemPrompt).toContain(composeMemoryPrompt(index))
    expect(systemPrompt).not.toContain('builtIn_drawCard')
    expect(systemPrompt).not.toContain('builtIn_askQuestions')
    expect(requests).toHaveLength(1)
    expect(requests[0].tools?.map(tool => tool.function.name)).toEqual(['builtIn_readMemory'])
    expect(JSON.stringify(requests[0].messages)).toContain(index.replaceAll('\n', '\\n'))
  })

  it('waits for the transcript of a submitted voice message instead of transcribing the file', async () => {
    const requests: Conversation[] = []
    llmStreamMock.mockImplementation(async (model: string, chatProvider: GenerationProvider, context: Conversation, options: LlmStreamOptions) => {
      const measureContextBytes = (value: Conversation) => new TextEncoder().encode(JSON.stringify(conversationToChatMessages(value))).byteLength
      requests.push(await options.prepareConversation!(context, { model, providerId: options.providerId, request: chatProvider.generation(model), scope: 'audio-model', measureContextBytes }))
      await options.onStreamEvent?.({ type: 'finish' })
    })
    const store = useChatStore()
    await store.submit({
      sessionId: 'session-1',
      messageId: 'voice-1',
      text: '',
      attachments: [{ type: 'audio', mimeType: 'audio/wav', data: 'UklGRg==' }],
      audioTranscriptPending: true,
    })

    // The message is in the chat at once. The text-only model waits for its transcript.
    expect(sessionMessages['session-1'].some(message => message.id === 'voice-1')).toBe(true)
    await nextTick()
    expect(llmStreamMock).not.toHaveBeenCalled()

    await store.settleAudioTranscript({ sessionId: 'session-1', messageId: 'voice-1', transcript: 'hello there' })

    await vi.waitFor(() => expect(requests).toHaveLength(1))
    expect(requests[0].turns.findLast(turn => turn.type === 'user')).toMatchObject({
      content: expect.arrayContaining([{ type: 'text', text: 'hello there' }]),
    })
    expect(sessionMessages['session-1'].find(message => message.id === 'voice-1')?.audioTranscripts).toEqual(['hello there'])
  })

  describe('with Hearing enabled and a text-only model', () => {
    function seedEarlierVoiceMessage() {
      sessionMessages['session-1'] = [
        { role: 'system', content: 'system prompt', createdAt: 1, id: 'system' },
        { role: 'user', content: [{ type: 'input_audio', input_audio: { data: 'UklGRg==', format: 'wav' } }], createdAt: 2, id: 'old-voice' },
      ] as ChatHistoryItem[]
    }

    async function* emptyTranscription() {
      yield { type: 'update', segments: [{ text: '' }] }
      yield { type: 'complete' }
    }

    // https://github.com/moeru-ai/airi/issues/3552
    // ROOT CAUSE:
    //
    // Each send transcribes every earlier recording again. A silent clip returns no text.
    // `prepareTextOnlyAudioContext` threw for that result and stopped every later send.
    //
    // We fixed this by throwing only for the last user turn. An earlier recording becomes a placeholder.
    it('sends a typed message when an earlier recording transcribes to nothing (Issue #3552)', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      hearingMocks.enabled = true
      hearingMocks.transcribe.mockImplementation(emptyTranscription)
      seedEarlierVoiceMessage()
      const requests: Conversation[] = []
      llmStreamMock.mockImplementation(async (model: string, chatProvider: GenerationProvider, context: Conversation, options: LlmStreamOptions) => {
        const measureContextBytes = (value: Conversation) => new TextEncoder().encode(JSON.stringify(conversationToChatMessages(value))).byteLength
        requests.push(await options.prepareConversation!(context, { model, providerId: options.providerId, request: chatProvider.generation(model), scope: 'text-model', measureContextBytes }))
        await options.onStreamEvent?.({ type: 'finish' })
      })

      await useChatStore().send({ sessionId: 'session-1', text: 'typed after a silent clip' })

      expect(requests).toHaveLength(1)
      expect(JSON.stringify(requests[0])).toContain('stage.chat.audio.transcription-unavailable')
      expect(JSON.stringify(requests[0])).toContain('typed after a silent clip')
      // A placeholder is request text. The stored message must stay without a transcript.
      expect(sessionMessages['session-1'].find(message => message.id === 'old-voice')?.audioTranscripts).toBeUndefined()
    })

    it('sends a typed message when an earlier recording fails to transcribe (Issue #3552)', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      hearingMocks.enabled = true
      hearingMocks.transcribe.mockImplementation(async function* () {
        throw new Error('provider unreachable')
      })
      seedEarlierVoiceMessage()
      const requests: Conversation[] = []
      llmStreamMock.mockImplementation(async (model: string, chatProvider: GenerationProvider, context: Conversation, options: LlmStreamOptions) => {
        const measureContextBytes = (value: Conversation) => new TextEncoder().encode(JSON.stringify(conversationToChatMessages(value))).byteLength
        requests.push(await options.prepareConversation!(context, { model, providerId: options.providerId, request: chatProvider.generation(model), scope: 'text-model', measureContextBytes }))
        await options.onStreamEvent?.({ type: 'finish' })
      })

      await useChatStore().send({ sessionId: 'session-1', text: 'typed after a failed clip' })

      expect(requests).toHaveLength(1)
      expect(JSON.stringify(requests[0])).toContain('stage.chat.audio.transcription-unavailable')
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('An earlier recording could not be transcribed'), expect.any(Error))
    })

    it('sends a typed message when an earlier recording has no transcription provider (Issue #3552)', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      hearingMocks.enabled = true
      hearingMocks.configured = false
      seedEarlierVoiceMessage()
      const requests: Conversation[] = []
      llmStreamMock.mockImplementation(async (model: string, chatProvider: GenerationProvider, context: Conversation, options: LlmStreamOptions) => {
        const measureContextBytes = (value: Conversation) => new TextEncoder().encode(JSON.stringify(conversationToChatMessages(value))).byteLength
        requests.push(await options.prepareConversation!(context, { model, providerId: options.providerId, request: chatProvider.generation(model), scope: 'text-model', measureContextBytes }))
        await options.onStreamEvent?.({ type: 'finish' })
      })

      await useChatStore().send({ sessionId: 'session-1', text: 'typed without a provider' })

      expect(JSON.stringify(requests[0])).toContain('stage.chat.audio.transcription-unavailable')
      expect(hearingMocks.transcribe).not.toHaveBeenCalled()
    })

    it('reports a missing transcription provider for the recording that is sent now (Issue #3552)', async () => {
      hearingMocks.enabled = true
      hearingMocks.configured = false
      sessionMessages['session-1'] = [{ role: 'system', content: 'system prompt', createdAt: 1, id: 'system' }]
      llmStreamMock.mockImplementation(async (model: string, chatProvider: GenerationProvider, context: Conversation, options: LlmStreamOptions) => {
        const measureContextBytes = (value: Conversation) => new TextEncoder().encode(JSON.stringify(conversationToChatMessages(value))).byteLength
        await options.prepareConversation!(context, { model, providerId: options.providerId, request: chatProvider.generation(model), scope: 'text-model', measureContextBytes })
      })

      await expect(useChatStore().send({
        sessionId: 'session-1',
        text: '',
        attachments: [{ type: 'audio', mimeType: 'audio/wav', data: 'UklGRg==' }],
      })).rejects.toThrow('Configure a transcription provider')
    })

    it('does not request a failed earlier recording again on the next send (Issue #3552)', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      hearingMocks.enabled = true
      hearingMocks.transcribe.mockImplementation(emptyTranscription)
      seedEarlierVoiceMessage()
      llmStreamMock.mockImplementation(async (model: string, chatProvider: GenerationProvider, context: Conversation, options: LlmStreamOptions) => {
        const measureContextBytes = (value: Conversation) => new TextEncoder().encode(JSON.stringify(conversationToChatMessages(value))).byteLength
        await options.prepareConversation!(context, { model, providerId: options.providerId, request: chatProvider.generation(model), scope: 'text-model', measureContextBytes })
        await options.onStreamEvent?.({ type: 'finish' })
      })

      await useChatStore().send({ sessionId: 'session-1', text: 'first' })
      await useChatStore().send({ sessionId: 'session-1', text: 'second' })

      expect(hearingMocks.transcribe).toHaveBeenCalledTimes(1)
    })

    it('still reports an empty transcription of the recording that is sent now (Issue #3552)', async () => {
      hearingMocks.enabled = true
      hearingMocks.transcribe.mockImplementation(emptyTranscription)
      sessionMessages['session-1'] = [{ role: 'system', content: 'system prompt', createdAt: 1, id: 'system' }]
      llmStreamMock.mockImplementation(async (model: string, chatProvider: GenerationProvider, context: Conversation, options: LlmStreamOptions) => {
        const measureContextBytes = (value: Conversation) => new TextEncoder().encode(JSON.stringify(conversationToChatMessages(value))).byteLength
        await options.prepareConversation!(context, { model, providerId: options.providerId, request: chatProvider.generation(model), scope: 'text-model', measureContextBytes })
      })

      await expect(useChatStore().send({
        sessionId: 'session-1',
        text: '',
        attachments: [{ type: 'audio', mimeType: 'audio/wav', data: 'UklGRg==' }],
      })).rejects.toThrow('The recording has no completed transcription')
    })
  })

  it('removes a submitted voice message whose transcript has no speech', async () => {
    const store = useChatStore()
    await store.submit({
      sessionId: 'session-1',
      messageId: 'voice-silent',
      text: '',
      attachments: [{ type: 'audio', mimeType: 'audio/wav', data: 'UklGRg==' }],
      audioTranscriptPending: true,
    })

    await store.settleAudioTranscript({ sessionId: 'session-1', messageId: 'voice-silent', transcript: '' })

    // The turn ends without a reply or an error message.
    expect(sessionMessages['session-1']).toEqual([{ role: 'system', content: 'system prompt', createdAt: 1, id: 'system' }])
    expect(llmStreamMock).not.toHaveBeenCalled()
  })

  it('uses the target character settings for a text send to another session', async () => {
    cardSelections.set('bob', { provider: 'bob-provider', model: 'bob-model' })
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _messages: Conversation, options: StreamOptions) => {
      await options.onStreamEvent?.({ type: 'finish' })
    })
    const store = useChatStore()
    await store.send({ sessionId: 'session-2', text: 'For Bob' })

    expect(getChatProviderInstanceMock).toHaveBeenCalledWith('bob-provider', { reasoning: 'disabled' })
    expect(getChatProviderInstanceMock).not.toHaveBeenCalledWith('mock-provider', expect.anything())
    expect(llmStreamMock.mock.calls[0]?.[0]).toBe('bob-model')
    expect(activeSessionIdRef.value).toBe('session-1')
  })

  it('keeps a queued typed turn on its session character after the active card changes', async () => {
    cardSelections.set('alice', { provider: 'alice-provider', model: 'alice-model' })
    const firstStream = Promise.withResolvers<void>()
    const steps: Array<{ model: string, providerId: string }> = []
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _messages: Conversation, options: StreamOptions) => {
      if (llmStreamMock.mock.calls.length === 1)
        await firstStream.promise
      const step = await options.resolveStep!()
      steps.push({ model: step.model, providerId: step.providerId })
      await options.onStreamEvent?.({ type: 'finish' })
    })
    const store = useChatStore()
    const first = store.send({ sessionId: 'session-1', text: 'First' })
    await vi.waitFor(() => expect(llmStreamMock).toHaveBeenCalledOnce())
    const queued = store.send({ sessionId: 'session-1', text: 'Queued' })
    await vi.waitFor(() => expect(store.pendingQueuedSendCount).toBe(1))

    // Selecting another card writes its selection into the active consciousness settings.
    activeProviderRef.value = 'selected-card-provider'
    activeModelRef.value = 'selected-card-model'
    try {
      firstStream.resolve()
      await Promise.all([first, queued])
    }
    finally {
      activeModelRef.value = 'gpt-test'
    }

    expect(llmStreamMock.mock.calls[1]?.[0]).toBe('alice-model')
    expect(steps).toEqual([
      { model: 'alice-model', providerId: 'alice-provider' },
      { model: 'alice-model', providerId: 'alice-provider' },
    ])
    expect(getChatProviderInstanceMock).not.toHaveBeenCalledWith('selected-card-provider', expect.anything())
  })

  it('reads the session character settings and prompt again before each model step', async () => {
    cardSelections.set('alice', { provider: 'alice-provider', model: 'alice-model' })
    cardPrompts.set('alice', 'Alice prompt')
    const steps: Awaited<ReturnType<NonNullable<StreamOptions['resolveStep']>>>[] = []
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _messages: Conversation, options: StreamOptions) => {
      steps.push(await options.resolveStep!())
      // A tool round edits the character before the next model request.
      cardSelections.set('alice', { provider: 'another-provider', model: 'chat-auto' })
      cardPrompts.set('alice', 'Edited Alice prompt')
      steps.push(await options.resolveStep!())
      await options.onStreamEvent?.({ type: 'finish' })
    })
    const store = useChatStore()
    await store.send({ sessionId: 'session-1', text: 'Use a tool' })

    expect(steps[0]).toMatchObject({ model: 'alice-model', providerId: 'alice-provider', systemPrompt: `${systemPrefixOf(['Alice prompt', registerPrompt.value].filter(Boolean).join('\n\n'), stageContract.value)}\n\n${TOOLSET_SEGMENT}` })
    expect(steps[0]?.headers).toEqual({})
    expect(steps[1]).toMatchObject({ model: 'chat-auto', providerId: 'another-provider', systemPrompt: `${systemPrefixOf(['Edited Alice prompt', registerPrompt.value].filter(Boolean).join('\n\n'), stageContract.value)}\n\n${TOOLSET_SEGMENT}` })
    expect(steps[1]?.headers).toEqual({})
    expect(getChatProviderInstanceMock).toHaveBeenLastCalledWith('another-provider', { reasoning: 'disabled' })
  })

  describe('card temperature', () => {
    /** The temperature of the request options and of the first resolved step, which the provider request carries. */
    function captureTemperatures(captured: Array<{ request: number | undefined, step: number | undefined }>) {
      llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _messages: Conversation, options: StreamOptions) => {
        captured.push({ request: options.temperature, step: (await options.resolveStep!()).temperature })
        await options.onStreamEvent?.({ type: 'text-delta', text: 'Hey.' })
        await options.onStreamEvent?.({ type: 'finish' })
      })
    }

    it.each([
      ['a typed turn', (store: ReturnType<typeof useChatStore>) => store.send({ sessionId: 'session-1', text: 'Hello' })],
      ['a voice turn', (store: ReturnType<typeof useChatStore>) => store.submit({ sessionId: 'session-1', messageId: 'voice-1', text: 'Hello' })],
      ['an unprompted turn', (_store: ReturnType<typeof useChatStore>, chat: ChatTurnControls) => chat.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic' })],
      ['a reaction turn', (_store: ReturnType<typeof useChatStore>, chat: ChatTurnControls) => chat.submitReaction({ kind: 'pet-soft', topicText: 'touched you', eventId: 'touch-1' })],
    ])('sends the temperature of the session character card on %s', async (_origin, start) => {
      cardTemperatures.set('alice', 0.3)
      const captured: Array<{ request: number | undefined, step: number | undefined }> = []
      captureTemperatures(captured)
      const chat = captureChatControls()

      await start(useChatStore(), chat)

      // A voice `submit` resolves with the storage receipt. Generation continues after it.
      await vi.waitFor(() => expect(captured).toEqual([{ request: 0.3, step: 0.3 }]))
    })

    it('sends no temperature when the card and the Consciousness settings set none', async () => {
      const captured: Array<{ request: number | undefined, step: number | undefined }> = []
      captureTemperatures(captured)

      await useChatStore().send({ sessionId: 'session-1', text: 'Hello' })

      expect(captured).toEqual([{ request: undefined, step: undefined }])
    })

    it('ranks a request override above the card, and the card above the Consciousness setting', async () => {
      consciousnessTemperature.value = 0.9
      const captured: Array<{ request: number | undefined, step: number | undefined }> = []
      captureTemperatures(captured)
      const store = useChatStore()

      await store.send({ sessionId: 'session-1', text: 'Setting only' })
      cardTemperatures.set('alice', 0.3)
      await store.send({ sessionId: 'session-1', text: 'Card and setting' })
      await store.send({ sessionId: 'session-1', text: 'Override', temperature: 1.1 })
      // Another character's card does not reach this session.
      cardTemperatures.clear()
      cardTemperatures.set('bob', 0.1)
      await store.send({ sessionId: 'session-1', text: 'Setting again' })

      expect(captured.map(entry => entry.request)).toEqual([0.9, 0.3, 1.1, 0.9])
      expect(captured.map(entry => entry.step)).toEqual([0.9, 0.3, 1.1, 0.9])
    })

    it('sends no temperature for a stored card value outside 0 to 2', async () => {
      cardTemperatures.set('alice', 3)
      const captured: Array<{ request: number | undefined, step: number | undefined }> = []
      captureTemperatures(captured)

      await useChatStore().send({ sessionId: 'session-1', text: 'Hello' })

      expect(captured).toEqual([{ request: undefined, step: undefined }])
    })
  })

  it('projects stored audio and recognizes provider-declared image input across model changes', async () => {
    cardSelections.set('alice', { provider: 'mock-provider', model: 'multimodal-model' })
    consciousnessModels.value = [
      { id: 'multimodal-model', inputModalities: ['text', 'audio', 'image'], contextLength: 64000, metadata: { maxOutput: 8000 } },
      { id: 'text-model', inputModalities: ['text'], contextLength: 16000, metadata: { abilities: { vision: false }, maxOutput: 2000 } },
    ]
    const requests: Conversation[] = []
    llmStreamMock.mockImplementation(async (model: string, chatProvider: GenerationProvider, context: Conversation, options: LlmStreamOptions) => {
      const imageStep = await options.resolveStep!()
      expect(imageStep).toMatchObject({ contextWindowTokens: 64000, modelMaxOutputTokens: 8000, supportsVisionInput: true })
      cardSelections.set('alice', { provider: 'mock-provider', model: 'text-model' })
      const textStep = await options.resolveStep!()
      expect(textStep).toMatchObject({ contextWindowTokens: 16000, modelMaxOutputTokens: 2000, supportsVisionInput: false })
      const measureContextBytes = (value: Conversation) => new TextEncoder().encode(JSON.stringify(conversationToChatMessages(value))).byteLength
      requests.push(await options.prepareConversation!(context, { model, providerId: options.providerId, request: chatProvider.generation(model), scope: model, measureContextBytes }))
      // Core passes a new conversation with the completed tool round after a scope change.
      const continued: Conversation = { turns: [...context.turns] }
      requests.push(await options.prepareConversation!(continued, { model: 'text-model', providerId: 'mock-provider', request: chatProvider.generation('text-model'), scope: 'text-model', measureContextBytes }))
      await options.onStreamEvent?.({ type: 'finish' })
    })
    const store = useChatStore()
    await store.send({
      sessionId: 'session-1',
      text: '',
      attachments: [{ type: 'audio', mimeType: 'audio/wav', data: 'UklGRg==', transcript: 'spoken words' }],
    })

    expect(requests[0]?.turns.findLast(turn => turn.type === 'user')?.content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'audio' }),
    ]))
    expect(requests[1]?.turns.findLast(turn => turn.type === 'user')?.content).toEqual(expect.arrayContaining([
      { type: 'text', text: 'spoken words' },
    ]))
    expect(requests[1]?.turns.findLast(turn => turn.type === 'user')?.content).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'audio' }),
    ]))
  })

  it('sends audio over Responses only to an endpoint that accepts it', async () => {
    cardSelections.set('alice', { provider: 'mock-provider', model: 'audio-model' })
    consciousnessModels.value = [{ id: 'audio-model', inputModalities: ['text', 'audio'], metadata: {} }]
    const requests: Conversation[] = []
    llmStreamMock.mockImplementation(async (model: string, chatProvider: GenerationProvider, context: Conversation, options: LlmStreamOptions) => {
      requests.push(await options.prepareConversation!(context, {
        model,
        providerId: options.providerId,
        request: chatProvider.generation(model),
        scope: model,
        measureContextBytes: value => new TextEncoder().encode(JSON.stringify(conversationToChatMessages(value))).byteLength,
      }))
      await options.onStreamEvent?.({ type: 'finish' })
    })
    const store = useChatStore()
    for (const baseURL of ['https://openrouter.ai/api/v1', 'https://api.openai.com/v1']) {
      getChatProviderInstanceMock.mockResolvedValueOnce({
        generation: (model: string) => createOpenAICompatibleProvider({ baseURL, protocol: 'responses' }).generation(model),
      } satisfies GenerationProvider)
      await store.send({
        sessionId: 'session-1',
        text: '',
        attachments: [{ type: 'audio', mimeType: 'audio/wav', data: 'UklGRg==', transcript: 'spoken words' }],
      })
    }

    expect(requests).toHaveLength(2)
    expect(requests[0]?.turns.findLast(turn => turn.type === 'user')?.content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'audio' }),
    ]))
    expect(requests[1]?.turns.findLast(turn => turn.type === 'user')?.content).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'text', text: expect.stringContaining('spoken words') }),
    ]))
    expect(requests[1]?.turns.findLast(turn => turn.type === 'user')?.content).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'audio' }),
    ]))
  })

  it('uses the target character settings for a voice submission', async () => {
    cardSelections.set('bob', { provider: 'bob-provider', model: 'bob-model' })
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _messages: Conversation, options: StreamOptions) => {
      await options.onStreamEvent?.({ type: 'finish' })
    })
    const store = useChatStore()
    await store.submit({ sessionId: 'session-2', messageId: 'bob-voice', text: 'For Bob' })
    // The submission resolves with the stored message, before the model request starts.
    await vi.waitFor(() => expect(llmStreamMock).toHaveBeenCalled())

    expect(getChatProviderInstanceMock).toHaveBeenCalledWith('bob-provider', { reasoning: 'disabled' })
    expect(llmStreamMock.mock.calls[0]?.[0]).toBe('bob-model')
    expect(activeSessionIdRef.value).toBe('session-1')
  })

  it('resolves the provider and rebuilds prior tools inside the serializable send action', async () => {
    const resolvedToolNames: string[][] = []
    llmStreamMock.mockImplementation(async (_model: string, _chatProvider: GenerationProvider, _messages: Conversation, options: any) => {
      const tools = typeof options.tools === 'function' ? await options.tools() : options.tools
      resolvedToolNames.push(tools.map((tool: Tool) => tool.name))
      await options.onStreamEvent({ type: 'text-delta', text: 'ok' })
      await options.onStreamEvent({ type: 'finish' })
    })

    const store = useChatStore()
    const result = await store.send({
      sessionId: 'session-1',
      text: 'show a widget',
      tools: [{ name: 'stage_widgets' }],
    })
    await store.send({
      sessionId: 'session-1',
      text: 'continue',
    })

    // Each send resolves its provider once while it prepares and once for the step of its first request.
    expect(getChatProviderInstanceMock).toHaveBeenCalledTimes(4)
    expect(getChatProviderInstanceMock).toHaveBeenCalledWith('mock-provider', { reasoning: 'disabled' })
    expect(() => structuredClone(result)).not.toThrow()
    // The wake word tool of the session character and the recipe tool join every turn, and neither is a stored tool.
    // Reply cards are on by default, so the owner's chat also gets the card tool and the icon search of cards. The owner
    // answers the questions of the chat, so it also gets the tool that asks questions.
    // Memory is off in this suite's setup, so the memory tools stay out.
    expect(resolvedToolNames).toEqual([
      ['stage_widgets', 'configure_wake_words', 'builtIn_useRecipe', 'builtIn_proposeRecipe', 'builtIn_readRecipe', 'builtIn_drawCard', 'builtIn_searchIcons', 'builtIn_askQuestions'],
      ['stage_widgets', 'configure_wake_words', 'builtIn_useRecipe', 'builtIn_proposeRecipe', 'builtIn_readRecipe', 'builtIn_drawCard', 'builtIn_searchIcons', 'builtIn_askQuestions'],
    ])
  })

  // A code word gives the steps of its recipe to the owner's message. They stay with it for later turns.
  it('stores the steps of a recipe that a code word starts with the owner message', async () => {
    const prompts: string[] = []
    llmStreamMock.mockImplementation(async (_model: string, _chatProvider: GenerationProvider, context: Conversation, options: StreamOptions) => {
      prompts.push(JSON.stringify(context))
      await options.onStreamEvent?.({ type: 'finish' })
    })
    await useRecipesStore().add({
      name: 'i-have-adhd',
      description: 'ADHD-friendly answers.',
      instructions: 'Start with the next step.',
      keywords: ['/i-have-adhd'],
      enabled: true,
    })
    const store = useChatStore()

    await store.send({ sessionId: 'session-1', text: '/i-have-adhd help me plan' })
    await store.send({ sessionId: 'session-1', text: 'what next?' })

    expect(createSessionMock).not.toHaveBeenCalled()
    expect(sessionMessages['session-1']?.find(message => message.role === 'user')).toMatchObject({ content: '/i-have-adhd help me plan', invoked: [{ name: 'i-have-adhd', instructions: 'Start with the next step.' }] })
    expect(prompts).toHaveLength(2)
    expect(prompts[1]).toContain('Start with the next step.')
  })

  // A scene belongs to a persona. Its run reads general memories and its persona's own, and cannot save recipes.
  it('gives a scene run its card memories, the general ones, and no recipe proposals', async () => {
    sessionMetas['scene-session'] = { sessionId: 'scene-session', userId: 'local', characterId: 'discord-host', bindings: ['discord:channel:a'], createdAt: 1, updatedAt: 1 }
    const toolNames: string[][] = []
    let prompt = ''
    llmStreamMock.mockImplementation(async (_model: string, _chatProvider: GenerationProvider, context: Conversation, options: any) => {
      prompt = JSON.stringify(context)
      const tools = typeof options.tools === 'function' ? await options.tools() : options.tools
      toolNames.push(tools.map((tool: Tool) => tool.name))
      await options.onStreamEvent({ type: 'finish' })
    })
    const memory = useMemoryStore()
    memory.enabled = true
    const nickname = await memory.write({ description: 'What the owner likes to be called.', body: 'Yumeka.' }, 'default')
    await memory.makeGeneral(nickname!)
    const rules = await memory.write({ description: 'Rules of this channel.', body: 'No spoilers.' }, 'discord-host')
    await memory.write({ description: 'How the focus card answers.', body: 'Next step first.' }, 'focus')

    await useChatStore().send({ sessionId: 'scene-session', text: 'save a recipe for me' })

    expect(toolNames[0]).not.toContain('builtIn_proposeRecipe')
    expect(toolNames[0]).toContain('builtIn_writeMemory')
    expect(prompt).toContain(`- ${rules!.id}: Rules of this channel.`)
    expect(prompt).toContain(`- ${nickname!.id} (general): What the owner likes to be called.`)
    expect(prompt).not.toContain('How the focus card answers.')

    // With long-term memory off, no memory tool or index reaches the run.
    memory.enabled = false
    await useChatStore().send({ sessionId: 'scene-session', text: 'hello again' })

    expect(toolNames[1]).not.toContain('builtIn_writeMemory')
    expect(prompt).not.toContain('Rules of this channel.')
  })

  // https://github.com/moeru-ai/airi/pull/3803
  // ROOT CAUSE:
  // Retry edited history before the send queue could serialize it. Check local requests before cutting history.
  it.each(['preparing', 'generating'] as const)('keeps the failed turn while another request is %s', async (phase) => {
    const sessionId = 'session-1'
    sessionMessages[sessionId].push(
      { role: 'user', content: 'Summarize the note.', id: 'failed-user' },
      { role: 'error', content: 'The connection closed.', id: 'failed-error' },
    )
    const entered = Promise.withResolvers<void>()
    const released = Promise.withResolvers<void>()
    if (phase === 'preparing') {
      loadSessionMock.mockImplementationOnce(async () => {
        entered.resolve()
        await released.promise
        return true
      })
    }
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _messages: Conversation, options: StreamOptions) => {
      if (phase === 'generating') {
        entered.resolve()
        await released.promise
      }
      await options.onStreamEvent?.({ type: 'finish' })
    })

    const store = useChatStore()
    const active = store.send({ sessionId, text: 'Read a different note.' })
    let queued: typeof active | undefined
    try {
      await entered.promise
      if (phase === 'generating') {
        queued = store.send({ sessionId, text: 'Read the next note.' })
        await vi.waitFor(() => expect(store.pendingQueuedSendCount).toBe(1))
      }
      const history = sessionMessages[sessionId]
      await expect(store.retry({ sessionId, index: 2 })).rejects.toThrow('stage.chat.actions.retry-busy')
      expect(sessionMessages[sessionId]).toBe(history)
      expect(history[2]?.id).toBe('failed-error')
    }
    finally {
      released.resolve()
      await Promise.all([active, queued])
    }
  })

  // https://github.com/moeru-ai/airi/pull/3803
  // ROOT CAUSE:
  // Retry wrote a prefix, then waited for storage. Other requests could read it before Retry restored the old turn.
  it('holds same-chat sends until a failed retry restores its history', async () => {
    const sessionId = 'session-1'
    sessionMessages[sessionId].push(
      { role: 'user', content: 'Summarize the note.', id: 'failed-user' },
      { role: 'error', content: 'The connection closed.', id: 'failed-error' },
    )
    const cut = Promise.withResolvers<void>()
    const released = Promise.withResolvers<void>()
    persistSessionMessagesMock.mockImplementationOnce(async () => {
      cut.resolve()
      await released.promise
      throw new Error('Could not store the new history.')
    })
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _messages: Conversation, options: StreamOptions) => {
      await options.onStreamEvent?.({ type: 'finish' })
    })

    const store = useChatStore()
    const retry = expect(store.retry({ sessionId, index: 2 })).rejects.toThrow('Could not store the new history.')
    let waiting: ReturnType<typeof store.send> | undefined
    try {
      await cut.promise
      await expect(store.retry({ sessionId, index: 2 })).rejects.toThrow('stage.chat.actions.retry-busy')
      const cancelled = expect(store.send({ sessionId, messageId: 'cancelled', text: 'Open a different note.' })).rejects.toMatchObject({ name: 'AbortError' })
      await store.cancelTurn({ sessionId, turnId: 'cancelled' })
      await cancelled
      waiting = store.send({ sessionId, text: 'Read a different note.' })
      await store.send({ sessionId: 'session-2', text: 'Look at this note instead.' })
      expect(llmStreamMock).toHaveBeenCalledOnce()
      expect(sessionMessages[sessionId].map(message => message.id)).toEqual(['system'])
    }
    finally {
      released.resolve()
      await retry
      await waiting
    }

    expect(sessionMessages[sessionId].some(message => message.id === 'failed-error')).toBe(true)
    expect(sessionMessages[sessionId].some(message => message.id === 'cancelled')).toBe(false)
    expect((await waiting)?.messages).toMatchObject([{ role: 'user', content: 'Read a different note.' }])
    expect(llmStreamMock).toHaveBeenCalledTimes(2)
  })

  // https://github.com/moeru-ai/airi/pull/3803
  // ROOT CAUSE:
  // Retry did not own a cancellable send until after storage. The cut now also listens for session cancellation.
  it('restores the old turn between a deletion and a card that came meanwhile when a retry is cancelled, before its chat is deleted', async () => {
    const sessionId = 'session-1'
    sessionMessages[sessionId].push(
      { role: 'user', content: 'Forget this.', id: 'earlier' },
      { role: 'user', content: 'Summarize the note.', id: 'failed-user' },
      { role: 'error', content: 'The connection closed.', id: 'failed-error' },
    )
    const cut = Promise.withResolvers<void>()
    const released = Promise.withResolvers<void>()
    persistSessionMessagesMock.mockImplementationOnce(async () => {
      cut.resolve()
      await released.promise
    })

    let atDeletion: unknown
    deleteSessionsMock.mockImplementationOnce(async () => {
      atDeletion = sessionMessages[sessionId].map(message => message.id)
    })

    const store = useChatStore()
    const retry = expect(store.retry({ sessionId, index: 3 })).rejects.toMatchObject({ name: 'AbortError' })
    let deletion: Promise<void> | undefined
    try {
      await cut.promise
      const card = { role: 'assistant' as const, content: '', slices: [], tool_results: [], id: 'timer-card' }
      sessionMessages[sessionId] = [...sessionMessages[sessionId].filter(message => message.id !== 'earlier'), card]
      deletion = store.deleteSessions([sessionId])
    }
    finally {
      released.resolve()
      await retry
      await deletion
    }
    expect(atDeletion).toEqual(['system', 'failed-user', 'failed-error', 'timer-card'])
    expect(llmStreamMock).not.toHaveBeenCalled()
  })

  it('preserves image attachments when retrying a failed turn', async () => {
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: StreamOptions) => {
      await options.onStreamEvent?.({ type: 'finish' })
    })
    sessionMessages['session-1'] = [
      { role: 'system', content: 'system prompt', createdAt: 1, id: 'system' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'What is this?' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,aW1hZ2U=' } },
        ],
        id: 'user-image',
      },
      { role: 'error', content: 'Provider failed' },
    ]

    const store = useChatStore()
    await store.retry({ sessionId: 'session-1', index: 2 })

    // The retried turn stores the image as an asset reference. The provider still receives its bytes.
    const retried = sessionMessages['session-1'].findLast(message => message.role === 'user')
    expect(retried?.content).toEqual([
      { type: 'text', text: 'What is this?' },
      { type: 'image_url', image_url: { url: expect.stringMatching(/^airi-asset:[0-9a-f]{64}$/) } },
    ])
    const context = llmStreamMock.mock.calls.at(-1)![2] as Conversation
    expect(context.turns.findLast(turn => turn.type === 'user')).toMatchObject({
      content: expect.arrayContaining([expect.objectContaining({ type: 'image', url: 'data:image/png;base64,aW1hZ2U=' })]),
    })
  })

  // ROOT CAUSE:
  //
  // A retry that failed before storage lost its source turn and recording.
  // Retry cut the history, then only appended an error:
  //
  // replaceSessionHistory(sessionId, currentMessages.slice(0, sourceIndex))
  //
  // We fixed this by restoring the history when the storage receipt rejects.
  it('keeps the source turn when a retry fails before its new turn is stored', async () => {
    const recording: ChatHistoryItem = {
      role: 'user',
      content: [{ type: 'input_audio', input_audio: { data: 'UklGRg==', format: 'wav' } }],
      id: 'user-recording',
    }
    sessionMessages['session-1'] = [
      { role: 'system', content: 'system prompt', createdAt: 1, id: 'system' },
      recording,
      { role: 'error', content: 'Provider failed' },
    ]
    getChatProviderInstanceMock.mockResolvedValueOnce(undefined)

    const store = useChatStore()
    await expect(store.retry({ sessionId: 'session-1', index: 2 })).rejects.toThrow('Failed to resolve chat provider')

    expect(sessionMessages['session-1']).toMatchObject([
      { role: 'system', id: 'system' },
      recording,
      { role: 'error', content: 'Provider failed' },
      { role: 'error', content: 'Failed to resolve chat provider "mock-provider"' },
    ])
    expect(llmStreamMock).not.toHaveBeenCalled()
  })

  it('cancels vision preprocessing when its chat turn is cancelled', async () => {
    visionMocks.configured = true
    let visionSignal: AbortSignal | undefined
    visionMocks.runInference.mockImplementation(({ abortSignal }: { abortSignal?: AbortSignal }) => new Promise<string>((_resolve, reject) => {
      visionSignal = abortSignal
      abortSignal?.addEventListener('abort', () => reject(abortSignal.reason), { once: true })
    }))

    const store = useChatStore()
    const sending = store.send({
      sessionId: 'session-1',
      text: 'Read this',
      attachments: [{ type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' }],
    })
    await vi.waitFor(() => expect(visionSignal).toBeDefined())

    await store.cancelPendingSends('session-1')

    await sending
    expect(visionSignal?.aborted).toBe(true)
    expect(llmStreamMock).not.toHaveBeenCalled()
  })

  it('routes cancellation from a follower window to the leader runtime', async () => {
    // ROOT CAUSE:
    //
    // The Electron chat window owns a follower-only Pinia runtime. Calling an
    // unsynchronized cancellation action there only reached its idle local
    // chat runtime, so the leader window kept generating the LLM response.
    //
    // Cancellation is now a synchronized action. The follower RPC reaches the
    // leader-owned AbortController and waits for the active send to settle.
    const namespace = `chat-cancellation:${crypto.randomUUID()}`
    const leaderPinia = createPinia()
    const leaderRuntime = createSyncedPiniaPlugin({
      callTimeout: 1000,
      leadership: 'leader-only',
      namespace,
    })
    leaderPinia.use(leaderRuntime.plugin)
    createApp({}).use(leaderPinia)

    const followerPinia = createPinia()
    const followerRuntime = createSyncedPiniaPlugin({
      callTimeout: 1000,
      leadership: 'follower-only',
      namespace,
    })
    followerPinia.use(followerRuntime.plugin)
    createApp({}).use(followerPinia)

    try {
      await vi.waitFor(() => expect(leaderRuntime.isLeader()).toBe(true))

      setActivePinia(leaderPinia)
      const leaderStore = useChatStore()

      setActivePinia(followerPinia)
      const followerStore = useChatStore()
      await vi.waitFor(() => expect(followerRuntime.getLeaderId()).toBe(leaderRuntime.participantId))

      let leaderSignal: AbortSignal | undefined
      llmStreamMock.mockImplementationOnce(async (_model, _provider, _messages, options: StreamOptions) => {
        leaderSignal = options.abortSignal
        await new Promise<void>((resolve) => {
          if (options.abortSignal?.aborted) {
            resolve()
            return
          }
          options.abortSignal?.addEventListener('abort', () => resolve(), { once: true })
        })
      })

      setActivePinia(followerPinia)
      const sending = followerStore.send({
        sessionId: 'session-1',
        text: 'keep generating',
      })
      await vi.waitFor(() => expect(leaderSignal).toBeDefined())

      await followerStore.cancelPendingSends('session-1')
      await sending

      expect(leaderSignal?.aborted).toBe(true)
      expect(leaderStore.activeTurns).toEqual([])
    }
    finally {
      followerRuntime.dispose()
      leaderRuntime.dispose()
      disposePinia(followerPinia)
      disposePinia(leaderPinia)
    }
  })

  it('runs a follower send once when a new leader receives it again, so the next send waits behind no replay', async () => {
    // A leader reload ends the leader mid-reply. tab-election then sends every call that was still in flight to the new
    // leader again (at-least-once delivery). The new leader must find the stored user message and run no second turn.
    const namespace = `chat-redelivery:${crypto.randomUUID()}`
    // The follower's call outlives the leader change. The new leader stops waiting for its predecessor's state after 1 s.
    const mountRuntime = (leadership: 'leader-only' | 'follower-only', callTimeout: number) => {
      const pinia = createPinia()
      const runtime = createSyncedPiniaPlugin({ callTimeout, leadership, namespace })
      pinia.use(runtime.plugin)
      createApp({}).use(pinia)
      return { pinia, runtime }
    }
    const first = mountRuntime('leader-only', 1000)
    const follower = mountRuntime('follower-only', 20_000)
    let second: ReturnType<typeof mountRuntime> | undefined
    const stalled = Promise.withResolvers<void>()
    const prompts: string[] = []
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, context: Conversation, options: StreamOptions) => {
      const user = JSON.stringify(context.turns.findLast(turn => turn.type === 'user')?.content)
      prompts.push(user.includes('first question') ? 'first' : user.includes('second question') ? 'second' : 'other')
      // The first leader never finishes its reply: its page reloads mid-reply.
      if (prompts.length === 1)
        await stalled.promise
      await options.onStreamEvent?.({ type: 'finish' })
    })

    try {
      await vi.waitFor(() => expect(first.runtime.isLeader()).toBe(true))
      setActivePinia(first.pinia)
      useChatStore()
      setActivePinia(follower.pinia)
      const followerStore = useChatStore()
      await vi.waitFor(() => expect(follower.runtime.getLeaderId()).toBe(first.runtime.participantId))

      const firstSend = followerStore.send({ sessionId: 'session-1', text: 'first question' })
      await vi.waitFor(() => expect(prompts).toEqual(['first']))
      first.runtime.dispose()
      disposePinia(first.pinia)

      second = mountRuntime('leader-only', 1000)
      setActivePinia(second.pinia)
      useChatStore()
      await vi.waitFor(() => expect(second!.runtime.isLeader()).toBe(true), { timeout: 5000 })
      await firstSend
      setActivePinia(follower.pinia)
      await followerStore.send({ sessionId: 'session-1', text: 'second question' })

      const userTexts = (sessionMessages['session-1'] ?? []).filter(message => message.role === 'user').map(message => JSON.stringify(message.content))
      expect(userTexts.filter(text => text.includes('first question'))).toHaveLength(1)
      expect(userTexts.filter(text => text.includes('second question'))).toHaveLength(1)
      // The new leader generated no replay of the first turn, so the second turn ran next.
      expect(prompts).toEqual(['first', 'second'])
    }
    finally {
      stalled.resolve()
      follower.runtime.dispose()
      second?.runtime.dispose()
      disposePinia(follower.pinia)
      if (second)
        disposePinia(second.pinia)
    }
  })

  it('marks a follower send whose reply a leader change cut off, so the user sees it and can retry', async () => {
    // A leader reload cuts off the reply, or comes before the reply reached the model. The new leader receives the send
    // again and finds the stored message. It generates nothing, so without a mark the user's message stays unanswered.
    const namespace = `chat-cut-off:${crypto.randomUUID()}`
    const mountRuntime = (leadership: 'leader-only' | 'follower-only', callTimeout: number) => {
      const pinia = createPinia()
      const runtime = createSyncedPiniaPlugin({ callTimeout, leadership, namespace })
      pinia.use(runtime.plugin)
      createApp({}).use(pinia)
      return { pinia, runtime }
    }
    const first = mountRuntime('leader-only', 1000)
    const follower = mountRuntime('follower-only', 20_000)
    let second: ReturnType<typeof mountRuntime> | undefined
    const stalled = Promise.withResolvers<void>()
    let prompts = 0
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: StreamOptions) => {
      prompts += 1
      // The first leader's page reloads before it has a reply.
      if (prompts === 1)
        await stalled.promise
      await options.onStreamEvent?.({ type: 'finish' })
    })

    try {
      await vi.waitFor(() => expect(first.runtime.isLeader()).toBe(true))
      setActivePinia(first.pinia)
      useChatStore()
      setActivePinia(follower.pinia)
      const followerStore = useChatStore()
      await vi.waitFor(() => expect(follower.runtime.getLeaderId()).toBe(first.runtime.participantId))

      const send = followerStore.send({ sessionId: 'session-1', text: 'cut off question' })
      await vi.waitFor(() => expect(prompts).toBe(1))
      first.runtime.dispose()
      disposePinia(first.pinia)
      second = mountRuntime('leader-only', 1000)
      setActivePinia(second.pinia)
      useChatStore()
      await vi.waitFor(() => expect(second!.runtime.isLeader()).toBe(true), { timeout: 5000 })
      await send

      const messages = sessionMessages['session-1'] ?? []
      const question = messages.findIndex(message => message.role === 'user' && JSON.stringify(message.content).includes('cut off question'))
      expect(question).toBeGreaterThan(-1)
      // The error item carries the retry action, which sends the user message before it again.
      expect(messages.slice(question + 1)).toEqual([expect.objectContaining({ role: 'error', content: 'stage.chat.reply-cut-off' })])
      expect(prompts).toBe(1)
    }
    finally {
      stalled.resolve()
      follower.runtime.dispose()
      second?.runtime.dispose()
      disposePinia(follower.pinia)
      if (second)
        disposePinia(second.pinia)
    }
  })

  it('starts chat-model telemetry and captures the provider prompt after vision preprocessing', async () => {
    visionMocks.configured = true
    let resolveVision!: (description: string) => void
    visionMocks.runInference.mockReturnValue(new Promise<string>((resolve) => {
      resolveVision = resolve
    }))
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: StreamOptions) => {
      await options.onStreamEvent?.({ type: 'finish' })
    })

    const store = useChatStore()
    const sending = store.send({
      sessionId: 'session-1',
      text: 'Read this',
      attachments: [{ type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' }],
    })
    await vi.waitFor(() => expect(visionMocks.runInference).toHaveBeenCalledOnce())

    expect(spanBegins(AgentNames.ModelRequest)).toHaveLength(0)
    expect(llmStreamMock).not.toHaveBeenCalled()

    resolveVision('A red square.')
    await sending

    expect(spanBegins(AgentNames.ModelRequest)).toHaveLength(1)
    expect(useContextObservabilityStore().lastPromptProjection?.composedMessage).toEqual(expect.arrayContaining([
      expect.objectContaining({
        role: 'user',
        content: expect.stringContaining('A red square.'),
      }),
    ]))
    expect(useContextObservabilityStore().lastPromptProjection).toMatchObject({ sessionId: 'session-1', turnId: expect.any(String), origin: 'user' })
  })

  it('records the latest request usage separately from the generation total', async () => {
    const image = `data:image/png;base64,${'A'.repeat(80)}`
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: StreamOptions) => {
      const project = () => options.prepareConversation?.({
        turns: [{ type: 'user', id: 'user-1', content: [{ type: 'text', text: 'Look' }] }],
      }, {
        model: 'gpt-test',
        scope: 'test-scope',
        request: { protocol: 'chat-completions', model: chat({ apiKey: 'test', baseURL: 'https://example.test/v1/', model: 'gpt-test' }), config: { model: 'gpt-test', apiKey: 'test', baseURL: 'https://example.test/v1/' } },
        measureContextBytes: () => 1,
        readProjectedRequest: () => ({
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: 'Look' },
              { type: 'image_url', image_url: { url: image } },
            ],
          }],
          tools: [{ type: 'function', function: { name: 'observe', parameters: { type: 'object' } } }],
        }),
      })
      await project()
      await project()
      await options.onGeneratedTurn?.({
        type: 'assistant',
        id: 'fixture-turn',
        status: 'completed',
        rounds: [80, 12].map((inputTokens, index) => ({
          id: `fixture/${index}`,
          modelCall: { model: 'gpt-test', finishReason: 'stop', usage: { inputTokens, outputTokens: 3, totalTokens: inputTokens + 3 } },
          content: [],
          toolInvocations: [],
          projectionIssues: [],
        })),
      })
      await options.onUsage?.({ inputTokens: 92, outputTokens: 6, totalTokens: 98, source: 'reported' })
      await options.onStreamEvent?.({ type: 'finish' })
    })

    await useChatStore().send({ sessionId: 'session-1', text: 'Look' })

    const projection = useContextObservabilityStore().lastPromptProjection
    expect(projection?.request?.model).toBe('gpt-test')
    expect(projection?.request?.contextWindowTokens).toBeUndefined()
    expect(projection?.breakdown?.imageBytes).toBeGreaterThan(0)
    expect(projection?.breakdown?.sections.some(section => section.kind === 'tool-schema' && section.title === 'observe')).toBe(true)
    expect(JSON.stringify(projection?.breakdown)).not.toContain('AAAA')
    expect(projection?.reportedUsage).toMatchObject({ source: 'reported', inputTokens: 12, outputTokens: 3, totalTokens: 15 })
  })

  // https://github.com/moeru-ai/airi/pull/3580
  // The fixed image allowance can exceed the model window for low-detail images.
  it('sends low-detail images when only the local estimate exceeds the context window', async () => {
    const model = 'gpt-4o'
    const contextWindowTokens = 128_000
    const imageUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAgAAAAIAAQAAAADcA+lXAAAANklEQVR42u3BAQEAAACCIP+vbkhAAQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB8G4IAAAFjdVCkAAAAAElFTkSuQmCC'
    const images = Array.from({ length: 81 }, () => ({
      type: 'image_url' as const,
      image_url: { url: imageUrl, detail: 'low' as const },
    }))
    sessionMessages['session-1'] = [
      { role: 'system', content: 'System prompt', createdAt: 1, id: 'system' },
      { role: 'user', content: images, createdAt: 2, id: 'images' },
    ]
    consciousnessModels.value = [{ id: model, contextLength: contextWindowTokens, metadata: { abilities: { vision: true } } }]
    const requestBodies: string[] = []
    const fetch = vi.fn(async (request: Request) => {
      requestBodies.push(await request.clone().text())
      return new Response('data: {"choices":[{"index":0,"delta":{"content":"Done."},"finish_reason":"stop"}]}\n\n', {
        headers: { 'Content-Type': 'text/event-stream' },
      })
    })
    getChatProviderInstanceMock.mockResolvedValue(createOpenAICompatibleProvider({ baseURL: 'https://example.com/v1/', fetch }))
    llmStreamMock.mockImplementation((model: string, chatProvider: GenerationProvider, conversation: Conversation, options: StreamOptions) =>
      streamFrom({ model, chatProvider, conversation, options }),
    )

    const previousModel = activeModelRef.value
    activeModelRef.value = model
    try {
      await useChatStore().send({ sessionId: 'session-1', text: 'Review these images.' })
    }
    finally {
      activeModelRef.value = previousModel
    }

    expect(fetch).toHaveBeenCalledOnce()
    const request: { model: string, messages: Message[] } = JSON.parse(requestBodies[0]!)
    expect(request.model).toBe(model)
    const sentImages = request.messages.flatMap(message => message.role === 'user' && Array.isArray(message.content)
      ? message.content.filter(part => part.type === 'image_url')
      : [])
    expect(sentImages).toEqual(images)
    const measured = useContextObservabilityStore().lastPromptProjection?.measuredUsage
    expect(measured).toMatchObject({ model, contextWindowTokens, source: 'estimated' })
    expect(measured?.inputTokens).toBeGreaterThan(contextWindowTokens)
  })

  it('traces each tool call of a model request as a span on the tools track', async () => {
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: StreamOptions) => {
      await options.onStreamEvent?.({ type: 'tool-call-start', toolCallId: 'call-1', toolName: 'home_assistant_list_entities' })
      await options.onStreamEvent?.({ type: 'tool-call', toolCallId: 'call-1', toolCallType: 'function', toolName: 'home_assistant_list_entities', args: '{"domain":"light"}' })
      await options.onStreamEvent?.({ type: 'tool-error', toolCallId: 'call-1', result: 'Could not reach Home Assistant: fetch failed', isError: true })
      await options.onStreamEvent?.({ type: 'tool-call', toolCallId: 'call-2', toolCallType: 'function', toolName: 'web_search', args: '{}' })
      await options.onStreamEvent?.({ type: 'tool-result', toolCallId: 'call-2', result: 'ok' })
      await options.onStreamEvent?.({ type: 'tool-call', toolCallId: 'call-3', toolCallType: 'function', toolName: 'web_search', args: '{}' })
      await options.onStreamEvent?.({ type: 'finish' })
    })

    await useChatStore().send({ sessionId: 'session-1', text: 'Turn on the lights' })

    const [llm] = spanBegins(AgentNames.ModelRequest)
    const [failed] = spanBegins('home_assistant_list_entities')
    const [succeeded, unanswered] = spanBegins('web_search')
    expect(failed).toMatchObject({
      track: 'agents/agent/tools',
      parentSpanId: llm.spanId,
      ids: { [AgentIdKeys.ToolCall]: 'call-1' },
      attrs: { [ATTR_GEN_AI_OPERATION_NAME]: AgentNames.ToolCall, [ATTR_GEN_AI_TOOL_NAME]: 'home_assistant_list_entities' },
    })
    expect(spanEnds(failed.spanId)).toEqual([expect.objectContaining({ status: 'error', message: 'Could not reach Home Assistant: fetch failed' })])
    expect(spanEnds(succeeded.spanId)).toEqual([expect.objectContaining({ status: 'ok' })])
    expect(spanEnds(unanswered.spanId)).toEqual([expect.objectContaining({ status: 'cancelled' })])
    // The first tool call is the first output of the model, so it ends the time to first token.
    expect(spanEnds(llm.spanId)[0]?.attrs?.[AgentAttributes.LLMTtftMs]).toEqual(expect.any(Number))
  })

  it('reuses a persisted image description on later turns', async () => {
    // ROOT CAUSE:
    //
    // The provider projection replaced images for one request. History kept
    // only the image, so later turns ran vision again for the same attachment.
    //
    // We fixed this by storing the description with its user message. Later
    // provider projections reuse the stored value.
    visionMocks.configured = true
    visionMocks.runInference.mockResolvedValue('A red square.')
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: StreamOptions) => {
      await options.onStreamEvent?.({ type: 'finish' })
    })

    const store = useChatStore()
    const result = await store.send({
      sessionId: 'session-1',
      text: 'Read this',
      attachments: [{ type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' }],
    })
    await store.send({
      sessionId: 'session-1',
      text: 'What color was it?',
    })

    // Storing the description spread the reactive message. Its content array
    // stayed a proxy, and `structuredClone` rejected the send result.
    expect(() => structuredClone(result)).not.toThrow()
    expect(visionMocks.runInference).toHaveBeenCalledOnce()
    // The read uses the vision selection of the session character, not the selection of the vision store.
    expect(visionMocks.runInference).toHaveBeenCalledWith(expect.objectContaining({ selection: { provider: 'vision-provider', model: visionMocks.model } }))
    expect(sessionMessages['session-1'].find(message => message.role === 'user' && Array.isArray(message.content))?.imageDescriptions).toEqual([
      {
        description: 'A red square.',
        imageIndex: 0,
      },
    ])
  })

  it('reports a failed read of the current image and stores no description', async () => {
    // ROOT CAUSE:
    //
    // An earlier fix stored each failed read as the image description. A
    // temporary failure then hid the image for good, and the send reported no error.
    visionMocks.configured = true
    visionMocks.runInference.mockRejectedValue(new Error('Vision inference timed out after 60000ms'))

    const store = useChatStore()
    await expect(store.send({
      sessionId: 'session-1',
      text: 'Read this',
      attachments: [{ type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' }],
    })).rejects.toThrow('Vision inference timed out after 60000ms')

    expect(sessionMessages['session-1'].find(message => message.role === 'user')?.imageDescriptions).toBeUndefined()
  })

  it('reads a failed earlier image once for each vision selection', async () => {
    // ROOT CAUSE:
    //
    // Nothing kept a failed read, so each later turn read the same earlier
    // image again and failed, even a text message.
    visionMocks.configured = true
    visionMocks.runInference.mockRejectedValue(new Error('Vision inference timed out after 60000ms'))
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: StreamOptions) => {
      await options.onStreamEvent?.({ type: 'finish' })
    })

    const store = useChatStore()
    await expect(store.send({
      sessionId: 'session-1',
      text: 'Read this',
      attachments: [{ type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' }],
    })).rejects.toThrow()
    await store.send({ sessionId: 'session-1', text: 'Hello again' })

    expect(visionMocks.runInference).toHaveBeenCalledOnce()
    expect(useContextObservabilityStore().lastPromptProjection?.composedMessage).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'user', content: expect.stringContaining('The vision model failed to read it.') }),
    ]))

    visionMocks.model = 'another-model'
    visionMocks.runInference.mockResolvedValue('A red square.')
    await store.send({ sessionId: 'session-1', text: 'Try again' })

    expect(visionMocks.runInference).toHaveBeenCalledTimes(2)
    expect(sessionMessages['session-1'].find(message => message.role === 'user' && Array.isArray(message.content))?.imageDescriptions)
      .toEqual([{ description: 'A red square.', imageIndex: 0 }])
  })

  it('forgets the failed reads of a deleted session', async () => {
    visionMocks.configured = true
    visionMocks.runInference.mockRejectedValue(new Error('Vision inference timed out after 60000ms'))
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: StreamOptions) => {
      await options.onStreamEvent?.({ type: 'finish' })
    })
    const imageMessage: ChatHistoryItem = { role: 'user', content: [{ type: 'text', text: 'Read this' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,aW1hZ2U=' } }], createdAt: 2 }
    const store = useChatStore()
    sessionMessages['session-1'] = [{ role: 'system', content: 'system prompt', createdAt: 1, id: 'system' }, { ...imageMessage }]
    await store.send({ sessionId: 'session-1', text: 'Hello' })

    await store.deleteSession('session-1')
    sessionMessages['session-1'] = [{ role: 'system', content: 'system prompt', createdAt: 1, id: 'system' }, { ...imageMessage }]
    await store.send({ sessionId: 'session-1', text: 'Hello' })

    expect(visionMocks.runInference).toHaveBeenCalledTimes(2)
  })

  it('keeps a failed earlier read inside its session', async () => {
    // ROOT CAUSE:
    //
    // A stored message without an id gets its turn id from its position. The
    // failed read of one session then skipped the image at that position in
    // another session.
    visionMocks.configured = true
    visionMocks.runInference.mockRejectedValue(new Error('Vision inference timed out after 60000ms'))
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: StreamOptions) => {
      await options.onStreamEvent?.({ type: 'finish' })
    })
    for (const sessionId of ['session-1', 'session-2']) {
      sessionMessages[sessionId] = [
        { role: 'system', content: 'system prompt', createdAt: 1, id: 'system' },
        { role: 'user', content: [{ type: 'text', text: 'Read this' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,aW1hZ2U=' } }], createdAt: 2 },
      ]
    }

    const store = useChatStore()
    await store.send({ sessionId: 'session-1', text: 'Hello' })
    await store.send({ sessionId: 'session-2', text: 'Hello' })

    expect(visionMocks.runInference).toHaveBeenCalledTimes(2)
  })

  it('reads tool images with the vision model only for a chat model that cannot see them', async () => {
    visionMocks.configured = true
    visionMocks.runInference.mockResolvedValue('A settings window.')
    const toolImageReaders: Array<LlmStreamOptions['describeToolImage']> = []
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: LlmStreamOptions) => {
      toolImageReaders.push(options.describeToolImage)
      await options.onStreamEvent?.({ type: 'finish' })
    })

    const store = useChatStore()
    await store.send({ sessionId: 'session-1', text: 'Look at my screen' })

    expect(await toolImageReaders[0]?.('data:image/png;base64,aW1hZ2U=')).toBe('A settings window.')
    expect(visionMocks.runInference).toHaveBeenCalledWith(expect.objectContaining({ workloadId: 'tool:image', selection: { provider: 'vision-provider', model: visionMocks.model } }))
  })

  it('stores the description of an image that a rerun tool returns', async () => {
    // ROOT CAUSE:
    //
    // The rerun entry points resolved tools without the image reader. A rerun
    // stored the original screenshot, and the next turn sent it again.
    visionMocks.configured = true
    visionMocks.runInference.mockResolvedValue('A settings window.')
    getToolsByNamesMock.mockImplementation(() => [{
      name: 'computer_use_read_image',
      inputSchema: { schema: { type: 'object', properties: {} } },
      execute: async () => [{ type: 'image', data: 'data:image/png;base64,aW1hZ2U=' }],
    }])
    sessionMessages['session-1'] = [
      { role: 'system', content: 'system prompt', createdAt: 1, id: 'system' },
      {
        role: 'assistant',
        id: 'assistant-1',
        content: '',
        createdAt: 2,
        slices: [{ type: 'tool-call', toolCall: { toolCallId: 'call-1', toolCallType: 'function', toolName: 'computer_use_read_image', args: '{}' } }],
        tool_results: [],
      },
    ]

    await useChatStore().rerunToolCall({
      sessionId: 'session-1',
      messageId: 'assistant-1',
      toolCallId: 'call-1',
      toolName: 'computer_use_read_image',
      args: '{}',
      tools: [{ name: 'computer_use_read_image' }],
    })

    const stored = JSON.stringify(sessionMessages['session-1'][1])
    expect(stored).not.toContain('data:image')
    expect(stored).toContain('A settings window.')
  })

  it('refuses the rerun of a stage tool for a character who is not on stage', async () => {
    const comeHere = vi.fn(async () => 'She walks over.')
    const tool = { name: 'come_here', inputSchema: { schema: { type: 'object' as const, properties: {} } }, execute: comeHere, stageOnly: true }
    getToolsByNamesMock.mockImplementation(() => [tool])
    sessionMessages['session-2'] = [{
      role: 'assistant',
      id: 'assistant-1',
      content: '',
      createdAt: 2,
      slices: [{ type: 'tool-call', toolCall: { toolCallId: 'call-1', toolCallType: 'function', toolName: 'come_here', args: '{}' } }],
      tool_results: [],
    }]

    await useChatStore().rerunToolCall({ sessionId: 'session-2', messageId: 'assistant-1', toolCallId: 'call-1', toolName: 'come_here', args: '{}', tools: [{ name: 'come_here' }] })

    expect(JSON.stringify(sessionMessages['session-2'][0])).toContain('did nothing, because this character is not on stage now.')
    expect(comeHere).not.toHaveBeenCalled()
  })

  it('announces a rerun under its own turn label so a Host can admit its tools', async () => {
    // ROOT CAUSE:
    //
    // A rerun never reached `onBeforeSend`, so a Host-side listener never opened
    // an admission for it. Every controlled tool of that rerun failed for a
    // missing request id, and its attribution reused an earlier turn's label.
    let attribution: { sessionId?: string, turnId?: string } | undefined
    getToolsByNamesMock.mockImplementation(() => [{
      name: 'computer_use',
      inputSchema: { schema: { type: 'object', properties: {} } },
      execute: async (_input: unknown, options: ToolExecuteOptions & { attribution?: McpExecutionOptions['attribution'] }) => {
        attribution = options.attribution
        return 'done'
      },
    }])
    sessionMessages['session-1'] = [
      { role: 'system', content: 'system prompt', createdAt: 1, id: 'system' },
      {
        role: 'assistant',
        id: 'assistant-1',
        content: '',
        createdAt: 2,
        slices: [{ type: 'tool-call', toolCall: { toolCallId: 'call-1', toolCallType: 'function', toolName: 'computer_use', args: '{}' } }],
        tool_results: [],
      },
    ]

    const store = useChatStore()
    const started: string[] = []
    const ended: string[] = []
    store.onToolCallRerun(async ({ turnId }) => {
      started.push(turnId)
    })
    store.onToolCallRerunEnd(async ({ turnId }) => {
      ended.push(turnId)
    })

    await store.rerunToolCall({
      sessionId: 'session-1',
      messageId: 'assistant-1',
      toolCallId: 'call-1',
      toolName: 'computer_use',
      args: '{}',
      tools: [{ name: 'computer_use' }],
    })

    expect(started).toHaveLength(1)
    expect(ended).toEqual(started)
    expect(started[0]).toMatch(/^assistant-1:rerun:/)
    expect(attribution).toMatchObject({ sessionId: 'session-1', turnId: started[0] })
  })

  it('sends a note in place of a stored tool image while the vision model reads tool images', async () => {
    visionMocks.configured = true
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: StreamOptions) => {
      await options.onStreamEvent?.({ type: 'finish' })
    })
    sessionMessages['session-1'] = [
      { role: 'system', content: 'system prompt', createdAt: 1, id: 'system' },
      { role: 'user', content: 'Look at my screen', createdAt: 2, id: 'user-1' },
      storedToolImageMessage(),
    ]

    await useChatStore().send({ sessionId: 'session-1', text: 'What did you see?' })

    const prompt = JSON.stringify(useContextObservabilityStore().lastPromptProjection?.composedMessage)
    expect(prompt).not.toContain('data:image')
    expect(prompt).toContain('A tool image was left out of the history.')
  })

  it('replays a stored tool image when no vision model reads tool images', async () => {
    // ROOT CAUSE:
    //
    // The note replaced stored tool images for each model without a declared
    // vision ability. Most catalogs omit it, so a model that sees images lost
    // its earlier screenshots and was told that it cannot see images.
    consciousnessModels.value = [{ id: 'gpt-test', metadata: {} }]
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: StreamOptions) => {
      await options.onStreamEvent?.({ type: 'finish' })
    })
    sessionMessages['session-1'] = [
      { role: 'system', content: 'system prompt', createdAt: 1, id: 'system' },
      { role: 'user', content: 'Look at my screen', createdAt: 2, id: 'user-1' },
      storedToolImageMessage(),
    ]

    await useChatStore().send({ sessionId: 'session-1', text: 'What did you see?' })

    expect(JSON.stringify(useContextObservabilityStore().lastPromptProjection?.composedMessage)).not.toContain('left out')
  })

  it('leaves tool images alone when the tool image setting is off', async () => {
    visionMocks.configured = true
    visionMocks.useForToolImages = false
    const toolImageReaders: Array<LlmStreamOptions['describeToolImage']> = []
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: LlmStreamOptions) => {
      toolImageReaders.push(options.describeToolImage)
      await options.onStreamEvent?.({ type: 'finish' })
    })

    await useChatStore().send({ sessionId: 'session-1', text: 'Look at my screen' })

    expect(toolImageReaders).toEqual([undefined])
  })

  it('leaves tool images to a chat model that supports vision', async () => {
    visionMocks.configured = true
    consciousnessModels.value = [{ id: 'gpt-test', metadata: { abilities: { vision: true } } }]
    const toolImageReaders: Array<LlmStreamOptions['describeToolImage']> = []
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: LlmStreamOptions) => {
      toolImageReaders.push(options.describeToolImage)
      await options.onStreamEvent?.({ type: 'finish' })
    })

    await useChatStore().send({ sessionId: 'session-1', text: 'Look at my screen' })

    expect(toolImageReaders).toEqual([undefined])
  })

  it('sends images directly when the selected chat model supports vision', async () => {
    visionMocks.configured = true
    consciousnessModels.value = [{ id: 'gpt-test', metadata: { abilities: { vision: true } } }]
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, context: Conversation, options: StreamOptions) => {
      expect(context.turns.some(turn => turn.type === 'user' && turn.content.some(part => part.type === 'image'))).toBe(true)
      await options.onStreamEvent?.({ type: 'finish' })
    })

    const store = useChatStore()
    await store.send({
      sessionId: 'session-1',
      text: 'Read this directly',
      attachments: [{ type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' }],
    })

    expect(visionMocks.runInference).not.toHaveBeenCalled()
  })

  // https://github.com/moeru-ai/airi/pull/2565#discussion_r4028809145
  it('does not restore request-only tools from session history', async () => {
    llmStreamMock.mockImplementation(async (_model: unknown, _provider: unknown, _messages: unknown, options: StreamOptions) => {
      if (typeof options.tools === 'function')
        await options.tools()
      await options.onStreamEvent?.({ type: 'finish' })
    })
    // ROOT CAUSE:
    // History retained tool selections and granted them to every later request.
    // Request-only tools must be selected again, even when history mentions them.
    const store = useChatStore()
    await store.send({ sessionId: 'session-1', text: 'Inspect', tools: [{ name: 'computer_use' }] })
    getToolsByNamesMock.mockClear()
    await store.send({ sessionId: 'session-1', text: 'Continue', tools: [] })
    expect(getToolsByNamesMock).toHaveBeenCalledWith([])
    getToolsByNamesMock.mockClear()
    await store.retry({ sessionId: 'session-1', index: 1 })
    expect(getToolsByNamesMock).toHaveBeenCalledWith([])
    await expect(store.rerunToolCall({
      sessionId: 'session-1',
      toolCallId: 'call-1',
      toolName: 'computer_use',
      args: '{}',
      tools: [],
    })).rejects.toThrow('Select this tool before running it again.')
  })

  it('initializes local sessions through the session store', async () => {
    await useChatStore().initialize()

    expect(initializeSessionMock).toHaveBeenCalledOnce()
  })

  it('passes the current consciousness reasoning option to the chat provider', async () => {
    const settings = useConsciousnessSettingsStore()
    await settings.setReasoning(true)
    llmStreamMock.mockImplementationOnce(async (_model: string, _chatProvider: GenerationProvider, _messages: Conversation, options: StreamOptions) => {
      await options.onStreamEvent?.({ type: 'finish' })
    })

    const store = useChatStore()
    await store.send({ sessionId: 'session-1', text: 'reply without changing provider defaults' })

    expect(getChatProviderInstanceMock).toHaveBeenCalledWith('mock-provider', { reasoning: 'enabled' })
    await settings.setReasoning(false)
  })

  it('passes a native reply relation to the chat runtime', async () => {
    sessionMessages['session-1'] = [
      { role: 'system', content: 'system prompt', createdAt: 1, id: 'system' },
      { role: 'assistant', content: 'Earlier answer', slices: [], tool_results: [], id: 'assistant-1' },
    ]
    llmStreamMock.mockImplementationOnce(async (_model: string, _chatProvider: GenerationProvider, _messages: Conversation, options: StreamOptions) => {
      await options.onStreamEvent?.({ type: 'finish' })
    })
    const store = useChatStore()

    await store.send({
      sessionId: 'session-1',
      text: 'My follow-up',
      replyToMessageId: 'assistant-1',
    })

    expect(sessionMessages['session-1']?.find(message => message.role === 'user')).toMatchObject({
      content: 'My follow-up',
      replyToMessageId: 'assistant-1',
    })
  })

  // https://github.com/moeru-ai/airi/issues/2085
  it('hydrates the target session before sending for Issue #2085', async () => {
    // ROOT CAUSE:
    //
    // A synchronized follower could target a session known only by metadata.
    // Reading through getSessionMessages before hydration created a fresh
    // system-only history that could overwrite the persisted conversation.
    delete sessionMessages['session-2']
    loadSessionMock.mockImplementationOnce(async () => {
      sessionMessages['session-2'] = [
        { role: 'system', content: 'persisted system prompt', createdAt: 1, id: 'system-2' },
      ]
      return true
    })
    llmStreamMock.mockImplementationOnce(async (_model: string, _chatProvider: GenerationProvider, _messages: Conversation, options: any) => {
      await options.onStreamEvent({ type: 'finish' })
    })

    const store = useChatStore()
    await store.send({ sessionId: 'session-2', text: 'continue persisted chat' })

    expect(loadSessionMock).toHaveBeenCalledWith('session-2')
    // The user message commits after the history loads, so the commit never writes a history that did not load.
    expect(loadSessionMock.mock.invocationCallOrder[0]).toBeLessThan(persistSessionMessagesMock.mock.invocationCallOrder[0])
    expect(sessionMessages['session-2']?.[0]).toMatchObject({
      content: 'persisted system prompt',
      id: 'system-2',
    })
  })

  // https://github.com/moeru-ai/airi/issues/2085
  it('does not create fallback history when target hydration fails for Issue #2085', async () => {
    delete sessionMessages['session-2']
    loadSessionMock.mockResolvedValueOnce(false)

    const store = useChatStore()
    await expect(
      store.send({ sessionId: 'session-2', text: 'do not overwrite history' }),
    )
      .rejects
      .toThrow('Failed to load the target chat session')

    expect(sessionMessages['session-2']).toBeUndefined()
  })

  it('forwards one correlation identity across the action and result events', async () => {
    llmStreamMock.mockImplementation(async (_model: string, _chatProvider: GenerationProvider, _messages: Conversation, options: any) => {
      await options.onStreamEvent({ type: 'text-delta', text: 'ok' })
      await options.onStreamEvent({ type: 'finish' })
    })

    const store = useChatStore()
    await store.ingest('hello', {
      model: 'gpt-test',
      chatProvider: provider,
    })

    const userMessage = sessionMessages['session-1'].find(message => message.role === 'user')
    expect(chatAnalyticsMocks.trackMessageRound).toHaveBeenCalledWith(expect.objectContaining({
      conversation_id: 'session-1',
      round_id: userMessage?.id,
      turn_index: 1,
    }))
  })

  it('keeps direct provider usage in completed message rounds', async () => {
    llmStreamMock.mockImplementation(async (_model: string, _chatProvider: GenerationProvider, _messages: Conversation, options: LlmStreamOptions) => {
      if (!options.onStreamEvent || !options.onUsage)
        throw new Error('Chat stream handlers are required')
      await options.onStreamEvent({ type: 'text-delta', text: 'ok' })
      await options.onStreamEvent({ type: 'finish' })
      await options.onUsage({
        inputTokens: 12,
        outputTokens: 8,
        totalTokens: 20,
        source: 'reported',
      })
    })

    const store = useChatStore()
    await store.ingest('custom turn', {
      model: 'gpt-test',
      chatProvider: provider,
    })

    expect(chatAnalyticsMocks.trackMessageRound).toHaveBeenCalledTimes(1)
    expect(chatAnalyticsMocks.trackMessageRound).toHaveBeenCalledWith(expect.objectContaining({
      model: 'gpt-test',
      usage_source: 'reported',
      input_tokens: 12,
      output_tokens: 8,
      total_tokens: 20,
    }))

    activeProviderRef.value = 'another-provider'
    await store.ingest('another direct turn', {
      model: 'chat-auto',
      chatProvider: provider,
    })

    expect(chatAnalyticsMocks.trackMessageRound).toHaveBeenCalledTimes(2)
    expect(chatAnalyticsMocks.trackMessageRound).toHaveBeenLastCalledWith(expect.objectContaining({
      model: 'chat-auto',
      total_tokens: 20,
    }))
    expect(llmStreamMock.mock.calls[1]?.[3]?.headers).toEqual({})
  })

  it('keeps the OpenCode Go session header stable across turns', async () => {
    useProviderConfigStore().ensureProvider('saved-go-provider', 'opencode-go')
    activeProviderRef.value = 'saved-go-provider'
    llmStreamMock.mockImplementation(async (_model: string, _chatProvider: GenerationProvider, _messages: Conversation, options: LlmStreamOptions) => {
      if (!options.onStreamEvent)
        throw new Error('Chat stream event handler is required')
      await options.onStreamEvent({ type: 'text-delta', text: 'ok' })
      await options.onStreamEvent({ type: 'finish' })
    })

    const store = useChatStore()
    await store.ingest('first turn', { model: 'glm-5.3', chatProvider: provider })
    await store.ingest('second turn', { model: 'glm-5.3', chatProvider: provider })

    expect(llmStreamMock.mock.calls[0]?.[3]?.headers).toEqual({ 'x-opencode-session': 'session-1' })
    expect(llmStreamMock.mock.calls[1]?.[3]?.headers).toEqual({ 'x-opencode-session': 'session-1' })
  })

  it('uses turn_index on message_round instead of a second-turn alias', async () => {
    activeProviderRef.value = 'another-provider'
    llmStreamMock.mockImplementation(async (_model: string, _chatProvider: GenerationProvider, _messages: Conversation, options: LlmStreamOptions) => {
      if (!options.onStreamEvent)
        throw new Error('Chat stream handler is required')
      await options.onStreamEvent({ type: 'text-delta', text: 'ok' })
      await options.onStreamEvent({ type: 'finish' })
    })

    const store = useChatStore()

    await store.ingest('first turn', {
      model: 'chat-auto',
      chatProvider: provider,
    })
    await store.ingest('second turn', {
      model: 'chat-auto',
      chatProvider: provider,
    })

    expect(chatAnalyticsMocks.trackMessageRound).toHaveBeenLastCalledWith(expect.objectContaining({
      conversation_id: 'session-1',
      round_id: expect.any(String),
      turn_index: 2,
      provider_type: 'custom',
      trigger_method: 'text_input',
      trigger_type: 'user_flow_result',
    }))
  })

  // ROOT CAUSE:
  //
  // One successful send emitted both the canonical message/latency events
  // and four generic aliases, multiplying event volume without adding a
  // distinct product decision.
  it('does not emit redundant generic chat aliases for a successful send', async () => {
    llmStreamMock.mockImplementation(async (_model: string, _chatProvider: GenerationProvider, _messages: Conversation, options: any) => {
      await options.onStreamEvent({ type: 'text-delta', text: 'ok' })
      await options.onStreamEvent({ type: 'finish' })
    })

    const store = useChatStore()
    await store.ingest('hello', {
      model: 'gpt-test',
      chatProvider: provider,
    })

    expect(redundantChatAnalyticsMocks.trackChatStarted).not.toHaveBeenCalled()
    expect(redundantChatAnalyticsMocks.trackAssistantResponseCompleted).not.toHaveBeenCalled()
    expect(redundantChatAnalyticsMocks.trackChatFailed).not.toHaveBeenCalled()
    expect(redundantChatAnalyticsMocks.trackFeatureUsed).not.toHaveBeenCalled()
  })

  it('forwards later-turn failures to the canonical round failure event', async () => {
    llmStreamMock.mockImplementationOnce(async (_model: string, _chatProvider: GenerationProvider, _messages: Conversation, options: any) => {
      await options.onStreamEvent({ type: 'text-delta', text: 'ok' })
      await options.onStreamEvent({ type: 'finish' })
    })
    llmStreamMock.mockRejectedValueOnce(new Error('later turn rejected'))

    const store = useChatStore()
    await store.ingest('first turn', {
      model: 'gpt-test',
      chatProvider: provider,
    })
    await expect(store.ingest('second turn', {
      model: 'gpt-test',
      chatProvider: provider,
    })).rejects.toThrow('later turn rejected')

    expect(chatAnalyticsMocks.trackMessageRoundFailed).toHaveBeenCalledWith({
      conversation_id: 'session-1',
      error_code: 'llm_response_failed',
      failure_stage: 'llm_response',
      input_mode: 'text_input',
      model_id: 'gpt-test',
      provider_id: 'mock-provider',
      round_id: expect.any(String),
      source: 'text',
      turn_index: 2,
      trigger_method: 'text_input',
      trigger_type: 'user_flow_result',
    })
  })

  // ROOT CAUSE:
  //
  // The stream store displayed received text, but a later transport failure
  // removed it and left only the error item in durable history.
  //
  // The failed turn now keeps its incomplete assistant output before the error
  // so users can read what arrived and retry the whole turn when needed.
  it('keeps partial assistant output before the send error', async () => {
    llmStreamMock.mockImplementationOnce(async (_model: string, _chatProvider: GenerationProvider, _messages: Conversation, options: StreamOptions) => {
      await options.onStreamEvent?.({ type: 'text-delta', text: 'partial reply' })
      throw new Error('stream interrupted')
    })

    const store = useChatStore()
    await expect(store.send({
      sessionId: 'session-1',
      text: 'show partial output',
    })).rejects.toThrow('stream interrupted')

    expect(sessionMessages['session-1']?.slice(-3)).toMatchObject([
      { role: 'user', content: 'show partial output' },
      { role: 'assistant', interrupted: true, content: 'partial ' },
      { role: 'error', content: 'stream interrupted', id: expect.any(String), createdAt: expect.any(Number) },
    ])

    llmStreamMock.mockImplementationOnce(async (_model: string, _chatProvider: GenerationProvider, _messages: Conversation, options: StreamOptions) => {
      await options.onStreamEvent?.({ type: 'text-delta', text: 'complete reply' })
      await options.onStreamEvent?.({ type: 'finish' })
    })
    await store.retry({ sessionId: 'session-1', index: 3 })

    expect(sessionMessages['session-1']?.slice(1)).toMatchObject([
      { role: 'user', content: 'show partial output' },
      { role: 'assistant', content: 'complete reply' },
    ])
  })

  it('stores the origin of a failed send with the error, not only its text', async () => {
    llmStreamMock.mockImplementationOnce(async () => {
      throw new HttpError({ body: '{}', headers: new Headers(), status: 401 })
    })

    const store = useChatStore()
    await expect(store.send({ sessionId: 'session-1', text: 'hello' })).rejects.toThrow('HTTP 401')

    await vi.waitFor(() => expect(sessionMessages['session-1']?.at(-1)).toMatchObject({
      role: 'error',
      content: 'HTTP 401: {}',
      failure: { origin: 'upstream', status: 401 },
    }))
  })

  // ROOT CAUSE:
  // Retry dropped the interrupted call and submitted the same request without its execution history.
  it('keeps an interrupted desktop action and refuses retry from the prompt, reply or error', async () => {
    llmStreamMock.mockImplementationOnce(async (_model: string, _provider: GenerationProvider, _messages: Conversation, options: StreamOptions) => {
      await options.onStreamEvent?.({ type: 'tool-call', toolCallId: 'one', toolCallType: 'function', toolName: 'computer_act', args: '{}' })
      throw new Error('stream interrupted')
    })
    const store = useChatStore()
    await expect(store.send({ sessionId: 'session-1', text: 'Save this file' })).rejects.toThrow('stream interrupted')
    const history = sessionMessages['session-1']!
    expect(history.slice(1)).toMatchObject([
      { role: 'user' },
      { role: 'assistant', interrupted: true, slices: [{ type: 'tool-call', toolCall: { toolName: 'computer_act' } }] },
      { role: 'error' },
    ])
    for (const index of [3, 2, 1]) {
      await expect(store.retry({ sessionId: 'session-1', index })).rejects.toThrow('stage.chat.actions.retry-desktop-action')
      expect(sessionMessages['session-1']).toBe(history)
    }
    expect(llmStreamMock).toHaveBeenCalledOnce()
  })

  it('rejects retry when an error follows a completed assistant turn', async () => {
    const store = useChatStore()
    sessionMessages['session-1'] = [
      { role: 'system', content: 'system prompt' },
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'complete reply', slices: [{ type: 'text', text: 'complete reply' }], tool_results: [] },
      { role: 'error', content: 'Provider configuration failed' },
    ]

    await expect(store.retry({ sessionId: 'session-1', index: 3 })).rejects.toThrow('Retry target has no retriable source message')
    expect(sessionMessages['session-1']).toHaveLength(4)
    expect(llmStreamMock).not.toHaveBeenCalled()
  })

  // The composer shows a failed send that the history does not show (Issue #3766). It must not show an error twice.
  it('tells which send errors the history already shows', async () => {
    const store = useChatStore()
    llmStreamMock.mockRejectedValueOnce(new Error('stream interrupted'))
    const turnError = await store.send({ sessionId: 'session-1', text: 'hello' }).catch((error: unknown) => error)

    expect(sessionMessages['session-1']?.at(-1)).toMatchObject({ role: 'error', content: 'stream interrupted' })
    expect(store.isSendErrorHandled(turnError)).toBe(true)

    sessionMetas['session-1'] = { ...sessionMetas['session-1']!, archivedAt: 1 }
    const refusal = await store.send({ sessionId: 'session-1', text: 'hello again' }).catch((error: unknown) => error)

    expect(refusal).toBeInstanceOf(Error)
    expect(store.isSendErrorHandled(refusal)).toBe(false)

    // In Electron, `send` runs in the speech player window. The caller gets only the name and the message of a rejection.
    // pinia-plugin-synced rebuilds the rejection from these two fields, as this helper does.
    const routed = (error: unknown) => Object.assign(new Error(errorMessageFrom(error)), { name: errorNameFrom(error) })
    expect(routed(turnError)).toMatchObject({ message: 'stream interrupted' })
    expect(store.isSendErrorHandled(routed(turnError))).toBe(true)
    expect(store.isSendErrorHandled(routed(new DOMException('Chat turn cancelled', 'AbortError')))).toBe(true)
    expect(store.isSendErrorHandled(routed(refusal))).toBe(false)
  })

  // ROOT CAUSE:
  //
  // The card prompt was snapshotted into the session's first message and rewritten on card edits.
  // A switch rewrote the visible session, and other sessions kept stale identities.
  //
  // We fixed this by reading the session persona's prompt when each run starts. History stores no identity.
  // https://github.com/moeru-ai/airi/issues/1995
  it('reads an edited card prompt for the next run without touching the history', async () => {
    const systemTexts: string[] = []
    llmStreamMock.mockImplementation(async (_model: string, _chatProvider: GenerationProvider, context: Conversation, options: any) => {
      const system = context.turns.find(turn => turn.type === 'system')
      systemTexts.push(system?.type === 'system' && system.content[0]?.type === 'text' ? system.content[0].text : '')
      await options.onStreamEvent({ type: 'finish' })
    })
    const store = useChatStore()

    await store.ingest('first', { model: 'gpt-test', chatProvider: provider })
    cardPrompt.value = 'edited prompt'
    await store.ingest('second', { model: 'gpt-test', chatProvider: provider })

    // The owner's run composes the card, the register, and the contract, then the toolset segment, which says when to
    // draw a card while reply cards are on, as they are by default. Memory is off here, so no index follows.
    const promptOf = (card: string) => `${systemPrefixOf([card, registerPrompt.value].filter(Boolean).join('\n\n'), stageContract.value)}\n\n${TOOLSET_SEGMENT}`
    expect(systemTexts).toEqual([promptOf('system prompt'), promptOf('edited prompt')])
  })

  it('keeps hook order and composes context prompt after system message', async () => {
    const contextsSnapshot = {
      'system:weather': [
        {
          id: 'weather',
          contextId: 'system:weather',
          source: 'ReplaceSelf',
          text: 'sunny',
          createdAt: 456,
        },
      ],
    }

    getContextsSnapshotMock.mockReturnValue(contextsSnapshot)

    let composedMessages: Turn[] = []
    llmStreamMock.mockImplementation(async (_model: string, _chatProvider: GenerationProvider, context: Conversation, options: any) => {
      composedMessages = context.turns
      expect(options.waitForTools).toBe(true)
      expect(options.captureToolErrors).toBeUndefined()

      await options.onStreamEvent({ type: 'text-delta', text: 'hello' })
      await options.onStreamEvent({ type: 'finish' })
    })

    const store = useChatStore()
    const hookOrder: string[] = []

    store.onBeforeMessageComposed(async () => {
      hookOrder.push('before-compose')
    })
    store.onAfterMessageComposed(async () => {
      hookOrder.push('after-compose')
    })
    store.onBeforeSend(async () => {
      hookOrder.push('before-send')
    })
    store.onTokenLiteral(async () => {
      hookOrder.push('token-literal')
    })
    store.onStreamEnd(async () => {
      hookOrder.push('stream-end')
    })
    store.onAssistantResponseEnd(async () => {
      hookOrder.push('assistant-end')
    })
    store.onAfterSend(async () => {
      hookOrder.push('after-send')
    })
    store.onAssistantMessage(async () => {
      hookOrder.push('assistant-message')
    })
    store.onChatTurnComplete(async () => {
      hookOrder.push('turn-complete')
    })

    await store.ingest('hello from user', {
      model: 'gpt-test',
      chatProvider: provider,
    })

    expect(store.activeTurns).toEqual([])
    expect(trackFirstMessageMock).toHaveBeenCalledOnce()
    // Datetime is no longer pushed through ingestContextMessage; it is now
    // applied at message-assembly time as per-message [HH:MM] prefixes. The
    // runtime-rule and Minecraft providers are disabled in this test.
    expect(persistSessionMessagesMock).toHaveBeenCalledWith('session-1')
    expect(hookOrder).toEqual([
      'before-compose',
      'after-compose',
      'before-send',
      'token-literal',
      'stream-end',
      'assistant-end',
      'after-send',
      'assistant-message',
      'turn-complete',
    ])

    expect(composedMessages).toHaveLength(2)
    expect(composedMessages[0]).toMatchObject({ type: 'system' })
    expect(composedMessages[1]).toMatchObject({ type: 'user' })
    const [llmBegin] = spanBegins(AgentNames.ModelRequest)
    expect(llmBegin?.parentSpanId).toEqual(expect.any(String))
    expect(llmBegin?.ids?.[VoiceIdKeys.Turn]).toEqual(expect.any(String))
    expect(llmBegin?.attrs?.[AgentAttributes.LLMInputMessageCount]).toBe(2)
    expect(llmBegin?.attrs?.[AgentAttributes.LLMInputUserMessageCount]).toBe(1)
    expect(llmBegin?.attrs?.[AgentAttributes.LLMInputMessageRoles]).toEqual(['system', 'user'])
    const [llmEnd] = spanEnds(llmBegin!.spanId)
    expect(llmEnd?.attrs?.[AgentAttributes.LLMOutputChunkCount]).toBe(1)
    expect(llmEnd?.attrs?.[AgentAttributes.LLMOutputChunkLengths]).toEqual([5])
    expect(llmEnd?.attrs?.[AgentAttributes.LLMTextLength]).toBe(5)

    // The request carries the composed system prompt. Per-message time prefixes
    // keep the static card prompt cacheable across day boundaries.
    if (composedMessages[0].type !== 'system' || composedMessages[1].type !== 'user')
      throw new Error('Expected system and user turns')
    expect(composedMessages[0].content).toEqual([
      { type: 'text', text: `${systemPrefixOf(['system prompt', registerPrompt.value].filter(Boolean).join('\n\n'), stageContract.value)}\n\n${TOOLSET_SEGMENT}` },
    ])
    expect(composedMessages[1].content[0]).toMatchObject({
      type: 'text',
      text: expect.stringMatching(/^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}\] hello from user$/),
    })
    expect(composedMessages[1].content[1]).toEqual({
      type: 'runtime-context',
      entries: [{ source: 'system:weather', text: 'sunny' }],
    })
  })

  // ROOT CAUSE:
  //
  // Muted speech dispatches special tokens without opening a TTS session.
  // Without a turn id in the hook context, an unhandled plugin CALL cannot be
  // correlated and relayed to a handler in another Electron renderer.
  it('emits special tokens with a stable turn id for cross-renderer routing', async () => {
    getContextsSnapshotMock.mockReturnValue({})
    llmStreamMock.mockImplementationOnce(async (_model, _provider, _messages, options) => {
      await options.onStreamEvent({ type: 'text-delta', text: '<|CALL ["plugin.action"]|>' })
    })

    const store = useChatStore()
    const specialHook = vi.fn()
    store.onTokenSpecial(specialHook)

    await store.ingest('trigger special', {
      chatProvider: provider,
      model: 'mock-model',
    })

    expect(specialHook).toHaveBeenCalledWith('<|CALL ["plugin.action"]|>', expect.objectContaining({
      contexts: {},
      turnId: expect.any(String),
    }))
    expect(specialHook.mock.calls[0]?.[1].turnId.length).toBeGreaterThan(0)
  })

  // https://github.com/moeru-ai/airi/pull/2086#discussion_r3743261505
  it('preserves a synchronized sending snapshot without replaying it through the follower runtime for Issue #2085', async () => {
    // ROOT CAUSE:
    //
    // Applying a running snapshot invoked the follower's idle runtime, whose
    // derived state cleared the synchronized stream payload and could target
    // that follower's unrelated local selection.
    const store = useChatStore()
    store.$patch({
      sending: true,
      activeSendSessionId: 'session-b',
      activeTurns: [{ sessionId: 'session-b', turnId: 'turn-b' }],
    })
    await nextTick()

    expect(store.sending).toBe(true)
    expect(store.activeSendSessionId).toBe('session-b')
    expect(store.activeTurns).toEqual([{ sessionId: 'session-b', turnId: 'turn-b' }])
    expect(store.$state).not.toHaveProperty('activeStreamingMessage')
  })

  it('links the turn to the voice input that has its turn ID', async () => {
    const store = useChatStore()
    await store.ingest('spoken text', { model: 'gpt-test', chatProvider: provider })

    const [turn] = spanBegins(AgentNames.ChatTurn)
    const turnId = turn?.ids?.[VoiceIdKeys.Turn]
    expect(turnId).toEqual(expect.any(String))
    expect(turnId).not.toBe('')
    expect(turn?.links).toContainEqual({ rel: 'caused-by', to: { key: VoiceIdKeys.Input, id: turnId } })
  })

  it('reuses the chat turn span that the speech output opened before the stream', async () => {
    const store = useChatStore()
    const speechParent = store.openTurnSpan({ sessionId: 'session-1', turnId: 'spoken-turn' })
    await store.send({ sessionId: 'session-1', messageId: 'spoken-turn', text: 'Spoken' })

    const turns = spanBegins(AgentNames.ChatTurn)
    expect(turns).toHaveLength(1)
    expect(turns[0]?.spanId).toBe(speechParent.spanId)
    expect(spanBegins(AgentNames.ModelRequest)[0]?.parentSpanId).toBe(speechParent.spanId)
    expect(spanEnds(speechParent.spanId)).toHaveLength(1)
  })

  it('records the IDs and the final status of a turn on its span', async () => {
    llmStreamMock.mockImplementationOnce(async (_model: string, _provider: GenerationProvider, _messages: Conversation, options: StreamOptions) => {
      await options.onStreamEvent?.({ type: 'finish' })
    })
    llmStreamMock.mockImplementationOnce(async () => {
      throw new Error('upstream failed')
    })

    const store = useChatStore()
    await store.send({ sessionId: 'session-1', text: 'Succeed' })
    await store.send({ sessionId: 'session-1', text: 'Fail' }).catch(() => {})

    const turns = spanBegins(AgentNames.ChatTurn)
    expect(turns).toHaveLength(2)
    expect(turns[0]?.ids).toEqual({ [VoiceIdKeys.Conversation]: 'session-1', [VoiceIdKeys.Turn]: expect.any(String) })
    expect(turns[0]?.attrs?.[ATTR_GEN_AI_CONVERSATION_ID]).toBe('session-1')
    expect(spanEnds(turns[0]!.spanId)[0]?.status).toBe('ok')
    expect(spanEnds(turns[1]!.spanId)[0]?.status).toBe('error')
  })

  it('does not end the owned turn span when external sending mirror is cleared mid-send', async () => {
    let releaseStream: (() => void) | undefined
    llmStreamMock.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        releaseStream = resolve
      })
    })

    const store = useChatStore()
    const send = store.ingest('hold stream', {
      model: 'gpt-test',
      chatProvider: provider,
    })

    await vi.waitFor(() => {
      expect(store.sending).toBe(true)
    })
    await vi.waitFor(() => {
      expect(spanBegins(AgentNames.ChatTurn)).toHaveLength(1)
    })

    const turnSpanId = spanBegins(AgentNames.ChatTurn)[0]!.spanId

    store.sending = false
    await nextTick()

    expect(spanEnds(turnSpanId)).toHaveLength(0)

    releaseStream?.()
    await send

    expect(spanEnds(turnSpanId)).toHaveLength(1)
  })

  it('keeps a separate chat turn span for each concurrent session', async () => {
    const releases = new Map<string, () => void>()
    const llmParents = new Map<string, string | undefined>()
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _messages: Conversation, options: StreamOptions) => {
      const sessionId = options.requestCorrelation!.conversationId
      // The model request span starts synchronously before the stream call, so it is the latest one.
      llmParents.set(sessionId, spanBegins(AgentNames.ModelRequest).at(-1)?.parentSpanId)
      await new Promise<void>(resolve => releases.set(sessionId, resolve))
      await options.onStreamEvent?.({ type: 'finish' })
    })
    const store = useChatStore()
    const alice = store.send({ sessionId: 'session-1', text: 'For Alice' })
    const bob = store.send({ sessionId: 'session-2', text: 'For Bob' })
    await vi.waitFor(() => expect(releases.size).toBe(2))

    const aliceTurn = llmParents.get('session-1')!
    const bobTurn = llmParents.get('session-2')!
    const turnIds = spanBegins(AgentNames.ChatTurn).map(record => record.spanId)
    expect(turnIds).toContain(aliceTurn)
    expect(turnIds).toContain(bobTurn)
    expect(aliceTurn).not.toBe(bobTurn)

    releases.get('session-2')!()
    await bob

    expect(spanEnds(bobTurn)).toHaveLength(1)
    expect(spanEnds(aliceTurn)).toHaveLength(0)

    releases.get('session-1')!()
    await alice

    expect(spanEnds(aliceTurn)).toHaveLength(1)
  })

  it('sends the stage contract in the system prompt and the live state only as the situation stage line', async () => {
    usePerformanceRuntimeState().publish({ exposedActions: [], exposed: [{ label: 'smile', kind: 'face' }], active: [], mood: null })
    leadSituation()
    const systemPrompts: string[] = []
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: StreamOptions) => {
      // The provider adapter replaces the system message with the resolved step prompt for each request.
      systemPrompts.push((await options.resolveStep!()).systemPrompt ?? '')
      await options.onStreamEvent?.({ type: 'finish' })
    })

    const store = useChatStore()
    await store.send({ sessionId: 'session-1', text: 'hello' })

    expect(contextTextOf('system:situation')).toMatch(/^\[Situation \d\d:\d\d\]\n- Stage - can show: face: smile$/)
    const composed = useContextObservabilityStore().lastPromptProjection?.composedMessage ?? []
    const system = systemPrompts[0]
    const lastUser = JSON.stringify(composed.findLast(message => message.role === 'user'))
    expect(system).toContain('base.prompt.emotion')
    expect(system).toContain('base.prompt.emoji')
    expect(system).toContain('- happy (Emotion for feeling Happy)')
    expect(system).not.toContain('base.prompt.suffix')
    expect(system).not.toContain('base.prompt.expressions')
    expect(system).not.toContain('face: smile')
    expect(lastUser).toContain('hello')
    expect(lastUser).not.toContain('base.prompt.emotion')
    expect(lastUser).not.toContain('base.prompt.emoji')
  })

  it('keeps the system prompt and the situation message byte-identical while no clip is exposed, and adds the clip instruction after the contract only while one is', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 9, 20, 20, 0, 0))
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const runtimeState = usePerformanceRuntimeState()
    const publish = (exposedActions: { label: string, kind: 'gesture' | 'action' | 'dance' }[]) => runtimeState.publish({ exposedActions, exposed: [{ label: 'smile', kind: 'face' }], active: [], mood: null })
    leadSituation()
    const systemPrompts: string[] = []
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: StreamOptions) => {
      systemPrompts.push((await options.resolveStep!()).systemPrompt ?? '')
      await options.onStreamEvent?.({ type: 'finish' })
    })
    const store = useChatStore()
    const situationTexts: (string | undefined)[] = []
    const actionsText = `base.prompt.actions-gestures ${JSON.stringify({ gestures: 'wave' })}\nbase.prompt.actions-actions ${JSON.stringify({ actions: 'moonwalk' })}`

    // The first turn has no earlier exchange, so the situation comparison uses the later turns.
    publish([])
    await store.send({ sessionId: 'session-1', text: 'first' })
    await store.send({ sessionId: 'session-1', text: 'second' })
    situationTexts.push(contextTextOf('system:situation'))
    publish([{ label: 'wave', kind: 'gesture' }, { label: 'moonwalk', kind: 'dance' }])
    await store.send({ sessionId: 'session-1', text: 'third' })
    situationTexts.push(contextTextOf('system:situation'))
    publish([])
    await store.send({ sessionId: 'session-1', text: 'fourth' })
    situationTexts.push(contextTextOf('system:situation'))

    const [, noClips, exposed, unexposed] = systemPrompts
    expect(systemPrompts).toHaveLength(4)
    expect(noClips).not.toContain('base.prompt.actions')
    expect(exposed).toBe(noClips.replace(`${stageContract.value}\n\n`, `${stageContract.value}\n\n${actionsText}\n\n`))
    expect(unexposed).toBe(noClips)
    // The situation block carries no clip data, so exposure never changes its bytes.
    const [situationBefore, situationExposed, situationAfter] = situationTexts
    expect(situationBefore).toContain('[Situation ')
    expect(situationExposed).toBe(situationBefore)
    expect(situationAfter).toBe(situationBefore)
    expect(situationExposed).not.toMatch(/wave|moonwalk|perform_action/)
  })

  it('sends the clip instruction with 30 exposed labels beside a full Windows situation block with an app-switch event and a vision context line', async () => {
    const MIN = 60_000
    const T0 = new Date(2026, 9, 20, 20, 0, 0).getTime()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    onTestFinished(() => {
      vi.useRealTimers()
    })
    const gestures = Array.from({ length: 15 }, (_, index) => `gesture-clip-${String(index).padStart(2, '0')}`)
    const actions = Array.from({ length: 15 }, (_, index) => `action-clip-${String(index).padStart(2, '0')}`)
    usePerformanceRuntimeState().publish({
      exposedActions: [...gestures.map(label => ({ label, kind: 'gesture' as const })), ...actions.map(label => ({ label, kind: 'action' as const }))],
      exposed: [{ label: 'smile', kind: 'face' }],
      active: [],
      mood: null,
    })
    const requests: string[] = []
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, context: Conversation, options: StreamOptions) => {
      requests.push(`${(await options.resolveStep!()).systemPrompt ?? ''}\n${JSON.stringify(context.turns.at(-1))}`)
      await options.onStreamEvent?.({ type: 'finish' })
    })
    const store = useChatStore()
    leadSituation()
    const situation = useSituationStore()
    // The Windows foreground sensor reports the previous and the current app; the switch settles into a `New:` event.
    situation.ingest({ kind: 'activity', appId: 'eldenring', label: 'Elden Ring', category: 'game', title: null, atMs: T0 })
    vi.setSystemTime(T0 + 5 * MIN)
    situation.ingest({ kind: 'conversation', who: 'user', origin: 'user', atMs: T0 + 5 * MIN })
    vi.setSystemTime(T0 + 10 * MIN)
    situation.ingest({ kind: 'activity', appId: 'code', label: 'VS Code', category: 'editor', title: 'render.ts', atMs: T0 + 10 * MIN })
    vi.setSystemTime(T0 + 12 * MIN)
    situation.ingest({ kind: 'context', sourceKey: 'vision', text: 'A text editor with TypeScript open', atMs: T0 + 12 * MIN })
    vi.setSystemTime(T0 + 15 * MIN)
    useDesktopActivityStore().setSnapshot({ idleSeconds: 0, locked: false, suspendedAtMs: null, resumedAtMs: null, unlockedAtMs: null, systemAudioLevel: null, screenChange: null, sampledAtMs: Date.now() })

    await store.send({ sessionId: 'session-1', text: 'hello' })

    const situationText = contextTextOf('system:situation')
    expect(situationText).toContain('- The user is at the desk')
    expect(situationText).toContain('- Now: VS Code (editor): render.ts')
    expect(situationText).toContain('- Before that: Elden Ring')
    expect(situationText).toContain('- New: switched to VS Code (editor)')
    expect(requests).toHaveLength(1)
    for (const label of [...gestures, ...actions])
      expect(requests[0]).toContain(label)
    // The mocked `t` returns the key and its parameters, so the instruction text comes from the base.yaml keys.
    expect(requests[0]).toContain(`base.prompt.actions-gestures ${JSON.stringify({ gestures: gestures.join(', ') })}`)
    expect(requests[0]).toContain(`base.prompt.actions-actions ${JSON.stringify({ actions: actions.join(', ') })}`)
  })

  it('keeps the system message identical across two consecutive turns', async () => {
    const systemMessages: string[] = []
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: StreamOptions) => {
      // The provider adapter replaces the system message with the resolved step prompt for each request.
      systemMessages.push((await options.resolveStep!()).systemPrompt ?? '')
      await options.onStreamEvent?.({ type: 'finish' })
    })
    const store = useChatStore()
    const runtimeState = usePerformanceRuntimeState()
    // A leading situation store renders a timestamped block into every request.
    leadSituation()

    runtimeState.publish({ exposedActions: [], exposed: [{ label: 'smile', kind: 'face' }], active: [], mood: null })
    await store.send({ sessionId: 'session-1', text: 'first turn' })
    const firstContext = contextTextOf('system:situation')

    // The live state changes between the turns. It reaches the runtime context, not the system message.
    runtimeState.publish({ exposedActions: [], exposed: [{ label: 'smile', kind: 'face' }], active: [{ slot: 'face', label: 'smile' }], mood: null })
    await useExpressionPerformanceSettings().update({ stateFeedback: true })
    await store.send({ sessionId: 'session-1', text: 'second turn' })

    expect(firstContext).toMatch(/^\[Situation \d\d:\d\d\]/)
    expect(firstContext).toContain('- Stage - can show: face: smile')
    expect(contextTextOf('system:situation')).toMatch(/- Stage - can show: face: smile; active: face smile$/)
    expect(systemMessages).toHaveLength(2)
    expect(systemMessages[0]).toContain('base.prompt.emotion')
    expect(systemMessages[0]).toContain('base.prompt.register-talking')
    expect(systemMessages[0]).not.toContain('[Situation')
    expect(systemMessages[1]).toBe(systemMessages[0])
  })

  it('places the register section of the conversation settings before the stage contract and leaves the contract unchanged', async () => {
    const systemPrompts: string[] = []
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _context: Conversation, options: StreamOptions) => {
      systemPrompts.push((await options.resolveStep!()).systemPrompt ?? '')
      await options.onStreamEvent?.({ type: 'finish' })
    })
    const store = useChatStore()
    const contract = stageContract.value

    await store.send({ sessionId: 'session-1', text: 'first turn' })
    await useConversationSettings().update({ register: 'texting', textingFlavor: 'discord' })
    await nextTick()
    await store.send({ sessionId: 'session-1', text: 'second turn' })

    // The mocked `t` returns the key, followed by its parameters.
    const discord = `base.prompt.register-texting-discord ${JSON.stringify({ faces: ASCII_FACES.join(' ') })}`
    expect(contract).toContain('base.prompt.emotion')
    expect(systemPrompts).toHaveLength(2)
    expect(systemPrompts[0].startsWith(systemPrefixOf('system prompt\n\nbase.prompt.register-talking', contract))).toBe(true)
    expect(systemPrompts[1].startsWith(systemPrefixOf(`system prompt\n\nbase.prompt.register-texting\n\n${discord}`, contract))).toBe(true)
    expect(stageContract.value).toBe(contract)
  })

  it('sends no runtime context, not even the live state, when the situation store was never initialized', async () => {
    usePerformanceRuntimeState().publish({ exposedActions: [], exposed: [{ label: 'smile', kind: 'face' }], active: [{ slot: 'face', label: 'smile' }], mood: null })
    await useExpressionPerformanceSettings().update({ stateFeedback: true })
    let composedMessages: Turn[] = []
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, context: Conversation, options: StreamOptions) => {
      composedMessages = context.turns
      await options.onStreamEvent?.({ type: 'finish' })
    })

    await useChatStore().send({ sessionId: 'session-1', text: 'hello' })

    const lastUser = composedMessages.at(-1)
    expect(lastUser?.type).toBe('user')
    expect(lastUser?.type === 'user' && lastUser.content.some(segment => segment.type === 'runtime-context')).toBe(false)
  })

  it('attaches one situation entry to the last user turn', async () => {
    usePerformanceRuntimeState().publish({ exposedActions: [], exposed: [{ label: 'smile', kind: 'face' }], active: [], mood: null })
    leadSituation()
    let composedMessages: Turn[] = []

    llmStreamMock.mockImplementation(async (_model: string, _chatProvider: GenerationProvider, context: Conversation, options: any) => {
      composedMessages = context.turns
      await options.onStreamEvent({ type: 'text-delta', text: 'minecraft reply' })
      await options.onStreamEvent({ type: 'finish' })
    })

    const store = useChatStore()

    await store.ingest('where am I?', {
      model: 'gpt-test',
      chatProvider: provider,
    })

    if (composedMessages[1].type !== 'user')
      throw new Error('Expected user turn')
    expect(composedMessages[1].content[1]).toEqual({
      type: 'runtime-context',
      entries: [{ source: 'system:situation', text: expect.stringMatching(/^\[Situation \d\d:\d\d\]\n- Stage - can show: face: smile$/) }],
    })
  })

  // ROOT CAUSE:
  // Every send drove the character voice, so a channel reply took over the owner's speech.
  it('gives the voice to the owner sessions and never to a scene', async () => {
    sessionMetas['scene-session'] = { sessionId: 'scene-session', userId: 'local', characterId: 'default', bindings: ['discord:channel:a'], createdAt: 1, updatedAt: 1 }
    llmStreamMock.mockImplementation(async (_model: string, _provider: GenerationProvider, _messages: Conversation, options: StreamOptions) => {
      await options.onStreamEvent?.({ type: 'finish' })
    })
    const speaks: Array<boolean | undefined> = []
    const store = useChatStore()
    store.onBeforeSend(async (_message, context) => {
      speaks.push(context.speaks)
    })

    await store.send({ sessionId: 'session-1', text: 'Hello' })
    await store.send({ sessionId: 'scene-session', text: 'Hello from Discord' })

    expect(speaks).toEqual([true, false])
  })

  it('rejects cancelled queued sends before they start', async () => {
    let releaseFirstSend: (() => void) | undefined
    llmStreamMock.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        releaseFirstSend = resolve
      })
    })

    const store = useChatStore()
    const firstSend = store.ingest('hold queue', {
      model: 'gpt-test',
      chatProvider: provider,
    })
    const secondSend = store.ingest('cancel me', {
      model: 'gpt-test',
      chatProvider: provider,
    })

    await vi.waitFor(() => {
      expect(llmStreamMock).toHaveBeenCalledTimes(1)
    })
    await vi.waitFor(() => {
      expect(store.pendingQueuedSendCount).toBe(1)
    })
    await store.cancelPendingSends('session-1')
    releaseFirstSend?.()

    await expect(secondSend).rejects.toThrow('Chat session was reset before send could start')
    await firstSend
  })

  // https://github.com/moeru-ai/airi/pull/2086#discussion_r3742939573
  it('does not recreate a deleted session when queued work is cancelled for Issue #2085', async () => {
    // ROOT CAUSE:
    //
    // Cancelling queued work rejects the public send action. Its generic error
    // handler used to recreate a system-plus-error history after deletion,
    // leaving a ghost conversation that no longer had session metadata.
    let releaseFirstSend: (() => void) | undefined
    llmStreamMock.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        releaseFirstSend = resolve
      })
    })
    deleteSessionsMock.mockImplementationOnce(async () => {
      currentGeneration += 1
      delete sessionMessages['session-1']
    })

    const store = useChatStore()
    const firstSend = store.send({
      sessionId: 'session-1',
      text: 'active turn',
    })
    const activeOutcome = firstSend.then(
      () => 'resolved',
      error => errorMessageFrom(error) ?? 'unknown error',
    )
    const queuedSend = store.send({
      sessionId: 'session-1',
      text: 'must be cancelled',
    })
    const queuedOutcome = queuedSend.then(
      () => 'resolved',
      error => errorMessageFrom(error) ?? 'unknown error',
    )

    await vi.waitFor(() => {
      expect(llmStreamMock).toHaveBeenCalledTimes(1)
    })
    await vi.waitFor(() => {
      expect(store.pendingQueuedSendCount).toBe(1)
    })
    await store.deleteSession('session-1')

    expect(deleteSessionsMock).toHaveBeenCalledWith(['session-1'], undefined)
    expect(await queuedOutcome).toBe('Chat session was reset before send could start')
    expect(sessionMessages['session-1']).toBeUndefined()

    releaseFirstSend?.()
    expect(await activeOutcome).toBe('Chat session was removed before send completed')
    expect(llmStreamMock).toHaveBeenCalledTimes(1)
    expect(sessionMessages['session-1']).toBeUndefined()
  })

  it('mirrors pending queued send snapshots from the core runtime', async () => {
    let releaseFirstSend: (() => void) | undefined
    llmStreamMock.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        releaseFirstSend = resolve
      })
    })

    const queuedMessage = 'queued-message-'.repeat(12)
    const store = useChatStore()
    const firstSend = store.ingest('hold queue', {
      model: 'gpt-test',
      chatProvider: provider,
    })
    const secondSend = store.ingest(queuedMessage, {
      model: 'gpt-test',
      chatProvider: provider,
      attachments: [
        {
          type: 'image',
          data: 'aW1hZ2U=',
          mimeType: 'image/png',
        },
      ],
      input: {
        type: 'input:text',
        data: {
          text: 'queued input',
        },
      },
    })

    await vi.waitFor(() => {
      expect(llmStreamMock).toHaveBeenCalledTimes(1)
    })
    await vi.waitFor(() => {
      expect(store.pendingQueuedSendCount).toBe(1)
    })

    expect(store.getPendingQueuedSendSnapshot()).toEqual([
      {
        sessionId: 'session-1',
        generation: 1,
        cancelled: false,
        messagePreview: queuedMessage.slice(0, 120),
        hasAttachments: true,
        inputType: 'input:text',
      },
    ])

    await store.cancelPendingSends('session-1')
    releaseFirstSend?.()

    await expect(secondSend).rejects.toThrow('Chat session was reset before send could start')
    await firstSend
  })

  it('rejects stale generation sends before performSend starts', async () => {
    let releaseFirstSend: (() => void) | undefined
    llmStreamMock.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        releaseFirstSend = resolve
      })
    })

    const store = useChatStore()
    const firstSend = store.ingest('hold queue', {
      model: 'gpt-test',
      chatProvider: provider,
    })
    const secondSend = store.ingest('stale request', {
      model: 'gpt-test',
      chatProvider: provider,
    })

    await vi.waitFor(() => {
      expect(llmStreamMock).toHaveBeenCalledTimes(1)
    })
    await vi.waitFor(() => {
      expect(store.pendingQueuedSendCount).toBe(1)
    })
    currentGeneration = 2
    releaseFirstSend?.()

    await firstSend
    await expect(secondSend).rejects.toThrow('Chat session was reset before send could start')
    expect(llmStreamMock).toHaveBeenCalledTimes(1)
  })

  it('uses the forked session id and keeps the chat store contract keys', async () => {
    getContextsSnapshotMock.mockReturnValue({})
    forkSessionMock.mockResolvedValue('session-forked')
    llmStreamMock.mockImplementation(async (_model: string, _chatProvider: GenerationProvider, _messages: Conversation, options: any) => {
      await options.onStreamEvent({ type: 'text-delta', text: 'fork-reply' })
      await options.onStreamEvent({ type: 'finish' })
    })

    const store = useChatStore()

    expect(store.$id).toBe('chat')
    expect(typeof store.send).toBe('function')
    expect(typeof store.ingest).toBe('function')
    expect(typeof store.ingestOnFork).toBe('function')
    expect(typeof store.cancelPendingSends).toBe('function')
    expect(typeof store.onBeforeSend).toBe('function')
    expect(typeof store.emitBeforeSendHooks).toBe('function')

    await store.ingestOnFork('fork me', {
      model: 'gpt-test',
      chatProvider: provider,
    }, {
      fromSessionId: 'session-1',
      atIndex: 3,
      reason: 'retry',
      hidden: true,
    })

    expect(forkSessionMock).toHaveBeenCalledWith({
      fromSessionId: 'session-1',
      atIndex: 3,
      reason: 'retry',
      hidden: true,
    })
    // The send commits its user message to the forked session.
    expect(persistSessionMessagesMock).toHaveBeenCalledWith('session-forked')
  })

  describe('character context and MOOD cues', () => {
    /** Makes this window the character-state leader of card `alice` for one test, loaded from an empty repository. */
    async function leadCharacterState() {
      await characterStateRepo.clear()
      const store = useCharacterStateStore()
      const tenure = holdTenure(createLeaderRuntime(), store)
      onTestFinished(() => {
        tenure.dispose()
        store.dispose()
      })
      await store.ready()
      return store
    }

    /** Replicates a reading of card `alice` with one live MOOD reason, as a follower window receives it. */
    function replicateReading(pointed: boolean) {
      // One instant for every call, so the cue is neither in the future of the reading nor of the state.
      const nowMs = Date.now()
      const context = characterStateContext(nowMs)
      const initial = initialCharacterState('alice', DEFAULT_CHARACTER_PROFILE, context)
      const cued = applyEvent(initial, { kind: 'model-cue', id: 'cue-1', atMs: nowMs, turnId: 'turn-0', directions: { valence: 1, energy: 1, tension: 0 }, reason: 'you came back' }, DEFAULT_CHARACTER_PROFILE, context)
      const reading = readCharacter(cued, DEFAULT_CHARACTER_PROFILE, null, context)
      useCharacterStateStore().replicated = { cardId: 'alice', reading: { ...reading, pointed }, revision: 1, updatedAtMs: cued.updatedAtMs }
    }

    /** Streams `text` as one delta, then finishes, and records each provider request as JSON. */
    function replyWith(text: string, requests: string[]) {
      return async (_model: string, _provider: GenerationProvider, messages: Conversation, options: StreamOptions) => {
        requests.push(JSON.stringify(messages))
        await options.onStreamEvent?.({ type: 'text-delta', text })
        await options.onStreamEvent?.({ type: 'finish' })
      }
    }

    function modelCueIds(store: ReturnType<typeof useCharacterStateStore>) {
      return store.leaderRecord?.appliedEvents.recent.map(entry => entry.id).filter(id => id.startsWith('model-cue:')) ?? []
    }

    it('sends no character context at rest, and the feeling and relationship text after a MOOD cue', async () => {
      usePerformanceRuntimeState().publish({ exposedActions: [], exposed: [{ label: 'smile', kind: 'face' }], active: [{ slot: 'face', label: 'smile' }], mood: { valence: 0.2, arousal: 0.1, tension: 0 } })
      await useExpressionPerformanceSettings().update({ stateFeedback: true })
      leadSituation()
      const characterState = await leadCharacterState()
      const requests: string[] = []
      // Two words: the reason of a one-word cue sits at the show threshold and drops below it within milliseconds.
      llmStreamMock.mockImplementation(replyWith('Hi<|MOOD brighter livelier: you came back|>', requests))
      const store = useChatStore()

      await store.send({ sessionId: 'session-1', text: 'first turn' })
      expect(contextTextOf('system:character')).toBeUndefined()
      expect(requests[0]).not.toContain('Feeling:')

      await characterState.ready()
      await store.send({ sessionId: 'session-1', text: 'second turn' })

      expect(contextTextOf('system:character')).toMatch(/^Feeling: [^\n]*\(you came back earlier today\)\.\nYou two: [^\n]+\.$/)
      expect(contextTextOf('system:character')).not.toMatch(/\d/)
      expect(requests[1]).toContain('you came back earlier today')
      expect(requests[1]).toContain('[Situation ')
      expect(contextTextOf('system:situation')).toMatch(/- Stage - can show: face: smile; active: face smile$/)
      for (const text of requests) {
        expect(text).not.toContain('mood:')
        expect(text).not.toMatch(/valence \d/)
      }
    })

    it('sends no stale feeling text once she is back at rest after a MOOD cue', async () => {
      leadSituation()
      const characterState = await leadCharacterState()
      const requests: string[] = []
      llmStreamMock.mockImplementation(replyWith('Hi<|MOOD brighter livelier: you came back|>', requests))
      const store = useChatStore()

      await store.send({ sessionId: 'session-1', text: 'first turn' })
      await characterState.ready()
      await store.send({ sessionId: 'session-1', text: 'second turn' })
      expect(requests[1]).toContain('Feeling: ')

      // Forgetting the card's state starts it again from the profile, so she is at rest.
      llmStreamMock.mockImplementation(replyWith('Hi', requests))
      await characterState.forget('alice')
      expect(renderCharacterContext(characterState.reading!, characterStateContext(Date.now()))).toBe('')
      await store.send({ sessionId: 'session-1', text: 'third turn' })

      expect(requests).toHaveLength(3)
      expect(requests[2]).not.toContain('Feeling: ')
      expect(requests[2]).not.toContain('You two: ')
      expect(requests[2]).toContain('[Situation ')
    })

    it('applies one MOOD cue per turn, also when the turn repeats its cue', async () => {
      const characterState = await leadCharacterState()
      llmStreamMock.mockImplementation(replyWith('<|MOOD brighter: you came back|> Hi <|MOOD tenser: worried|>', []))
      const store = useChatStore()

      await store.send({ sessionId: 'session-1', messageId: 'turn-1', text: 'hello' })
      await characterState.ready()
      expect(modelCueIds(characterState)).toEqual(['model-cue:turn-1'])
      const record = characterState.leaderRecord

      // A later cue with the same turn id, as a re-delivery of the turn's tokens would carry, is a replay.
      await store.emitTokenSpecialHooks('<|MOOD lower: you left|>', { sessionId: 'session-1', turnId: 'turn-1', message: { role: 'user', content: 'hello' }, contexts: {}, composedMessage: [] })
      await characterState.ready()

      expect(characterState.leaderRecord).toBe(record)
      expect(characterState.leaderRecord?.mood.contributions.filter(contribution => contribution.source === 'model-cue').map(contribution => contribution.reason)).toEqual(['you came back'])
    })

    it('tells a character who is not on stage nothing of her situation, her feelings, or her body', async () => {
      usePerformanceRuntimeState().publish({ exposedActions: [{ label: 'twirl', kind: 'action' }], exposed: [{ label: 'smile', kind: 'face' }], active: [], mood: null })
      leadSituation()
      const situation = useSituationStore()
      replicateReading(false)
      const requests: string[] = []
      llmStreamMock.mockImplementation(replyWith('Hi', requests))
      const store = useChatStore()
      const prompts: string[] = []
      const stageTools: unknown[] = []
      const capture = async () => {
        const options = llmStreamMock.mock.lastCall?.[3]
        prompts.push((await options?.resolveStep?.())?.systemPrompt ?? '')
        stageTools.push(options?.stageTools?.())
      }

      await store.send({ sessionId: 'session-1', text: 'hello alice' })
      await capture()
      situation.ingest({ kind: 'wake', cause: 'unlock', awayMs: 600_000, atMs: Date.now() })
      const state = situation.state
      await store.send({ sessionId: 'session-2', text: 'hello bob' })
      await capture()

      expect(requests[0]).toContain('[Situation ')
      expect(requests[0]).toContain('Feeling:')
      expect(requests[1]).not.toContain('[Situation ')
      expect(requests[1]).not.toContain('Feeling:')
      expect(prompts[0]).toContain('base.prompt.actions')
      expect(prompts[1]).not.toContain('base.prompt.actions')
      expect(stageTools).toEqual([true, false])
      // Nothing was rendered for the other chat, so her next turn still gets every new event.
      expect(situation.state).toBe(state)
    })

    // ROOT CAUSE:
    // The entries were built when the send started and left in a registry that every session shares, and the composed
    // prompt asked again who was on stage. After a switch in between, bob's request carried what alice's turn had left.
    it('decides by the moment of the prompt whose situation a request carries, when the stage changes during its preparation', async () => {
      leadSituation()
      const situation = useSituationStore()
      replicateReading(false)
      const requests: string[] = []
      llmStreamMock.mockImplementation(replyWith('Hi', requests))
      const store = useChatStore()
      const next = { card: 'alice' }
      store.onBeforeMessageComposed(async () => {
        stageCard.value = next.card
      })
      await store.send({ sessionId: 'session-1', text: 'hello alice' })
      expect(requests[0]).toContain('Feeling:')

      // Bob takes the stage while his own request is prepared.
      next.card = 'bob'
      situation.ingest({ kind: 'wake', cause: 'unlock', awayMs: 600_000, atMs: Date.now() })
      await store.send({ sessionId: 'session-2', text: 'hello bob' })
      expect(requests[1]).toContain('- New: unlocked the computer')
      expect(requests[1]).not.toContain('Feeling:')

      // Alice takes it back while his next request is prepared, so what is new stays for her.
      next.card = 'alice'
      situation.ingest({ kind: 'context', sourceKey: 'game', text: 'In a dungeon', atMs: Date.now() })
      await store.send({ sessionId: 'session-2', text: 'still there?' })
      expect(requests[2]).not.toContain('[Situation ')
      expect(situation.state.events.find(event => event.kind === 'context')?.shownAtMs).toBeNull()
    })

    it('sends no feelings of the previous character while the reading of the next one still loads', async () => {
      replicateReading(false)
      const requests: string[] = []
      llmStreamMock.mockImplementation(replyWith('Hi', requests))
      const store = useChatStore()

      await store.send({ sessionId: 'session-1', text: 'hello alice' })
      stageCard.value = 'bob'
      await store.send({ sessionId: 'session-2', text: 'hello bob' })

      expect(requests[0]).toContain('Feeling:')
      expect(requests[1]).not.toContain('Feeling:')
    })

    it('starts the conversation of the situation afresh when another character takes the stage', async () => {
      leadSituation()
      const situation = useSituationStore()
      llmStreamMock.mockImplementation(replyWith('Hi', []))
      const store = useChatStore()
      const none = situation.state.conversation
      await store.send({ sessionId: 'session-1', text: 'hello alice' })
      expect(situation.state.conversation).not.toEqual(none)

      stageCard.value = 'bob'

      expect(situation.state.conversation).toEqual(none)
    })

    it('applies no MOOD cue and records no turn for a chat with a character who is not on stage', async () => {
      leadSituation()
      const situation = useSituationStore()
      const characterState = await leadCharacterState()
      llmStreamMock.mockImplementation(replyWith('Hi<|MOOD brighter: you came back|>', []))
      const store = useChatStore()
      const record = characterState.leaderRecord
      const conversation = situation.state.conversation

      await store.send({ sessionId: 'session-2', text: 'hello bob' })
      await characterState.ready()
      expect(characterState.leaderRecord).toBe(record)
      expect(situation.state.conversation).toEqual(conversation)

      // The same chat counts once its character takes the stage.
      stageCard.value = 'bob'
      await store.send({ sessionId: 'session-2', text: 'hello again' })
      expect(situation.state.conversation).not.toEqual(conversation)
    })

    it.each([
      ['an unknown word', '<|MOOD happy: x|>'],
      ['no reason', '<|MOOD brighter|>'],
      ['a contradictory pair', '<|MOOD brighter lower: mixed|>'],
      ['three words', '<|MOOD brighter livelier calmer: much|>'],
      ['a missing colon', '<|MOOD brighter you came back|>'],
    ])('applies nothing for a MOOD cue with %s', async (_name, cue) => {
      const characterState = await leadCharacterState()
      llmStreamMock.mockImplementation(replyWith(`Hi${cue}`, []))
      const store = useChatStore()
      const record = characterState.leaderRecord

      await store.send({ sessionId: 'session-1', text: 'first turn' })
      await characterState.ready()
      await store.send({ sessionId: 'session-1', text: 'second turn' })

      expect(characterState.leaderRecord).toBe(record)
      expect(modelCueIds(characterState)).toEqual([])
      expect(contextTextOf('system:character')).toBeUndefined()
    })

    it('applies nothing for a MOOD cue whose reason repeats a title the situation holds', async () => {
      const characterState = await leadCharacterState()
      const store = useChatStore()
      leadSituation()
      useSituationStore().ingest({ kind: 'context', sourceKey: 'extension:page', text: 'User is browsing: Quarterly tax return 2026.', title: 'Quarterly tax return 2026', atMs: Date.now() })
      const context = { sessionId: 'session-1', message: { role: 'user' as const, content: 'hello' }, contexts: {}, composedMessage: [] }

      await store.emitTokenSpecialHooks('<|MOOD tenser: the quarterly tax return 2026 looks stressful|>', { ...context, turnId: 'turn-title' })
      await store.emitTokenSpecialHooks('<|MOOD tenser: you look stressed|>', { ...context, turnId: 'turn-plain' })
      await characterState.ready()

      expect(modelCueIds(characterState)).toEqual(['model-cue:turn-plain'])
    })

    it('renders a MOOD reason without the marker text the model wrote into it', async () => {
      const characterState = await leadCharacterState()
      llmStreamMock.mockImplementation(replyWith('Hi', []))
      const store = useChatStore()

      await store.emitTokenSpecialHooks('<|MOOD brighter livelier: you <|SILENT|> came <<||back|>', { sessionId: 'session-1', turnId: 'turn-inject', message: { role: 'user', content: 'hello' }, contexts: {}, composedMessage: [] })
      await characterState.ready()
      await store.send({ sessionId: 'session-1', text: 'hello' })

      expect(contextTextOf('system:character')).toContain('you SILENT came back earlier today')
      expect(contextTextOf('system:character')).not.toMatch(/<\||\|>/)
    })

    it('adds the pointed sentence and the character context to an unprompted turn while her mood is pointed', async () => {
      replicateReading(true)
      const requests: string[] = []
      llmStreamMock.mockImplementation(replyWith('Hey.', requests))

      const chat = captureChatControls()
      useChatStore()
      await chat.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic', messageId: 'unprompted-1' })

      expect(requests[0]).toContain('base.prompt.unprompted\\nbase.prompt.unprompted-pointed')
      expect(contextTextOf('system:character')).toContain('you came back earlier today')
    })

    it('adds no pointed sentence to an unprompted turn while her mood is not pointed', async () => {
      replicateReading(false)
      const requests: string[] = []
      llmStreamMock.mockImplementation(replyWith('Hey.', requests))

      const chat = captureChatControls()
      useChatStore()
      await chat.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic', messageId: 'unprompted-1' })

      expect(requests[0]).toContain('base.prompt.unprompted')
      expect(requests[0]).not.toContain('base.prompt.unprompted-pointed')
      expect(contextTextOf('system:character')).toContain('Feeling:')
    })
  })

  describe('unprompted turns', () => {
    /** Streams `chunks` as text deltas, then finishes, and records each provider request as JSON. */
    function replyWith(chunks: string[], prompts: string[] = []) {
      return async (_model: string, _provider: GenerationProvider, messages: Conversation, options: StreamOptions) => {
        prompts.push(JSON.stringify(messages))
        for (const text of chunks)
          await options.onStreamEvent?.({ type: 'text-delta', text })
        await options.onStreamEvent?.({ type: 'finish' })
      }
    }

    /** Holds the provider request until it is aborted, and reports its signal. */
    function holdUntilAborted(signals: AbortSignal[]) {
      return async (_model: string, _provider: GenerationProvider, _messages: Conversation, options: StreamOptions) => {
        signals.push(options.abortSignal!)
        await new Promise<void>((resolve) => {
          if (options.abortSignal?.aborted)
            return resolve()
          options.abortSignal?.addEventListener('abort', () => resolve(), { once: true })
        })
      }
    }

    it('speaks a reply and returns its text with the trigger and reply in history', async () => {
      const prompts: string[] = []
      llmStreamMock.mockImplementation(replyWith(['<|ACT happy|>', ' Oh, a QA topic!'], prompts))
      const chat = captureChatControls()
      useChatStore()

      const result = await chat.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic', messageId: 'unprompted-1' })

      expect(result).toEqual({ status: 'spoken', text: expect.stringContaining('Oh, a QA topic!') })
      expect(result.status === 'spoken' && result.text).not.toContain('ACT')
      expect(prompts).toHaveLength(1)
      expect(prompts[0]).toContain('base.prompt.unprompted-trigger')
      expect(prompts[0]).toContain(JSON.stringify({ reason: 'QA topic' }).replaceAll('"', '\\"'))
      expect(prompts[0]).toContain('base.prompt.unprompted')
      expect(prompts[0]).not.toContain('base.prompt.unprompted-widget')
      expect(sessionMessages['session-1'].slice(1)).toMatchObject([
        { role: 'user', id: 'unprompted-1', origin: 'unprompted', trigger: { topicKey: 'qa', text: 'QA topic' } },
        { role: 'assistant', content: expect.stringContaining('Oh, a QA topic!') },
      ])
      expect(controlRecords).toEqual([])
    })

    it('lands in the conversation of the character on stage, not in the chat that the leader window shows', async () => {
      llmStreamMock.mockImplementation(replyWith(['Still there?']))
      const chat = captureChatControls()
      useChatStore()

      activeSessionIdRef.value = 'session-2'
      expect(await chat.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic', messageId: 'to-alice' })).toMatchObject({ status: 'spoken' })
      expect(sessionMessages['session-1'].some(message => message.id === 'to-alice')).toBe(true)

      activeSessionIdRef.value = 'session-1'
      stageCard.value = 'bob'
      expect(await chat.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic', messageId: 'to-bob' })).toMatchObject({ status: 'spoken' })
      expect(sessionMessages['session-2'].some(message => message.id === 'to-bob')).toBe(true)
      expect(sessionMessages['session-1'].some(message => message.id === 'to-bob')).toBe(false)
    })

    it('gives way when the user sends to another character, but not to a scene reply', async () => {
      const signals: AbortSignal[] = []
      const chat = captureChatControls()
      const store = useChatStore()
      sessionMetas['scene-session'] = { sessionId: 'scene-session', userId: 'local', characterId: 'bob', bindings: ['discord:channel:a'], createdAt: 1, updatedAt: 1 }
      llmStreamMock
        .mockImplementationOnce(holdUntilAborted(signals))
        .mockImplementation(replyWith(['Sure.']))

      const line = chat.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic', messageId: 'yielding-line' })
      await vi.waitFor(() => expect(signals).toHaveLength(1))
      await store.send({ sessionId: 'scene-session', text: 'hello from a channel' })
      expect(signals[0].aborted).toBe(false)

      await store.send({ sessionId: 'session-2', text: 'hi bob' })
      expect(signals[0].aborted).toBe(true)
      expect(await line).toEqual({ status: 'cancelled' })
    })

    it('stays unsaid when its character leaves the stage before the turn runs', async () => {
      const loading = Promise.withResolvers<boolean>()
      loadSessionMock.mockImplementationOnce(() => loading.promise)
      const chat = captureChatControls()
      useChatStore()

      const line = chat.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic', messageId: 'late-line' })
      await vi.waitFor(() => expect(loadSessionMock).toHaveBeenCalled())
      stageCard.value = 'bob'
      loading.resolve(true)

      expect(await line).toEqual({ status: 'cancelled' })
      expect(llmStreamMock).not.toHaveBeenCalled()
      expect([...sessionMessages['session-1'], ...sessionMessages['session-2'] ?? []].some(message => message.id === 'late-line')).toBe(false)
    })

    it.each(['generating', 'queued'] as const)('ends a %s line when its character leaves the stage, and no other turn', async (state) => {
      const signals: AbortSignal[] = []
      const release = Promise.withResolvers<void>()
      const answered = async (_model: string, _provider: GenerationProvider, _messages: Conversation, options: StreamOptions) => {
        await release.promise
        await options.onStreamEvent?.({ type: 'text-delta', text: 'Sure.' })
        await options.onStreamEvent?.({ type: 'finish' })
      }
      llmStreamMock.mockImplementation(state === 'queued' ? answered : holdUntilAborted(signals))
      const chat = captureChatControls()
      const store = useChatStore()
      const user = state === 'queued' ? store.send({ sessionId: 'session-1', text: 'hi alice' }) : undefined
      if (user)
        await vi.waitFor(() => expect(llmStreamMock).toHaveBeenCalledOnce())

      const line = chat.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic', messageId: 'left-line' })
      if (state === 'queued')
        await vi.waitFor(() => expect(store.pendingQueuedSendCount).toBe(1))
      else
        await vi.waitFor(() => expect(signals).toHaveLength(1))
      stageCard.value = 'bob'

      expect(await line).toEqual({ status: 'cancelled' })
      expect(sessionMessages['session-1'].some(message => message.id === 'left-line')).toBe(false)
      release.resolve()
      await user
      expect(llmStreamMock).toHaveBeenCalledOnce()
      // The reply to the user goes on after the switch.
      expect(sessionMessages['session-1'].slice(1)).toMatchObject(user
        ? [{ role: 'user', content: 'hi alice' }, { role: 'assistant', content: 'Sure.' }]
        : [])
    })

    it('extracts threads with the provider and model of the session\'s character', async () => {
      cardSelections.set('bob', { provider: 'bob-provider', model: 'bob-model' })
      const chat = captureChatControls()
      useChatStore()

      expect(await chat.extractionSelection('session-1')).toMatchObject({ model: activeModelRef.value })
      getChatProviderInstanceMock.mockClear()
      expect(await chat.extractionSelection('session-2')).toMatchObject({ model: 'bob-model' })
      expect(getChatProviderInstanceMock.mock.calls.map(([providerId]) => providerId)).toEqual(['bob-provider'])
    })

    // The mocked `t` returns the key, so the request holds the key of the instruction that was chosen.
    function instructionKeysOf(request: string): string[] {
      return (request.match(/base\.prompt\.unprompted[\w-]*/g) ?? []).filter(key => key !== 'base.prompt.unprompted-trigger')
    }

    it.each([
      { category: 'open', kind: 'own-day', key: 'base.prompt.unprompted' },
      { category: 'due', kind: 'thread-question', key: 'base.prompt.unprompted' },
      { category: 'urgent', kind: 'notify', key: 'base.prompt.unprompted' },
      { category: 'continuation', kind: 'continuation', key: 'base.prompt.unprompted-continuation' },
      { category: 'ritual', kind: 'ritual-greeting', key: 'base.prompt.unprompted-ritual' },
      { category: 'double-text', kind: 'double-text', key: 'base.prompt.unprompted-double-text' },
    ] as const)('sends the $key instruction for a $category reason and stores its kind on the trigger', async ({ category, kind, key }) => {
      const prompts: string[] = []
      llmStreamMock.mockImplementation(replyWith(['Hi.'], prompts))
      const chat = captureChatControls()
      useChatStore()

      await chat.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic', messageId: 'unprompted-reason', reason: { kind, category } })

      expect(prompts).toHaveLength(1)
      expect(instructionKeysOf(prompts[0])).toEqual([key])
      expect(sessionMessages['session-1'].slice(1)[0]).toMatchObject({ role: 'user', origin: 'unprompted', trigger: { topicKey: 'qa', text: 'QA topic', kind } })
    })

    it('defaults a missing reason to an urgent notify', async () => {
      llmStreamMock.mockImplementation(replyWith(['Hi.']))
      const chat = captureChatControls()
      useChatStore()

      await chat.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic', messageId: 'unprompted-default' })

      expect(sessionMessages['session-1'].slice(1)[0]).toMatchObject({ trigger: { kind: 'notify' } })
    })

    it('keeps the widget instruction for a widget turn whatever the category of its reason', async () => {
      const prompts: string[] = []
      llmStreamMock.mockImplementation(replyWith(['Hi.'], prompts))
      const chat = captureChatControls()
      useChatStore()

      await chat.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic', widget: true, reason: { kind: 'continuation', category: 'continuation' } })

      expect(instructionKeysOf(prompts[0])).toEqual(['base.prompt.unprompted-widget'])
    })

    it.each([
      { kind: 'pet-soft', triggerKind: 'touch-pet', key: 'base.prompt.reaction' },
      { kind: 'poke-protest', triggerKind: 'touch-poke', key: 'base.prompt.reaction-protest' },
    ] as const)('sends the $key instruction for a $kind reaction and stores a $triggerKind touch trigger', async ({ kind, triggerKind, key }) => {
      const prompts: string[] = []
      llmStreamMock.mockImplementation(replyWith(['Hey!'], prompts))
      const chat = captureChatControls()
      useChatStore()

      const result = await chat.submitReaction({ kind, topicText: 'touched you', eventId: 'touch-1' })

      expect(result).toEqual({ status: 'spoken', text: expect.stringContaining('Hey!') })
      expect(prompts).toHaveLength(1)
      expect(prompts[0]).toContain(`base.prompt.reaction-trigger ${JSON.stringify({ touch: 'touched you' })}`.replaceAll('"', '\\"'))
      expect((prompts[0].match(/base\.prompt\.reaction[\w-]*/g) ?? []).filter(match => match !== 'base.prompt.reaction-trigger')).toEqual([key])
      // A reaction is never a forced or plain unprompted turn.
      expect(instructionKeysOf(prompts[0])).toEqual([])
      expect(sessionMessages['session-1'].slice(1)[0]).toMatchObject({ role: 'user', id: 'reaction:touch-1', origin: 'unprompted', trigger: { topicKey: 'touch', text: 'touched you', kind: triggerKind } })
    })

    it('declines a reaction on SILENT and stores only the decline record', async () => {
      llmStreamMock.mockImplementation(replyWith(['<|SILENT|>']))
      const chat = captureChatControls()
      useChatStore()
      const messageCount = sessionMessages['session-1'].length

      const result = await chat.submitReaction({ kind: 'pet-soft', topicText: 'petted your head', eventId: 'touch-silent' })

      expect(result).toEqual({ status: 'declined' })
      expect(sessionMessages['session-1']).toHaveLength(messageCount)
      expect(controlRecords).toEqual([{ eventId: expect.any(String), turn: { sessionId: 'session-1', turnId: 'reaction:touch-silent' }, topicKey: 'touch', atMs: expect.any(Number) }])
    })

    it('cancels a reaction turn under its reaction turn id', async () => {
      const signals: AbortSignal[] = []
      llmStreamMock.mockImplementationOnce(holdUntilAborted(signals))
      const chat = captureChatControls()
      const store = useChatStore()

      const reaction = chat.submitReaction({ kind: 'poke-protest', topicText: 'poked you 3 times in a few seconds', eventId: 'touch-burst' })
      await vi.waitFor(() => expect(signals).toHaveLength(1))
      await store.cancelTurn({ sessionId: 'session-1', turnId: 'reaction:touch-burst' })

      expect(await reaction).toEqual({ status: 'cancelled' })
      expect(signals[0].aborted).toBe(true)
    })

    it('declines a ritual turn on SILENT and stores only the decline record', async () => {
      llmStreamMock.mockImplementation(replyWith(['<|SILENT|>']))
      const chat = captureChatControls()
      useChatStore()
      const messageCount = sessionMessages['session-1'].length

      const result = await chat.submitUnprompted({ topicKey: 'ritual:greeting', topicText: 'Good morning', messageId: 'unprompted-ritual', reason: { kind: 'ritual-greeting', category: 'ritual' } })

      expect(result).toEqual({ status: 'declined' })
      expect(sessionMessages['session-1']).toHaveLength(messageCount)
      expect(controlRecords).toEqual([{ eventId: expect.any(String), turn: { sessionId: 'session-1', turnId: 'unprompted-ritual' }, topicKey: 'ritual:greeting', atMs: expect.any(Number) }])
    })

    it('keeps the title and link of a web extension topic out of the stored trigger, while its request still carries them', async () => {
      const prompts: string[] = []
      llmStreamMock.mockImplementation(replyWith(['Enjoying the video?'], prompts))
      // 8 pm local time: no greeting or sign-off window is open, so the notify is the first reason she can pick.
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date(2026, 9, 20, 20, 0, 0))
      onTestFinished(() => {
        vi.useRealTimers()
      })
      const store = useChatStore()
      leadSituation()
      const situation = useSituationStore()
      situation.setHostCapabilities({ unprompted: true })
      situation.setStageVisible(true)
      // Fresh desktop and foreground samples, so only the topic decides whether the gate fires.
      useDesktopActivityStore().setSnapshot({ idleSeconds: 0, locked: false, suspendedAtMs: null, resumedAtMs: null, unlockedAtMs: null, systemAudioLevel: null, screenChange: null, sampledAtMs: Date.now() })
      useForegroundWindowStore().setSample({ exePath: 'C:\\Windows\\notepad.exe', exeName: 'notepad.exe', title: 'notes.txt - Notepad', pid: 7, ownProcess: false, busy: 'accepts', sampledAtMs: Date.now() })
      // What the web extension sends for one video: a context update and a notify, from one module.
      const source = 'proj-airi:plugin-web-extension:module-a'
      situation.ingest({ kind: 'context', sourceKey: source, text: 'User is watching: Secret video Channel: QA channel. URL: https://example.test/watch?v=secret.', atMs: Date.now() })
      situation.ingest({ kind: 'notify', sourceKey: source, eventId: 'video-1', headline: 'User is watching: Secret video', note: 'Channel: QA channel', urgency: 'soon', reminder: false, provenance: { kind: 'plugin' }, atMs: Date.now() })
      const completed = new Promise<void>(resolve => store.onChatTurnComplete(async () => resolve()))

      const evaluation = await useSituationObservabilityStore().evaluateGate()
      expect(evaluation).toMatchObject({ status: 'evaluated', decision: { fire: true, topicKey: notifyTopicKey(source, 'video-1') } })
      await completed

      expect(sessionMessages['session-1'].slice(1)).toMatchObject([
        { role: 'user', origin: 'unprompted', trigger: { topicKey: notifyTopicKey(source, 'video-1') } },
        { role: 'assistant', content: expect.stringContaining('Enjoying the video?') },
      ])
      expect(JSON.stringify(sessionMessages['session-1'])).not.toMatch(/secret|example\.test|QA channel/iu)
      // The request of that turn still names the video in its situation block, which only the per-request context holds.
      expect(prompts).toHaveLength(1)
      expect(contextTextOf('system:situation')).toContain('Secret video')
      expect(contextTextOf('system:situation')).toContain('https://example.test/watch?v=secret')
    })

    it('tags the captured provider request with its turn and origin, and counts spoken and declined turns', async () => {
      llmStreamMock.mockImplementation(replyWith(['Hi.']))
      const chat = captureChatControls()
      useChatStore()
      await chat.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic', messageId: 'unprompted-tag-1' })
      expect(useContextObservabilityStore().lastPromptProjection).toMatchObject({ sessionId: 'session-1', turnId: 'unprompted-tag-1', origin: 'unprompted' })

      llmStreamMock.mockImplementation(replyWith(['<|SILENT|>']))
      await chat.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic', messageId: 'unprompted-tag-2' })

      const { spend } = await useSituationObservabilityStore().inspect()
      expect(spend.sessions).toEqual([{ sessionId: 'session-1', spoken: 1, declined: 1 }])
      expect(spend.lastUnpromptedRequest).toMatchObject({ sessionId: 'session-1', turnId: 'unprompted-tag-2', chars: expect.any(Number) })
      expect(spend.lastUnpromptedRequest?.chars).toBeGreaterThan('base.prompt.unprompted-trigger'.length)
    })

    it('offers a widget turn the decline marker, and appends the supplement after its instruction', async () => {
      const prompts: string[] = []
      llmStreamMock.mockImplementation(replyWith(['Hi.'], prompts))
      const chat = captureChatControls()
      useChatStore()

      await chat.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic', widget: true, supplement: 'CALL manifest text' })

      const widget = prompts[0].indexOf('base.prompt.unprompted-widget')
      expect(widget).toBeGreaterThan(-1)
      expect(prompts[0].indexOf('CALL manifest text')).toBeGreaterThan(widget)
      // The mocked `t` renders keys, so the English text of the instruction is read where it is defined.
      expect(en.base).toMatchObject({ prompt: { 'unprompted-widget': expect.stringContaining('SILENT') } })
    })

    it('declines a widget turn on SILENT, so the model keeps its veto', async () => {
      llmStreamMock.mockImplementation(replyWith(['<|SILENT|>']))
      const chat = captureChatControls()
      useChatStore()

      expect(await chat.submitUnprompted({ topicKey: 'notify:widget:e-1', topicText: 'QA widget', widget: true, messageId: 'spark:widget-1' })).toEqual({ status: 'declined' })
    })

    // A widget reaction registers its CALL handlers under `spark:<id>` and submits that id as the message id.
    it('runs a widget turn under its message id, so the CALL specials of a widget reaction reach its handlers', async () => {
      llmStreamMock.mockImplementation(replyWith(['<|CALL ["plugin.action"]|>', ' Nice move.']))
      const chat = captureChatControls()
      const store = useChatStore()
      const specialHook = vi.fn()
      store.onTokenSpecial(specialHook)

      const result = await chat.submitUnprompted({ topicKey: 'notify:widget:e-1', topicText: 'QA widget', widget: true, messageId: 'spark:widget-1' })

      expect(result).toEqual({ status: 'spoken', text: expect.stringContaining('Nice move.') })
      expect(specialHook).toHaveBeenCalledWith('<|CALL ["plugin.action"]|>', expect.objectContaining({ turnId: 'spark:widget-1', origin: 'unprompted' }))
    })

    // Pin (e) of the gate hard contract: a widget reaction speaks through the mind and the real chat store, and the gate
    // neither fires nor keeps anything pending.
    it('speaks a widget request through the mind and the real chat store without the gate firing, and leaves nothing pending', async () => {
      llmStreamMock.mockImplementation(replyWith(['Nice move.']))
      // The chat store hands its controls to the situation store, which runs the widget line.
      useChatStore()
      leadSituation()
      const situation = useSituationStore()
      situation.setHostCapabilities({ unprompted: true })
      situation.setStageVisible(true)
      const observability = useSituationObservabilityStore()
      const before = (await observability.inspect()).urge.memory
      expect(before).not.toBeNull()

      const result = await situation.requestVoice({ turnId: 'spark:widget-1', topicKey: 'notify:widget:e-1', topicText: 'QA widget', supplement: null, timeoutMs: 30_000 })

      expect(result).toEqual({ status: 'spoken', text: expect.stringContaining('Nice move.') })
      expect(llmStreamMock).toHaveBeenCalledOnce()
      expect(sessionMessages['session-1'].slice(1)).toMatchObject([
        { role: 'user', id: 'spark:widget-1', origin: 'unprompted', trigger: { topicKey: 'notify:widget:e-1' } },
        { role: 'assistant', content: expect.stringContaining('Nice move.') },
      ])
      // The situation store saw her unprompted turn through the chat hooks, yet recorded no gate fire for it. The mind
      // starts the gate's floor for the spoken widget line and counts as her last spoken turn, so only those two times moved.
      expect(situation.state.conversation.lastUnpromptedAtMs).toEqual(expect.any(Number))
      const after = (await observability.inspect()).urge.memory
      expect(after).toEqual({ ...before, lastFireAtMs: expect.any(Number), lastSpokenAtMs: expect.any(Number) })
      expect(after?.pending).toBeNull()
      expect(after?.fires).toEqual([])
      expect(after?.unanswered).toBe(0)
      // Nothing is pending in the situation store either: the next widget line starts instead of being refused.
      llmStreamMock.mockImplementation(replyWith(['Again.']))
      expect(await situation.requestVoice({ turnId: 'spark:widget-2', topicKey: 'notify:widget:e-2', topicText: 'QA widget 2', supplement: null, timeoutMs: 30_000 })).toMatchObject({ status: 'spoken' })
    })

    it('declines on SILENT without changing history or opening a voice turn that never ends', async () => {
      llmStreamMock.mockImplementation(replyWith(['<|SILENT|>']))
      const ended: unknown[] = []
      const off = getSpeechBusContext().on(voiceGenerationEnded, ({ body }) => ended.push(body))
      onTestFinished(() => off())
      const chat = captureChatControls()
      const store = useChatStore()
      const messageCount = sessionMessages['session-1'].length

      const result = await chat.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic', messageId: 'unprompted-2' })

      expect(result).toEqual({ status: 'declined' })
      expect(sessionMessages['session-1']).toHaveLength(messageCount)
      expect(controlRecords).toEqual([{
        eventId: expect.any(String),
        turn: { sessionId: 'session-1', turnId: 'unprompted-2' },
        topicKey: 'qa',
        atMs: expect.any(Number),
      }])
      // Speech consumers know no declined turn. They close the response as cancelled.
      expect(ended).toEqual([{ sessionId: 'session-1', turnId: 'unprompted-2', status: 'cancelled' }])
      expect(store.sending).toBe(false)
    })

    it('cancels a generating unprompted turn when the user sends, and the user turn proceeds', async () => {
      const signals: AbortSignal[] = []
      llmStreamMock
        .mockImplementationOnce(holdUntilAborted(signals))
        .mockImplementationOnce(replyWith(['Sure.']))
      const chat = captureChatControls()
      const store = useChatStore()

      const unprompted = chat.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic', messageId: 'unprompted-3' })
      await vi.waitFor(() => expect(signals).toHaveLength(1))
      // The undecided turn holds the raw flag but no user-facing stream, so presence stays idle and no placeholder shows.
      expect(store.sending).toBe(true)
      expect(store.stageAnswering).toBe(false)
      expect(store.activeTurns).toEqual([])

      await store.send({ sessionId: 'session-1', text: 'hi there' })

      expect(await unprompted).toEqual({ status: 'cancelled' })
      expect(signals[0].aborted).toBe(true)
      expect(sessionMessages['session-1'].some(message => message.id === 'unprompted-3')).toBe(false)
      expect(sessionMessages['session-1'].slice(1)).toMatchObject([
        { role: 'user', content: 'hi there' },
        { role: 'assistant', content: 'Sure.' },
      ])
      expect(controlRecords).toEqual([])
    })

    it('removes a queued unprompted turn when the user sends, before it reaches the provider', async () => {
      const release = Promise.withResolvers<void>()
      llmStreamMock
        .mockImplementationOnce(async (_model: string, _provider: GenerationProvider, _messages: Conversation, options: StreamOptions) => {
          await release.promise
          await options.onStreamEvent?.({ type: 'finish' })
        })
        .mockImplementation(replyWith(['Sure.']))
      const chat = captureChatControls()
      const store = useChatStore()
      const holder = store.ingest('hold queue', { model: 'gpt-test', chatProvider: provider })
      await vi.waitFor(() => expect(llmStreamMock).toHaveBeenCalledTimes(1))

      const unprompted = chat.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic', messageId: 'unprompted-queued' })
      await vi.waitFor(() => expect(store.pendingQueuedSendCount).toBe(1))
      const userSend = store.send({ sessionId: 'session-1', text: 'hi there' })

      expect(await unprompted).toEqual({ status: 'cancelled' })
      release.resolve()
      await holder
      await userSend

      // The holder and the user turn reached the provider. The unprompted turn never did.
      expect(llmStreamMock).toHaveBeenCalledTimes(2)
      expect(sessionMessages['session-1'].some(message => message.id === 'unprompted-queued')).toBe(false)
      expect(sessionMessages['session-1'].slice(-2)).toMatchObject([
        { role: 'user', content: 'hi there' },
        { role: 'assistant', content: 'Sure.' },
      ])
    })

    it('cancels an undecided unprompted turn on voice input without storing an interruption', async () => {
      const signals: AbortSignal[] = []
      llmStreamMock.mockImplementationOnce(holdUntilAborted(signals))
      const chat = captureChatControls()
      const store = useChatStore()

      const unprompted = chat.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic', messageId: 'unprompted-5' })
      await vi.waitFor(() => expect(signals).toHaveLength(1))
      const receipt = await store.receiveInterruption({
        eventId: 'interruption-1',
        turn: { sessionId: 'session-1', turnId: 'unprompted-5' },
        cause: 'user-speech',
        playback: { groupId: 'group-1', played: [], status: 'silent' },
      })

      expect(receipt).toEqual({ status: 'acknowledged' })
      expect(await unprompted).toEqual({ status: 'cancelled' })
      expect(signals[0].aborted).toBe(true)
      expect(controlRecords).toEqual([])
    })

    it('returns a failure without adding an error message to the chat', async () => {
      llmStreamMock.mockImplementationOnce(async () => {
        throw new Error('provider down')
      })
      const chat = captureChatControls()
      useChatStore()
      const messageCount = sessionMessages['session-1'].length

      expect(await chat.submitUnprompted({ topicKey: 'qa', topicText: 'QA topic' })).toEqual({ status: 'failed', error: 'provider down' })
      expect(sessionMessages['session-1']).toHaveLength(messageCount)
    })
  })
})
