import type { NoticeRequest, NoticeTarget, VoiceLine, VoiceRequest, VoiceView } from '@proj-airi/character-mind'
import type { ChatHistoryItem, ChatHookRegistry } from '@proj-airi/core-agent'
import type {
  AppCategory,
  GateLocalTime,
  GateOutcome,
  GateSettings,
  GateSignals,
  Observation,
  ReturnObservation,
  SituationState,
  TouchObservation,
  TouchVoiceView,
  UrgeGateDecision,
  UrgeGateMemory,
  WakeObservation,
} from '@proj-airi/stage-shared/situation'

import type { VoicePort, VoiceStimulus } from '../../composables/performance/mind-voice'
import type { LlmStream, ThreadExtractionSelection } from '../../features/situation/thread-extraction'
import type { SituationForgetRequest } from '../../services/speech/bus'
import type { SituationBridge } from '../character-state/situation-bridge'
import type { ChatReactionPayload, ChatUnpromptedPayload, ChatUnpromptedResult } from '../chat'
import type { SituationGateEvaluation } from '../devtools/situation-observability'
import type { ConversationHookSource } from './sensors/conversation'
import type { ChatExchange, ExchangeSensor } from './sensors/exchange'

import { errorMessageFrom } from '@moeru/std'
import { isElectronWindow } from '@proj-airi/stage-shared'
import {
  advanceSituation,
  forgetCharacter,
  forgetForeground,
  forgetSource,
  heldTitles,
  initialSituationState,
  initialUrgeMemory,
  isSourceInNamespace,
  LOGICAL_DAY_ROLLOVER_HOUR,
  markShown,
  markAddressed as markSituationAddressed,
  notifyTopicKey,
  reduceSituation,
  renderSituation,
  TOUCH_TOPIC_KEY,
  touchVoiceView,
  unpromptedTopicText,
  WEB_EXTENSION_SOURCE,
  withoutAppExtension,
} from '@proj-airi/stage-shared/situation'
import { useDesktopActivityStore } from '@proj-airi/stage-shared/stores/desktop-activity'
import { useForegroundWindowStore } from '@proj-airi/stage-shared/stores/foreground-window'
import { nanoid } from 'nanoid'
import { defineStore } from 'pinia'
import { computed, onScopeDispose, shallowRef, watch } from 'vue'

import { useCharacterBehaviorSettings } from '../../features/character-behavior/settings'
import { localLogicalDayKey, useSituationInnerState } from '../../features/situation/inner-state'
import { foregroundReadPolicyKey, useSituationSettings } from '../../features/situation/settings'
import { createThreadExtractor } from '../../features/situation/thread-extraction'
import { chatComposerActivityChangedEvent, getSpeechBusContext, situationForgetRequestedEvent, situationNotifyObservedEvent } from '../../services/speech/bus'
import { bridgeSituationToCharacter } from '../character-state/situation-bridge'
import { useCharacterNotebookStore } from '../character/notebook'
import { useCharacterStateObservabilityStore } from '../devtools/character-state-observability'
import { useMemoryObservabilityStore } from '../devtools/memory-observability'
import { useSituationObservabilityStore } from '../devtools/situation-observability'
import { useVoiceRoomStore } from '../voice-room'
import { situationSelfObservedEvent } from './self-bus'
import { startConversationSensor } from './sensors/conversation'
import { DESKTOP_SAMPLE_STALE_MS, startDesktopSensor } from './sensors/desktop'
import { EXCHANGE_QUIET_MS, startExchangeSensor } from './sensors/exchange'
import { FOREGROUND_SAMPLE_STALE_VISIBLE_MS, startForegroundSensor } from './sensors/foreground'
import { startStageSensor } from './sensors/stage'
import { ThreadLedger } from './thread-ledger'
import { VoiceLineSlot } from './voice-line'
import { VoiceRunLink } from './voice-run'

/**
 * How often the leader derives the time-based events (settled app switches, long-session tiers, expiry) and
 * re-checks desktop and foreground sample freshness.
 */
const ADVANCE_INTERVAL_MS = 1_000

/**
 * How often the leader asks the opportunity gate whether the character should speak up on her own.
 *
 * Tuning: the gate's own guards set the pace of remarks; this only bounds how late she notices a good moment.
 */
export const GATE_INTERVAL_MS = 2_000

/** A composer that reported writing within this time counts as the user typing. */
export const COMPOSER_INPUT_RECENT_MS = 10_000
/** A composer report expires this long after it arrived, so a closed window cannot hold the gate forever. */
export const COMPOSER_REPORT_EXPIRY_MS = 15_000

/**
 * How many notify topics the leader remembers after they entered the situation.
 *
 * Tuning: the scheduler re-sends a due reminder about every 30 s with the same event id. A notify that decayed out of
 * the event ring would otherwise come back as new (and urgent), so she would mention it twice. Raise it if many
 * notifications arrive while a reminder stays due.
 */
export const SEEN_NOTIFY_TOPICS_MAX = 256

/** Every waiting widget or notice caller gets this error when no line can run for it any more. */
const MIND_GONE_ERROR = 'The character mind that held the request is gone'

/** The local calendar position of `nowMs` in this host's time zone, for rituals and the logical day. */
function localTimeFor(nowMs: number): GateLocalTime {
  const date = new Date(nowMs)
  return {
    dayKey: localLogicalDayKey(nowMs),
    minuteOfDay: date.getHours() * 60 + date.getMinutes(),
  }
}

/**
 * The end of the logical day after the one of `nowMs`, in this host's time zone: the latest a new thread may expire.
 * The current day's own end would cut off the follow-ups of a late-night chat, which ripen after its rollover.
 */
function nextLogicalDayEndsAtMs(nowMs: number): number {
  const [year, month, day] = localLogicalDayKey(nowMs).split('-').map(Number)
  // Logical day `day` ends at the rollover on calendar day `day + 1`, so the next logical day ends on `day + 2`.
  return new Date(year, month - 1, day + 2, LOGICAL_DAY_ROLLOVER_HOUR).getTime()
}

/** Thread topics are consumed only when a gate turn about them is observed speaking, never when addressed. */
function isThreadTopic(topicKey: string): boolean {
  return topicKey.startsWith('thread:')
}

