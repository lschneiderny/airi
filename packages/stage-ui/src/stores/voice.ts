import type { BeginSpeechInput, SpeechInputAttempt, SpeechOutput, SpeechStream, TurnRef, VoicePluginHandle, VoiceResponse } from '@proj-airi/core-agent'
import type { AudioPlayback, AudioWindow } from '@proj-airi/pipelines-audio'

import type { SpeakerCandidate } from '../libs/voice/speaker-evidence-plugin'
import type { VoiceActivityOptions } from '../libs/voice/voice-activity-plugin'
import type { VoiceHostSnapshot } from '../services/speech/bus'
import type { ChatToolReference } from '../types/chat'
import type { SpeechStopHost } from '../workers/speech-stop/speech-stop'

import { defineInvokeHandler } from '@moeru/eventa'
import { errorMessageFrom } from '@moeru/std'
import { DEFAULT_SPEECH_THRESHOLD, turnKey } from '@proj-airi/core-agent'
import { observeLevel } from '@proj-airi/pipelines-audio'
import { VoiceIdKeys } from '@proj-airi/trace-kit/voice'
import { nanoid } from 'nanoid'
import { defineStore, storeToRefs } from 'pinia'
import { computed, onScopeDispose, shallowRef, watch } from 'vue'

import { useVoiceController } from '../composables/audio/voice-controller'
import { traceSpeechOutput } from '../composables/speech-output-trace'
import { LOCAL_AGENT_ACTOR } from '../composables/use-trace'
import { useVoiceDrafts } from '../composables/voice-drafts'
import { useVoiceEndJudge } from '../composables/voice-end-judge'
import { createVoiceInputTracer } from '../composables/voice-input-trace'
import { useVoiceRephrase } from '../composables/voice-rephrase'
import { onPageHide } from '../libs/page-hide'
import { createSpeakerEvidencePlugin, NO_SPEAKER_CANDIDATES } from '../libs/voice/speaker-evidence-plugin'
import { createSpeechOutputLevelPlugin } from '../libs/voice/speech-output-level-plugin'
import { createVoiceActivityPlugin } from '../libs/voice/voice-activity-plugin'
import { createVoiceEndJudgePlugin } from '../libs/voice/voice-end-judge-plugin'
import { createVoiceRephrasePlugin } from '../libs/voice/voice-rephrase-plugin'
import { getSpeechBusContext, speechInputUserSpeakingChangedEvent, speechOutputLevel, voiceGenerationEnded, voiceHostLockName, voiceInputCommand, voiceInputLevel, voiceLevelMonitor, voiceRequestSnapshot, voiceRequestTurns, voiceSnapshotChanged, voiceTurnsChanged } from '../services/speech/bus'
import { hostSpeechStop } from '../workers/speech-stop/speech-stop'
import { SileroVad } from '../workers/vad/silero-vad'
import { useLlmStreamingControlStore } from './ai/chat-llm/streaming-control'
import { useAudioContext, useSpeakingStore } from './audio'
import { useChatStore } from './chat'
import { useChatSessionStore } from './chat/session-store'
import { startsInputOnSpeech, useHearingStore } from './modules/hearing'
import { useSpeechStore } from './modules/speech'
import { useSettingsAudioDevice } from './settings/audio-device'
import { useSpeakerTrackerStore } from './speaker-tracker'
import { useVoiceCaptureLeaseStore } from './voice-capture-lease'
import { useVoiceMessagesStore } from './voice-messages'
import { useVoiceprintStore } from './voiceprint'
import { useWakeWordDetectionStore } from './wake-word-detection'

/** The longest time a chat model rewrite can delay a voice submission. */
const VOICE_REPHRASE_TIMEOUT_MS = 10_000

/**
 * Silence that ends a speech input.
 *
 * - `pauseMs`: a pause this long can end a finished message. Without the end judge, it is the silence limit.
 * - `graceMs`: with the end judge, the silence limit grows by this much, so a speaker can stop to think.
 *   The judge ends a finished message at the pause, so only an unfinished or unjudged message waits for the grace.
 */
const VOICE_END_SILENCE = { pauseMs: 1200, graceMs: 3000 } as const

