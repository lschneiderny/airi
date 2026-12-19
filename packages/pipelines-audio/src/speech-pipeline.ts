import type { Eventa } from '@moeru/eventa'

import type { SpeechPipelineEventName } from './eventa'
import type { TimelineClock } from './timeline'
import type {
  IntentHandle,
  IntentOptions,
  LoggerLike,
  PlaybackItem,
  SpeechPipelineEvents,
  TextSegment,
  TextToken,
  TtsRequest,
  TtsResult,
} from './types'

import { createContext } from '@moeru/eventa'
import { createPushStream } from '@proj-airi/stream-kit'

import { speechPipelineEventMap } from './eventa'
import { createPriorityResolver } from './priority'
import { createTtsSegmentStream } from './processors/tts-chunker'
import { speechPauseSeconds } from './speech-pause'
import { createTimeline } from './timeline'

export interface SpeechPipelineOptions<TAudio> {
  tts: (request: TtsRequest, signal: AbortSignal) => Promise<TAudio | null>
  /**
   * Maximum number of concurrent TTS generation tasks. Default is 4. Must be at least 1.
   *
   * @default 4
   */
  ttsMaxConcurrent?: number
  playback: {
    /**
     * Hands a clip to the playback as soon as its audio is ready, before the clip ahead of it ends, so the playback can
     * place it right after that clip on its own clock: no gap waits on a JavaScript callback. The playback plays the
     * clips of an intent in the order they are scheduled, each `pauseBeforeMs` after the end of the one before it, and
     * reports each start and end through the listeners below.
     */
    schedule: (item: PlaybackItem<TAudio>) => void
    stopAll: (reason: string) => void
    stopByIntent: (intentId: string, reason: string) => void
    stopByOwner: (ownerId: string, reason: string) => void
    onStart: (listener: (event: { item: PlaybackItem<TAudio>, startedAt: number }) => void) => void
    onEnd: (listener: (event: { item: PlaybackItem<TAudio>, endedAt: number }) => void) => void
    onInterrupt: (listener: (event: { item: PlaybackItem<TAudio>, reason: string, interruptedAt: number }) => void) => void
    onReject: (listener: (event: { item: PlaybackItem<TAudio>, reason: string }) => void) => void
  }
  logger?: LoggerLike
  priority?: ReturnType<typeof createPriorityResolver>
  /**
   * Clock of the ordered speech track. A special that follows a BREAK or DELAY waits on it for that pause. A clip after
   * the pause carries it as `pauseBeforeMs` instead, so the playback times it on its own clock.
   *
   * @default the wall clock (`Date.now` and `setTimeout`)
   */
  clock?: TimelineClock
  /**
   * Splits the token stream into TTS segments.
   *
   * @default the TTS chunker with `stripAsciiFaces`, so ASCII faces are never spoken in any conversation register
   */
  segmenter?: (tokens: ReadableStream<TextToken>, meta: { streamId: string, intentId: string, turnId?: string }) => ReadableStream<TextSegment>
}

interface IntentState {
  turnId?: string
  intentId: string
  streamId: string
  priority: number
  ownerId?: string
  behavior: 'queue' | 'interrupt' | 'replace'
  createdAt: number
  controller: AbortController
  stream: ReadableStream<TextToken>
  closeStream: () => void
  canceled: boolean
}

/** One output slot whose synthesis settled. */
interface CompletedOutput<TAudio> {
  result: TtsResult<TAudio> | null
  /**
   * The segment that keeps its place in order when the slot has no audio: its special still fires,
   * and display text that has nothing to speak is still shown.
   */
  silent: TextSegment | null
  /** The segment's display text, when it differs from the synthesized text. */
  displayText?: string
}

function createId(prefix: string) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
}

