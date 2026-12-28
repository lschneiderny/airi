import type { UserMessage } from '@proj-airi/core-agent'
import type { LlmStreamingControlCallManifest } from '@proj-airi/pipelines-audio'
import type { WebSocketBaseEvent, WebSocketEventOf, WebSocketEvents, Message as WireMessage } from '@proj-airi/server-sdk'

import type { ChatStreamEventContext, ContextMessage, StreamingAssistantMessage } from '../../../types/chat'
import type { ModuleRegistration } from './module-registrations'
import type { SparkNotifyPerformanceResult, SparkNotifyReactionOptions } from './spark-notify-reaction'

import { errorMessageFrom } from '@moeru/std'
import { encodeBase64 } from '@moeru/std/base64'
import { useCrossWindowChannel } from '@proj-airi/stage-shared/composables'
import { notifyTopicKey } from '@proj-airi/stage-shared/situation'
import { Mutex } from 'es-toolkit'
import { nanoid } from 'nanoid'
import { defineStore } from 'pinia'
import { computed, ref, shallowReactive, toRaw, watch } from 'vue'

import { ChatAssetTooLargeError, chatEventAttachmentsOf, MAX_CHAT_ASSET_BYTES, readChatAsset } from '../../../libs/chat-assets'
import { getSpeechBusContext, voiceGenerationEnded } from '../../../services/speech/bus'
import { getEventSourceKey, getMetadataSourceLabel } from '../../../utils/event-source'
import { useLlmStreamingControlStore } from '../../ai/chat-llm/streaming-control'
import { useCharacterOrchestratorStore, useCharacterStore } from '../../character'
import { useCharacterRuntimeConfig } from '../../character/runtime-config'
import { useChatStore } from '../../chat'
import { pluginInstructionsText } from '../../chat/prompt'
import { useChatSessionStore } from '../../chat/session-store'
import { useChatStreamStore } from '../../chat/stream-store'
import { useContextObservabilityStore } from '../../devtools/context-observability'
import { useSituationStore } from '../../situation'
import { clearContextSource, ingestContextMessage } from '../../situation/sensors/context'
import { startMinecraftSensor } from '../../situation/sensors/minecraft'
import { notifyObservationFrom } from '../../situation/sensors/notify'
import { useModsServerChannelStore } from './channel-server'
import { createContextChannel } from './context-channel'
import { followModuleRegistrations, MINECRAFT_STATUS_LANE } from './module-registrations'

/** Messages for a wire event. The wire format has no developer role, so this cast stays at the boundary. */
function toWireMessages(messages: unknown): WireMessage[] {
  return messages as WireMessage[]
}

export function normalizeContextSnapshot<C extends Pick<ChatStreamEventContext, 'contexts'>>(contexts: C): C {
  return {
    ...contexts,
    contexts: Object.fromEntries(
      Object
        .entries(toRaw(contexts.contexts))
        .map(([key, ctx]) => [
          key,
          ctx.map(c => toRaw(c)),
        ]),
    ),
  }
}

type TextInputEvent
  = | WebSocketBaseEvent<'input:text', WebSocketEvents['input:text']>
    | WebSocketBaseEvent<'input:text:voice', WebSocketEvents['input:text:voice']>