/** Application wiring owns presentation and durable chat adapters. The controller owns voice lifecycles. */
export const useVoiceStore = defineStore('voice', () => {
  const devices = useSettingsAudioDevice()
  const hearing = useHearingStore()
  const speechSettings = useSpeechStore()
  const chat = useChatStore()
  const sessions = useChatSessionStore()
  const voiceMessages = useVoiceMessagesStore()
  const captureLease = useVoiceCaptureLeaseStore()
  const speaking = useSpeakingStore()
  const streamingControl = useLlmStreamingControlStore()
  const wakeWordDetection = useWakeWordDetectionStore()
  const voiceprints = useVoiceprintStore()
  const speakerTracker = useSpeakerTrackerStore()
  const { stream: microphoneStream, enabled: microphoneEnabled, error: microphoneError } = storeToRefs(devices)
  /** The application tool selection for spoken turns. Without a connection, spoken turns send no tools. */
  let requestTools: (() => readonly ChatToolReference[]) | undefined
  /**
   * A voice call is foreground continuous listening that the user started from a chat control.
   * While it runs, speech starts an input in every Hearing input mode, and every spoken input is sent at once, so no
   * draft waits for review. `useVoiceListening` reads `callActive` to start and stop listening.
   */
  const callActive = shallowRef(false)
  /** A muted call keeps the microphone open but starts no input, so unmuting is immediate and asks for nothing. */
  const callMuted = shallowRef(false)
  /**
   * Inputs that began during a call, keyed by attempt ID. A call input is sent at once even when it submits after the
   * call ended, for example a sentence that was still being rephrased at the hang-up. A draft would have no surface.
   * Submission removes the entry.
   */
  const callInputs = new Set<string>()
  const { drafts, frontDraftId, acceptSpeech, sendDraft, discardDraft, editDraft, selectDraft } = useVoiceDrafts(
    report,
    () => requestTools?.(),
    (submission) => {
      const fromCall = callInputs.delete(submission.submissionId)
      return hearing.autoSendEnabled || fromCall || callActive.value
    },
    submission => (callInputs.has(submission.submissionId) || callActive.value) ? 'voice_call' : 'voice_dictation',
  )
  const activeTurns = shallowRef<readonly TurnRef[]>([])
  /** Each response until its playback drained. `notice` marks one that does not answer the owner; see {@link getResponse}. */
  const responses = new Map<string, { response: VoiceResponse, notice: boolean, speech?: SpeechStream }>()
  const audioContext = useAudioContext()
  /**
   * The trace and the Stop signal of each open response turn. Both leave after the response drains, is cancelled, or
   * fails to open.
   */
  const speechOutputs = new Map<string, { trace: ReturnType<typeof traceSpeechOutput>, userStop: AbortController }>()
  let output: ((turn: TurnRef, userStop: AbortSignal) => SpeechOutput) | undefined
  /** Answers Stop speaking requests while an output host is connected. */
  let speechStop: SpeechStopHost | undefined
  /** Identifies the current output connection in snapshots; see {@link VoiceHostSnapshot.hostId}. */
  let hostId: string | undefined
  /** The Web Lock that the current output connection holds; see {@link VoiceHostSnapshot.lock}. */
  let hostLock: string | undefined
  /** The plugins of continuous listening: voice activity detection, and speaker recognition. */
  let listening: VoicePluginHandle[] | undefined
  let detectorOptions: Pick<VoiceActivityOptions, 'detectWakeWord' | 'acceptSpeech'> = {}
  const inputRequests = new Map<string, SpeechInputAttempt>()
  /**
   * Inputs that a composer began, keyed by attempt ID. Submission stores the final text here instead of creating a draft.
   * The `end` command returns the text and removes the entry. A settled attempt removes it too.
   */
  const composerInputs = new Map<string, string | undefined>()
  let presentedInput: { requestId: string, attempt: SpeechInputAttempt } | undefined

  const inputTracer = createVoiceInputTracer({
    speechThreshold: DEFAULT_SPEECH_THRESHOLD,
    speakerLabel: speakerId => voiceprints.records.find(record => record.id === speakerId)?.label,
  })
  const { controller, state, snapshot: transcript, error } = useVoiceController({
    // The recognition span belongs to its input, which can still finalize after the next input began.
    transcriber: ({ inputId, sessionId }) => hearing.createTranscriber(undefined, { ids: { [VoiceIdKeys.Input]: inputId, [VoiceIdKeys.Conversation]: sessionId } }),
    speech: (turn) => {
      if (!output)
        throw new Error('Voice output host is not connected')

      const userStop = new AbortController()
      const trace = traceSpeechOutput(turn, LOCAL_AGENT_ACTOR, output(turn, userStop.signal), async audio => audioContext.audioContext.decodeAudioData(await audio.arrayBuffer()))
      speechOutputs.set(turnKey(turn), { trace, userStop })
      return trace.output
    },
    submit: async (submission, signal) => {
      if (!composerInputs.has(submission.submissionId))
        return acceptSpeech(submission, signal)

      // The composer owns this text as its own draft. No voice draft or message is created.
      composerInputs.set(submission.submissionId, submission.text)
      return { status: 'drafted', draftId: submission.submissionId }
    },
    recordInterruption: async (event) => {
      const { groupId, played, status } = event.playback
      const errorMessage = event.playback.status === 'failed' ? errorMessageFrom(event.playback.error) : undefined
      return chat.receiveInterruption({ ...event, playback: { groupId, played, status, ...(errorMessage ? { errorMessage } : {}) } })
    },
    onError: event => report(event.error),
  })
  const { rephrase } = useVoiceRephrase()
  controller.use(
    createVoiceRephrasePlugin({ enabled: () => hearing.rephraseEnabled, rephrase, timeoutMs: VOICE_REPHRASE_TIMEOUT_MS }),
    { onError: event => report(event.error) },
  )
  // Motion that follows the voice, for example the MAGIC speaking profile, reads this level in every window.
  controller.use(
    createSpeechOutputLevelPlugin({ onLevel: level => getSpeechBusContext().emit(speechOutputLevel, { level }) }),
    { onError: event => report(event.error) },
  )
  const { judge } = useVoiceEndJudge()
  controller.use(
    createVoiceEndJudgePlugin({ enabled: () => hearing.endJudgeEnabled, judge, pauseMs: VOICE_END_SILENCE.pauseMs }),
    { grants: ['input-control'], onError: event => report(event.error) },
  )

  function report(cause: unknown) {
    error.value = errorMessageFrom(cause) ?? 'Voice operation failed'

    console.error('[voice]', cause)
  }

  controller.onInput((attempt) => {
    presentedInput = { requestId: attempt.id, attempt }
    if (callActive.value)
      callInputs.add(attempt.id)
    // An input that settles without a submission, for example a cancelled one, does not stay in the call set.
    void attempt.done.finally(() => queueMicrotask(() => callInputs.delete(attempt.id)))
    // A control begins with `control`, and the voice activity rule begins with `speech` or `wake-word`.
    // An input that another caller began without a cause is traced as speech.
    const cause = attempt.cause === 'control' || attempt.cause === 'wake-word' ? attempt.cause : 'speech'
    // Only an input that a wake began takes the wake span, so a wake that started nothing cannot join a later input.
    inputTracer.start(attempt, cause, cause === 'wake-word' ? wakeWordDetection.claimWakeSpan() : undefined)
  })

  function publishSnapshot() {
    if (!output)
      return

    const snapshot: VoiceHostSnapshot = {
      connected: true,
      hostId,
      ...(hostLock ? { lock: hostLock } : {}),
      microphone: { enabled: devices.listening, ready: !!devices.stream, error: devices.error },
      wakeWords: { preparation: wakeWordDetection.preparation, ...(wakeWordDetection.error ? { error: wakeWordDetection.error } : {}) },
      drafts: drafts.value.map(draft => ({ ...draft })),
      frontDraftId: frontDraftId.value,
      error: error.value,
      ...(presentedInput
        ? { input: {
            requestId: presentedInput.requestId,
            sessionId: presentedInput.attempt.sessionId,
            phase: presentedInput.attempt.state.phase,
            text: transcript.value?.corrected.text ?? '',
            segments: (transcript.value?.corrected.segments ?? []).map(segment => ({ id: segment.id, text: segment.text, final: segment.final })),
          } }
        : {}),
    }

    getSpeechBusContext().emit(voiceSnapshotChanged, snapshot)
  }

  watch([state, transcript, frontDraftId, error, microphoneStream, microphoneEnabled, microphoneError, () => wakeWordDetection.preparation, () => wakeWordDetection.error], publishSnapshot)
  watch(drafts, publishSnapshot, { deep: true })

  /**
   * Whether the user is speaking: true while voice input is capturing. An unsent voice draft does not count,
   * so a draft left unsent does not hold the character in `listening`. The stage resolves the
   * character's `listening` mode from it. With voice input off, no input captures, so it stays false.
   * Changes also cross windows on the speech bus.
   */
  const userSpeaking = computed(() => state.value?.phase === 'capturing')
  watch(userSpeaking, speaking => getSpeechBusContext().emit(speechInputUserSpeakingChangedEvent, { speaking }))

  // The host cancels dictation as well as continuous input. Remote snapshots trigger only local runtime cleanup.
  watch(() => hearing.enabled, (enabled) => {
    error.value = undefined
    if (enabled)
      return
    void stopListening()
    presentedInput = undefined
    publishSnapshot()
  }, { flush: 'sync' })

  function beginInput(options: BeginSpeechInput) {
    error.value = undefined
    return controller.beginInput(options)
  }

  /**
   * Begins an input that a control ends. Returns nothing while another window holds a capture lease, while the
   * microphone switch is off, or while a call is muted, because a muted call must not send speech.
   */
  function beginManual(sessionId: string) {
    if (!hearing.enabled || captureLease.held || devices.off || (callActive.value && callMuted.value))
      return undefined
    return beginInput({ sessionId, interruptTurns: activeTurns.value.filter(turn => turn.sessionId === sessionId), start: { kind: 'after-silence' }, cause: 'control' })
  }

  function endInput() {
    return controller.activeInput?.end()
  }

  function cancelInput() {
    controller.activeInput?.cancel('Input cancelled by user')
  }

  function updateActiveTurns() {
    activeTurns.value = [...responses.values()].filter(entry => !entry.response.closed).map(entry => entry.response.turn)
    if (output)
      getSpeechBusContext().emit(voiceTurnsChanged, activeTurns.value.map(turn => ({ ...turn })))
  }

  /**
   * Returns the voice reply of a turn, and opens it on the first call.
   * A reply to the owner stops the older replies of its session, and the replies of every session that did not answer
   * the owner. A notice reply plays after the older replies of its session.
   */
  function getResponse(turn: TurnRef, options: { notice?: boolean, recorded?: boolean } = {}) {
    const key = turnKey(turn)
    const existing = responses.get(key)
    if (existing)
      return existing

    // A newer message of the owner makes an older reply of the session stale, so that reply stops.
    // A notice, for example about finished background work, does not answer the owner, so it waits instead.
    // What a character says unasked also gives way to the owner's message to another character, so the reply to that
    // message never plays over it.
    const notice = options.notice ?? false
    const older = [...responses.values()]
      .filter(other => !other.response.closed && (other.response.turn.sessionId === turn.sessionId || (!notice && other.notice)))
      .map(other => other.response.turn)

    let response: VoiceResponse
    try {
      response = controller.openResponse(turn, { ...(notice ? { after: older } : {}), ...(options.recorded === false ? { recorded: false } : {}) })
    }
    catch (error) {
      endSpeechOutput(key)
      throw error
    }

    const entry: { response: VoiceResponse, notice: boolean, speech?: SpeechStream } = { response, notice }
    responses.set(key, entry)
    response.signal.addEventListener('abort', () => {
      streamingControl.cancelTurn(turn.turnId)
      // A response that no chat turn holds has nothing to cancel in the chat.
      if (options.recorded !== false)
        void chat.cancelTurn(turn).catch(report)
      // A cancelled response still fades its playback. finish() shares that drain, so playback spans end first.
      void response.finish().catch(report).finally(() => endSpeechOutput(key))
      updateActiveTurns()
    }, { once: true })

    if (older.length && !notice)
      void interrupt(older, 'newer-turn').done.catch(report)

    updateActiveTurns()
    return entry
  }

  function endSpeechOutput(key: string) {
    speechOutputs.get(key)?.trace.end()
    speechOutputs.delete(key)
  }

  /**
   * Starts the speech of a turn. `notice` plays it after the replies that the session plays now. `recorded: false` marks
   * a response that no chat turn holds, for example the line of a card, so its interruption only stops the playback.
   */
  function startResponse(turn: TurnRef, options: { notice?: boolean, recorded?: boolean } = {}) {
    const entry = getResponse(turn, options)
    entry.speech ??= entry.response.openSpeech({ purpose: 'answer' })
  }

  function getSpeech(turn: TurnRef) {
    return responses.get(turnKey(turn))?.speech
  }

  async function finishResponse(turn: TurnRef) {
    const key = turnKey(turn)
    const entry = responses.get(key)
    if (!entry)
      return

    const result = await entry.response.finish()
    streamingControl.completeTurn(turn.turnId)
    responses.delete(key)
    endSpeechOutput(key)
    updateActiveTurns()

    return result
  }

  /**
   * Publishes the microphone level while a voice message records, a speech input captures, or a control monitors the level.
   * A device change or the end of capture stops the current observation. The returned function stops publication.
   */
  function publishInputLevel() {
    let observation: AbortController | undefined
    /**
     * A control shows a level meter. It turns off when the newest request expires.
     * The meter reads the level only while the microphone preference holds the input open. A user can hover the meter
     * without intent to speak, so the meter alone must not open the microphone. While the input is closed, no level arrives.
     */
    const monitoring = shallowRef(false)
    let monitorTimer: ReturnType<typeof setTimeout> | undefined
    const stopMonitor = getSpeechBusContext().on(voiceLevelMonitor, ({ body }) => {
      if (!body)
        return
      clearTimeout(monitorTimer)
      const remaining = body.until - Date.now()
      monitoring.value = remaining > 0
      if (remaining > 0)
        monitorTimer = setTimeout(() => monitoring.value = false, remaining)
    })
    const stop = watch(
      [() => voiceMessages.isRecording || state.value?.phase === 'capturing' || (monitoring.value && devices.heldOpen), () => devices.input],
      ([capturing, input]) => {
        observation?.abort('Voice capture changed')
        observation = undefined
        if (!capturing)
          return

        const current = new AbortController()
        observation = current
        observeLevel(input, current.signal, level => getSpeechBusContext().emit(voiceInputLevel, { level }))
      },
      { immediate: true },
    )

    return () => {
      stop()
      stopMonitor()
      clearTimeout(monitorTimer)
      observation?.abort('Voice output host detached')
    }
  }

  function interrupt(turns: readonly TurnRef[], cause: string) {
    return controller.interrupt({ turns, cause })
  }

  /**
   * The application supplies the tools that its user granted to new turns, so a spoken turn reaches the same tools
   * as a typed one. The returned function disconnects this source only.
   */
  function connectTools(source: () => readonly ChatToolReference[]) {
    requestTools = source
    return () => {
      if (requestTools === source)
        requestTools = undefined
    }
  }

  let speechNodeCount = 0

  /**
   * Connects a Web Audio node, for example a lip sync worklet, to the played speech until the returned function runs.
   *
   * The connection is an output plugin, so it follows a replaced playback and survives until its owner leaves.
   */
  function connectSpeechNode(node: AudioNode): () => void {
    speechNodeCount += 1
    const handle = controller.use({
      name: `speech-node:${speechNodeCount}`,
      setup(scope) {
        scope.output.connect?.(node)
        return undefined
      },
    }, { onError: event => report(event.error) })
    return () => void handle.dispose()
  }

  /**
   * Hands the stop worker the gate of `turn`'s playback, so a Stop speaking request withdraws it on the audio thread
   * before the page takes the stop. Without a connected output host the port is closed.
   */
  function openSpeechGate(turn: TurnRef, port: MessagePort) {
    if (speechStop)
      speechStop.openGate(turn, port)
    else
      port.close()
  }

  /**
   * The mounted scene supplies its browser output. Detachment stops only this host's responses.
   *
   * `playback` is the playback that the outputs of `factory` use. Output plugins observe it and connect nodes to it.
   *
   * The `userStop` signal that `factory` receives aborts when the host accepts a Stop of the user for that turn. It does
   * not abort for a turn that ended by itself or that a newer message interrupted. The playback stops after it, and a
   * clip that was already audible can still report its start then.
   *
   * The host also detaches when its page hides, for example on a reload, so other windows learn at once that it is
   * gone and ask its successor instead. A host that ends without detaching, because its window crashed or was killed,
   * still releases the Web Lock that it holds while connected, and other windows watch that lock.
   */
  function connectOutput(factory: (turn: TurnRef, userStop: AbortSignal) => SpeechOutput, playback?: AudioPlayback<AudioNode>) {
    if (output)
      throw new Error('Voice output host is already connected')

    output = factory
    const connectionId = nanoid()
    hostId = connectionId
    let detached = false
    const released = Promise.withResolvers<void>()
    const lock = voiceHostLockName(connectionId)
    navigator.locks.request(lock, () => {
      if (detached)
        return
      // Snapshots name the lock only once it is held, so no window can take it as a sign that the host is gone.
      hostLock = lock
      publishSnapshot()
      return released.promise
    }).catch(report)
    controller.replacePlayback(playback)
    const context = getSpeechBusContext()
    const stops = [
      // Disabling speech stops each response's playback and speech. The response stays open for text generation and tools.
      watch(() => speechSettings.enabled, (enabled) => {
        if (enabled)
          return
        for (const { response, speech } of responses.values()) {
          void response.playback.stop({ fadeMs: 0 }).catch(report)
          speech?.cancel('Speech is disabled')
        }
      }, { flush: 'sync' }),
      // A deleted chat goes silent: what it says now and what waits to play. The end of a cancelled generation stops a
      // reply that is still written, but no generation holds the line of a card or a reply that only plays on.
      watch(() => Object.keys(sessions.sessionMetas), (_, before) => {
        for (const { response } of responses.values()) {
          const { sessionId } = response.turn
          if (before.includes(sessionId) && !sessions.sessionMetas[sessionId])
            response.cancel('Chat deleted')
        }
      }, { flush: 'sync' }),
      voiceMessages.connect(),
      // The microphone switch ends every input, also dictation in a composer. The input is cancelled, not submitted,
      // because the user turned the microphone off and did not finish speaking.
      // The watcher is synchronous, so the input ends before the device store closes the microphone.
      watch(() => devices.off, (off) => {
        if (off)
          controller.activeInput?.cancel('The microphone is turned off')
      }, { flush: 'sync' }),
      captureLease.connect(),
      // Automatic inputs stop at the `enabled` check of the voice activity plugin. Manual inputs do not, so end them here.
      watch(() => captureLease.held, (held) => {
        if (held)
          controller.activeInput?.cancel('Another window holds the microphone')
      }),
      // The microphone switch ends every input, also dictation in a composer. The input is cancelled, not submitted,
      // because the user turned the microphone off and did not finish speaking.
      // The watcher is synchronous, so the input ends before the device store closes the microphone.
      watch(() => devices.off, (off) => {
        if (off)
          controller.activeInput?.cancel('The microphone is turned off')
      }, { flush: 'sync' }),
      publishInputLevel(),
      context.on(voiceGenerationEnded, ({ body }) => {
        if (!body)
          return
        const entry = responses.get(turnKey(body))
        if (body.status !== 'finished')
          entry?.response.cancel(`Generation ${body.status}`)

        void finishResponse(body).catch(report)
      }),
      context.on(voiceRequestSnapshot, publishSnapshot),
      defineInvokeHandler(context, voiceInputCommand, async (command) => {
        switch (command.type) {
          case 'begin': {
            if (inputRequests.has(command.requestId))
              return { status: 'closed' }

            const attempt = beginManual(command.sessionId)
            if (!attempt)
              return { status: 'closed' }
            inputRequests.set(command.requestId, attempt)
            if (command.target === 'composer')
              composerInputs.set(attempt.id, undefined)
            void attempt.done.then((outcome) => {
              if (inputRequests.get(command.requestId) === attempt)
                inputRequests.delete(command.requestId)
              // A drafted composer input keeps its text until `end` reads it. Other outcomes have no text to return.
              if (outcome.status !== 'drafted')
                composerInputs.delete(attempt.id)
            })
            presentedInput = { requestId: command.requestId, attempt }
            publishSnapshot()

            break
          }
          case 'end': {
            const attempt = inputRequests.get(command.requestId)
            if (!attempt)
              return { status: 'closed' }

            await attempt.end()
            if (!composerInputs.has(attempt.id))
              break

            const text = composerInputs.get(attempt.id)
            composerInputs.delete(attempt.id)
            publishSnapshot()
            return { status: 'accepted', ...(text ? { text } : {}) }
          }
          case 'cancel': {
            const attempt = inputRequests.get(command.requestId)
            if (!attempt)
              return { status: 'closed' }

            attempt.cancel('Input control cancelled')
            break
          }
          case 'cancel-presented': {
            // The request ID binds the command to the input that the control showed, not to a later one.
            if (presentedInput?.requestId !== command.requestId)
              return { status: 'closed' }

            presentedInput.attempt.cancel('Input dismissed')
            break
          }
          case 'edit-draft': {
            if (!editDraft(command.draftId, command.text))
              return { status: 'closed' }
            break
          }
          case 'send-draft':
            await sendDraft(command.draftId)
            break
          case 'discard-draft':
            if (!discardDraft(command.draftId))
              return { status: 'closed' }
            break
          case 'select-draft': {
            if (!selectDraft(command.draftId))
              return { status: 'closed' }
            break
          }
        }
        publishSnapshot()
        return { status: 'accepted' }
      }),
      context.on(voiceRequestTurns, () => context.emit(voiceTurnsChanged, activeTurns.value.map(turn => ({ ...turn })))),
    ]
    speechStop = hostSpeechStop({
      turns: activeTurns,
      interrupt: async (turns, cause, userStop) => {
        if (userStop) {
          for (const turn of turns) {
            const key = turnKey(turn)
            // The stop worker chose the turns earlier, so one of them can have ended since then.
            if (responses.get(key)?.response.closed === false)
              speechOutputs.get(key)?.userStop.abort()
          }
        }
        const { status } = await interrupt(turns, cause).done
        // A host that detached meanwhile stopped the responses itself, and on a page that unloads it could not record
        // the interruption. A failed receipt would fail the caller's send, so it rejects instead, and the caller asks
        // the next host (see useSpeechOutputControlStore).
        if (detached)
          throw new Error('Voice output host detached')
        return { status }
      },
    })
    stops.push(speechStop.stop)

    updateActiveTurns()
    publishSnapshot()

    // An interruption that the host is recording fails once the synced runtime is gone, and `detached` must be set by
    // then, so the host sends no failed receipt for it. onPageHide releases hosts before the runtime closes.
    const stopPageHide = onPageHide('release-host', detach)

    function detach() {
      if (detached)
        return
      detached = true
      stopPageHide()
      stops.forEach(stop => stop())
      speechStop = undefined
      output = undefined
      hostId = undefined
      hostLock = undefined
      controller.replacePlayback(undefined)
      for (const entry of responses.values())
        entry.response.cancel('Voice output host detached')
      responses.clear()
      for (const attempt of inputRequests.values())
        attempt?.cancel('Voice host detached')

      inputRequests.clear()
      updateActiveTurns()
      context.emit(voiceTurnsChanged, [])
      context.emit(voiceSnapshotChanged, { connected: false, drafts: drafts.value.map(draft => ({ ...draft })) })
      released.resolve()
    }

    return detach
  }

  function startListening(options: Pick<VoiceActivityOptions, 'detectWakeWord' | 'acceptSpeech'> = detectorOptions) {
    if (listening)
      return

    detectorOptions = options
    const model = new SileroVad()
    // Inputs while the host listens share one transcription provider, so a local model loads once and now.
    const releaseTranscription = hearing.holdTranscriptionProvider()
    // The built-in KWS detection runs unless the host supplies its own adapter.
    // It returns no wake until the device catalog has an active pronunciation and the model is ready.
    const wakeWords = options.detectWakeWord ? undefined : wakeWordDetection.start({ resolveTarget: resolveWakeTarget, onError: report })
    // Speaker recognition only measures. It reads the VAD results, so it counts only the speech of each input.
    const speakerEvidence = createSpeakerEvidencePlugin({
      enabled: () => hearing.speakerRecognitionEnabled && speakerTracker.preparation === 'ready',
      compare: compareVoiceprints,
      input: () => controller.activeInput,
      update: (update) => {
        const result = controller.updateSpeakerEvidence(update.inputId, { range: update.range, value: update.value })
        inputTracer.speakerEvidence(update, result)
      },
    })
    const plugin = createVoiceActivityPlugin({
      // The input tracer records the same threshold, so the trace draws the score that begins speech.
      threshold: DEFAULT_SPEECH_THRESHOLD,
      detect: async (window, signal) => {
        const probability = await model.score(window, signal)
        inputTracer.window(window.channels, probability)
        return probability
      },
      onActivity: (activity) => {
        inputTracer.activity(activity)
        speakerEvidence.noteActivity(activity)
      },
      // A muted call reports no wake, so a wake word cannot start a session or a trace while the user is muted.
      detectWakeWord: muteWakes(options.detectWakeWord ?? wakeWords?.detect),
      // A capture lease, for example a voiceprint enrollment, records speech that can contain a wake word. It must not start an input.
      // A muted call also stops here, which cancels the speech that it was capturing.
      enabled: () => !voiceMessages.isRecording && !captureLease.held && (!callActive.value || !callMuted.value),
      silenceMs: () => hearing.endJudgeEnabled ? VOICE_END_SILENCE.pauseMs + VOICE_END_SILENCE.graceMs : VOICE_END_SILENCE.pauseMs,
      // Automatic barge-in requires platform echo cancellation or an external echo classifier.
      acceptSpeech: options.acceptSpeech ?? (async () => !speaking.nowSpeaking || devices.source.echoCancellation),
      // Wake word mode returns no target, so VAD alone cannot start an input. A wake supplies its own target.
      // A call starts an input on speech in every input mode.
      target: () => sessions.activeSessionId && hearing.configured && (callActive.value || startsInputOnSpeech(hearing.inputMode))
        ? { sessionId: sessions.activeSessionId, interruptTurns: activeTurns.value.filter(turn => turn.sessionId === sessions.activeSessionId) }
        : undefined,
    })

    listening = [
      controller.use({ ...plugin, setup(scope) {
        plugin.setup(scope)
        scope.onDispose(() => {
          wakeWords?.stop()
          releaseTranscription()
          return model.close()
        })
        return undefined
      } }, { grants: ['input-control', 'cancel-input'], onError: event => report(event.error) }),
      controller.use({ ...speakerEvidence, setup(scope) {
        speakerEvidence.setup(scope)
        // The tracker Worker holds the voiceprint model, so it runs only while the host listens with speaker recognition on.
        const stopTracker = watch(() => hearing.speakerRecognitionEnabled && voiceprints.matching.length > 0, (active) => {
          if (active)
            void speakerTracker.acquire().catch(report)
          else
            speakerTracker.release()
        }, { immediate: true })
        scope.onDispose(() => {
          stopTracker()
          speakerTracker.release()
        })
        return undefined
      } }, { onError: event => report(event.error) }),
    ]
  }

  /**
   * Compares one window with the enabled voiceprints for speaker recognition.
   * A failed comparison reports the error and releases the tracker, so a broken Worker does not fail every window.
   * The window then has no score. Turning speaker recognition off and on, or listening again, loads the tracker again.
   */
  async function compareVoiceprints(window: AudioWindow): Promise<readonly SpeakerCandidate[]> {
    try {
      return await speakerTracker.compare(window)
    }
    catch (cause) {
      report(cause)
      speakerTracker.release()
      return NO_SPEAKER_CANDIDATES
    }
  }

  /** A KWS adapter calls this only after the device's pronunciation catalog selects a character. */
  async function resolveWakeTarget(characterId: string, signal: AbortSignal) {
    signal.throwIfAborted()
    const sessionId = await sessions.ensureCharacterSession(characterId)
    signal.throwIfAborted()

    return { sessionId, interruptTurns: activeTurns.value.filter(turn => turn.sessionId === sessionId) }
  }

  function muteWakes(detect: VoiceActivityOptions['detectWakeWord']): VoiceActivityOptions['detectWakeWord'] {
    if (!detect)
      return undefined
    return async (window, signal, activity) => callActive.value && callMuted.value ? undefined : detect(window, signal, activity)
  }

  /**
   * Starts a voice call. `useVoiceListening` then starts listening if it does not run already.
   * A second call while one runs does nothing.
   */
  function startCall() {
    callMuted.value = false
    callActive.value = true
  }

  /** Ends the call and cancels speech that it was capturing. A reply that AIRI is speaking continues. */
  function endCall() {
    if (!callActive.value)
      return
    callActive.value = false
    callMuted.value = false
    cancelInput()
  }

  /**
   * Muting cancels the speech that is captured now, also an input that a control began, because the voice activity rule
   * cancels only the inputs that it began.
   */
  function setCallMuted(muted: boolean) {
    if (!callActive.value)
      return
    callMuted.value = muted
    if (muted)
      controller.activeInput?.cancel('The call is muted')
  }

  /** Disposing the plugins ends their observations, which releases the microphone if nothing else uses it. */
  async function stopListening() {
    const previous = listening
    listening = undefined
    cancelInput()
    if (previous)
      await Promise.all(previous.map(handle => handle.dispose()))
  }

  onScopeDispose(() => {
    void stopListening()
  })

  return { controller, state, transcript, error, drafts, userSpeaking, activeTurns, callActive, callMuted, startCall, endCall, setCallMuted, beginInput, beginManual, endInput, cancelInput, sendDraft, discardDraft, startResponse, getSpeech, finishResponse, interrupt, connectOutput, openSpeechGate, connectSpeechNode, connectTools, startListening, stopListening, resolveWakeTarget }
})