/** The parts of the leader's chat store the gate needs. The chat store hands them over through `observeChat`. */
export interface SituationChatControls {
  /** Raw `sending`: any turn generates, unprompted turns included. */
  sending: () => boolean
  pendingQueuedSendCount: () => number
  /**
   * The conversation of the character on stage, where every line that she starts goes, whatever chat a window shows.
   * Only its open threads may give the gate a reason to reach out. Empty before she has one.
   */
  stageSessionId: () => string
  /**
   * Whether a session is a stage session: a conversation of the character on stage, also one that no window shows.
   * Only those feed the situation, the threads, and the character state.
   */
  isStageSession: (sessionId: string) => boolean
  /** The character on stage, or `undefined` when there is none. */
  stageCharacterId: () => string | undefined
  /** Creates that conversation for a character who has none yet. */
  ensureStageSession: () => Promise<unknown>
  submitUnprompted: (payload: ChatUnpromptedPayload) => Promise<ChatUnpromptedResult>
  /** Starts a touch reaction turn. */
  submitReaction: (payload: ChatReactionPayload) => Promise<ChatUnpromptedResult>
  /** Executes the exact stored notice that the mind admitted. */
  submitNotice: (request: NoticeRequest) => Promise<ChatUnpromptedResult>
  /** The conversations of the stored results that wait for an announcement. */
  noticeTargets: () => readonly NoticeTarget[]
  /** Cancels one chat turn, for a widget line that missed its caller's deadline. */
  cancelTurn: (turn: { sessionId: string, turnId: string }) => Promise<void>
  /** The loaded messages of a session, oldest first, for thread extraction; empty when it is not loaded. */
  sessionMessages: (sessionId: string) => readonly ChatHistoryItem[]
  /** The provider and model of the session's character, which extract threads, or `null` when she has none. */
  extractionSelection: (sessionId: string) => Promise<ThreadExtractionSelection | null>
  /** The LLM store's stream, below the chat runtime, so an extraction fires no chat hook and stores no message. */
  stream: LlmStream
}

/**
 * The chat hooks the store listens to: the conversation sensor's, literals that show an unprompted turn was spoken,
 * and stream ends that show one was declined.
 */
export type SituationChatHooks = ConversationHookSource & Pick<ChatHookRegistry, 'onTokenLiteral' | 'onStreamEnd'>

interface RunningSensors {
  check: (nowMs: number) => void
  /** App ids of AIRI's own executable, passed to the reducer so its windows never become activity. */
  selfAppIds: () => readonly string[]
  stop: () => void
}

/**
 * Owns the character's view of the user's situation in the leader window.
 *
 * The store is intentionally neither synced nor persisted: the leader is the only window that sends chat
 * requests, so it alone folds observations and renders the block. Followers keep the initial state and ignore
 * every call. The window's leader tenure runs {@link lead} for each term: a promoted window starts from
 * `initialSituationState` with a fresh 1 s advance ticker and its sensors (desktop presence and wake, foreground
 * activity and busy, conversation turns, stage state), and the end of the term stops the sensors and the ticker and
 * drops its state. Follower windows never register sensors, so their chat hooks and desktop samples produce no
 * observations. The conversation sensor runs
 * on the hooks that the chat store hands over through {@link observeChat}, and so does the exchange sensor, which the
 * advance ticker checks and which reports finished exchanges through {@link onExchangeEnd}. The composer listener,
 * which feeds the gate's `userTyping` signal, also runs only while the window leads; the gate reads the user's voice
 * and the character's speaking turns from the window's voice room (`useVoiceRoomStore`).
 *
 * In a host that declared the `unprompted` capability ({@link setHostCapabilities}), the leader also runs the gate
 * loop every {@link GATE_INTERVAL_MS}, and is the voice port ({@link VoicePort}) of the leader's character mind
 * (`useCharacterMindStore`). The mind decides whether and when she speaks unasked; the store builds the mind's view at each tick and
 * sends it to the connected mind ({@link connect}), runs the lines the mind decides ({@link speak}), and stores what
 * the mind publishes ({@link publishVoice}). With no mind connected, a tick is dropped. A reach-out addresses its
 * topic (a thread topic is consumed only once her turn about it speaks), then starts one unprompted turn through the
 * chat controls. The user's slice of the gate memory (the floor and the ritual day) and the open threads are restored
 * from `useSituationInnerState` when the gate starts and saved whenever a durable field changes, so a leader reload
 * does not start her from day one; her own pacing is the mind's slow state, saved in the card's character-state
 * record. Each promotion and "Delete all data" starts a new run ({@link VoiceRunLink}): its id makes the mind restore its
 * gate memory from the run's user slice (the last one a mind published in the run, else the slice saved at the
 * promotion) and its own pacing, so a card switch keeps the user's floor, hourly cap, and ritual day. While the gate
 * runs, every exchange that ends is sent to the thread extractor, which asks the chat model what is still open in the
 * messages of that chat session that no earlier extraction read (the read positions are saved with the threads); the
 * threads it returns join the gate's reasons for that chat session, and each attempt shows in the inspector's
 * extraction ledger, never in chat history.
 *
 * While the gate runs, the leader is also the voice channel of a touch. {@link observeTouch} folds the touch and
 * returns what the mind may see of it. A touch line that the mind decided is spoken through {@link speak}: the store
 * marks the touch event as shown (the trigger message carries it), starts a reaction turn through `submitReaction`,
 * and resolves with what became of it. {@link observeReturn} records a return or a desktop wake that the mind
 * decided. The mind applies the outcome of every line to its gate memory.
 *
 * Only the leader serves widget and plugin reactions. {@link requestVoice} hands the request to the mind, which holds
 * it until she and the user are quiet, then decides a widget line that {@link speak} runs. The mind's deadlines arrive
 * as `wakeAtMs` in {@link publishVoice}, which arms one timer that ticks the mind then; a request the mind gave up
 * ({@link drop}) or a line it stopped ({@link cancel}) answers its caller with `cancelled` and leaves the notify
 * unaddressed.
 *
 * While it leads, the store also feeds the character state (`bridgeSituationToCharacter`): touches, returns,
 * reach-outs and their replies, turns, and the relationship events of each extraction. Forgetting everything forgets
 * the character state of every card too.
 */
