import type { ChatHookRegistry, ChatStreamEventContext } from '@proj-airi/core-agent'
import type { WebSocketEventOf } from '@proj-airi/server-sdk'
import type { DesktopActivitySnapshot } from '@proj-airi/stage-shared/performance-state'
import type { UrgeGateEvaluation, UrgeGateInput } from '@proj-airi/stage-shared/situation'
import type { Pinia } from 'pinia'
import type { SyncedPiniaRuntime } from 'pinia-plugin-synced'

import type { ChatUnpromptedPayload, ChatUnpromptedResult } from '../../chat'

import { WIDGET_DEADLINE_MARGIN_MS, WIDGET_START_WAIT_MS } from '@proj-airi/character-mind'
import { createChatHooks } from '@proj-airi/core-agent'
import { evaluateUrgeGate, initialUrgeMemory, notifyTopicKey, randomSource } from '@proj-airi/stage-shared/situation'
import { useDesktopActivityStore } from '@proj-airi/stage-shared/stores/desktop-activity'
import { useForegroundWindowStore } from '@proj-airi/stage-shared/stores/foreground-window'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import { chatComposerActivityChangedEvent, getSpeechBusContext, speechInputUserSpeakingChangedEvent, voiceRequestTurns, voiceSnapshotChanged, voiceTurnsChanged } from '../../../services/speech/bus'
import { connectMind } from '../../../test/connect-mind'
import { endTenures, holdTenure } from '../../../test/leader-tenure'
import { useSituationObservabilityStore } from '../../devtools/situation-observability'
import { COMPOSER_INPUT_RECENT_MS, GATE_INTERVAL_MS, useSituationStore } from '../../situation'
import { ingestSparkNotify, notifyObservationFrom } from '../../situation/sensors/notify'
import { useContextBridgeStore } from './context-bridge'

// The situation store feeds the character state, whose store reads the active card id and its profile from the card
// store. The real card store's setup needs an i18n application context.
vi.mock('../../modules/airi-card', async () => {
  const { defineStore } = await import('pinia')
  return {
    useAiriCardStore: defineStore('airi-card', {
      state: () => ({ activeCardId: 'default', cards: new Map<string, unknown>() }),
    }),
  }
})

type SparkNotifyEvent = WebSocketEventOf<'spark:notify'>

// The orchestrator ingests the notify into the situation and remembers its id by topic, as the real store does, and
// runs no agent here.
const sparkNotifyIds = new Map<string, string>()
const handleSparkNotify = vi.fn(async (event: SparkNotifyEvent, _control?: unknown) => {
  ingestSparkNotify(event)
  const observation = notifyObservationFrom(event, Date.now())
  sparkNotifyIds.set(notifyTopicKey(observation.sourceKey, observation.eventId), event.data.id)
  return undefined
})
/** Whether the notify is for the character on stage; the orchestrator's own test covers how it decides. */
const isForStageCharacter = vi.fn((_event: SparkNotifyEvent) => true)
const recordSparkNotifyReaction = vi.fn()
const submitUnprompted = vi.fn<(payload: ChatUnpromptedPayload) => Promise<ChatUnpromptedResult>>()
const cancelTurn = vi.fn<(turn: { sessionId: string, turnId: string }) => Promise<void>>()

vi.mock('../../character', () => ({
  useCharacterOrchestratorStore: () => ({ handleSparkNotify, isForStageCharacter, sparkNotifyIdOf: (topicKey: string) => sparkNotifyIds.get(topicKey) }),
  useCharacterStore: () => ({ recordSparkNotifyReaction }),
}))

vi.mock('../../chat', () => ({
  useChatStore: () => ({ submitUnprompted }),
}))

vi.mock('../../chat/session-store', () => ({
  useChatSessionStore: () => ({}),
}))

vi.mock('../../chat/stream-store', () => ({
  useChatStreamStore: () => ({}),
}))

vi.mock('../../devtools/context-observability', () => ({
  useContextObservabilityStore: () => ({
    recordLifecycle: vi.fn(),
  }),
}))

vi.mock('../../modules/consciousness', () => ({
  useConsciousnessStore: () => ({
    activeProvider: ref(undefined),
    activeModel: ref(undefined),
    getChatProviderInstance: vi.fn(async () => ({})),
  }),
}))

vi.mock('../../providers/provider', () => ({
  useProviderStore: () => ({}),
}))

vi.mock('./channel-server', () => ({
  useModsServerChannelStore: () => ({
    ensureConnected: vi.fn(async () => undefined),
    send: vi.fn(),
    onReconnected: vi.fn(() => () => undefined),
    onContextUpdate: vi.fn(() => () => undefined),
    onEvent: vi.fn(() => () => undefined),
    onDisconnect: () => () => {},
    getModuleRegistrations: () => new Map(),
  }),
}))