export function createSpeechPipeline<TAudio>(options: SpeechPipelineOptions<TAudio>) {
  const logger = options.logger ?? console
  const priorityResolver = options.priority ?? createPriorityResolver()
  const segmenter = options.segmenter ?? ((tokens, meta) => createTtsSegmentStream(tokens, meta, { stripAsciiFaces: true }))
  const ttsMaxConcurrent = Math.max(1, options.ttsMaxConcurrent ?? 4)
  const context = createContext()
  const timeline = createTimeline({ clock: options.clock })

  const intents = new Map<string, IntentState>()
  const pending: IntentState[] = []
  let activeIntent: IntentState | null = null
  const playbackWaiters = new Map<string, () => void>()
  /** How many clips were handed to the playback before each clip that has not ended yet. */
  const scheduledBefore = new Map<string, number>()
  let scheduledCount = 0
  /**
   * Specials and display text queued after the audio, in order, each with the number of clips handed over before it
   * was queued. A clip that starts delivers every one queued before it was handed over that has not fired yet.
   */
  const beforeClips: { intentId: string, clips: number, fire: () => void }[] = []

  /** Returns `deliver` wrapped to run once; it also runs right before the next clip of `intent` starts. */
  function beforeNextClip(intent: IntentState, deliver: () => void) {
    const entry = {
      intentId: intent.intentId,
      clips: scheduledCount,
      fire: () => {
        const index = beforeClips.indexOf(entry)
        if (index < 0)
          return
        beforeClips.splice(index, 1)
        deliver()
      },
    }
    beforeClips.push(entry)
    return entry.fire
  }

  function resolvePlayback(itemId: string) {
    const resolve = playbackWaiters.get(itemId)
    if (!resolve)
      return

    playbackWaiters.delete(itemId)
    scheduledBefore.delete(itemId)
    resolve()
  }

  options.playback.onStart((event) => {
    const before = scheduledBefore.get(event.item.id)
    if (before !== undefined)
      beforeClips.filter(entry => entry.intentId === event.item.intentId && entry.clips <= before).forEach(entry => entry.fire())
    context.emit(speechPipelineEventMap.onPlaybackStart, event)
  })
  options.playback.onEnd((event) => {
    context.emit(speechPipelineEventMap.onPlaybackEnd, event)
    resolvePlayback(event.item.id)
  })
  options.playback.onInterrupt((event) => {
    context.emit(speechPipelineEventMap.onPlaybackInterrupt, event)
    resolvePlayback(event.item.id)
  })
  options.playback.onReject((event) => {
    context.emit(speechPipelineEventMap.onPlaybackReject, event)
    resolvePlayback(event.item.id)
  })

  function waitForPlayback(item: PlaybackItem<TAudio>) {
    return new Promise<void>((resolve) => {
      playbackWaiters.set(item.id, resolve)
      scheduledBefore.set(item.id, scheduledCount++)
      try {
        options.playback.schedule(item)
      }
      catch (err) {
        playbackWaiters.delete(item.id)
        scheduledBefore.delete(item.id)
        logger.warn('Playback schedule failed:', err)
        resolve()
      }
    })
  }

  function enqueueIntent(intent: IntentState) {
    pending.push(intent)
  }

  function pickNextIntent() {
    if (pending.length === 0)
      return null
    pending.sort((a, b) => (b.priority - a.priority) || (a.createdAt - b.createdAt))
    return pending.shift() ?? null
  }

  async function runIntent(intent: IntentState) {
    activeIntent = intent
    context.emit(speechPipelineEventMap.onIntentStart, intent.intentId)
    if (intent.turnId)
      context.emit(speechPipelineEventMap.onTurnStart, intent.turnId)

    const tokenStream = intent.stream
    const segmentStream = segmenter(tokenStream, { streamId: intent.streamId, intentId: intent.intentId, turnId: intent.turnId })
    // Every segment takes one output slot in arrival order. A slot completes when its synthesis
    // settles, or at once for a special-only segment. Completed slots enter the timeline strictly in
    // slot order, so a special plays after the clip before it and before the clip after it.
    const completedOutputs = new Map<number, CompletedOutput<TAudio>>()
    const inFlightTasks = new Set<Promise<void>>()
    let nextRequestSequence = 0
    let nextOutputSlot = 0
    let nextSlotToSchedule = 0
    // Display text with nothing to speak follows the voice. After a clip it is shown at its place in
    // order. Before the first clip it waits here and joins that clip's text. An intent without any audio
    // shows no speech text at all, so its faces are dropped too.
    let audible = false
    let displayTextBeforeFirstClip: string[] = []

    /**
     * The speech track after the last clip handed to the playback: `tail` settles once that clip ended and every
     * special after it fired, and `pauseMs` is the BREAK and DELAY pause written since, which the next clip waits
     * after that end. A clip is handed over as soon as it is ready, so the playback can play it right after the one
     * before it; specials follow the audio on `tail`.
     */
    let tail: Promise<void> = Promise.resolve()
    let pauseMs = 0
    /** How much of `pauseMs` the specials queued since the last clip already wait for on the track clock. */
    let waitedMs = 0
    /** Whether a clip of this intent reached the playback. Before one did, a pause has no clip end to count from. */
    let handed = false

    /** Waits `ms` on the track clock. Cancelling the intent ends the wait at once. */
    async function pause(ms: number, clock: TimelineClock) {
      const { signal } = intent.controller
      if (ms === 0 || signal.aborted)
        return

      const aborted = Promise.withResolvers<void>()
      const onAbort = () => aborted.resolve()
      signal.addEventListener('abort', onAbort, { once: true })
      try {
        await Promise.race([clock.sleep(ms), aborted.promise])
      }
      finally {
        signal.removeEventListener('abort', onAbort)
      }
    }

    /**
     * Queues `deliver` after the audio before it: once the clip before it ended and `waitMs` of pause passed, or at once
     * when the next clip starts, whichever comes first. It runs once, never after the intent was cancelled.
     */
    function afterAudio(ended: Promise<void>, waitMs: number, clock: TimelineClock, deliver: () => void) {
      const fired = Promise.withResolvers<void>()
      const fire = beforeNextClip(intent, () => {
        fired.resolve()
        if (!intent.canceled && !intent.controller.signal.aborted)
          deliver()
      })
      // A next clip that starts first ends the wait, so the track does not hold the rest of the pause.
      tail = Promise.all([tail, ended]).then(() => Promise.race([pause(waitMs, clock), fired.promise])).then(fire)
    }

    /** Delivers a segment without audio at its place in order: its display text when `showDisplayText`, then its special. */
    function enqueueSilent(segment: TextSegment, showDisplayText: boolean) {
      timeline.enqueue({
        id: `silent:${segment.segmentId}`,
        track: 'speech',
        async run({ clock }) {
          if (intent.canceled || intent.controller.signal.aborted)
            return

          // Before the first clip the pause runs here, on the track clock, while that clip is still synthesized.
          if (!handed) {
            if (showDisplayText)
              context.emit(speechPipelineEventMap.onDisplayText, segment)
            if (segment.special)
              context.emit(speechPipelineEventMap.onSpecial, segment)
            await pause(speechPauseSeconds(segment.special) * 1000, clock)
            return
          }

          afterAudio(Promise.resolve(), pauseMs - waitedMs, clock, () => {
            if (showDisplayText)
              context.emit(speechPipelineEventMap.onDisplayText, segment)
            if (segment.special)
              context.emit(speechPipelineEventMap.onSpecial, segment)
          })
          waitedMs = pauseMs
          pauseMs += speechPauseSeconds(segment.special) * 1000
        },
      })
    }

    function enqueuePlayback(item: PlaybackItem<TAudio>) {
      timeline.enqueue({
        id: `playback:${item.id}`,
        track: 'speech',
        run({ clock }) {
          if (intent.canceled || intent.controller.signal.aborted)
            return

          const ended = waitForPlayback(pauseMs > 0 ? { ...item, pauseBeforeMs: pauseMs } : item)
          pauseMs = 0
          waitedMs = 0
          handed = true
          const { special } = item
          if (!special) {
            tail = Promise.all([tail, ended]).then(() => {})
            return
          }

          afterAudio(ended, 0, clock, () => context.emit(speechPipelineEventMap.onSpecial, {
            turnId: item.turnId,
            streamId: item.streamId,
            intentId: item.intentId,
            segmentId: item.segmentId,
            text: item.text,
            sentenceIndex: item.sentenceIndex,
            sentenceStart: item.sentenceStart,
            special,
            reason: 'special',
            createdAt: item.createdAt,
          }))
          pauseMs += speechPauseSeconds(special) * 1000
        },
      })
    }

    function completeOutput(slot: number, output: CompletedOutput<TAudio>) {
      completedOutputs.set(slot, output)

      while (completedOutputs.has(nextSlotToSchedule)) {
        const { result: completedRequest, silent, displayText } = completedOutputs.get(nextSlotToSchedule)!
        completedOutputs.delete(nextSlotToSchedule)

        if (completedRequest) {
          const text = [...displayTextBeforeFirstClip, displayText ?? completedRequest.text].join(' ')
          displayTextBeforeFirstClip = []
          audible = true
          enqueuePlayback({
            id: createId('playback'),
            turnId: completedRequest.turnId,
            streamId: completedRequest.streamId,
            intentId: completedRequest.intentId,
            segmentId: completedRequest.segmentId,
            sequence: completedRequest.sequence,
            ownerId: intent.ownerId,
            priority: intent.priority,
            text,
            sentenceIndex: completedRequest.sentenceIndex,
            sentenceStart: completedRequest.sentenceStart,
            special: completedRequest.special,
            audio: completedRequest.audio,
            createdAt: Date.now(),
          })
        }
        // A segment without audio (failed, empty, or muted) still delivers its special at its place in order.
        else if (silent) {
          const displayOnlyText = silent.text === '' ? silent.displayText : undefined
          if (displayOnlyText !== undefined && !audible)
            displayTextBeforeFirstClip.push(displayOnlyText)

          const showDisplayText = displayOnlyText !== undefined && audible
          if (silent.special || showDisplayText)
            enqueueSilent(silent, showDisplayText)
        }

        nextSlotToSchedule += 1
      }
    }

    function createTtsTask(request: TtsRequest, slot: number, silent: TextSegment | null, displayText: string | undefined) {
      const task = (async () => {
        let audio: TAudio | null = null
        try {
          audio = await options.tts(request, intent.controller.signal)
        }
        catch (err) {
          logger.warn('TTS generation failed:', err)
          if (intent.controller.signal.aborted)
            return
        }

        if (intent.controller.signal.aborted) {
          completeOutput(slot, { result: null, silent: null })
          return
        }

        if (!audio) {
          completeOutput(slot, { result: null, silent })
          return
        }

        const ttsResult: TtsResult<TAudio> = {
          turnId: request.turnId,
          streamId: request.streamId,
          intentId: request.intentId,
          segmentId: request.segmentId,
          sequence: request.sequence,
          text: request.text,
          sentenceIndex: request.sentenceIndex,
          sentenceStart: request.sentenceStart,
          special: request.special,
          audio,
          createdAt: Date.now(),
        }

        context.emit(speechPipelineEventMap.onTtsResult, ttsResult)
        // The playback item carries the special and emits it after the clip ends.
        completeOutput(slot, { result: ttsResult, silent: null, displayText })
      })()
        .finally(() => {
          inFlightTasks.delete(task)
        })

      inFlightTasks.add(task)
      return task
    }

    try {
      const reader = segmentStream.getReader()

      while (true) {
        while (!intent.controller.signal.aborted && inFlightTasks.size >= ttsMaxConcurrent) {
          await Promise.race(inFlightTasks)
        }

        const { value, done } = await reader.read()
        if (done)
          break
        if (!value)
          continue
        if (intent.canceled || intent.controller.signal.aborted) {
          await reader.cancel()
          break
        }

        context.emit(speechPipelineEventMap.onSegment, value)

        // Nothing to synthesize: a special without text, a segment whose only text was ASCII faces, or both.
        if (value.text === '' && (value.special || value.displayText !== undefined)) {
          completeOutput(nextOutputSlot++, { result: null, silent: value })
          continue
        }

        const request: TtsRequest = {
          turnId: value.turnId,
          streamId: value.streamId,
          intentId: value.intentId,
          segmentId: value.segmentId,
          sequence: nextRequestSequence++,
          text: value.text,
          sentenceIndex: value.sentenceIndex,
          sentenceStart: value.sentenceStart,
          special: value.special,
          reason: value.reason,
          priority: intent.priority,
          createdAt: Date.now(),
        }

        context.emit(speechPipelineEventMap.onTtsRequest, request)
        createTtsTask(request, nextOutputSlot++, value.special ? value : null, value.displayText)
      }

      await Promise.allSettled(inFlightTasks)
      await timeline.flush('speech')
      await tail
      await pause(pauseMs - waitedMs, timeline.clock)
      reader.releaseLock()
    }
    catch (err) {
      logger.warn('Speech pipeline intent failed:', err)
    }
    finally {
      if (intent.canceled) {
        context.emit(speechPipelineEventMap.onIntentCancel, { intentId: intent.intentId, reason: intent.controller.signal.reason?.toString() })
        if (intent.turnId)
          context.emit(speechPipelineEventMap.onTurnCancel, { turnId: intent.turnId, reason: intent.controller.signal.reason?.toString() })
      }
      else {
        context.emit(speechPipelineEventMap.onIntentEnd, intent.intentId)
        if (intent.turnId)
          context.emit(speechPipelineEventMap.onTurnEnd, intent.turnId)
      }

      intents.delete(intent.intentId)
      if (activeIntent?.intentId === intent.intentId)
        activeIntent = null

      if (!activeIntent) {
        const next = pickNextIntent()
        if (next)
          void runIntent(next)
      }
    }
  }

  function openIntent(optionsInput?: IntentOptions): IntentHandle {
    const intentId = optionsInput?.intentId ?? createId('intent')
    const turnId = optionsInput?.turnId
    const streamId = optionsInput?.streamId ?? createId('stream')
    const priority = priorityResolver.resolve(optionsInput?.priority)
    const behavior = optionsInput?.behavior ?? 'queue'
    const ownerId = optionsInput?.ownerId

    const controller = new AbortController()
    const { stream, write, close } = createPushStream<TextToken>()
    let sequence = 0

    const intent: IntentState = {
      turnId,
      intentId,
      streamId,
      priority,
      ownerId,
      behavior,
      createdAt: Date.now(),
      controller,
      stream,
      closeStream: close,
      canceled: false,
    }

    intents.set(intentId, intent)

    const handle: IntentHandle = {
      turnId,
      intentId,
      streamId,
      priority,
      ownerId,
      stream,
      writeLiteral(text: string) {
        if (intent.canceled)
          return
        write({
          type: 'literal',
          value: text,
          turnId,
          streamId,
          intentId,
          sequence: sequence++,
          createdAt: Date.now(),
        })
      },
      writeSpecial(special: string) {
        if (intent.canceled)
          return
        write({
          type: 'special',
          value: special,
          turnId,
          streamId,
          intentId,
          sequence: sequence++,
          createdAt: Date.now(),
        })
      },
      writeFlush() {
        if (intent.canceled)
          return
        write({
          type: 'flush',
          turnId,
          streamId,
          intentId,
          sequence: sequence++,
          createdAt: Date.now(),
        })
      },
      end() {
        close()
      },
      cancel(reason?: string) {
        cancelIntent(intentId, reason)
      },
    }

    if (!activeIntent) {
      void runIntent(intent)
      return handle
    }

    if (behavior === 'replace') {
      cancelIntent(activeIntent.intentId, 'replace')
      void runIntent(intent)
      return handle
    }

    if (behavior === 'interrupt' && intent.priority >= activeIntent.priority) {
      cancelIntent(activeIntent.intentId, 'interrupt')
      void runIntent(intent)
      return handle
    }

    enqueueIntent(intent)
    return handle
  }

  function cancelIntent(intentId: string, reason?: string) {
    const intent = intents.get(intentId)
    if (!intent)
      return
    intent.canceled = true
    intent.controller.abort(reason ?? 'canceled')
    intent.closeStream()

    if (activeIntent?.intentId === intentId) {
      options.playback.stopByIntent(intentId, reason ?? 'canceled')
      return
    }

    const index = pending.findIndex(item => item.intentId === intentId)
    if (index >= 0)
      pending.splice(index, 1)
  }

  function interrupt(reason: string) {
    if (activeIntent)
      cancelIntent(activeIntent.intentId, reason)
  }

  function stopAll(reason: string) {
    for (const intent of intents.values()) {
      intent.canceled = true
      intent.controller.abort(reason)
      intent.closeStream()
    }
    pending.length = 0
    intents.clear()
    activeIntent = null
    options.playback.stopAll(reason)
  }

  return {
    openIntent,
    cancelIntent,
    interrupt,
    stopAll,
    on<K extends SpeechPipelineEventName>(event: K, listener: SpeechPipelineEvents<TAudio>[K]) {
      const typedListener = listener as (payload: unknown) => void

      return context.on(speechPipelineEventMap[event] as Eventa<{ body?: unknown }>, (payload) => {
        typedListener(payload?.body ?? payload)
      })
    },
  }
}