export const useSituationStore = defineStore('situation', () => {
  const current = shallowRef<SituationState>(initialSituationState)
  const leading = shallowRef(false)
  const stageVisible = shallowRef(false)
  // The category of the user's foreground app while its sample is fresh, or null once the producer goes quiet. The
  // reducer's activity keeps the last app for the session, so this separate value is what drives watching attention.
  const foregroundCategory = shallowRef<AppCategory | null>(null)
  let ticker: ReturnType<typeof setInterval> | undefined
  let sensors: RunningSensors | undefined
  let chatHooks: SituationChatHooks | undefined
  let chat: SituationChatControls | undefined
  let stopConversation: (() => void) | undefined
  /** Runs with the conversation sensor; the advance ticker checks it for exchanges that went quiet. */
  let exchangeSensor: ExchangeSensor | undefined
  const exchangeEndListeners = new Set<(exchange: ChatExchange) => void>()
  let stopNotifyListener: (() => void) | undefined
  let stopForgetListener: (() => void) | undefined
  const observability = useSituationObservabilityStore()
  const memoryObservability = useMemoryObservabilityStore()
  const characterStateObservability = useCharacterStateObservabilityStore()
  const settings = useSituationSettings()
  const behaviorSettings = useCharacterBehaviorSettings()
  const notebook = useCharacterNotebookStore()
  const desktopActivity = useDesktopActivityStore()
  const foregroundWindow = useForegroundWindowStore()

  const hostSupportsUnprompted = shallowRef(false)
  let gateTicker: ReturnType<typeof setInterval> | undefined
  /** Ticks the mind at its next widget deadline; see {@link publishVoice}. */
  let wakeTimer: ReturnType<typeof setTimeout> | undefined
  /**
   * The one unprompted turn of every line the mind decides, and the callers of widget and notice requests; see
   * {@link speak} and {@link requestVoice}.
   */
  const slot = new VoiceLineSlot()
  /**
   * The gate run, the leader's connected mind, and the reports it could not receive yet: a user turn, and a touch line
   * that spoke while this store did not track it. Its last published memory is the read model of the inspector and
   * the character-state bridge.
   */
  const voiceRun = new VoiceRunLink()
  /** Set while "Evaluate now" runs; {@link publishVoice} fills it with what the mind published in the same call. */
  let evaluation: { decision: UrgeGateDecision | null, memory: UrgeGateMemory | null } | undefined
  /**
   * The open threads and the extraction read positions of the running gate, and when they and the gate slice need
   * saving. Rituals live in the gate memory's `day`.
   */
  const threadLedger = new ThreadLedger()
  const innerState = useSituationInnerState()
  let stopGateEvaluation: (() => void) | undefined
  /** Stops thread extraction of the running gate; a late result of an earlier gate run is dropped. */
  let stopThreadExtraction: (() => void) | undefined
  /** Advances on every promotion and demotion; the inner state's writes carry it, so a demoted window cannot save. */
  let leadership = 0
  let stopComposerListener: (() => void) | undefined
  /** The voice host's speech, the user's voice input, and the host's end, for the gate signals. */
  const voiceRoom = useVoiceRoomStore()
  /** The newest report of each chat composer, with the local time it arrived. */
  const composers = new Map<string, { hasDraft: boolean, lastInputAtMs: number, receivedAtMs: number }>()
  /** The last user turn of a conversation that {@link changeCharacter} dropped. It still proves that the user was here. */
  let earlierUserTurnAtMs: number | null = null
  /** Notify topic keys that entered the situation during this leadership, oldest first. */
  const seenNotifyTopics = new Set<string>()
  /** The unprompted turn whose first literal was seen last, so its topic is addressed once. */
  let lastSpokenUnpromptedTurnId: string | undefined
  let stopSelfListener: (() => void) | undefined
  /** Feeds the character state from this leader's observations; see `bridgeSituationToCharacter`. */
  let characterBridge: SituationBridge | undefined
  const notifySpokenListeners = new Set<(spoken: { topicKey: string, text: string }) => void>()

  // The notebook owns occurrence lifetime independently of the bounded situation history.
  watch(() => notebook.tasks.map(task => [task.id, task.revision, task.status, task.addressedRevision]), () => {
    const events = current.value.events.filter((event) => {
      const source = event.notify?.provenance
      if (source?.kind !== 'task-reminder')
        return true
      return notebook.tasks.some(task => task.id === source.taskId && task.revision === source.revision
        && task.status !== 'done' && task.status !== 'dropped' && task.addressedRevision !== source.revision)
    })
    if (events.length !== current.value.events.length)
      current.value = { ...current.value, events }
  }, { flush: 'sync' })

  // Feeds the devtools Situation inspector of this window. Sync flush keeps it equal to the state after every call.
  watch([leading, current], ([isLeading, state]) => observability.publishLiveState(isLeading, state), { flush: 'sync', immediate: true })
  // The leader window runs chat and holds the character record, so it serves the devtools Memory and Character inspectors too.
  watch(leading, (isLeading) => {
    memoryObservability.setLeading(isLeading)
    characterStateObservability.setLeading(isLeading)
  }, { flush: 'sync', immediate: true })

  // What the sensor reported must leave the state too, so the next prompt carries no app or title. A changed read
  // policy or host hide does the same: the host stays silent about a newly hidden app, so no reading replaces it.
  // Leader only; the situation is not replicated.
  watch([() => settings.document.shareForegroundWindow, () => foregroundReadPolicyKey(settings.document), () => foregroundWindow.hostPolicyRevision], ([sharing, policy, revision], [, previousPolicy, previousRevision]) => {
    if ((!sharing || policy !== previousPolicy || revision !== previousRevision) && leading.value)
      current.value = forgetForeground(current.value)
  }, { flush: 'sync' })

  // The same for the web extension: what it already sent leaves the state, so the next prompt carries none of it.
  watch(() => settings.document.shareBrowserActivity, (sharing) => {
    if (!sharing && leading.value)
      current.value = forgetSource(current.value, WEB_EXTENSION_SOURCE)
  }, { flush: 'sync' })

  /**
   * Whether the user shares what a source sends. Only the web extension has a switch (`shareBrowserActivity`); every
   * other source is always shared.
   */
  function sharesSource(sourceKey: string): boolean {
    return settings.document.shareBrowserActivity || !isSourceInNamespace(sourceKey, WEB_EXTENSION_SOURCE)
  }

  function advance(nowMs: number) {
    if (!leading.value)
      return
    current.value = advanceSituation(current.value, nowMs)
  }

  function startSensors(): RunningSensors {
    const desktop = startDesktopSensor(ingest, () => current.value.conversation.lastUserAtMs ?? earlierUserTurnAtMs)
    const foreground = startForegroundSensor(ingest, {
      stageVisible: () => stageVisible.value,
      onCategory: (category) => { foregroundCategory.value = category },
    })
    const stopStage = startStageSensor(ingest)
    return {
      check(nowMs) {
        desktop.check(nowMs)
        foreground.check(nowMs)
      },
      selfAppIds: foreground.selfAppIds,
      stop() {
        desktop.stop()
        foreground.stop()
        stopStage()
      },
    }
  }

  /** Whether a turn of this session is hers: see {@link SituationChatControls.isStageSession}. */
  function isStageSession(sessionId: string): boolean {
    return chat?.isStageSession(sessionId) ?? false
  }

  /** Starts the conversation sensor once this window leads and the chat hooks are known, whichever comes last. */
  function startConversation() {
    if (!leading.value || !chatHooks || stopConversation)
      return
    const stopSensor = startConversationSensor(chatHooks, (observation) => {
      // Only one unprompted turn runs at a time, so a character turn that ends while a reaction runs is that reaction.
      // Its line was already folded with origin `reaction` when it started speaking, so it never counts as unprompted.
      if (slot.open?.line.kind === 'reaction' && observation.kind === 'conversation' && observation.who === 'character' && observation.origin === 'unprompted')
        return
      ingest(observation)
      // The sensor reports user turns only for user-origin sends, so the character's own turns earn no engagement.
      if (observation.kind === 'conversation' && observation.who === 'user' && observation.origin === 'user') {
        // Speaking to her is being here: presence follows the turn at once, so this turn's own prompt says so.
        sensors?.check(observation.atMs)
        observability.recordUserTurn(observation.atMs)
        voiceRun.report({ kind: 'user-turn' })
      }
    }, isStageSession)
    exchangeSensor = startExchangeSensor(chatHooks, {
      quietMs: EXCHANGE_QUIET_MS,
      isSending: () => chat?.sending() ?? false,
      now: Date.now,
      onExchangeEnd(exchange) {
        // Another character's exchange is not extracted. Its read position stays, so the next exchange with that
        // character on stage reads it.
        if (!isStageSession(exchange.sessionId))
          return
        for (const listener of exchangeEndListeners)
          listener(exchange)
      },
    })
    const stopSpokenListener = chatHooks.onTokenLiteral(async (_literal, context) => {
      if (slot.open?.line.kind === 'notice' && slot.open.chatTurnId === context.turnId) {
        slot.spoke(context.turnId)
        return
      }
      // The runtime holds an unprompted reply until it decides to speak, so its first literal means spoken.
      if (context.origin !== 'unprompted' || context.turnId === lastSpokenUnpromptedTurnId)
        return
      lastSpokenUnpromptedTurnId = context.turnId
      const trigger = context.message.role === 'user' ? context.message.trigger : undefined
      const nowMs = Date.now()
      // A touch reaction is not a gate topic: it settles the reaction turn and never addresses the touch event.
      if (trigger?.topicKey === TOUCH_TOPIC_KEY) {
        if (!slot.spoke(context.turnId) && isStageSession(context.sessionId)) {
          ingest({ kind: 'conversation', who: 'character', origin: 'reaction', atMs: nowMs })
          // A touch line whose turn this store stopped tracking (its leadership ended mid-turn) still spoke: the mind
          // starts the floor and the touch refractory. The chat turn id is the mind's turn id of the line.
          voiceRun.report({ kind: 'voice-outcome', turnId: context.turnId, outcome: 'spoken' })
        }
        return
      }
      // Every spoken unprompted turn addresses its own topic here. A widget reaction's notify is addressed only once it
      // speaks, and its topic becomes the remark recorded when the reply ends, not the topic of an earlier declined turn.
      if (trigger)
        markAddressed(trigger.topicKey)
      // Settling a line as spoken now, not when the reply ends, lets a user reply mid-reply count as engagement.
      if (slot.open?.chatTurnId === context.turnId && !slot.open.spoken) {
        // A thread is consumed here and only here, so a declined, cancelled, or failed attempt leaves it eligible.
        if (trigger && isThreadTopic(trigger.topicKey))
          threadLedger.raise(trigger.topicKey, nowMs)
        slot.spoke(context.turnId)
      }
    })
    const stopDeclinedListener = chatHooks.onStreamEnd(async (context) => {
      // She chose to stay silent about the topic, so the gate must not raise it again. A busy, cancelled, or failed
      // turn was not her decision and leaves its topic alone. Her last remark is unchanged: only a spoken turn sets
      // it, after its own first literal addressed its topic.
      if (context.origin !== 'unprompted' || !context.cueStats?.declined)
        return
      const trigger = context.message.role === 'user' ? context.message.trigger : undefined
      // The touch event of a declined reaction is never addressed.
      if (trigger && trigger.topicKey !== TOUCH_TOPIC_KEY)
        markAddressed(trigger.topicKey)
      // The decline settles the line, so a result that arrives later, a cancelled one included, does not override it.
      slot.declined(context.turnId)
    })
    stopConversation = () => {
      stopSensor()
      exchangeSensor?.stop()
      exchangeSensor = undefined
      stopSpokenListener()
      stopDeclinedListener()
    }
  }

  /**
   * Listens on the speech bus for the composer activity of every window and every chat, while this window leads. Typing to
   * another character holds her lines too, because she never talks over it. The gate signals read it, and the
   * mind holds widget requests on it.
   */
  function startComposerListener() {
    const context = getSpeechBusContext()
    const stop = context.on(chatComposerActivityChangedEvent, ({ body }) => {
      if (!body)
        return
      composers.set(body.sourceId, { hasDraft: body.hasDraft, lastInputAtMs: body.lastInputAtMs, receivedAtMs: Date.now() })
    })
    return () => {
      stop()
      composers.clear()
    }
  }

  function userTyping(nowMs: number): boolean {
    return typingEndsAtMs(nowMs) !== undefined
  }

  /**
   * Returns the time at which the last composer that reports writing stops counting, or `undefined` when none does.
   * A report counts until it expires; one without a draft counts only until its input is no longer recent.
   */
  function typingEndsAtMs(nowMs: number): number | undefined {
    let endsAtMs: number | undefined
    for (const [sourceId, report] of composers) {
      if (nowMs - report.receivedAtMs > COMPOSER_REPORT_EXPIRY_MS) {
        composers.delete(sourceId)
        continue
      }
      if (report.hasDraft || nowMs - report.lastInputAtMs < COMPOSER_INPUT_RECENT_MS) {
        const expiresAtMs = report.receivedAtMs + COMPOSER_REPORT_EXPIRY_MS
        const reportEndsAtMs = report.hasDraft ? expiresAtMs : Math.min(expiresAtMs, report.lastInputAtMs + COMPOSER_INPUT_RECENT_MS)
        endsAtMs = Math.max(endsAtMs ?? reportEndsAtMs, reportEndsAtMs)
      }
    }
    return endsAtMs
  }

  /**
   * Whether the user speaks into the microphone, or speech-to-text still finishes what they said: a turn that started
   * now would be cancelled by that send.
   */
  function userSpeakingOrTranscribing(): boolean {
    return voiceRoom.userSpeaking || voiceRoom.userInputInFlight
  }

  /** Shows the gate memory and the open threads in the devtools Situation inspector at once, and saves them if durable. */
  function publishGateState() {
    observability.publishUrgeState(voiceRun.memory ?? initialUrgeMemory, threadLedger.state.threads)
    saveInnerState()
  }

  /**
   * Saves the user's slice of the gate memory, the threads, and the extraction read positions while the gate runs,
   * only when one of their fields changed (a fire, an outcome, a user turn, a day roll, a thread raised or expired, a
   * ritual done, an extraction read). The leadership token keeps a demoted window from overwriting its successor's save.
   */
  function saveInnerState() {
    threadLedger.save(voiceRun.saved, patch => innerState.write(patch, leadership))
  }

  function isRecent(sampledAtMs: number | null | undefined, nowMs: number, limitMs: number): boolean {
    return typeof sampledAtMs === 'number' && Number.isFinite(sampledAtMs) && Math.abs(nowMs - sampledAtMs) <= limitMs
  }

  function gateSignals(controls: SituationChatControls, nowMs: number): GateSignals {
    return {
      userSpeaking: userSpeakingOrTranscribing(),
      userTyping: userTyping(nowMs),
      characterSpeaking: voiceRoom.speakingTurns.length > 0,
      generating: controls.sending(),
      queued: controls.pendingQueuedSendCount(),
      desktopFresh: isRecent(desktopActivity.snapshot?.sampledAtMs, nowMs, DESKTOP_SAMPLE_STALE_MS),
      // Without foreground sharing the gate holds as on a host without a foreground reader.
      foregroundFresh: settings.document.shareForegroundWindow && isRecent(foregroundWindow.sample?.sampledAtMs, nowMs, FOREGROUND_SAMPLE_STALE_VISIBLE_MS),
      stageVisible: stageVisible.value,
    }
  }

  /** The gate and touch voice policy read the same speaking rules from character behavior. */
  function gateSettings(): GateSettings {
    const document = behaviorSettings.document.speaking
    return {
      enabled: document.unpromptedEnabled,
      chattiness: document.chattiness,
      dontDisturb: document.dontDisturb,
      // Settings list executable or bundle names; the gate matches app ids without their extension.
      quietApps: document.quietApps.map(pattern => withoutAppExtension(
        pattern.trim(),
        typeof window !== 'undefined' && isElectronWindow(window) ? window.platform : undefined,
      )),
      speakDuringGames: document.speakDuringGames,
    }
  }

  /**
   * Whether the connected mind still holds the pacing and the requests of a character who left the stage. No line starts
   * until it loaded the next character: that load drops the requests, so none of them reaches her.
   */
  function mindIsBehind(): boolean {
    return characterBridge?.holdsStageCharacter() === false
  }

  /** The mind's view of this moment, which a tick and a widget request carry. Prunes the threads first. */
  function voiceView(controls: SituationChatControls): VoiceView {
    const nowMs = Date.now()
    const sessionId = controls.stageSessionId()
    // A character who just took the stage can have no conversation yet. The chat store shares one creation between ticks.
    if (!sessionId) {
      void controls.ensureStageSession().catch((error) => {
        console.warn('[situation] The character on stage has no conversation:', errorMessageFrom(error) ?? 'unknown error')
      })
    }
    return {
      run: voiceRun.run,
      situation: current.value,
      threads: { threads: threadLedger.prune(nowMs) },
      local: localTimeFor(nowMs),
      sessionId,
      signals: gateSignals(controls, nowMs),
      settings: gateSettings(),
      // The bridge runs for as long as this window leads, so every tick has it. Without a reading yet the timing
      // stays as it was.
      moodFactor: characterBridge?.urgeFactor() ?? 1,
      // A line's turn is pending until its result arrives: after its first literal, and also after a demotion. No line
      // can start without a conversation or for a mind that is behind, so a widget request waits like for a pending turn.
      unpromptedPending: slot.pending || !sessionId || mindIsBehind(),
      noticeTargets: controls.noticeTargets(),
    }
  }

  /**
   * Sends the connected mind one gate tick with the view of this moment, and returns whether a mind received it. The
   * view is built as the gate's input: the signals, the settings, the local time, the pruned threads, the mood factor,
   * and whether another unprompted turn is pending. The reports that no mind could receive (a user turn, an untracked
   * spoken touch line) follow the tick, which restores the gate memory of a mind that is new to the run.
   * `forceTiming` (devtools "Evaluate now") skips the timing guards only; a forced fire starts its turn like any other.
   */
  function voiceTick(forceTiming = false): boolean {
    const controls = chat
    return controls !== undefined && voiceRun.tick(forceTiming, () => voiceView(controls))
  }

  /**
   * Devtools "Evaluate now": one tick with `forceTiming`, answered with the decision that {@link publishVoice}
   * received in the same call. The mind evaluates nothing while one of its lines or another unprompted turn is open.
   */
  function evaluateNow(): SituationGateEvaluation {
    if (!chat)
      return { status: 'skipped', reason: 'gate-not-running' }
    const published: NonNullable<typeof evaluation> = { decision: null, memory: null }
    evaluation = published
    try {
      if (!voiceTick(true))
        return { status: 'skipped', reason: 'no-mind' }
      return published.decision && published.memory
        ? { status: 'evaluated', decision: published.decision, memory: published.memory }
        : { status: 'skipped', reason: 'unprompted-pending' }
    }
    finally {
      evaluation = undefined
    }
  }

  /**
   * Stores what the mind published after a step that touched its voice state: the memory becomes the read model that
   * the inspector and the character state read, its user slice becomes the run's, which a reloaded mind restores
   * from, and that slice is saved with the leadership token when a durable field changed. A decision is recorded in the inspector. A memory of an earlier run, or one
   * that arrives while the gate does not run, is dropped. `wakeAtMs` replaces the one wake timer: the mind gets a tick
   * at its next widget deadline, so a drop or a cancel is not late by up to {@link GATE_INTERVAL_MS}.
   */
  function publishVoice(update: { runId: number, memory: UrgeGateMemory, decision: UrgeGateDecision | null, wakeAtMs: number | null }) {
    if (!voiceRun.accept(update))
      return
    clearTimeout(wakeTimer)
    wakeTimer = update.wakeAtMs === null ? undefined : setTimeout(voiceTick, Math.max(0, update.wakeAtMs - Date.now()))
    if (update.decision)
      observability.recordUrgeDecision(update.decision, update.memory)
    // A step that the line started (a user turn during its send) publishes no decision and keeps the evaluation's.
    if (evaluation && update.decision) {
      evaluation.decision = update.decision
      evaluation.memory = update.memory
    }
    publishGateState()
  }

  /**
   * Connects the leader's character mind: `send` receives every gate tick and user turn from now on. The newest
   * connection wins. While the gate runs, the mind gets a tick at once, so it restores the run's gate memory before
   * any other stimulus, and then the reports that arrived while no mind was connected. Returns a function that
   * disconnects this connection; it does nothing once a newer one replaced it. The widget requests the previous mind
   * still held are lost with it, so their callers get `failed`.
   */
  function connect(send: (stimulus: VoiceStimulus) => void): () => void {
    slot.failWaiting(MIND_GONE_ERROR)
    const disconnect = voiceRun.connect(send)
    voiceTick()
    return () => {
      if (!disconnect())
        return
      clearTimeout(wakeTimer)
      wakeTimer = undefined
      slot.failWaiting(MIND_GONE_ERROR)
    }
  }

  /**
   * Asks the leader's character mind to speak about a widget or plugin request, and resolves with what became of
   * it: `spoken` with the reply text, `declined`, `cancelled` when the mind gave up the request or stopped its line at
   * the caller's deadline, or `failed`. Resolves `failed` at once in a follower window, while the gate loop does not
   * run, and when no mind is connected.
   *
   * The request reaches the mind synchronously, so a caller that ingests the request's notify after this call has its
   * topic held from the gate from the start. `turnId` (`spark:<id>`) is also the chat message id of the turn.
   */
  function requestVoice(request: VoiceRequest): Promise<ChatUnpromptedResult> {
    const controls = chat
    const connected = voiceRun.mind
    if (!leading.value || !controls || !connected)
      return Promise.resolve({ status: 'failed', error: 'No character mind can take the request' })
    return new Promise((resolve) => {
      // Registered before the send: a mind that finds a quiet moment speaks the line within the same call.
      slot.wait(request.turnId, resolve)
      connected({ kind: 'voice-request', request, view: voiceView(controls) })
    })
  }

  /**
   * Asks the leader's mind to announce a stored owner result, and resolves with what became of the announcement.
   * The result is already durable; `failed` or `cancelled` leaves it store-only. Its caller waits in the line slot,
   * keyed by the stored message id, so drops, cancels, and leadership loss settle it exactly once.
   */
  function requestNotice(request: NoticeRequest): Promise<ChatUnpromptedResult> {
    const controls = chat
    const connected = voiceRun.mind
    if (!leading.value || !controls || !connected)
      return Promise.resolve({ status: 'failed', error: 'No character mind can take the notice' })
    return new Promise((resolve) => {
      slot.wait(request.turnId, resolve)
      connected({ kind: 'notice-request', request, view: voiceView(controls) })
    })
  }

  /** Cancels the chat turn of a widget line that missed its caller's deadline, and answers its caller `cancelled`. */
  function cancel(turnId: string) {
    const open = slot.open
    if (open?.chatTurnId === turnId && chat)
      void chat.cancelTurn({ sessionId: open.sessionId, turnId })
    slot.answer(turnId, { status: 'cancelled' })
  }

  /** Answers the caller of a widget request that the mind gave up before it started, with `cancelled`. */
  function drop(turnId: string) {
    slot.answer(turnId, { status: 'cancelled' })
  }

  /**
   * Folds a touch into the situation and returns what the touch reaction policy needs to see of it and of the voice
   * channel. Returns `null` in a follower window, while the gate does not run, before the character on stage has a
   * conversation, and until the mind loaded her: nobody could speak the line. The caller must not also {@link ingest}
   * the same touch.
   */
  function observeTouch(observation: TouchObservation): TouchVoiceView | null {
    ingest(observation)
    const controls = chat
    const sessionId = controls?.stageSessionId()
    if (!leading.value || !controls || !sessionId || gateTicker === undefined || mindIsBehind())
      return null
    return touchVoiceView({
      touch: observation,
      situation: current.value,
      sessionId,
      signals: gateSignals(controls, Date.now()),
      settings: gateSettings(),
    })
  }

  /**
   * Records a return or a desktop wake that the character mind decided. Does nothing in a follower window. The
   * mind is the gate's only source of a return; the desktop sensor reports presence only.
   */
  function observeReturn(observation: ReturnObservation | WakeObservation): void {
    ingest(observation)
  }

  /**
   * Speaks the line the mind decided and resolves with what became of it: at the first spoken literal, at a decline,
   * or with the result of the turn.
   *
   * A reach-out applies `unpromptedTopicText` and addresses its topic before the send (a thread topic only once her
   * turn about it speaks), then starts an unprompted turn with the category's instruction. Its outcome is recorded per
   * reason kind for the inspector. A touch line marks its touch event as shown (the trigger message carries it) and
   * starts a reaction turn.
   *
   * A widget line applies `unpromptedTopicText` and starts a widget turn under the request's turn id; its caller
   * receives the turn's result.
   *
   * Every line kind runs its chat turn in the {@link VoiceLineSlot}, which runs one line at a time. It resolves
   * `refused` without sending while another line's turn is pending, a notice's or one from an earlier leadership
   * included, so a touch stays unshown for her next reply; chat keeps no guard of its own. It resolves `failed` in a
   * follower window, while the gate does not run, when a touch line's event is gone, and when the leadership or the
   * gate that ran the line ended before the turn had a result.
   */
  function speak(turnId: string, line: VoiceLine): Promise<GateOutcome | 'refused'> {
    const controls = chat
    if (!leading.value || !controls || gateTicker === undefined) {
      if (line.kind === 'widget')
        slot.answer(turnId, { status: 'failed', error: 'The gate loop does not run' })
      return Promise.resolve('failed')
    }
    // The line stays in the conversation it was decided for, also when another character takes the stage meanwhile.
    const sessionId = line.kind === 'notice' ? line.request.sessionId : controls.stageSessionId()
    if (line.kind === 'reaction') {
      const event = current.value.events.find(candidate => candidate.id === line.eventId)
      if (!event)
        return Promise.resolve('failed')
      return slot.run({ chatTurnId: turnId, sessionId, line }, () => controls.submitReaction({ sessionId, kind: line.reaction, topicText: event.text, eventId: line.eventId }), {
        start: () => {
          current.value = markShown(current.value, [event.id], Date.now())
        },
        outcome: (outcome) => {
          // A spoken touch line counts as her last line, never as an unprompted remark.
          if (outcome === 'spoken' && isStageSession(sessionId))
            ingest({ kind: 'conversation', who: 'character', origin: 'reaction', atMs: Date.now() })
          observability.recordReactionOutcome(line.reaction, outcome)
        },
      })
    }
    if (line.kind === 'widget') {
      // The chat message id is the request's turn id, which the widget's CALL handlers listen to. The topic is
      // addressed at the first literal, so a declined, cancelled, or failed line leaves the notify for her to raise.
      return slot.run({ chatTurnId: turnId, sessionId, line }, () => controls.submitUnprompted({
        sessionId,
        widget: true,
        topicKey: line.topicKey,
        topicText: unpromptedTopicText(line.topicKey, line.topicText, true),
        messageId: turnId,
        supplement: line.supplement ?? undefined,
      }))
    }
    if (line.kind === 'notice')
      return slot.run({ chatTurnId: turnId, sessionId, line }, () => controls.submitNotice(line.request))
    const { topicKey, reason } = line
    const aboutNotify = reason.kind === 'notify'
    const source = current.value.events.find(event => event.topicKey === topicKey)?.notify?.provenance
    // The chat message id is the store's own; the mind's turn id names the line only between the mind and this store.
    const messageId = nanoid()
    return slot.run({ chatTurnId: messageId, sessionId, line }, () => controls.submitUnprompted({
      sessionId,
      topicKey,
      topicText: unpromptedTopicText(topicKey, line.topicText, aboutNotify),
      reason,
      messageId,
    }), {
      start: () => {
        if (!isThreadTopic(topicKey))
          markAddressed(topicKey)
      },
      outcome: (outcome) => {
        // Any attempt, a refused one included, consumes a reminder's occurrence.
        if (source?.kind === 'task-reminder')
          notebook.addressTask(source.taskId, source.revision)
        if (outcome !== 'refused')
          observability.recordReasonOutcome(reason.kind, outcome, Date.now())
      },
      result: (result) => {
        const text = result.status === 'spoken' ? result.text.trim() : ''
        if (aboutNotify && text) {
          for (const listener of notifySpokenListeners)
            listener({ topicKey, text })
        }
      },
    })
  }

  /**
   * Calls `listener` with the topic key and reply text of every gate-fired turn about a notify that was spoken.
   * Declined, cancelled, and failed turns are not reported. Only the leader fires, so only its listeners are called.
   * Returns a function that removes the listener.
   */
  function onNotifySpoken(listener: (spoken: { topicKey: string, text: string }) => void): () => void {
    notifySpokenListeners.add(listener)
    return () => notifySpokenListeners.delete(listener)
  }

  /**
   * Calls `listener` once for every chat exchange that ended in a stage session: at least one user turn, then
   * {@link EXCHANGE_QUIET_MS} without a turn while nothing generates. Only the leader runs the exchange sensor, so only
   * its listeners are called; an exchange still open on demotion is dropped. Returns a function that removes the
   * listener.
   */
  function onExchangeEnd(listener: (exchange: ChatExchange) => void): () => void {
    exchangeEndListeners.add(listener)
    return () => exchangeEndListeners.delete(listener)
  }

  /**
   * Extracts the open threads of every exchange that ends while the gate runs, and stores and saves them for the gate.
   * Threads feed only the gate, and only a running gate saves them, so a host without unprompted turns spends no
   * extraction call. The chat controls are read per call: the gate may start before the chat store hands them over,
   * and the exchange sensor that ends exchanges runs only once it did. Returns a function that stops listening and
   * drops the result of an extraction still in flight.
   */
  function startThreadExtraction(): () => void {
    let active = true
    const extractor = createThreadExtractor({
      stream: (model, provider, conversation, options) => chat
        ? chat.stream(model, provider, conversation, options)
        : Promise.reject(new Error('The chat store has not handed over its controls')),
      selection: async sessionId => await chat?.extractionSelection(sessionId) ?? null,
      messages: sessionId => chat?.sessionMessages(sessionId) ?? [],
      extractedThrough: sessionId => threadLedger.readThrough(sessionId),
      heldTitles: () => heldTitles(current.value),
      // The character can leave the stage while the model answers. Her messages then stay unread for her return, and
      // nothing they say reaches the character who took the stage.
      onExtractedThrough(sessionId, messageId) {
        if (!active || !isStageSession(sessionId))
          return
        threadLedger.markRead(sessionId, messageId)
        saveInnerState()
      },
      onThreads(drafts, sessionId) {
        if (!active || !isStageSession(sessionId))
          return
        const nowMs = Date.now()
        threadLedger.add(drafts, sessionId, nowMs, nextLogicalDayEndsAtMs(nowMs))
        // Publishes the new threads to the inspector and saves them with the social memory.
        publishGateState()
      },
      onEvents: (events, sessionId) => {
        if (active && isStageSession(sessionId))
          void characterBridge?.onExtractedEvents(events, sessionId)
      },
      onLedger: entry => observability.recordExtraction(entry),
      onInFlight: inFlight => observability.publishExtractionInFlight(inFlight),
      now: Date.now,
    })
    const stopListening = onExchangeEnd((exchange) => {
      void extractor.extract(exchange)
    })
    return () => {
      active = false
      stopListening()
    }
  }

  /** Runs the gate loop only while this window leads in a host that supports unprompted turns. */
  function syncGateLoop() {
    const shouldRun = leading.value && hostSupportsUnprompted.value
    if (shouldRun && gateTicker === undefined) {
      // A new run: the mind eases in again but restores the user's saved floor and ritual day at its first tick, and
      // the threads stay, so a reload does not greet twice. The hourly cap restarts with each launch.
      const saved = innerState.read(Date.now())
      threadLedger.open(saved)
      gateTicker = setInterval(voiceTick, GATE_INTERVAL_MS)
      voiceRun.start(saved.gate)
      stopGateEvaluation = observability.serveGateEvaluation(evaluateNow)
      stopThreadExtraction = startThreadExtraction()
      publishGateState()
      // A connected mind restores the new run's gate memory at once.
      voiceTick()
    }
    else if (!shouldRun && gateTicker !== undefined) {
      // The final save runs while the leadership token is still this window's.
      saveInnerState()
      clearInterval(gateTicker)
      gateTicker = undefined
      threadLedger.close()
      voiceRun.stop()
      clearTimeout(wakeTimer)
      wakeTimer = undefined
      stopGateEvaluation?.()
      stopGateEvaluation = undefined
      stopThreadExtraction?.()
      stopThreadExtraction = undefined
      // No line can run any more: the open line's result will be dropped, and every caller is answered now.
      slot.end(MIND_GONE_ERROR)
      publishGateState()
    }
  }

  /**
   * Leads for one term of the window's leader tenure: starts the sensors, the conversation, the bus listeners, the
   * advance ticker, and the gate loop where the host allows it. The term's end stops them all.
   */
  function lead() {
    onScopeDispose(stopLeading)
    current.value = initialSituationState
    leading.value = true
    leadership += 1
    innerState.claim(leadership)
    characterBridge = bridgeSituationToCharacter({
      situation: () => current.value,
      gate: () => voiceRun.memory ?? initialUrgeMemory,
      extractedThrough: sessionId => threadLedger.readThrough(sessionId),
      messages: sessionId => chat?.sessionMessages(sessionId) ?? [],
      isStageSession,
    })
    // Sensors report their current readings at once, so they start after `leading` lets `ingest` through.
    sensors = startSensors()
    stopComposerListener = startComposerListener()
    startConversation()
    // Notifies that follower windows received arrive here; repeats of ones this window ingested are dropped by `ingest`.
    stopNotifyListener = getSpeechBusContext().on(situationNotifyObservedEvent, ({ body }) => {
      if (body)
        ingest(body)
    })
    // What she does on her own on every stage window, this one's included, arrives here.
    stopSelfListener = getSpeechBusContext().on(situationSelfObservedEvent, ({ body }) => {
      if (body)
        ingest(body)
    })
    stopForgetListener = getSpeechBusContext().on(situationForgetRequestedEvent, ({ body }) => {
      if (body)
        applyForget(body)
    })
    ticker = setInterval(() => {
      const nowMs = Date.now()
      sensors?.check(nowMs)
      exchangeSensor?.check(nowMs)
      advance(nowMs)
    }, ADVANCE_INTERVAL_MS)
    syncGateLoop()
  }

  function stopLeading() {
    // Sensors stop first, so nothing is folded into the state that is dropped below.
    sensors?.stop()
    sensors = undefined
    stopComposerListener?.()
    stopComposerListener = undefined
    stopConversation?.()
    stopConversation = undefined
    stopNotifyListener?.()
    stopNotifyListener = undefined
    stopSelfListener?.()
    stopSelfListener = undefined
    stopForgetListener?.()
    stopForgetListener = undefined
    characterBridge?.stop()
    characterBridge = undefined
    if (ticker !== undefined)
      clearInterval(ticker)
    ticker = undefined
    const wasLeading = leading.value
    leading.value = false
    // The gate stops (and saves) before the leadership advances, so its final save still carries this window's token.
    syncGateLoop()
    if (wasLeading)
      leadership += 1
    current.value = initialSituationState
    earlierUserTurnAtMs = null
    seenNotifyTopics.clear()
    lastSpokenUnpromptedTurnId = undefined
    voiceRun.dropReports()
    foregroundCategory.value = null
  }

  /**
   * Folds one observation into the situation. Followers and uninitialized windows ignore it.
   *
   * A notify enters the situation once per leadership: a repeat of a remembered topic key is dropped even after its
   * event decayed out of the ring, so one notification is never raised (and spoken) twice. A context or notify from a
   * source the user does not share ({@link sharesSource}) is dropped, and so is one that carries a character who is not
   * on stage, for example because she left while a notify for her was forwarded. It does not count as entered.
   */
  function ingest(observation: Observation) {
    if (!leading.value)
      return
    if ((observation.kind === 'context' || observation.kind === 'notify') && !sharesSource(observation.sourceKey))
      return
    if ((observation.kind === 'context' || observation.kind === 'notify') && observation.characterId && chat && observation.characterId !== chat.stageCharacterId())
      return
    const notifyKey = observation.kind === 'notify' ? notifyTopicKey(observation.sourceKey, observation.eventId) : undefined
    if (notifyKey !== undefined && seenNotifyTopics.has(notifyKey))
      return
    current.value = reduceSituation(current.value, observation, Date.now(), { selfAppIds: sensors?.selfAppIds() ?? [] })
    if (notifyKey !== undefined && current.value.events.some(event => event.topicKey === notifyKey)) {
      seenNotifyTopics.add(notifyKey)
      const oldest = seenNotifyTopics.size > SEEN_NOTIFY_TOPICS_MAX ? seenNotifyTopics.values().next().value : undefined
      if (oldest !== undefined)
        seenNotifyTopics.delete(oldest)
    }
  }

  /**
   * Renders the situation block for one chat request and marks its `New:` events as shown, so the next request
   * does not repeat them. Returns `undefined` outside the leader, so a host that never initialized the store
   * sends no situation block.
   */
  function renderForRequest(nowMs: number): string | undefined {
    if (!leading.value)
      return undefined
    current.value = advanceSituation(current.value, nowMs)
    const rendered = renderSituation(current.value, nowMs)
    observability.recordRender(nowMs, rendered)
    if (rendered.shownEventIds.length > 0)
      current.value = markShown(current.value, rendered.shownEventIds, nowMs)
    return rendered.text
  }

  /**
   * Forgets what the character derived from conversations; {@link SituationForgetRequest} lists what each scope drops.
   *
   * Any window may call it. The leader applies it; a follower forwards it to the leader over the speech bus, because
   * the leader would otherwise write the forgotten state back at its next save. For `everything`, a follower also
   * clears the stored inner state, so the call works when no leader runs.
   */
  function forget(request: SituationForgetRequest) {
    if (leading.value) {
      applyForget(request)
      return
    }
    getSpeechBusContext().emit(situationForgetRequestedEvent, request)
    if (request.scope === 'everything')
      innerState.reset()
  }

  function applyForget(request: SituationForgetRequest) {
    if (!leading.value)
      return
    if (request.scope === 'sessions')
      threadLedger.forgetSessions(request.sessionIds)
    else
      threadLedger.forgetAll({ storageCleared: request.scope === 'everything' })
    if (request.scope === 'everything') {
      current.value = initialSituationState
      earlierUserTurnAtMs = null
      seenNotifyTopics.clear()
      observability.forget()
      innerState.reset()
      // A new run without the user's slice: the mind restores from promotion and its own pacing at its next tick, and
      // forgetting the character state below resets that pacing.
      voiceRun.forget()
      // Clears the character state of every card and the bridge's memory. Delete all data reset the character state
      // earlier, but an extraction that answered in between may have applied events from the deleted chats; this
      // second forget drops them.
      void characterBridge?.forgetEverything()
    }
    if (gateTicker !== undefined) {
      // An extraction still in flight read the forgotten messages, so its threads must not join the new state.
      stopThreadExtraction?.()
      stopThreadExtraction = startThreadExtraction()
    }
    // Publishes the remaining threads to the inspector and saves them while the gate runs.
    publishGateState()
  }

  /**
   * Another character took the stage: what belongs to the previous one alone ({@link forgetCharacter}) goes, so nothing
   * of it reaches the new one. The chat store calls it at every stage switch.
   */
  function changeCharacter() {
    if (!leading.value)
      return
    earlierUserTurnAtMs = current.value.conversation.lastUserAtMs ?? earlierUserTurnAtMs
    current.value = forgetCharacter(current.value)
  }

  /** Marks the events of one topic as addressed by the character. Followers ignore it. */
  function markAddressed(topicKey: string) {
    if (!leading.value)
      return
    current.value = markSituationAddressed(current.value, topicKey, Date.now())
  }

  /**
   * Receives the chat runtime hooks and controls of this window. The chat store calls it once from its setup; the
   * first source wins. While this window leads, the conversation sensor records user and character turns from these
   * hooks, and the gate reads the controls and starts unprompted turns through them.
   */
  function observeChat(hooks: SituationChatHooks, controls: SituationChatControls) {
    if (!chatHooks) {
      chatHooks = hooks
      chat = controls
    }
    startConversation()
  }

  /**
   * Declares what the host can do. Only a host that sets `unprompted` runs the gate loop, so the character speaks up
   * on her own there and nowhere else (the Electron app sets it; web never does).
   */
  function setHostCapabilities(capabilities: { unprompted: boolean }) {
    hostSupportsUnprompted.value = capabilities.unprompted
    syncGateLoop()
  }

  /**
   * Reports whether this window's stage is on screen (visible and not minimized). The gate reads it: the desktop
   * producer keeps publishing fresh lock and unlock samples while the stage is hidden, so sample freshness alone
   * cannot tell. The foreground sensor also uses it to pick its staleness limit. A host that never reports counts
   * as hidden.
   */
  function setStageVisible(visible: boolean) {
    stageVisible.value = visible
  }

  return {
    // Read-only projections. Pinia state stays empty, so no plugin can sync or persist the situation.
    state: computed(() => current.value),
    leading: computed(() => leading.value),
    foregroundCategory: computed(() => foregroundCategory.value),
    stageVisible: computed(() => stageVisible.value),
    hostSupportsUnprompted: computed(() => hostSupportsUnprompted.value),
    ingest,
    observeTouch,
    observeReturn,
    speak,
    cancel,
    drop,
    publishVoice,
    connect,
    requestVoice,
    requestNotice,
    sharesSource,
    advance,
    renderForRequest,
    changeCharacter,
    markAddressed,
    forget,
    onNotifySpoken,
    onExchangeEnd,
    observeChat,
    setStageVisible,
    setHostCapabilities,
    lead,
  }
})