const T0 = Date.UTC(2026, 9, 20, 9, 0, 0)
/** The bridge's default wait for a widget reaction. */
const SPARK_NOTIFY_REACTION_TIMEOUT_MS = 30_000

/** A fixed gate seed with high first urge thresholds, so only urgent notifies and forced evaluations fire. */
const SEED = 497396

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

function syncedRuntime(isLeader: boolean): SyncedPiniaRuntime {
  return {
    addRole: vi.fn(() => vi.fn()),
    dispose: vi.fn(),
    getLeaderId: vi.fn(),
    getParticipantCount: vi.fn(() => 1),
    getParticipants: vi.fn(() => []),
    getRoles: vi.fn(() => []),
    isLeader: () => isLeader,
    onCoordinationChange: vi.fn(() => vi.fn()),
    onLeadershipChange: vi.fn((listener: (isLeader: boolean) => void) => {
      listener(isLeader)
      return () => {}
    }),
    participantId: 'spark-reaction-test',
    plugin: vi.fn(),
  }
}

function desktopSample(): DesktopActivitySnapshot {
  return { idleSeconds: 0, locked: false, suspendedAtMs: null, resumedAtMs: null, unlockedAtMs: null, systemAudioLevel: null, screenChange: null, sampledAtMs: Date.now() }
}

/**
 * One gate evaluation in which only the situation decides: the user is present and quiet, no thread or ritual is open
 * (4 pm local), and timing is skipped.
 */
function evaluateQuietGate(situation: UrgeGateInput['situation']): UrgeGateEvaluation {
  return evaluateUrgeGate({
    nowMs: Date.now(),
    situation,
    reasons: { threads: { threads: [] } },
    local: { dayKey: '2026-10-20', minuteOfDay: 16 * 60 },
    sessionId: 'session-1',
    heldTopics: new Set(),
    signals: { userSpeaking: false, userTyping: false, characterSpeaking: false, generating: false, queued: 0, desktopFresh: true, foregroundFresh: true, stageVisible: true },
    settings: { enabled: true, chattiness: 1, dontDisturb: false, quietApps: [], speakDuringGames: true },
    forceTiming: true,
  }, initialUrgeMemory, randomSource(SEED))
}

/** The topic keys of the reasons the gate could pick from. */
function reasonKeys(evaluation: UrgeGateEvaluation): string[] {
  return evaluation.decision.trace.reasons.map(reason => reason.key)
}

/** The hook context of the unprompted turn that `payload` starts, as the chat runtime builds it. */
function unpromptedContext(payload: ChatUnpromptedPayload): ChatStreamEventContext {
  const turnId = payload.messageId!
  return {
    sessionId: 'session-1',
    turnId,
    origin: 'unprompted',
    message: { role: 'user', content: `(A quiet moment. Nobody said anything. What is on your mind right now: ${payload.topicText})`, createdAt: Date.now(), id: turnId, origin: 'unprompted', trigger: { topicKey: payload.topicKey, text: payload.topicText, kind: payload.reason?.kind ?? 'notify' } },
    contexts: {},
    composedMessage: [],
  }
}

/** Emits the hooks the chat runtime emits for an unprompted turn that is spoken to the end. */
async function speakUnprompted(hooks: ChatHookRegistry, payload: ChatUnpromptedPayload, text: string) {
  const context = unpromptedContext(payload)
  const output = { role: 'assistant' as const, content: text, slices: [], tool_results: [] }
  await hooks.emitBeforeSendHooks(context.message.content as string, context)
  await hooks.emitTokenLiteralHooks(text, context)
  await hooks.emitAssistantMessageHooks(output, text, context)
  await hooks.emitChatTurnCompleteHooks({ output, outputText: text, toolCalls: [] }, context)
}

/** Emits the hooks the chat runtime emits for an unprompted turn that the model declines: only the stream end. */
async function declineUnprompted(hooks: ChatHookRegistry, payload: ChatUnpromptedPayload) {
  const context = unpromptedContext(payload)
  await hooks.emitBeforeSendHooks(context.message.content as string, context)
  await hooks.emitStreamEndHooks({ ...context, cueStats: { act: 0, recovered: 0, rejected: 0, origin: 'unprompted', declined: true, silent: false, wordless: false, breaks: 0, breaksIgnored: 0 } })
}