export const useContextBridgeStore = defineStore('mods:api:context-bridge', () => {
  const consumerRegistrationEvents = [
    'input:text',
    'input:text:voice',
    'input:voice',
  ] as const
  const mutex = new Mutex()

  const chatOrchestrator = useChatStore()
  const chatSession = useChatSessionStore()
  const chatStream = useChatStreamStore()
  const serverChannelStore = useModsServerChannelStore()
  const contextObservability = useContextObservabilityStore()
  const characterOrchestratorStore = useCharacterOrchestratorStore()
  const characterStore = useCharacterStore()
  const situation = useSituationStore()
  const runtimeConfig = useCharacterRuntimeConfig()
  const streamingControl = useLlmStreamingControlStore()

  /**
   * A notify reaction that she spoke. `id` is the notify's `data.id` when the speaking window knows it; a window that
   * receives a reaction without one looks it up by `topicKey` among the notifies it handled.
   */
  interface SpokenSparkNotifyReaction {
    topicKey: string
    id?: string
    text: string
  }
  type SparkNotifyBridgeMessage
    = | {
      type: 'request'
      requestId: string
      fromInstanceId: string
      payload: SparkNotifyReactionOptions
      performance?: {
        callManifests: LlmStreamingControlCallManifest[]
        timeoutMs?: number
      }
    }
    | {
      type: 'response'
      requestId: string
      toInstanceId: string
      reaction: string
      performance?: SparkNotifyPerformanceResult
    }
    | ({ type: 'reaction' } & SpokenSparkNotifyReaction)
  const SPARK_NOTIFY_BRIDGE_CHANNEL_NAME = 'airi-spark-notify-bridge'
  /**
   * How long a widget waits for a reaction before it uses its fallback text, unless the caller names its own wait.
   *
   * Tuning: the character mind holds a request until she and the user are quiet (at most `WIDGET_START_WAIT_MS`),
   * then the turn generates; the mind cancels a turn not spoken by this deadline.
   */
  const SPARK_NOTIFY_REACTION_TIMEOUT_MS = 30_000
  const sparkNotifyBridgeInstanceId = `spark-notify-${nanoid()}`
  const sparkNotifyHostRole = ref<'main' | 'client'>('client')
  const sparkNotifyBridgeWaiters = new Map<string, {
    resolve: (result: { reaction: string, performance?: SparkNotifyPerformanceResult }) => Promise<void> | void
    timeout?: ReturnType<typeof setTimeout>
  }>()
  const { post: postSparkNotifyBridgeMessage, data: incomingSparkNotifyBridgeMessage } = useCrossWindowChannel<SparkNotifyBridgeMessage>(SPARK_NOTIFY_BRIDGE_CHANNEL_NAME)
  /** How many notify ids this window remembers as recorded, so a reaction that arrives twice is recorded once. */
  const RECORDED_SPARK_NOTIFY_REACTIONS_MAX = 256
  /** Notify ids whose spoken reaction this window recorded, oldest first. */
  const recordedSparkNotifyReactions = new Set<string>()

  const disposeHookFns = ref<Array<() => void>>([])
  /** The registrations that the bridge knows of. They outlive a stop, so the next start notices which ones ended. */
  const knownRegistrations = new Map<string, ModuleRegistration>()
  /**
   * The Minecraft status that each source got into the situation on this connection. It outlives a stop, so the next
   * start corrects what changed.
   */
  const appliedStatuses = new Map<string, object>()
  /**
   * The contexts that a Minecraft status wrote, from the server or another window, with the module names of its sender.
   * A later update writes a new context.
   */
  const statusContexts = new WeakMap<object, string[] | undefined>()
  // Remote stream data belongs to this renderer only. Keeping its visibility
  // outside the synchronized chat store prevents a follower from publishing
  // its local runtime state over the elected authority's snapshot.
  interface RemoteStream {
    sessionId: string
    generation: number
    turnId: string
    /** Whether this renderer showed the stream, so it clears the view when the stream goes. */
    started: boolean
    completed: boolean
    refreshing: boolean
    /** The latest whole reply that the producing renderer sent. A view shows it when its session is active. */
    message?: StreamingAssistantMessage
  }
  const remoteStreams = shallowReactive(new Map<string, RemoteStream>())
  const isReceivingRemoteStream = computed(() => remoteStreams.has(chatSession.activeSessionId))
  const remoteStreamSessionId = computed(() => remoteStreams.get(chatSession.activeSessionId)?.sessionId)
  // Live remote activity. A background `assistant-end` keeps its completed stream for the refresh
  // that runs when the session returns to view. A caller that needs a running response reads this.
  // The visible session wins when several remote responses run.
  const liveRemoteStreamSessionId = computed(() => {
    const visible = remoteStreams.get(chatSession.activeSessionId)
    if (visible && !visible.completed)
      return visible.sessionId
    for (const stream of remoteStreams.values()) {
      if (!stream.completed)
        return stream.sessionId
    }
    return undefined
  })
  let contextChannel: ReturnType<typeof createContextChannel> | undefined
  const localProducedStreams = new Map<string, { sessionId: string, turnId: string, context: ChatStreamEventContext }>()
  let initialized = false
  /** The stream view runs without `initialize` in a minimal window. See {@link initializeStreamView}. */
  let streamViewInitialized = false

  function removeRemoteStream(guard: RemoteStream) {
    if (remoteStreams.get(guard.sessionId) !== guard)
      return
    remoteStreams.delete(guard.sessionId)
    if (guard.started && guard.sessionId === chatSession.activeSessionId)
      chatStream.resetStream()
  }

  async function cancelRemoteStream(sessionId: string) {
    const guard = remoteStreams.get(sessionId)
    const produced = localProducedStreams.get(sessionId)
    const turnId = guard?.turnId ?? produced?.turnId
    if (!turnId)
      return
    localProducedStreams.delete(sessionId)
    await contextChannel?.emitStreamCancel({ sessionId, turnId })
    if (guard)
      removeRemoteStream(guard)
  }

  /** Replies that this renderer already sent. The runtime makes a new message object for each change of a reply. */
  const sentProgress = new WeakSet<StreamingAssistantMessage>()

  /**
   * Sends each changed reply that this renderer runs to the stream views in other windows.
   * The whole reply travels, so a view shows tool calls, results, and stickers as they land, not only the text.
   */
  function emitLocalProgress() {
    for (const turn of chatStream.activeTurns) {
      const produced = localProducedStreams.get(turn.sessionId)
      if (produced?.turnId !== turn.turnId || sentProgress.has(turn.message))
        continue
      sentProgress.add(turn.message)
      void contextChannel?.emitStream({ type: 'assistant-progress', message: turn.message, sessionId: turn.sessionId, context: produced.context })
    }
  }

  function presentRemoteStreamIfActive() {
    const guard = remoteStreams.get(chatSession.activeSessionId)
    if (!guard || chatSession.getSessionGenerationValue(guard.sessionId) !== guard.generation)
      return false
    if (guard.message) {
      guard.started = true
      chatStream.streamingMessage = guard.message
    }
    if (guard.completed && !guard.refreshing)
      void refreshCompletedRemoteStream(guard)
    return true
  }

  async function refreshCompletedRemoteStream(guard: RemoteStream) {
    guard.refreshing = true
    try {
      const loaded = await chatSession.refreshSession(guard.sessionId)
      if (loaded)
        removeRemoteStream(guard)
    }
    catch (error) {
      console.warn('[context-bridge] Failed to refresh completed remote stream:', errorMessageFrom(error))
    }
    finally {
      guard.refreshing = false
    }
  }

  function recordContextIngestRejected(options: {
    channel: 'server' | 'broadcast' | 'input'
    contextMessage: ContextMessage
    details?: unknown
    error: unknown
    sourceLabel?: string
  }) {
    contextObservability.recordLifecycle({
      phase: 'store-ingest-rejected',
      channel: options.channel,
      sourceKey: getEventSourceKey(options.contextMessage),
      strategy: options.contextMessage.strategy,
      lane: options.contextMessage.lane,
      contextId: options.contextMessage.contextId,
      eventId: options.contextMessage.id,
      textPreview: options.contextMessage.text,
      sourceLabel: options.sourceLabel,
      details: {
        errorMessage: errorMessageFrom(options.error) ?? 'Unknown context ingest error',
        event: options.details,
      },
    })
  }

  /**
   * Folds a context message into the situation. Only the leader window ingests; a follower gets no result, so it
   * records no `store-ingested` phase but still records and broadcasts the message.
   */
  function ingestContextMessageSafely(options: {
    channel: 'server' | 'broadcast' | 'input'
    contextMessage: ContextMessage
    /** The character whose conversation brought the message; absent for a context that every character may hear. */
    characterId?: string
    details?: unknown
    sourceLabel?: string
  }) {
    try {
      const sourceKey = getEventSourceKey(options.contextMessage)
      const previous = situation.state.contexts[sourceKey]
      const result = ingestContextMessage(options.contextMessage, options.characterId)
      const context = situation.state.contexts[sourceKey]
      if (options.contextMessage.lane === MINECRAFT_STATUS_LANE && context && context !== previous) {
        const metadata: Pick<NonNullable<WebSocketBaseEvent<string, unknown>['metadata']>, 'source' | 'sender'> | undefined = options.contextMessage.metadata
        statusContexts.set(context, metadata?.sender?.modules)
      }
      return { ok: true as const, result }
    }
    catch (error) {
      recordContextIngestRejected({
        ...options,
        error,
      })
      return {
        ok: false as const,
      }
    }
  }

  /** Folds a context update of the server channel into the situation. Returns no message when the situation rejects it. */
  function ingestServerContext(event: WebSocketBaseEvent<'context:update', WebSocketEvents['context:update']>): ContextMessage | undefined {
    const contextMessage: ContextMessage = {
      ...event.data,
      // The event metadata names the sender and wins on conflicts. The update's own metadata is kept, because
      // the situation reads `module` and `capturedAt` from it to recognize and time vision output.
      metadata: { ...event.data.metadata, ...event.metadata },
      createdAt: Date.now(),
    }
    const ingestAttempt = ingestContextMessageSafely({
      channel: 'server',
      contextMessage,
      sourceLabel: getMetadataSourceLabel(event.metadata?.source) ?? event.source,
      details: event,
    })
    if (!ingestAttempt.ok)
      return undefined

    if (ingestAttempt.result) {
      if (event.data.lane === MINECRAFT_STATUS_LANE)
        appliedStatuses.set(ingestAttempt.result.sourceKey, event)
      contextObservability.recordLifecycle({
        phase: 'store-ingested',
        channel: 'server',
        sourceKey: ingestAttempt.result.sourceKey,
        strategy: contextMessage.strategy,
        lane: contextMessage.lane,
        contextId: contextMessage.contextId,
        eventId: contextMessage.id,
        mutation: ingestAttempt.result.mutation,
        textPreview: contextMessage.text,
        sourceLabel: getMetadataSourceLabel(event.metadata?.source) ?? event.source,
        details: {
          entryCount: ingestAttempt.result.entryCount,
          event,
        },
      })
    }
    return contextMessage
  }

  function forgetSource(sourceKey: string) {
    clearContextSource(sourceKey)
    appliedStatuses.delete(sourceKey)
  }

  /**
   * Clears each status that is still shown and whose registration is not in the registry. Another window can pass on the
   * status of a service that this window never saw registered, so no departure is reported for it.
   */
  function clearUnregisteredStatuses() {
    const registrations = [...serverChannelStore.getModuleRegistrations().values()]
    for (const [sourceKey, context] of Object.entries(situation.state.contexts)) {
      if (!statusContexts.has(context))
        continue
      const senderNames = statusContexts.get(context)
      if (!registrations.some(({ key, name }) => key === sourceKey && (senderNames?.includes(name) ?? true)))
        clearContextSource(sourceKey)
    }
  }

  // Without a connection nothing reports that a service left, and the registry is empty, so this clears every status. It
  // also runs while the bridge is stopped. The other contexts stay until the next registry shows which sources left,
  // because they are not sent again.
  serverChannelStore.onDisconnect(() => {
    clearUnregisteredStatuses()
    appliedStatuses.clear()
  })

  /**
   * Corrects the statuses in the situation after a time in which only the channel listened. A status that was applied
   * before stays as it is, because a later update of its source may have replaced it.
   *
   * A source left, and may have come back, when its registration has no status although one was applied on this
   * connection. An empty registry says nothing yet: the next snapshot follows, and the bridge listens to it.
   *
   * The other windows with a server channel got the statuses too, so nothing is sent to them.
   */
  function applyMissedStatuses() {
    const registrations = [...serverChannelStore.getModuleRegistrations().values()]
    if (registrations.length > 0)
      clearUnregisteredStatuses()
    const statuses = new Map(registrations.flatMap(({ key, status }) => status ? [[key, status]] : []))
    for (const key of appliedStatuses.keys()) {
      if (!statuses.has(key))
        forgetSource(key)
    }
    for (const [key, status] of statuses) {
      if (appliedStatuses.get(key) !== status)
        ingestServerContext(status)
    }
  }

  /**
   * Records one spoken notify reaction in this window's character store, which the devtools reactions list of this
   * window reads. Each notify id is recorded once; a reaction whose notify this window cannot name is dropped.
   */
  function recordSpokenSparkNotifyReaction(reaction: SpokenSparkNotifyReaction) {
    const id = reaction.id ?? characterOrchestratorStore.sparkNotifyIdOf(reaction.topicKey)
    if (!id || recordedSparkNotifyReactions.has(id))
      return
    recordedSparkNotifyReactions.add(id)
    const oldest = recordedSparkNotifyReactions.size > RECORDED_SPARK_NOTIFY_REACTIONS_MAX ? recordedSparkNotifyReactions.values().next().value : undefined
    if (oldest !== undefined)
      recordedSparkNotifyReactions.delete(oldest)
    characterStore.recordSparkNotifyReaction(id, reaction.text)
  }

  /**
   * Records a spoken notify reaction in this window and posts it to every other window. Character stores are not
   * synced, and the notify may have reached only another window, for example the devtools simulator's.
   */
  function shareSpokenSparkNotifyReaction(reaction: SpokenSparkNotifyReaction) {
    const id = reaction.id ?? characterOrchestratorStore.sparkNotifyIdOf(reaction.topicKey)
    const shared: SpokenSparkNotifyReaction = id ? { ...reaction, id } : reaction
    recordSpokenSparkNotifyReaction(shared)
    postSparkNotifyBridgeMessage({ type: 'reaction', ...shared })
  }

  // Only the leader's gate fires, so only the leader shares the reactions it starts.
  situation.onNotifySpoken(shareSpokenSparkNotifyReaction)

  function withStreamingCallPrompt(options: SparkNotifyReactionOptions, callPrompt: string): SparkNotifyReactionOptions {
    if (!callPrompt) {
      return options
    }

    return {
      ...options,
      messageOverride: {
        ...options.messageOverride,
        appendSystemInstructions: [
          ...(options.messageOverride?.appendSystemInstructions ?? []),
          callPrompt,
        ],
      },
    }
  }

  /**
   * Answers one widget reaction request through the character mind, so the reaction is spoken and stored like any
   * other reply, with the spoke-up cue in history. Only the leader serves; see `setSparkNotifyHostRole`.
   *
   * The request reaches the mind before the notify becomes a situation observation, so the gate never raises the
   * notify meanwhile. The mind holds the request until she and the user are quiet, and the model may decline. The
   * commands-only agent runs beside the turn when the notify is addressed beyond the character; a caller that forces a
   * spark command gets only that agent run and its fallback. The turn id is `spark:<id>`, the streaming-control turn id
   * that CALL handlers listen to. The caller's deadline is `options.timeoutMs` (a client forwards its performance
   * wait there), else {@link SPARK_NOTIFY_REACTION_TIMEOUT_MS}; the mind cancels a turn not spoken by then.
   *
   * Returns the spoken text with `spoken: true`, or the fallback text when the turn was declined, cancelled, dropped,
   * or failed, or when no mind could take it. A notify whose turn did not speak stays unaddressed, so she may raise it
   * on her own later.
   */
  async function performSparkNotifyReaction(options: SparkNotifyReactionOptions, identity?: { id?: string, eventId?: string }): Promise<{ spoken: boolean, reaction: string }> {
    const fallback = { spoken: false, reaction: options.fallbackResponseText ?? '' }
    const event: WebSocketEventOf<'spark:notify'> = {
      type: 'spark:notify',
      source: options.source ?? 'plugin-module-host',
      data: {
        id: identity?.id ?? nanoid(),
        eventId: identity?.eventId ?? nanoid(),
        lane: options.lane,
        kind: options.kind ?? 'ping',
        urgency: options.urgency ?? 'immediate',
        headline: options.headline,
        note: options.note,
        payload: options.payload,
        ttlMs: options.ttlMs,
        requiresAck: options.requiresAck,
        destinations: options.destinations?.length ? options.destinations : ['character'],
        metadata: options.metadata,
      },
    }

    const observation = notifyObservationFrom(event, Date.now())
    const topicKey = notifyTopicKey(observation.sourceKey, observation.eventId)

    try {
      // The headline is plugin input; one that is missing or blank leaves nothing to speak about.
      const note = observation.note ? `: ${observation.note}` : ''
      const requested = options.messageOverride?.replaceUserMessage?.trim() || (observation.headline ? `${observation.headline}${note}` : '')
      // Sent before the notify enters the situation, so the mind holds its topic from the gate from the start.
      // Only the character on stage speaks unasked, so a notify that names another one, or a deleted one, asks for no line.
      const reply = requested && !options.forceSparkCommandResponse && characterOrchestratorStore.isForStageCharacter(event)
        ? situation.requestVoice({
            turnId: `spark:${event.data.id}`,
            topicKey,
            topicText: requested,
            supplement: pluginInstructionsText(options.messageOverride?.appendSystemInstructions) || null,
            timeoutMs: options.timeoutMs ?? SPARK_NOTIFY_REACTION_TIMEOUT_MS,
          })
        : undefined
      // The orchestrator ingests the notify synchronously, then runs the commands-only agent when one is due.
      const commands = characterOrchestratorStore.handleSparkNotify(event, {
        forceSparkCommandResponse: options.forceSparkCommandResponse,
        messageOverride: options.messageOverride,
      })
      if (options.forceSparkCommandResponse) {
        await commands
        return fallback
      }
      void commands.catch(error => console.warn('[context-bridge] spark:notify commands failed', error))
      if (!reply)
        return fallback

      const result = await reply
      if (result.status !== 'spoken' || !result.text.trim())
        return fallback

      const reaction = result.text.trim()
      shareSpokenSparkNotifyReaction({ topicKey, id: event.data.id, text: reaction })
      return { spoken: true, reaction }
    }
    catch (error) {
      console.warn('[context-bridge] spark:notify handling failed; using fallback', error)
      return fallback
    }
  }

  async function handleSparkNotifyReactionLocal(options: SparkNotifyReactionOptions) {
    return (await performSparkNotifyReaction(options)).reaction
  }

  function setSparkNotifyHostRole(role: 'main' | 'client') {
    sparkNotifyHostRole.value = role
  }

  async function dispatchSparkNotifyReaction(options: SparkNotifyReactionOptions) {
    if (sparkNotifyHostRole.value === 'main') {
      return await handleSparkNotifyReactionLocal(options)
    }

    const requestId = nanoid()
    return await new Promise<string>((resolve) => {
      const timeout = setTimeout(() => {
        sparkNotifyBridgeWaiters.delete(requestId)
        resolve(options.fallbackResponseText)
      }, SPARK_NOTIFY_REACTION_TIMEOUT_MS)

      sparkNotifyBridgeWaiters.set(requestId, {
        resolve: ({ reaction }) => {
          clearTimeout(timeout)
          resolve(reaction || options.fallbackResponseText)
        },
        timeout,
      })

      postSparkNotifyBridgeMessage({
        type: 'request',
        requestId,
        fromInstanceId: sparkNotifyBridgeInstanceId,
        payload: options,
      })
    })
  }

  async function handleSparkNotifyPerformanceLocal(options: SparkNotifyReactionOptions): Promise<SparkNotifyPerformanceResult> {
    const calls = options.calls ?? []

    if (calls.length === 0) {
      const reaction = await handleSparkNotifyReactionLocal(options)
      return {
        type: 'completed',
        reaction,
      }
    }

    const sparkNotifyId = nanoid()
    const turn = streamingControl.beginTurn({ turnId: `spark:${sparkNotifyId}` })

    let latestReaction = ''
    let reactionPromise: Promise<string> | undefined
    let dispose: (() => void) | undefined

    const calledPromise = new Promise<SparkNotifyPerformanceResult>((resolve) => {
      const disposers = calls.map(call => turn.on(call.manifest, async (payload) => {
        await call.handler(payload)
        const reaction = await (reactionPromise ?? Promise.resolve(latestReaction || options.fallbackResponseText))
        resolve({
          type: 'called',
          name: call.manifest.name,
          payload,
          reaction,
        })
      }))
      dispose = () => {
        for (const item of disposers) {
          item()
        }
      }
    })

    reactionPromise = performSparkNotifyReaction(withStreamingCallPrompt(
      options,
      turn.renderManifestPrompt(),
    ), { id: sparkNotifyId })
      .then(({ spoken, reaction }) => {
        latestReaction = reaction
        // A spoken turn ends when its speech finishes. Nothing else ends the streaming turn of one that never spoke.
        if (!spoken)
          turn.complete()
        return reaction
      })
      .catch(() => {
        latestReaction = options.fallbackResponseText
        return options.fallbackResponseText
      })

    const turnDonePromise = turn.done.then(async (result): Promise<SparkNotifyPerformanceResult> => {
      const reaction = await (reactionPromise ?? Promise.resolve(latestReaction || options.fallbackResponseText))
      return {
        type: result.type === 'cancelled' ? 'cancelled' : 'completed',
        reaction: reaction || options.fallbackResponseText,
      }
    })

    const result = await Promise.race([calledPromise, turnDonePromise])
    dispose?.()
    return result
  }

  async function dispatchSparkNotifyPerformance(options: SparkNotifyReactionOptions): Promise<SparkNotifyPerformanceResult> {
    const calls = options.calls ?? []

    if (sparkNotifyHostRole.value === 'main') {
      return await handleSparkNotifyPerformanceLocal(options)
    }

    if (calls.length === 0) {
      const reaction = await dispatchSparkNotifyReaction(options)
      return {
        type: 'completed',
        reaction,
      }
    }

    const requestId = nanoid()
    return await new Promise<SparkNotifyPerformanceResult>((resolve) => {
      const timeout = setTimeout(() => {
        sparkNotifyBridgeWaiters.delete(requestId)
        resolve(createFallbackPerformanceResult(options, 'timeout'))
      }, Math.max(1, options.timeoutMs ?? SPARK_NOTIFY_REACTION_TIMEOUT_MS))

      sparkNotifyBridgeWaiters.set(requestId, {
        resolve: async ({ reaction, performance }) => {
          clearTimeout(timeout)
          if (performance?.type === 'called' && performance.name) {
            await findPerformanceCall(options, performance.name)?.handler(performance.payload)
          }

          resolve(performance ?? createFallbackPerformanceResult(options, 'completed', reaction))
        },
        timeout,
      })

      const { calls: _calls, timeoutMs: _timeoutMs, ...payload } = options
      postSparkNotifyBridgeMessage({
        type: 'request',
        requestId,
        fromInstanceId: sparkNotifyBridgeInstanceId,
        payload,
        performance: {
          callManifests: calls.map(call => call.manifest),
          timeoutMs: options.timeoutMs,
        },
      })
    })
  }

  function createFallbackPerformanceResult(
    options: SparkNotifyReactionOptions,
    type: Extract<SparkNotifyPerformanceResult['type'], 'completed' | 'timeout'>,
    reaction?: string,
  ): SparkNotifyPerformanceResult {
    return {
      type,
      reaction: reaction || options.fallbackResponseText,
    }
  }

  function findPerformanceCall(options: SparkNotifyReactionOptions, name: string) {
    return options.calls?.find(call => call.manifest.name === name)
  }

  function withContextBridgeLock<T>(key: string, callback: () => Promise<T>) {
    if (typeof navigator !== 'undefined' && 'locks' in navigator && typeof navigator.locks.request === 'function') {
      return navigator.locks.request(key, callback)
    }
    return callback()
  }

  async function withContextBridgeExclusiveLock<T>(key: string, callback: () => Promise<T>) {
    if (typeof navigator !== 'undefined' && 'locks' in navigator && typeof navigator.locks.request === 'function') {
      // BroadcastChannel delivers the same bridge request to every Stage window.
      // `ifAvailable` makes non-owning windows skip instead of queueing and replaying
      // the same spark reaction after the first window finishes.
      return await navigator.locks.request(key, { ifAvailable: true }, async (lock) => {
        if (!lock) {
          return undefined
        }
        return await callback()
      })
    }

    return await callback()
  }

  /**
   * Shows the chat streams that other renderers produce, and returns the cleanup of every listener that it adds.
   *
   * With `emitHooks`, this renderer also runs its chat hooks for a remote stream, so its plugins and speech react.
   * Only the full runtime sets it. A minimal window, such as the chat window, shows the text and runs no hooks.
   * `remoteContexts` marks the contexts of remote events, so the outgoing hooks do not send them back.
   */
  function watchRemoteStreams(channel: ReturnType<typeof createContextChannel>, options: { emitHooks: boolean, remoteContexts?: WeakSet<object> }) {
    const stopFailed = channel.onStreamFailed((turn) => {
      const guard = remoteStreams.get(turn.sessionId)
      if (guard?.turnId === turn.turnId)
        removeRemoteStream(guard)
    })
    const stopCancel = channel.onStreamCancel((command) => {
      const guard = remoteStreams.get(command.sessionId)
      if (guard?.turnId === command.turnId)
        removeRemoteStream(guard)
    })
    const stopIncomingStreamWatch = channel.onStream(async (event) => {
      if (event.context.sessionId !== event.sessionId)
        return
      options.remoteContexts?.add(event.context)
      try {
        const guard = remoteStreams.get(event.sessionId)
        if (guard && chatSession.getSessionGenerationValue(guard.sessionId) !== guard.generation)
          removeRemoteStream(guard)
        const current = guard?.turnId === event.context.turnId
          && chatSession.getSessionGenerationValue(guard.sessionId) === guard.generation
        switch (event.type) {
          case 'before-compose':
            if (options.emitHooks)
              await chatOrchestrator.emitBeforeMessageComposedHooks(event.message, event.context)
            break
          case 'after-compose':
            if (options.emitHooks)
              await chatOrchestrator.emitAfterMessageComposedHooks(event.message, event.context)
            break
          case 'before-send':
            remoteStreams.set(event.sessionId, {
              sessionId: event.sessionId,
              generation: chatSession.getSessionGenerationValue(event.sessionId),
              turnId: event.context.turnId,
              started: false,
              completed: false,
              refreshing: false,
            })
            presentRemoteStreamIfActive()
            if (options.emitHooks)
              await chatOrchestrator.emitBeforeSendHooks(event.message, event.context)
            break
          case 'after-send':
            if (options.emitHooks)
              await chatOrchestrator.emitAfterSendHooks(event.message, event.context)
            break
          case 'assistant-progress':
            if (!current || guard.completed)
              return
            guard.message = event.message
            presentRemoteStreamIfActive()
            break
          case 'token-literal':
            if (options.emitHooks && current && !guard.completed)
              await chatOrchestrator.emitTokenLiteralHooks(event.literal, event.context)
            break
          case 'token-special':
            if (options.emitHooks && current && !guard.completed)
              await chatOrchestrator.emitTokenSpecialHooks(event.special, event.context)
            break
          case 'stream-end':
            if (options.emitHooks && current)
              await chatOrchestrator.emitStreamEndHooks(event.context)
            break
          case 'assistant-end':
            if (!current)
              return
            {
              // `remoteStreams` is shallow, so a nested write does not notify its readers.
              // Replace the entry so that `liveRemoteStreamSessionId` sees the completion.
              const completed = { ...guard, completed: true }
              remoteStreams.set(guard.sessionId, completed)
              if (options.emitHooks)
                await chatOrchestrator.emitAssistantResponseEndHooks(event.message, event.context)
              if (completed.sessionId === chatSession.activeSessionId)
                await refreshCompletedRemoteStream(completed)
            }
            break
        }
      }
      catch (error) {
        const guard = remoteStreams.get(event.sessionId)
        if (guard?.turnId === event.context.turnId)
          removeRemoteStream(guard)
        console.error('Remote chat stream failed', error)
      }
      finally {
        options.remoteContexts?.delete(event.context)
      }
    })
    const stopActiveSessionWatch = watch(
      () => chatSession.activeSessionId,
      () => presentRemoteStreamIfActive(),
      { flush: 'sync' },
    )

    return [stopFailed, stopCancel, stopIncomingStreamWatch, stopActiveSessionWatch]
  }

  /**
   * Starts only the stream view of the context bridge.
   *
   * A minimal window does not run `initialize`, because the server channel and the plugin runtime belong to the full
   * runtime. A window that shows chat history still needs the live text of the renderer that runs the turn.
   * That renderer publishes the text on the context channel, which is a `BroadcastChannel` and sends no request.
   */
  async function initializeStreamView() {
    await mutex.acquire()

    try {
      if (initialized || streamViewInitialized)
        return

      contextChannel = createContextChannel()
      disposeHookFns.value.push(...watchRemoteStreams(contextChannel, { emitHooks: false }))
      streamViewInitialized = true
    }
    finally {
      mutex.release()
    }
  }

  /**
   * Starts the bridge for this window.
   *
   * @param options Bridge options.
   * @param options.consumerPriority Priority of this window's `chat-ingestion` consumer registration.
   * The runtime gives an input to the highest priority, and then to the earliest registration. An app with
   * several windows gives the window that runs the chat a higher priority, so a reconnect order does not move
   * external input to another window. Defaults to 0.
   */
  async function initialize(options?: { consumerPriority?: number }) {
    await mutex.acquire()

    try {
      if (initialized)
        return

      contextChannel = createContextChannel()

      const registerConsumers = () => {
        for (const consumerEvent of consumerRegistrationEvents) {
          serverChannelStore.send({
            type: 'module:consumer:register',
            data: {
              event: consumerEvent,
              mode: 'consumer-group',
              group: 'chat-ingestion',
              priority: options?.consumerPriority ?? 0,
            },
          })
        }
      }

      await serverChannelStore.ensureConnected()

      disposeHookFns.value.push(startMinecraftSensor())
      // `ensureConnected()` resolves at `module:authenticated`, before the
      // transport accepts sends. The runtime also keeps registrations per
      // connection. So register on each transport ready (#2305).
      disposeHookFns.value.push(serverChannelStore.onReady(registerConsumers))

      const remoteContexts = new WeakSet<object>()

      const stopContextUpdates = contextChannel.onContext((event) => {
        contextObservability.recordLifecycle({
          phase: 'broadcast-received',
          channel: 'broadcast',
          sourceKey: getEventSourceKey(event),
          strategy: event.strategy,
          lane: event.lane,
          contextId: event.contextId,
          eventId: event.id,
          textPreview: event.text,
          sourceLabel: getMetadataSourceLabel(event.metadata?.source),
          details: event,
        })
        const ingestAttempt = ingestContextMessageSafely({
          channel: 'broadcast',
          contextMessage: event,
          sourceLabel: getMetadataSourceLabel(event.metadata?.source),
          details: event,
        })
        if (ingestAttempt.ok && ingestAttempt.result) {
          contextObservability.recordLifecycle({
            phase: 'store-ingested',
            channel: 'broadcast',
            sourceKey: ingestAttempt.result.sourceKey,
            strategy: event.strategy,
            lane: event.lane,
            contextId: event.contextId,
            eventId: event.id,
            mutation: ingestAttempt.result.mutation,
            textPreview: event.text,
            sourceLabel: getMetadataSourceLabel(event.metadata?.source),
            details: {
              entryCount: ingestAttempt.result.entryCount,
              event,
            },
          })
        }
      })
      disposeHookFns.value.push(stopContextUpdates)

      disposeHookFns.value.push(getSpeechBusContext().on(voiceGenerationEnded, ({ body }) => {
        if (!body)
          return
        if (localProducedStreams.get(body.sessionId)?.turnId === body.turnId) {
          localProducedStreams.delete(body.sessionId)
          if (body.status !== 'finished')
            void contextChannel?.emitStreamFailed(body)
        }
      }))
      // `watchRemoteStreams` removes the remote stream of a cancel. This listener cancels the turn that this renderer runs.
      disposeHookFns.value.push(contextChannel.onStreamCancel(async (command) => {
        if (localProducedStreams.get(command.sessionId)?.turnId !== command.turnId)
          return
        localProducedStreams.delete(command.sessionId)
        await chatOrchestrator.cancelTurn(command)
      }))

      const { stop: stopSparkNotifyBridgeWatch } = watch(incomingSparkNotifyBridgeMessage, async (event) => {
        if (!event) {
          return
        }

        if (event.type === 'request') {
          if (sparkNotifyHostRole.value !== 'main' || event.fromInstanceId === sparkNotifyBridgeInstanceId) {
            return
          }

          await withContextBridgeExclusiveLock(`context-bridge:spark-notify:${event.requestId}`, async () => {
            const performance = event.performance?.callManifests.length
              ? await handleSparkNotifyPerformanceLocal({
                  ...event.payload,
                  calls: event.performance.callManifests.map(manifest => ({
                    manifest,
                    handler: async () => undefined,
                  })),
                  timeoutMs: event.performance.timeoutMs,
                })
              : undefined
            const reaction = performance?.reaction ?? await handleSparkNotifyReactionLocal(event.payload)
            postSparkNotifyBridgeMessage({
              type: 'response',
              requestId: event.requestId,
              toInstanceId: event.fromInstanceId,
              reaction,
              ...(performance ? { performance } : {}),
            })
          })
          return
        }

        if (event.type === 'reaction') {
          // Another window posted it; any page can post on this channel, so the fields are checked first.
          if (typeof event.topicKey === 'string' && typeof event.text === 'string' && (event.id === undefined || typeof event.id === 'string'))
            recordSpokenSparkNotifyReaction({ topicKey: event.topicKey, id: event.id, text: event.text })
          return
        }

        if (event.type === 'response') {
          if (event.toInstanceId !== sparkNotifyBridgeInstanceId) {
            return
          }

          const waiter = sparkNotifyBridgeWaiters.get(event.requestId)
          if (!waiter) {
            return
          }

          sparkNotifyBridgeWaiters.delete(event.requestId)
          await waiter.resolve({
            reaction: event.reaction,
            performance: event.performance,
          })
        }
      })
      disposeHookFns.value.push(stopSparkNotifyBridgeWatch)

      // A module that leaves takes its observations with it. One that only lost an old connection keeps them.
      disposeHookFns.value.push(followModuleRegistrations(serverChannelStore, ({ key, connections }) => {
        if (connections === 0)
          forgetSource(key)
      }, knownRegistrations).stop)
      disposeHookFns.value.push(serverChannelStore.onEvent('registry:modules:sync', clearUnregisteredStatuses))

      disposeHookFns.value.push(serverChannelStore.onContextUpdate((event) => {
        contextObservability.recordLifecycle({
          phase: 'server-received',
          channel: 'server',
          sourceKey: getEventSourceKey(event),
          strategy: event.data.strategy,
          lane: event.data.lane,
          contextId: event.data.contextId,
          eventId: event.data.id,
          textPreview: event.data.text,
          sourceLabel: getMetadataSourceLabel(event.metadata?.source) ?? event.source,
          details: event,
        })
        const contextMessage = ingestServerContext(event)
        if (!contextMessage)
          return

        void contextChannel?.emitContext(toRaw(contextMessage))
        contextObservability.recordLifecycle({
          phase: 'broadcast-posted',
          channel: 'broadcast',
          sourceKey: getEventSourceKey(contextMessage),
          strategy: contextMessage.strategy,
          lane: contextMessage.lane,
          contextId: contextMessage.contextId,
          eventId: contextMessage.id,
          textPreview: contextMessage.text,
          sourceLabel: getMetadataSourceLabel(event.metadata?.source) ?? event.source,
          details: contextMessage,
        })
      }))
      applyMissedStatuses()

      // Chat events reference images and recordings. A module reads their bytes here. Every stage window that holds
      // the channel answers, and the module keeps the first answer.
      disposeHookFns.value.push(serverChannelStore.onEvent('asset:get:request', async (event) => {
        const { ref } = event.data
        // A client can claim any `metadata.source`. The server names the sending connection, so only that is trusted.
        const sender = event.metadata.sender
        if (!sender?.modules.length) {
          console.warn('[context-bridge] Ignored an asset request from a connection that announced no module:', ref)
          return
        }
        console.info(`[context-bridge] Module ${sender.modules.join(', ')} (peer ${sender.peerId}) requested ${ref}`)

        const answer = await readChatAsset(ref).then(
          async (record) => {
            if (record.blob.size > MAX_CHAT_ASSET_BYTES)
              throw new ChatAssetTooLargeError(record.blob.size)
            return { ref, mimeType: record.mimeType, data: encodeBase64(new Uint8Array(await record.blob.arrayBuffer())) }
          },
        ).catch((error: unknown) => ({ ref, error: errorMessageFrom(error) ?? 'Could not read the asset' }))
        serverChannelStore.send({
          type: 'asset:get:response',
          data: answer,
          metadata: { event: { parentId: event.metadata.event.id } },
          route: { destinations: [`peer:${sender.peerId}`] },
        })
      }))

      // `input:text:voice` carries the transcript of speech that a module recognized, for example in a Discord voice
      // channel. It follows the path of `input:text`, and the turn keeps the event type, so the turn is a voice turn.
      async function ingestTextInput(event: TextInputEvent) {
        const {
          textRaw,
          overrides,
          contextUpdates,
        } = event.data
        const text = event.type === 'input:text:voice' ? event.data.transcription : event.data.text

        let messageText = text

        if (overrides?.messagePrefix) {
          messageText = `${overrides.messagePrefix}${text}`
        }

        // TODO(@nekomeowww): This only guard for input:text events handling and doesn't cover the entire ingestion
        // process. Another critical path of spark:notify is affected too, I think for better future development
        // experience, we should discover and find either a leader election or distributed lock solution to
        // coordinate the modules that handles context bridge ingestion across multiple windows/tabs.
        //
        // Background behind this, as server-sdk is in fact integrated in every Stage Web window/tab, each
        // window/tab has its own connection & chat orchestrator instance, when multiple windows/tabs are open,
        // each of them will receive the same input:text event and process ingestion independently, causing
        // duplicated messages handling and output:* events emission.
        //
        // We don't have ability to control how many windows/tabs the user will open (sometimes) user will forget
        // to close the extra windows/tabs, so we need a way to coordinate the ingestion processing to
        // ensure only one window/tab is handling the ingestion at a time.
        //
        // SharedWorker solution was considered but it's completely disabled in Chromium based Android browsers
        // (which is a big portion of mobile Stage Web users as stage-ui serves as the unified / universal
        // api wrapper for most of the shared logic across Web, Pocket, and Tamagotchi).
        //
        // Read more here:
        // - https://chromestatus.com/feature/6265472244514816
        // - https://developer.mozilla.org/en-US/docs/Web/API/SharedWorker
        // - https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API
        await withContextBridgeLock('context-bridge:event:input:text', async () => {
          try {
            const targetSessionId = overrides?.binding
              ? await chatSession.ensureBoundSession(overrides.binding)
              : overrides?.sessionId ?? chatSession.activeSessionId

            const normalizedContextUpdates = contextUpdates?.map((update) => {
              const id = update.id ?? nanoid()
              const contextId = update.contextId ?? id
              return {
                ...update,
                id,
                contextId,
              }
            })
            const acceptedContextUpdates: typeof normalizedContextUpdates = normalizedContextUpdates ? [] : undefined

            if (normalizedContextUpdates?.length) {
              const createdAt = Date.now()
              for (const update of normalizedContextUpdates) {
                contextObservability.recordLifecycle({
                  phase: 'input-context-update',
                  channel: 'input',
                  strategy: update.strategy,
                  lane: update.lane,
                  contextId: update.contextId,
                  eventId: update.id,
                  textPreview: update.text,
                  sourceLabel: getMetadataSourceLabel(event.metadata?.source) ?? event.source,
                  details: {
                    inputType: event.type,
                    update,
                  },
                })
                const contextMessage: ContextMessage = {
                  ...update,
                  metadata: { ...update.metadata, ...event.metadata },
                  createdAt,
                }
                // Only she reads the situation. In every other session the updates go with the message alone.
                if (!chatSession.isStageSession(targetSessionId)) {
                  acceptedContextUpdates?.push(update)
                  continue
                }
                const ingestAttempt = ingestContextMessageSafely({
                  channel: 'input',
                  contextMessage,
                  characterId: runtimeConfig.resolveStageCharacter()?.characterId,
                  sourceLabel: getMetadataSourceLabel(event.metadata?.source) ?? event.source,
                  details: {
                    inputType: event.type,
                    update: contextMessage,
                  },
                })
                if (!ingestAttempt.ok)
                  continue

                acceptedContextUpdates?.push(update)

                if (ingestAttempt.result) {
                  contextObservability.recordLifecycle({
                    phase: 'store-ingested',
                    channel: 'input',
                    sourceKey: ingestAttempt.result.sourceKey,
                    strategy: contextMessage.strategy,
                    lane: contextMessage.lane,
                    contextId: contextMessage.contextId,
                    eventId: contextMessage.id,
                    mutation: ingestAttempt.result.mutation,
                    textPreview: contextMessage.text,
                    sourceLabel: getMetadataSourceLabel(event.metadata?.source) ?? event.source,
                    details: {
                      entryCount: ingestAttempt.result.entryCount,
                      inputType: event.type,
                      update: contextMessage,
                    },
                  })
                }
              }
            }

            // The reply uses the chat model of the character of the target session, so the gate reads the same source.
            // An input for a session without a usable chat model gets no reply.
            if (!chatOrchestrator.chatReadyFor(targetSessionId))
              return
            const consciousness = (runtimeConfig.resolveForSession(targetSessionId) ?? runtimeConfig.resolveAccountDefaults()).consciousness
            await chatOrchestrator.send({
              sessionId: targetSessionId,
              text: messageText,
              // No temperature here: a value would be a request override that outranks the session character's
              // card. The chat store resolves it from the card, then from the Consciousness setting.
              topP: consciousness.topP,
              input: event.type === 'input:text:voice'
                ? {
                    type: 'input:text:voice',
                    data: {
                      ...event.data,
                      contextUpdates: acceptedContextUpdates,
                    },
                  }
                : {
                    type: 'input:text',
                    data: {
                      ...event.data,
                      text,
                      textRaw,
                      overrides,
                      contextUpdates: acceptedContextUpdates,
                    },
                  },
            })
          }
          catch (err) {
            console.error('Error ingesting text input via context bridge:', err)
          }
        })
      }

      disposeHookFns.value.push(
        serverChannelStore.onEvent('input:text', ingestTextInput),
        serverChannelStore.onEvent('input:text:voice', ingestTextInput),
      )

      disposeHookFns.value.push(
        chatOrchestrator.onBeforeMessageComposed(async (message, context) => {
          if (remoteContexts.has(context))
            return

          await contextChannel?.emitStream({ type: 'before-compose', message, sessionId: context.sessionId, context: structuredClone(normalizeContextSnapshot(context)) })
        }),
        chatOrchestrator.onAfterMessageComposed(async (message, context) => {
          if (remoteContexts.has(context))
            return

          await contextChannel?.emitStream({ type: 'after-compose', message, sessionId: context.sessionId, context: structuredClone(normalizeContextSnapshot(context)) })
        }),
        chatOrchestrator.onBeforeSend(async (message, context) => {
          if (remoteContexts.has(context))
            return

          const sessionId = context.sessionId
          const snapshot = structuredClone(normalizeContextSnapshot(context))
          localProducedStreams.set(sessionId, { sessionId, turnId: context.turnId, context: snapshot })
          await contextChannel?.emitStream({ type: 'before-send', message, sessionId, context: snapshot })
          // A view learns of the stream from `before-send`, so the reply so far follows it at once, and the view shows the waiting reply.
          emitLocalProgress()
        }),
        watch(() => chatStream.activeTurns, emitLocalProgress),
        chatOrchestrator.onAfterSend(async (message, context) => {
          if (remoteContexts.has(context))
            return

          const sessionId = context.sessionId
          await contextChannel?.emitStream({ type: 'after-send', message, sessionId, context: structuredClone(normalizeContextSnapshot(context)) })
          if (localProducedStreams.get(sessionId)?.turnId === context.turnId)
            localProducedStreams.delete(sessionId)
        }),
        chatOrchestrator.onTokenLiteral(async (literal, context) => {
          if (remoteContexts.has(context))
            return

          await contextChannel?.emitStream({ type: 'token-literal', literal, sessionId: context.sessionId, context: structuredClone(normalizeContextSnapshot(context)) })
        }),
        chatOrchestrator.onTokenSpecial(async (special, context) => {
          if (remoteContexts.has(context))
            return

          await contextChannel?.emitStream({ type: 'token-special', special, sessionId: context.sessionId, context: structuredClone(normalizeContextSnapshot(context)) })
        }),
        chatOrchestrator.onStreamEnd(async (context) => {
          if (remoteContexts.has(context))
            return

          await contextChannel?.emitStream({ type: 'stream-end', sessionId: context.sessionId, context: structuredClone(normalizeContextSnapshot(context)) })
        }),
        chatOrchestrator.onAssistantResponseEnd(async (message, context) => {
          if (remoteContexts.has(context))
            return

          await contextChannel?.emitStream({ type: 'assistant-end', message, sessionId: context.sessionId, context: structuredClone(normalizeContextSnapshot(context)) })
        }),

        chatOrchestrator.onAssistantMessage(async (message, _messageText, context) => {
          // The stored user message of the turn holds its images and recordings as asset references.
          const userMessage = chatSession.getSessionMessagesIfLoaded(context.sessionId)?.find(item => item.id === context.turnId)
          const attachments = chatEventAttachmentsOf(userMessage)
          serverChannelStore.send({
            type: 'output:gen-ai:chat:message',
            data: {
              ...context.input?.data,
              message,
              'stage-web': false,
              'stage-tamagotchi': true,
              'gen-ai:chat': {
                message: context.message as UserMessage,
                composedMessage: toWireMessages(context.composedMessage),
                contexts: context.contexts,
                input: context.input,
                ...(attachments.length ? { attachments } : {}),
              },
            },
          })
        }),

        chatOrchestrator.onChatTurnComplete(async (chat, context) => {
          serverChannelStore.send({
            type: 'output:gen-ai:chat:complete',
            data: {
              ...context.input?.data,
              'message': chat.output,
              // TODO: tool calls should be captured properly
              'toolCalls': [],
              'stage-web': false,
              'stage-tamagotchi': true,
              // TODO: Properly calculate usage data
              'usage': {
                promptTokens: 0,
                completionTokens: 0,
                totalTokens: 0,
                source: 'estimate-based',
              },
              'gen-ai:chat': {
                message: context.message as UserMessage,
                composedMessage: toWireMessages(context.composedMessage),
                contexts: context.contexts,
                input: context.input,
              },
            },
          })
        }),
      )

      disposeHookFns.value.push(...watchRemoteStreams(contextChannel, { emitHooks: true, remoteContexts }))
      initialized = true
    }
    catch (error) {
      for (const fn of disposeHookFns.value)
        fn()
      disposeHookFns.value = []
      contextChannel?.dispose(error)
      contextChannel = undefined
      throw error
    }
    finally {
      mutex.release()
    }
  }

  async function dispose() {
    await mutex.acquire()

    try {
      if (!initialized && !streamViewInitialized)
        return

      // Only `initialize` registers consumers. The stream view has no server channel.
      for (const consumerEvent of initialized ? consumerRegistrationEvents : []) {
        serverChannelStore.send({
          type: 'module:consumer:unregister',
          data: {
            event: consumerEvent,
            mode: 'consumer-group',
            group: 'chat-ingestion',
          },
        })
      }

      for (const fn of disposeHookFns.value) {
        fn()
      }

      contextChannel?.dispose(new Error('Context bridge disposed'))
      contextChannel = undefined

      initialized = false
      streamViewInitialized = false
      remoteStreams.clear()
      localProducedStreams.clear()

      for (const [requestId, waiter] of sparkNotifyBridgeWaiters) {
        if (waiter.timeout)
          clearTimeout(waiter.timeout)
        sparkNotifyBridgeWaiters.delete(requestId)
      }
    }
    finally {
      mutex.release()
    }

    disposeHookFns.value = []
  }

  return {
    initialize,
    initializeStreamView,
    dispose,
    dispatchSparkNotifyReaction,
    dispatchSparkNotifyPerformance,
    isReceivingRemoteStream,
    liveRemoteStreamSessionId,
    remoteStreamSessionId,
    cancelRemoteStream,
    setSparkNotifyHostRole,
  }
})