describe('widget spark reactions', () => {
  let hooks: ChatHookRegistry
  /** The voice turns the audio host reports; any open turn means she is still replying or speaking. */
  let speakingTurns: Array<{ sessionId: string, turnId: string }>
  let stopVoiceHost: () => void
  let pinia: Pinia

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(T0)
    pinia = createPinia()
    setActivePinia(pinia)
    vi.stubGlobal('localStorage', new MemoryStorage())
    handleSparkNotify.mockClear()
    sparkNotifyIds.clear()
    recordSparkNotifyReaction.mockClear()
    submitUnprompted.mockReset()
    cancelTurn.mockReset()
    speakingTurns = []
    const bus = getSpeechBusContext()
    stopVoiceHost = bus.on(voiceRequestTurns, () => bus.emit(voiceTurnsChanged, speakingTurns))
  })

  afterEach(() => {
    endTenures()
    disposePinia(pinia)
    stopVoiceHost()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  /**
   * A leader window whose chat runs unprompted turns through `submitUnprompted`, with a connected mind. It runs the
   * opportunity gate on a visible stage with fresh samples, so only the gate's own rules decide.
   */
  function startLeader() {
    hooks = createChatHooks()
    const desktop = useDesktopActivityStore()
    const foreground = useForegroundWindowStore()
    const keepFresh = () => {
      desktop.setSnapshot(desktopSample())
      foreground.setSample({ exePath: 'C:\\Tools\\qa-board.exe', exeName: 'qa-board.exe', title: 'QA board', pid: 7, ownProcess: false, busy: 'accepts', sampledAtMs: Date.now() })
    }
    keepFresh()
    setInterval(keepFresh, 1_000)
    const situation = useSituationStore()
    situation.setStageVisible(true)
    situation.setHostCapabilities({ unprompted: true })
    situation.observeChat(hooks, {
      sending: () => false,
      pendingQueuedSendCount: () => 0,
      stageSessionId: () => 'session-1',
      isStageSession: () => true,
      stageCharacterId: () => 'default',
      ensureStageSession: async () => 'session-1',
      submitUnprompted: payload => submitUnprompted(payload),
      submitReaction: async () => ({ status: 'failed', error: 'No reaction turns in this test' }),
      submitNotice: async () => ({ status: 'declined' }),
      noticeTargets: () => [],
      cancelTurn: turn => cancelTurn(turn),
      sessionMessages: () => [],
      extractionSelection: async () => null,
      stream: async () => {},
    })
    holdTenure(syncedRuntime(true), situation)
    const { disconnect } = connectMind(situation, SEED)
    const bridge = useContextBridgeStore()
    bridge.setSparkNotifyHostRole('main')
    return { situation, bridge, disconnect }
  }

  /** The chat answers every unprompted turn with `text`, spoken through the runtime hooks. */
  function chatSpeaks(text: string) {
    submitUnprompted.mockImplementation(async (payload) => {
      await speakUnprompted(hooks, payload, text)
      return { status: 'spoken', text }
    })
  }

  function notifyEvents(situation: ReturnType<typeof useSituationStore>) {
    return situation.state.events.filter(event => event.kind === 'notify')
  }

  it('answers with the spoken reply of a widget turn, and addresses the notify only once she speaks', async () => {
    const { situation, bridge } = startLeader()
    let addressedAtSend: number | null | undefined
    hooks.onBeforeSend(async () => {
      addressedAtSend = notifyEvents(situation)[0]?.addressedAtMs
    })
    submitUnprompted.mockImplementation(async (payload) => {
      await speakUnprompted(hooks, payload, 'Oh, a QA widget!')
      return { status: 'spoken', text: 'Oh, a QA widget!' }
    })

    const reaction = await bridge.dispatchSparkNotifyReaction({ headline: 'QA widget', note: 'from the chess board', fallbackResponseText: 'fallback' })

    expect(reaction).toBe('Oh, a QA widget!')
    const event = handleSparkNotify.mock.calls[0]![0]
    // A widget-shaped event: its delivery id and its protocol event id differ, and each names a different thing.
    expect(event.data.id).not.toBe(event.data.eventId)
    expect(submitUnprompted).toHaveBeenCalledOnce()
    const payload = submitUnprompted.mock.calls[0]![0]
    expect(payload).toMatchObject({ widget: true, topicText: 'QA widget: from the chess board', messageId: `spark:${event.data.id}` })
    expect(payload.topicKey.endsWith(`:${event.data.eventId}`)).toBe(true)

    const notifies = notifyEvents(situation)
    expect(notifies).toHaveLength(1)
    expect(notifies[0].topicKey).toBe(payload.topicKey)
    expect(addressedAtSend).toBeNull()
    expect(notifies[0].addressedAtMs).toEqual(expect.any(Number))
    expect(situation.state.conversation.lastUnpromptedTopic).toBe('QA widget: from the chess board')
    const evaluation = evaluateQuietGate(situation.state)
    expect(reasonKeys(evaluation)).not.toContain(payload.topicKey)
    expect(evaluation.decision).not.toMatchObject({ topicKey: payload.topicKey })
    expect(recordSparkNotifyReaction.mock.calls).toEqual([[event.data.id, 'Oh, a QA widget!']])
  })

  it('addresses the notify of a declined reaction, so the gate never raises what she chose not to say', async () => {
    const { situation, bridge } = startLeader()
    submitUnprompted.mockImplementationOnce(async (payload) => {
      await declineUnprompted(hooks, payload)
      return { status: 'declined' }
    })

    const reaction = await bridge.dispatchSparkNotifyReaction({ headline: 'QA widget', fallbackResponseText: 'fallback' })
    // The notify is urgent, so an unaddressed one would fire at the next gate tick.
    await vi.advanceTimersByTimeAsync(3 * GATE_INTERVAL_MS)

    expect(reaction).toBe('fallback')
    expect(notifyEvents(situation)[0].addressedAtMs).toEqual(expect.any(Number))
    expect(submitUnprompted).toHaveBeenCalledOnce()
    expect(recordSparkNotifyReaction).not.toHaveBeenCalled()
  })

  it('keeps her last spoken remark when a later reaction is declined', async () => {
    const { situation, bridge } = startLeader()
    chatSpeaks('First thing.')
    await bridge.dispatchSparkNotifyReaction({ headline: 'QA first', fallbackResponseText: 'fallback' })
    submitUnprompted.mockImplementationOnce(async (payload) => {
      await declineUnprompted(hooks, payload)
      return { status: 'declined' }
    })

    await bridge.dispatchSparkNotifyReaction({ headline: 'QA declined', fallbackResponseText: 'fallback' })
    expect(situation.state.conversation.lastUnpromptedTopic).toBe('QA first')

    await bridge.dispatchSparkNotifyReaction({ headline: 'QA third', fallbackResponseText: 'fallback' })
    expect(situation.state.conversation.lastUnpromptedTopic).toBe('QA third')
  })

  it.each([
    ['cancelled', { status: 'cancelled' }],
    ['failed', { status: 'failed', error: 'provider down' }],
  ] satisfies Array<[string, ChatUnpromptedResult]>)('returns the fallback and leaves the notify for the gate when the turn is %s', async (_label, result) => {
    const { situation, bridge } = startLeader()
    submitUnprompted.mockResolvedValue(result)

    const reaction = await bridge.dispatchSparkNotifyReaction({ headline: 'QA widget', fallbackResponseText: 'fallback' })

    expect(reaction).toBe('fallback')
    const [notify] = notifyEvents(situation)
    expect(notify.addressedAtMs).toBeNull()
    expect(reasonKeys(evaluateQuietGate(situation.state))).toContain(notify.topicKey)
    expect(recordSparkNotifyReaction).not.toHaveBeenCalled()
  })

  it('names the widget topic as her last remark, not a gate topic that was declined before', async () => {
    const { situation, bridge } = startLeader()
    // A gate fire addressed an unlock, and its turn was declined: the unlock waits as the addressed topic.
    situation.ingest({ kind: 'wake', cause: 'unlock', atMs: Date.now(), awayMs: null })
    situation.markAddressed('wake')
    chatSpeaks('Oh, a QA widget!')

    await bridge.dispatchSparkNotifyReaction({ headline: 'QA widget', fallbackResponseText: 'fallback' })

    expect(situation.state.conversation.lastUnpromptedTopic).toBe('QA widget')
  })

  it('runs only the forced commands agent when the caller forces a spark command', async () => {
    const { situation, bridge } = startLeader()

    const reaction = await bridge.dispatchSparkNotifyReaction({ headline: 'Take cover', fallbackResponseText: 'fallback', forceSparkCommandResponse: true })

    expect(reaction).toBe('fallback')
    expect(handleSparkNotify).toHaveBeenCalledWith(expect.objectContaining({ type: 'spark:notify' }), expect.objectContaining({ forceSparkCommandResponse: true }))
    expect(submitUnprompted).not.toHaveBeenCalled()
    expect(notifyEvents(situation)).toHaveLength(1)
  })

  it('still answers when the commands-only agent run fails', async () => {
    const { bridge } = startLeader()
    handleSparkNotify.mockImplementationOnce(async (event) => {
      ingestSparkNotify(event)
      throw new Error('agent down')
    })
    chatSpeaks('Still here.')

    const reaction = await bridge.dispatchSparkNotifyReaction({ headline: 'QA widget', destinations: ['character', 'plugin:qa-board'], fallbackResponseText: 'fallback' })

    expect(reaction).toBe('Still here.')
  })

  it('names only the kind of topic for a web extension source, and keeps another source\'s headline', async () => {
    const { bridge } = startLeader()
    chatSpeaks('Oh, what are you watching?')

    await bridge.dispatchSparkNotifyReaction({ source: 'proj-airi:plugin-web-extension:video', headline: 'User is watching: Secret video', note: 'https://example.test/watch?v=1', fallbackResponseText: 'fallback' })
    await bridge.dispatchSparkNotifyReaction({ source: 'proj-airi:plugin-web-extension:video', headline: 'ignored', messageOverride: { replaceUserMessage: 'Secret video just started' }, fallbackResponseText: 'fallback' })
    await bridge.dispatchSparkNotifyReaction({ source: 'chess-board', headline: 'QA widget', note: 'from the chess board', fallbackResponseText: 'fallback' })

    expect(submitUnprompted.mock.calls.map(([payload]) => payload.topicText)).toEqual([
      'a video the user started watching in the browser',
      'a video the user started watching in the browser',
      'QA widget: from the chess board',
    ])
  })

  it('answers a request without a usable headline with its fallback and starts no turn', async () => {
    const { situation, bridge } = startLeader()
    chatSpeaks('unused')

    // Callers outside the widget schema can send anything over the bridge channel.
    const blank = await bridge.dispatchSparkNotifyReaction({ headline: '   ', fallbackResponseText: 'fallback' })
    const wrongType = await bridge.dispatchSparkNotifyReaction(JSON.parse('{"headline":42,"fallbackResponseText":"fallback"}'))

    expect([blank, wrongType]).toEqual(['fallback', 'fallback'])
    expect(submitUnprompted).not.toHaveBeenCalled()
    expect(notifyEvents(situation)).toEqual([])
  })

  it('starts the widget turn only after her current reply has finished speaking', async () => {
    const { bridge } = startLeader()
    chatSpeaks('After you.')
    const bus = getSpeechBusContext()
    speakingTurns = [{ sessionId: 'session-1', turnId: 'reply-to-user' }]
    bus.emit(voiceTurnsChanged, speakingTurns)

    const reaction = bridge.dispatchSparkNotifyReaction({ headline: 'QA widget', fallbackResponseText: 'fallback' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(submitUnprompted).not.toHaveBeenCalled()

    // The audio host reports that her reply drained; the mind lets the request through at its next tick.
    speakingTurns = []
    bus.emit(voiceTurnsChanged, [])
    await vi.advanceTimersByTimeAsync(GATE_INTERVAL_MS)

    await expect(reaction).resolves.toBe('After you.')
    expect(submitUnprompted).toHaveBeenCalledOnce()
  })

  it('gives up with the fallback, and leaves the notify for the gate, when she keeps speaking past the wait', async () => {
    const { situation, bridge } = startLeader()
    chatSpeaks('unused')
    speakingTurns = [{ sessionId: 'session-1', turnId: 'long-reply' }]
    getSpeechBusContext().emit(voiceTurnsChanged, speakingTurns)

    const reaction = bridge.dispatchSparkNotifyReaction({ headline: 'QA widget', fallbackResponseText: 'fallback' })
    const settled = vi.fn()
    void reaction.then(settled)
    await vi.advanceTimersByTimeAsync(WIDGET_START_WAIT_MS - 1)
    expect(settled).not.toHaveBeenCalled()
    // The mind's wake timer drops the request at its start deadline, not at the next interval tick.
    await vi.advanceTimersByTimeAsync(1)

    await expect(reaction).resolves.toBe('fallback')
    expect(submitUnprompted).not.toHaveBeenCalled()
    expect(notifyEvents(situation)[0].addressedAtMs).toBeNull()
  })

  it('submits at once when nobody is busy', async () => {
    const { bridge } = startLeader()
    let submittedAtMs: number | undefined
    submitUnprompted.mockImplementation(async (payload) => {
      submittedAtMs = Date.now()
      await speakUnprompted(hooks, payload, 'Right away.')
      return { status: 'spoken', text: 'Right away.' }
    })

    // No fake timer is advanced, so the reaction can only resolve if nothing waits on time.
    await expect(bridge.dispatchSparkNotifyReaction({ headline: 'QA widget', fallbackResponseText: 'fallback' })).resolves.toBe('Right away.')
    expect(submittedAtMs).toBe(T0)
  })

  it('defers the widget turn while an earlier line that spoke waits for its turn result, and starts it once that result arrives', async () => {
    const { bridge } = startLeader()
    let finish!: () => void
    submitUnprompted.mockImplementationOnce(async (payload) => {
      await speakUnprompted(hooks, payload, 'First thing.')
      await new Promise<void>((resolve) => {
        finish = resolve
      })
      return { status: 'spoken', text: 'First thing.' }
    })
    const first = bridge.dispatchSparkNotifyReaction({ headline: 'QA first', fallbackResponseText: 'fallback' })
    await vi.advanceTimersByTimeAsync(0)
    expect(submitUnprompted).toHaveBeenCalledOnce()
    chatSpeaks('My turn now.')

    // The first line spoke, so the mind closed it; only its pending turn result holds the second request.
    const reaction = bridge.dispatchSparkNotifyReaction({ headline: 'QA widget', fallbackResponseText: 'fallback' })
    await vi.advanceTimersByTimeAsync(4_000)
    expect(submitUnprompted).toHaveBeenCalledOnce()

    finish()
    await expect(first).resolves.toBe('First thing.')
    await vi.advanceTimersByTimeAsync(GATE_INTERVAL_MS)

    await expect(reaction).resolves.toBe('My turn now.')
    expect(submitUnprompted).toHaveBeenCalledTimes(2)
  })

  it('holds the widget turn while the user speaks into the microphone, and starts it once they stop', async () => {
    const { bridge } = startLeader()
    chatSpeaks('There you are.')
    const bus = getSpeechBusContext()
    bus.emit(speechInputUserSpeakingChangedEvent, { speaking: true })

    const reaction = bridge.dispatchSparkNotifyReaction({ headline: 'QA widget', fallbackResponseText: 'fallback' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(submitUnprompted).not.toHaveBeenCalled()

    bus.emit(speechInputUserSpeakingChangedEvent, { speaking: false })
    await vi.advanceTimersByTimeAsync(GATE_INTERVAL_MS)

    await expect(reaction).resolves.toBe('There you are.')
    expect(submitUnprompted).toHaveBeenCalledOnce()
  })

  it('holds the widget turn while speech-to-text finishes the user\'s message, and starts it once the input settles', async () => {
    const { bridge } = startLeader()
    chatSpeaks('Heard you.')
    const bus = getSpeechBusContext()
    const inputIn = (phase: 'capturing' | 'finalizing' | 'settled') => ({ connected: true, hostId: 'host-1', drafts: [], input: { requestId: 'mic', sessionId: 'session-1', phase, text: 'hello there', segments: [] } })
    bus.emit(voiceSnapshotChanged, inputIn('capturing'))
    bus.emit(speechInputUserSpeakingChangedEvent, { speaking: true })

    const reaction = bridge.dispatchSparkNotifyReaction({ headline: 'QA widget', fallbackResponseText: 'fallback' })
    // The user stops speaking, in the order the voice host reports it. The host still transcribes, and only then
    // submits the user's message, which would cancel a reaction that already started speaking.
    bus.emit(voiceSnapshotChanged, inputIn('finalizing'))
    bus.emit(speechInputUserSpeakingChangedEvent, { speaking: false })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(submitUnprompted).not.toHaveBeenCalled()

    bus.emit(voiceSnapshotChanged, inputIn('settled'))
    await vi.advanceTimersByTimeAsync(GATE_INTERVAL_MS)

    await expect(reaction).resolves.toBe('Heard you.')
    expect(submitUnprompted).toHaveBeenCalledOnce()
  })

  it('gives up with the fallback, and leaves the notify for the gate, when an unsent draft outlasts the wait', async () => {
    const { situation, bridge } = startLeader()
    chatSpeaks('unused')
    // A composer with a draft reports it again every 5 s, as the real composer does.
    const reportDraft = () => getSpeechBusContext().emit(chatComposerActivityChangedEvent, { sourceId: 'chat-window', sessionId: 'session-1', hasDraft: true, lastInputAtMs: T0 })
    reportDraft()
    const resend = setInterval(reportDraft, 5_000)

    const reaction = bridge.dispatchSparkNotifyReaction({ headline: 'QA widget', fallbackResponseText: 'fallback' })
    await vi.advanceTimersByTimeAsync(WIDGET_START_WAIT_MS)
    clearInterval(resend)

    await expect(reaction).resolves.toBe('fallback')
    expect(submitUnprompted).not.toHaveBeenCalled()
    expect(notifyEvents(situation)[0].addressedAtMs).toBeNull()
  })

  it('starts the widget turn once the draft is cleared and the last input is no longer recent', async () => {
    const { bridge } = startLeader()
    chatSpeaks('Done typing?')
    const bus = getSpeechBusContext()
    bus.emit(chatComposerActivityChangedEvent, { sourceId: 'chat-window', sessionId: 'session-1', hasDraft: true, lastInputAtMs: Date.now() })

    const reaction = bridge.dispatchSparkNotifyReaction({ headline: 'QA widget', fallbackResponseText: 'fallback' })
    await vi.advanceTimersByTimeAsync(3_000)
    expect(submitUnprompted).not.toHaveBeenCalled()

    // The user deletes the draft: the composer reports no draft, with the deletion as its last input.
    bus.emit(chatComposerActivityChangedEvent, { sourceId: 'chat-window', sessionId: 'session-1', hasDraft: false, lastInputAtMs: Date.now() })
    await vi.advanceTimersByTimeAsync(COMPOSER_INPUT_RECENT_MS - 1)
    expect(submitUnprompted).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(GATE_INTERVAL_MS)

    await expect(reaction).resolves.toBe('Done typing?')
    expect(submitUnprompted).toHaveBeenCalledOnce()
  })

  it('lets a user send during the wait go first, and starts the widget turn only after her reply to it', async () => {
    const { bridge } = startLeader()
    chatSpeaks('Back to the widget.')
    const bus = getSpeechBusContext()
    bus.emit(chatComposerActivityChangedEvent, { sourceId: 'chat-window', sessionId: 'session-1', hasDraft: true, lastInputAtMs: Date.now() })

    const reaction = bridge.dispatchSparkNotifyReaction({ headline: 'QA widget', fallbackResponseText: 'fallback' })
    await vi.advanceTimersByTimeAsync(2_000)
    // The user sends: the composer clears its draft, and her reply to the user opens a voice turn.
    bus.emit(chatComposerActivityChangedEvent, { sourceId: 'chat-window', sessionId: 'session-1', hasDraft: false, lastInputAtMs: Date.now() })
    speakingTurns = [{ sessionId: 'session-1', turnId: 'reply-to-user' }]
    bus.emit(voiceTurnsChanged, speakingTurns)

    // The user's input is no longer recent, but she is still answering them.
    await vi.advanceTimersByTimeAsync(COMPOSER_INPUT_RECENT_MS + 2_000)
    expect(submitUnprompted).not.toHaveBeenCalled()

    speakingTurns = []
    bus.emit(voiceTurnsChanged, [])
    await vi.advanceTimersByTimeAsync(GATE_INTERVAL_MS)

    await expect(reaction).resolves.toBe('Back to the widget.')
    expect(submitUnprompted).toHaveBeenCalledOnce()
  })

  it('cancels a widget turn not spoken by the caller\'s deadline, answers the fallback, and leaves the notify for the gate', async () => {
    const { situation, bridge } = startLeader()
    // The turn generates slowly and ends only when it is cancelled.
    submitUnprompted.mockImplementation(() => new Promise((resolve) => {
      cancelTurn.mockImplementation(async () => resolve({ status: 'cancelled' }))
    }))

    const reaction = bridge.dispatchSparkNotifyReaction({ headline: 'QA widget', fallbackResponseText: 'fallback' })
    const settled = vi.fn()
    void reaction.then(settled)
    expect(submitUnprompted).toHaveBeenCalledOnce()
    // The deadline is the caller's 30 s wait less the margin for the bridge round trip.
    await vi.advanceTimersByTimeAsync(SPARK_NOTIFY_REACTION_TIMEOUT_MS - WIDGET_DEADLINE_MARGIN_MS - 1)
    expect(settled).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)

    await expect(reaction).resolves.toBe('fallback')
    const { messageId } = submitUnprompted.mock.calls[0]![0]
    expect(cancelTurn.mock.calls).toEqual([[{ sessionId: 'session-1', turnId: messageId }]])
    expect(notifyEvents(situation)[0].addressedAtMs).toBeNull()
    expect(reasonKeys(evaluateQuietGate(situation.state))).toContain(notifyEvents(situation)[0].topicKey)
  })

  it('answers the fallback at once, and starts no turn, when no mind is connected', async () => {
    const { situation, bridge, disconnect } = startLeader()
    chatSpeaks('unused')
    disconnect()

    // No fake timer is advanced, so the reaction can only resolve if nothing waits on time.
    await expect(bridge.dispatchSparkNotifyReaction({ headline: 'QA widget', fallbackResponseText: 'fallback' })).resolves.toBe('fallback')
    expect(submitUnprompted).not.toHaveBeenCalled()
    expect(notifyEvents(situation)).toHaveLength(1)
  })

  it('never serves a widget request in a follower window', async () => {
    // Only the leader runs a mind. A follower that took a request anyway answers its fallback at once.
    const situation = useSituationStore()
    holdTenure(syncedRuntime(false), situation)
    const bridge = useContextBridgeStore()
    bridge.setSparkNotifyHostRole('main')
    submitUnprompted.mockResolvedValue({ status: 'spoken', text: 'Hi from here.' })

    await expect(bridge.dispatchSparkNotifyReaction({ headline: 'QA widget', fallbackResponseText: 'fallback' })).resolves.toBe('fallback')
    expect(submitUnprompted).not.toHaveBeenCalled()
  })

  it('starts a fresh turn for every request, so a repeated widget request never meets an earlier send key', async () => {
    const { bridge } = startLeader()
    chatSpeaks('Nice move.')

    const first = await bridge.dispatchSparkNotifyReaction({ headline: 'QA widget', fallbackResponseText: 'fallback' })
    const second = await bridge.dispatchSparkNotifyReaction({ headline: 'QA widget', fallbackResponseText: 'fallback' })

    expect([first, second]).toEqual(['Nice move.', 'Nice move.'])
    const [firstId, secondId] = submitUnprompted.mock.calls.map(([payload]) => payload.messageId)
    expect(firstId).toMatch(/^spark:/)
    expect(secondId).toMatch(/^spark:/)
    expect(secondId).not.toBe(firstId)
  })

  it('asks for no line about a notify that names another character, and answers with the fallback', async () => {
    const { bridge } = startLeader()
    isForStageCharacter.mockReturnValueOnce(false)

    const reaction = await bridge.dispatchSparkNotifyReaction({ headline: 'Queen takes pawn', fallbackResponseText: 'fallback', metadata: { characterId: 'guest' } })

    expect(reaction).toBe('fallback')
    expect(submitUnprompted).not.toHaveBeenCalled()
    expect(isForStageCharacter).toHaveBeenLastCalledWith(expect.objectContaining({ data: expect.objectContaining({ metadata: { characterId: 'guest' } }) }))
  })

  it('keeps the gate from raising the notify while the widget turn is on its way to the chat', async () => {
    const { situation, bridge } = startLeader()
    // The turn reaches the chat a few gate ticks late, and the gate must not raise its notify in the meantime.
    let land!: () => void
    submitUnprompted.mockImplementationOnce(async (payload) => {
      await new Promise<void>((resolve) => {
        land = resolve
      })
      await speakUnprompted(hooks, payload, 'Oh, a QA widget!')
      return { status: 'spoken', text: 'Oh, a QA widget!' }
    })

    // An immediate notify is urgent, so the gate would raise it at once, past every timing guard.
    const reaction = bridge.dispatchSparkNotifyReaction({ headline: 'QA widget', fallbackResponseText: 'fallback' })
    await vi.advanceTimersByTimeAsync(3 * GATE_INTERVAL_MS)
    expect(submitUnprompted).toHaveBeenCalledOnce()

    land()
    await expect(reaction).resolves.toBe('Oh, a QA widget!')
    await vi.advanceTimersByTimeAsync(3 * GATE_INTERVAL_MS)

    expect(submitUnprompted).toHaveBeenCalledOnce()
    expect(notifyEvents(situation)[0].addressedAtMs).toEqual(expect.any(Number))
  })

  /** A character-only notify whose delivery id and protocol event id differ, as the devtools simulator sends it. */
  function characterNotify(headline: string): SparkNotifyEvent {
    return {
      type: 'spark:notify',
      source: 'devtools',
      data: { id: `delivery-${headline}`, eventId: `event-${headline}`, kind: 'ping', urgency: 'immediate', headline, destinations: ['character'] },
    }
  }

  it('records one reaction with the spoken reply when a gate-fired turn speaks about a notify', async () => {
    startLeader()
    chatSpeaks(' Oh, a QA video! Enjoy. ')
    const event = characterNotify('QA video')

    await handleSparkNotify(event)
    await vi.advanceTimersByTimeAsync(3 * GATE_INTERVAL_MS)

    expect(submitUnprompted).toHaveBeenCalledOnce()
    expect(submitUnprompted.mock.calls[0]![0].topicKey).toBe(notifyTopicKey('devtools', event.data.eventId))
    expect(recordSparkNotifyReaction.mock.calls).toEqual([[event.data.id, 'Oh, a QA video! Enjoy.']])
  })

  it('records no reaction when a gate-fired turn about a notify is declined', async () => {
    startLeader()
    submitUnprompted.mockImplementation(async (payload) => {
      await declineUnprompted(hooks, payload)
      return { status: 'declined' }
    })

    await handleSparkNotify(characterNotify('QA video'))
    await vi.advanceTimersByTimeAsync(3 * GATE_INTERVAL_MS)

    expect(submitUnprompted).toHaveBeenCalledOnce()
    expect(recordSparkNotifyReaction).not.toHaveBeenCalled()
  })

  it('records no reaction when a gate-fired turn speaks about a topic that is not a notify', async () => {
    startLeader()
    chatSpeaks('Welcome back.')

    // "Evaluate now" fires on a reason of her own (her day or a ritual), since no notify is in the situation.
    await useSituationObservabilityStore().evaluateGate()
    await vi.advanceTimersByTimeAsync(3 * GATE_INTERVAL_MS)

    expect(submitUnprompted).toHaveBeenCalledOnce()
    expect(submitUnprompted.mock.calls[0]![0].reason?.kind).not.toBe('notify')
    expect(recordSparkNotifyReaction).not.toHaveBeenCalled()
  })

  it('waits 30 s for the main window to answer a widget request', async () => {
    const bridge = useContextBridgeStore()
    bridge.setSparkNotifyHostRole('client')

    const reaction = bridge.dispatchSparkNotifyReaction({ headline: 'QA widget', fallbackResponseText: 'fallback' })
    const performance = bridge.dispatchSparkNotifyPerformance({
      headline: 'QA widget',
      fallbackResponseText: 'fallback',
      calls: [{ manifest: { name: 'plugin.action', prompt: 'Run it.' }, handler: vi.fn() }],
    })
    const settled: string[] = []
    void reaction.then(() => settled.push('reaction'))
    void performance.then(() => settled.push('performance'))

    await vi.advanceTimersByTimeAsync(29_999)
    expect(settled).toEqual([])
    await vi.advanceTimersByTimeAsync(1)

    await expect(reaction).resolves.toBe('fallback')
    await expect(performance).resolves.toEqual({ type: 'timeout', reaction: 'fallback' })
  })
})
