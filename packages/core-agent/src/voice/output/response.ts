import type { AudioPlayback, IntentHandle, PcmBlock, PlaybackClip, PlaybackGroup, PlaybackItem, PlaybackReceipt, ReadyAudio, SpeechPipelineEvents, SpeechPipelineOptions, TtsRequest } from '@proj-airi/pipelines-audio'
import type { Outcome } from '@proj-airi/stream-kit'

import type { TurnRef } from '../turn'

import { createSpeechPipeline, speechPauseSeconds } from '@proj-airi/pipelines-audio'
import { createPushStream } from '@proj-airi/stream-kit'
import { Semaphore } from 'es-toolkit'
import { nanoid } from 'nanoid/non-secure'

import { errorFromCause, errorMessageFromValue } from '../../utils/error'
import { toSpeechText } from './speech-transformation'
import { MarkdownSegmenter } from './speech-transformation/segmenter'

/** Each synthesized part carries optional display text. Audio ownership transfers to playback. */
export interface SpeechAudio {
  readonly audio: Blob | ReadableStream<PcmBlock>
  // REVIEW: I am wondering, is text enough here?
  // Should we consider more richtext friendly design
  // or consider more structural design here?
  readonly text?: string
}

/**
 * One scheduled audio part. Pipeline synthesis reuses the TTS request segment ID.
 * Tracing can therefore join synthesis and playback of the same text.
 */
export interface SpeechClip {
  readonly id: string
  readonly text: string
  /** Pipeline sentence alignment. Streaming providers have no sentence alignment. */
  readonly sentenceIndex?: number
  readonly sentenceStart?: boolean
}

/** A stopped or failed clip carries the producer or response abort reason when one exists. */
export interface SpeechClipEnd {
  readonly status: 'ended' | 'stopped' | 'failed'
  readonly reason?: string
}

/** Provider settings are selected once when a response opens. */
export type SpeechOutput = {
  readonly playback: AudioPlayback
  readonly onSpecial?: (special: string) => void
  /**
   * Runs for text that is shown and never spoken, such as an ASCII face alone in a segment, when the speech
   * reaches its place after a clip. Pipeline synthesis only: streaming providers receive their text unsegmented.
   */
  readonly onDisplayText?: (text: string) => void
  /**
   * Runs for each decoded buffer of a clip before it is scheduled, on the playback clock. For the response's first
   * buffer (`opening`) it may return a lead-in, milliseconds after the sample could otherwise play, so a gesture can
   * prepare before the first sound; it is capped at {@link SPEECH_LEAD_LIMIT_MS} and ignored for every later buffer.
   */
  readonly onPlaybackReady?: (clip: SpeechClip, audio: ReadyAudio & { readonly opening: boolean }) => number | void
  /** Runs when the first sample of a clip becomes audible, with its playback clock time in milliseconds. */
  readonly onPlaybackStart?: (clip: SpeechClip, startedAtMs: number) => void
  /** Runs once for each started clip after playback ends, stops, or fails. */
  readonly onPlaybackEnd?: (clip: SpeechClip, end: SpeechClipEnd) => void
  /** Runs for a clip that `onPlaybackReady` saw but that stopped or failed before any of it was audible. */
  readonly onPlaybackWithdrawn?: (clip: SpeechClip) => void
  /** BCP 47 code of the voice. The words around a formula or a price select its language first. */
  readonly language?: string
} & ({
  /** The provider synthesizes each text segment. A PCM stream starts playback before the segment audio is complete. */
  readonly synthesize: SpeechPipelineOptions<SpeechAudio['audio']>['tts']
} | {
  /**
   * The provider consumes text and emits audio parts concurrently. Its adapter owns decoding and source coordinates.
   * It is called once for each run of text between BREAK or DELAY pauses: the first call when the speech starts, each
   * later one with the first text after its pause, so a call can begin while an earlier one still plays. Its text ends
   * at the next pause, and its audio plays after the pause before it.
   */
  readonly stream: (text: ReadableStream<string>, signal: AbortSignal) => Promise<ReadableStream<SpeechAudio>>
})

/**
 * The most lead-in a response's first audible sample may wait for a gesture to prepare, milliseconds. A response takes
 * it at most once, on its first buffer, and only as much as `onPlaybackReady` asks for.
 */
export const SPEECH_LEAD_LIMIT_MS = 150

/**
 * Marks where a special token or a flush occurs in the streamed text, so that markdown conversion keeps its position.
 * It is a Unicode private use character. Model text does not contain it, and producer text is stripped of it.
 */
const controlMarker = '\uE000'

/** The synthesis requests that one speech stream runs at the same time. A streamed segment holds its slot until its audio ends. */
const SYNTHESIS_SLOTS = 4

/** Callbacks of {@link holdStreamedAudio}. */
interface StreamedAudioHooks {
  /** Frees the synthesis slot. It runs once. */
  release: () => void
  /** Runs at the first block, when the segment has audio. */
  onAudio: () => void
  /** Runs when the source fails without an abort. `hadAudio` tells whether a block arrived before the failure. */
  onError: (cause: unknown, hadAudio: boolean) => void
}

/**
 * Holds a synthesis slot while playback reads a streamed segment, and ends the segment early when its source fails.
 *
 * A server can send the response headers before it finishes synthesis, so the slot stays held until the body ends.
 * When a body fails after some audio, the played part stays and the next segments still play.
 */
function holdStreamedAudio(audio: ReadableStream<PcmBlock>, signal: AbortSignal, hooks: StreamedAudioHooks): ReadableStream<PcmBlock> {
  const reader = audio.getReader()
  let released = false
  let hadAudio = false
  const end = () => {
    if (released)
      return
    released = true
    signal.removeEventListener('abort', end)
    hooks.release()
  }
  // Playback can discard a stream without reading it. The abort of the response then frees the slot.
  signal.addEventListener('abort', end, { once: true })
  if (signal.aborted)
    end()
  return new ReadableStream<PcmBlock>({
    async pull(controller) {
      try {
        const result = await reader.read()
        if (result.done) {
          end()
          controller.close()
          return
        }
        if (!hadAudio) {
          hadAudio = true
          hooks.onAudio()
        }
        controller.enqueue(result.value)
      }
      catch (cause) {
        end()
        if (!signal.aborted)
          hooks.onError(cause, hadAudio)
        controller.close()
      }
    },
    cancel(reason) {
      end()
      return reader.cancel(reason).catch(() => {})
    },
  })
}

/**
 * What happens to the speech of one response, in order. Output plugins receive these events.
 *
 * `segmentId` joins the synthesis and the playback of one text segment. A streaming provider has no text segments:
 * each run of text between pauses is one `tts-request`, and each audio part that it returns plays with its own ID.
 */
export type SpeechOutputEvent
  = | {
    /** Synthesis of one text segment starts. */
    readonly type: 'tts-request'
    readonly segmentId: string
    readonly text: string
    /** The chunker boundary that ended the segment. A streaming provider has none. */
    readonly reason?: TtsRequest['reason']
  }
  | {
    /** Synthesis of one text segment ends. `no-audio` means that the provider returned nothing, for example muted speech. */
    readonly type: 'tts-result'
    readonly segmentId: string
    readonly status: 'audio' | 'no-audio' | 'cancelled' | 'failed'
    readonly error?: Error
  }
  | {
    /** The first audio of a segment is scheduled on the playback clock. */
    readonly type: 'playback-start'
    readonly segmentId: string
    readonly text: string
  }
  | {
    /** A started segment ends, stops, or fails. A stop carries the abort reason of the producer or the response. */
    readonly type: 'playback-end'
    readonly segmentId: string
    readonly text: string
    readonly status: SpeechClipEnd['status']
    readonly reason?: string
  }
  | {
    /**
     * Playback reaches a special token, for example an expression marker. The chunker orders it after the audio
     * before it. A streaming provider has no segments, so its special tokens arrive when the text is written.
     */
    readonly type: 'token-special'
    readonly segmentId?: string
    readonly special: string
  }

type SpeechControl = { readonly type: 'special', readonly value: string } | { readonly type: 'flush' }

/** BREAK and DELAY pauses written since the last streamed section. */
interface WrittenPause {
  /** Their sum: the silence after the audio before them. */
  readonly ms: number
  /**
   * Playback clock milliseconds at which every pause written so far in the stream ends, each counted from when it was
   * written or from the end of the one before it. It times the text after them while no audio has played yet.
   */
  readonly untilMs: number
}

/**
 * Streamed text between two authored pauses. Each section is its own provider input, so no audio part can span a
 * pause, whatever parts the provider returns. The first section's provider starts with the speech; each later one
 * starts when the first non-blank text after its pause is released, while earlier audio still plays.
 */
interface StreamSection {
  readonly text: ReturnType<typeof createPushStream<string>>
  readonly audio: Promise<ReadableStream<SpeechAudio>>
  readonly requestId: string
  /** The pauses written before this section's text. They are complete once its text starts. */
  pause?: WrittenPause
  /** Whether text to speak reached it; a pause after that ends it. */
  spoken: boolean
  /** Whether this stream ended the provider input, or the provider cancelled it first. */
  input: 'open' | 'ended' | 'cancelled'
}

// REVIEW: this doesn't look like the native Speech Stream, i'd rather to believe this is
// naive wrapper and design for speech without much abstraction
/** One producer owns its text, synthesis, queued audio, and cancellation within a response. */
export class SpeechStream {
  private readonly abort = new AbortController()
  private readonly completion = Promise.withResolvers<Outcome>()

  private intent: IntentHandle | undefined

  /** Streaming providers only: the sections in speech order, the open one, and the pause waiting for the next one. */
  private sections: ReturnType<typeof createPushStream<StreamSection>> | undefined
  private section: StreamSection | undefined
  private pause: WrittenPause | undefined
  /** Streamed `tts-request` ids without their `tts-result` yet. A stop settles them at once, while listeners remain. */
  private readonly requests = new Set<string>()
  /** When the last pause written in this stream ends, on the playback clock; see {@link WrittenPause.untilMs}. */
  private pausesUntilMs: number | undefined
  private outputReader: ReadableStreamDefaultReader<SpeechAudio> | undefined

  private started = false
  private sealed = false
  private settled = false
  /** Deliveries in progress, and whether an `end()` from a listener during them waits for them. */
  private delivering = 0
  private endRequested = false
  /**
   * The error the outermost delivery raises when it ends: the first hard failure, which failed the speech, or else the
   * first error a notification callback threw.
   */
  private deliveryFailure: { cause: unknown, hard: boolean } | undefined

  private timer: ReturnType<typeof setTimeout> | undefined
  /** Holds the text after the last safe end of the streamed markdown. A control marker holds the place of a control. */
  private readonly segmenter = new MarkdownSegmenter()
  /** Controls whose markers are still in the segmenter, in order. */
  private readonly controls: SpeechControl[] = []
  /** The spoken text of the last segment, for the language of a formula that starts the next one. */
  private spoken = ''
  /** Whether any segment got audio, and the first synthesis error. A reply fails only when no segment got audio. */
  private synthesized = false
  private synthesisError: Error | undefined
  readonly signal = this.abort.signal
  readonly done = this.completion.promise

  constructor(readonly response: VoiceResponse, readonly purpose: string, private readonly output: SpeechOutput) {}

  /** The response registers this stream before it starts synthesis or playback. Setup errors settle `done`. */
  start(previous: Promise<unknown>, deadlineMs?: number) {
    if (this.started)
      throw new Error('Speech stream already started')

    this.started = true

    try {
      this.startProvider(previous, deadlineMs)
    }
    catch (cause) {
      this.fail(errorFromCause(cause, 'Speech stream setup failed'))
    }
  }

  private startProvider(previous: Promise<unknown>, deadlineMs?: number) {
    if (deadlineMs !== undefined)
      this.timer = setTimeout(() => this.cancel('Speech deadline ended'), deadlineMs)

    const { output, response } = this
    if ('stream' in output) {
      this.sections = createPushStream<StreamSection>()
      this.openSection()
      void this.playStream(previous)
      return
    }

    const listeners = {
      start: new Set<SpeechPipelineEvents<SpeechAudio['audio']>['onPlaybackStart']>(),
      end: new Set<SpeechPipelineEvents<SpeechAudio['audio']>['onPlaybackEnd']>(),
      interrupt: new Set<SpeechPipelineEvents<SpeechAudio['audio']>['onPlaybackInterrupt']>(),
    }
    const pending = new Set<PlaybackItem<SpeechAudio['audio']>>()

    const slots = new Semaphore(SYNTHESIS_SLOTS)
    const pipeline = createSpeechPipeline<SpeechAudio['audio']>({
      ttsMaxConcurrent: SYNTHESIS_SLOTS,
      tts: async (request, signal) => {
        const { segmentId } = request
        response.emit({ type: 'tts-request', segmentId, text: request.text, reason: request.reason })
        const synthesisSignal = AbortSignal.any([signal, this.signal, response.signal])
        await slots.acquire()
        let held = false
        try {
          const audio = await output.synthesize(request, synthesisSignal)
          const aborted = signal.aborted || this.signal.aborted || response.signal.aborted
          response.emit({ type: 'tts-result', segmentId, status: aborted ? 'cancelled' : audio ? 'audio' : 'no-audio' })
          if (aborted && audio instanceof ReadableStream)
            void audio.cancel('Speech synthesis cancelled').catch(() => {})
          if (aborted || !(audio instanceof ReadableStream)) {
            if (!aborted && audio)
              this.synthesized = true
            return aborted ? null : audio
          }
          held = true
          // A streamed segment has audio only when its first block arrives. A body can fail before that.
          return holdStreamedAudio(audio, synthesisSignal, {
            release: () => slots.release(),
            onAudio: () => {
              this.synthesized = true
            },
            onError: (cause, hadAudio) => {
              const error = errorFromCause(cause, 'Streamed speech failed')
              console.warn('[VoiceResponse] Streamed speech failed, ending one segment early:', error.message)
              if (!hadAudio)
                this.synthesisError ??= error
            },
          })
        }
        catch (cause) {
          const error = errorFromCause(cause, 'Speech synthesis failed')
          // A provider rejects when its signal aborts. A stop or an interruption is a cancellation, not a failure.
          const aborted = signal.aborted || this.signal.aborted || response.signal.aborted
          if (aborted) {
            response.emit({ type: 'tts-result', segmentId, status: 'cancelled' })
            return null
          }

          // NOTICE:
          // Skip a single failed segment (e.g. rate limit or timeout) so subsequent segments still play.
          // Root cause: calling this.fail(error) aborts this.signal and cancels the entire speech stream and playback queue.
          // Source: https://github.com/moeru-ai/airi/issues/3540
          // Removal condition: speech pipeline provides per-segment retry and degradation policies.
          response.emit({ type: 'tts-result', segmentId, status: 'failed', error })
          console.warn('[VoiceResponse] Speech synthesis failed, skipping one segment:', error.message)
          this.synthesisError ??= error
          return null
        }
        finally {
          if (!held)
            slots.release()
        }
      },
      playback: {
        schedule: (item) => {
          pending.add(item)
          const clip = { id: item.segmentId, text: item.text, sentenceIndex: item.sentenceIndex, sentenceStart: item.sentenceStart }
          let started = false
          const readied = { seen: false }
          void Promise.race([previous, this.done])
            .then(async () => {
              if (this.signal.aborted || response.signal.aborted)
                return 'stopped' as const

              return response.playback.enqueue({
                id: item.id,
                audio: item.audio,
                signal: this.signal,
                pauseBeforeMs: item.pauseBeforeMs,
                ...this.clipHooks(clip, readied),
                onStart: (startedAtMs) => {
                  started = true
                  listeners.start.forEach(listener => listener({ item, startedAt: Date.now() }))
                  response.emit({ type: 'playback-start', segmentId: clip.id, text: clip.text })
                  output.onPlaybackStart?.(clip, startedAtMs)
                },
              })
            })
            .then((result) => {
              if (started) {
                const end = this.clipEnd(result)
                response.emit({ type: 'playback-end', segmentId: clip.id, text: clip.text, ...end })
                output.onPlaybackEnd?.(clip, end)
              }
              else if (readied.seen) {
                output.onPlaybackWithdrawn?.(clip)
              }

              if (!pending.delete(item))
                return

              if (result === 'ended')
                listeners.end.forEach(listener => listener({ item, endedAt: Date.now() }))
              else
                listeners.interrupt.forEach(listener => listener({ item, interruptedAt: Date.now(), reason: result }))

              // REVIEW: can we have more manage-able error handling
              // across our pipelines?
              if (result === 'failed')
                this.fail(new Error('Speech playback failed'))
            // REVIEW: must we do this here?
            }, cause => this.fail(errorFromCause(cause, 'Speech playback failed')))
        },
        stopByIntent: (_id, reason) => {
          for (const item of pending)
            listeners.interrupt.forEach(listener => listener({ item, interruptedAt: Date.now(), reason }))
          pending.clear()
        },
        stopAll: reason => this.cancel(reason),
        stopByOwner: (_id, reason) => this.cancel(reason),
        onStart: (listener) => { listeners.start.add(listener) },
        onEnd: (listener) => { listeners.end.add(listener) },
        onInterrupt: (listener) => { listeners.interrupt.add(listener) },
        // NOTICE:
        // The pipeline requires an onReject callback, but this adapter accepts every item.
        // Playback failures arrive through the enqueue receipt above.
        // Remove this callback when the playback adapter makes onReject optional.
        onReject: () => {},
      },
    })

    pipeline.on('onSpecial', (segment) => {
      if (!segment.special)
        return
      response.emit({ type: 'token-special', segmentId: segment.segmentId, special: segment.special })
      output.onSpecial?.(segment.special)
    })
    pipeline.on('onDisplayText', segment => segment.displayText && output.onDisplayText?.(segment.displayText))
    pipeline.on('onIntentEnd', () => {
      if (this.synthesisError && !this.synthesized)
        this.fail(this.synthesisError)
      else
        this.settle({ status: 'finished', value: undefined })
    })

    this.intent = pipeline.openIntent({ turnId: response.turn.turnId, ownerId: response.turn.sessionId })
  }

  /**
   * Triggering workflow: VoiceController response → one provider call per section between authored pauses → reserved
   * playback slot → producer completion. The first part of a section carries the pause before it on the playback clock,
   * plus the pause of every section before it that returned no audio, as the buffered pipeline adds the pauses around
   * a segment without audio.
   *
   * A pause after the last section is not held: the producer settles when its audio ends. Only a later producer of
   * the same response could follow it, and the app opens one producer per response.
   */
  private async playStream(previous: Promise<unknown>) {
    const sections = this.sections!.stream.getReader()
    const playing: Promise<void>[] = []
    let handed = false
    /** Pause of sections that returned no audio, which the next audio still waits. */
    let carriedMs = 0
    try {
      while (!this.signal.aborted && !this.response.signal.aborted) {
        const next = await sections.read()
        if (next.done)
          break

        const section = next.value
        let audio: ReadableStream<SpeechAudio>
        try {
          audio = await section.audio
        }
        catch (cause) {
          const error = errorFromCause(cause, 'Streaming speech failed')
          const aborted = this.signal.aborted || this.response.signal.aborted
          this.settleRequest(section.requestId, aborted ? 'cancelled' : 'failed', error)
          throw error
        }
        this.settleRequest(section.requestId, this.signal.aborted || this.response.signal.aborted ? 'cancelled' : 'audio')
        await Promise.race([previous, this.done])
        if (this.signal.aborted || this.response.signal.aborted) {
          await audio.cancel('Speech producer closed')
          break
        }

        this.outputReader = audio.getReader()
        let parts = 0
        while (!this.signal.aborted && !this.response.signal.aborted) {
          const result = await this.outputReader.read()
          if (result.done)
            break

          // A part follows the section's text, so every pause before that text was written. A pause after audio counts
          // from the end of that audio; one before any audio counts from when it was written.
          const { pause } = section
          const pauseMs = carriedMs + (pause?.ms ?? 0)
          playing.push(this.playPart(result.value, parts > 0 || !pause ? {} : handed ? { pauseBeforeMs: pauseMs } : { startAtMs: pause.untilMs }))
          parts++
          carriedMs = 0
          handed = true
        }
        this.outputReader.releaseLock()
        this.outputReader = undefined
        if (section.input !== 'ended' && !this.signal.aborted && !this.response.signal.aborted)
          throw new Error('Speech provider completed before text input ended')
        if (parts === 0)
          carriedMs += section.pause?.ms ?? 0
      }

      await Promise.all(playing)
      this.settle({ status: 'finished', value: undefined })
    }
    catch (cause) {
      this.fail(errorFromCause(cause, 'Streaming speech failed'))
    }
    finally {
      this.outputReader?.releaseLock()
      this.outputReader = undefined
      // Sections that never played release their providers.
      for (let next = await sections.read(); !next.done; next = await sections.read())
        void next.value.audio.then(audio => audio.cancel('Speech producer closed')).catch(() => {})
      sections.releaseLock()
    }
  }

  /** Plays one provider part, after `pause`, and reports its start and end. */
  private playPart(part: SpeechAudio, pause: Pick<PlaybackClip, 'pauseBeforeMs' | 'startAtMs'>): Promise<void> {
    const clip = { id: nanoid(), text: part.text ?? '' }
    let started = false
    const readied = { seen: false }
    return this.response.playback.enqueue({
      id: clip.id,
      audio: part.audio,
      signal: this.signal,
      ...pause,
      ...this.clipHooks(clip, readied),
      onStart: (startedAtMs) => {
        started = true
        this.response.emit({ type: 'playback-start', segmentId: clip.id, text: clip.text })
        this.output.onPlaybackStart?.(clip, startedAtMs)
      },
    }).then((status) => {
      if (started) {
        const end = this.clipEnd(status)
        this.response.emit({ type: 'playback-end', segmentId: clip.id, text: clip.text, ...end })
        this.output.onPlaybackEnd?.(clip, end)
      }
      else if (readied.seen) {
        this.output.onPlaybackWithdrawn?.(clip)
      }
      if (status === 'failed')
        this.fail(new Error('Speech playback failed'))
    })
  }

  /**
   * The lead-in hooks of one clip: each decoded buffer reaches `onPlaybackReady`, and the response's first buffer may
   * take a lead-in. `readied.seen` records that the host saw the clip, so a stop before it sounds can withdraw it.
   */
  private clipHooks(clip: SpeechClip, readied: { seen: boolean }): Pick<PlaybackClip, 'onReady' | 'maxLeadMs'> {
    const { output, response } = this
    if (!output.onPlaybackReady)
      return {}
    return {
      maxLeadMs: SPEECH_LEAD_LIMIT_MS,
      onReady: (audio) => {
        readied.seen = true
        const opening = audio.first && response.takeOpening()
        const lead = output.onPlaybackReady!(clip, { ...audio, opening })
        return opening && typeof lead === 'number' && Number.isFinite(lead) ? Math.max(0, Math.min(SPEECH_LEAD_LIMIT_MS, lead)) : 0
      },
    }
  }

  private clipEnd(status: SpeechClipEnd['status']): SpeechClipEnd {
    if (status === 'ended')
      return { status }

    // The producer signal aborts first for its own cancellation. Response interruption covers every producer.
    const signal = this.signal.aborted ? this.signal : this.response.signal
    return signal.aborted ? { status, reason: errorMessageFromValue(signal.reason) } : { status }
  }

  // Text streams to TTS by segments, so an answer starts to speak after its first sentence. The segmenter ends a segment
  // only where markdown parses alone: a formula, a code block, or a link that is still open waits for its end.

  /** Special tokens keep their position relative to the text. */
  special(value: string) {
    if (this.sealed || this.endRequested || this.response.signal.aborted)
      return

    this.controls.push({ type: 'special', value })
    this.deliver(this.segmenter.push(controlMarker))
  }

  /** Sends the text so far, unless a formula or another construct is still open. Then the flush follows its end. */
  flush() {
    if (this.sealed || this.endRequested)
      return

    this.controls.push({ type: 'flush' })
    this.deliver([...this.segmenter.push(controlMarker), ...this.segmenter.flush()])
  }

  write(text: string): { status: 'accepted' | 'closed' } {
    if (this.sealed || this.endRequested || this.response.signal.aborted)
      return { status: 'closed' }

    this.deliver(this.segmenter.push(text.replaceAll(controlMarker, '')))
    return { status: 'accepted' }
  }

  end() {
    if (this.sealed)
      return
    // A listener can end the speech while a write still delivers its segments, for example on a `tts-request`. The
    // speech takes no more input, and the end follows that delivery, so the text and pauses written before it keep
    // their order.
    if (this.delivering > 0) {
      this.endRequested = true
      return
    }

    this.sealed = true
    try {
      this.deliver(this.segmenter.end())
    }
    finally {
      this.closeSection()
      this.sections?.close()
      this.intent?.end()
    }
  }

  /**
   * Sends each segment as speech text, with its controls in source order. Controls that conversion lost are sent after
   * the text of their segment, in order.
   */
  private deliver(segments: readonly string[]) {
    if (this.stopped)
      return

    this.delivering++
    try {
      this.deliverSegments(segments)
    }
    catch (cause) {
      // A failure of the delivery itself, such as the playback clock during a pause, fails the speech: it takes no more
      // input, and no held text or control is delivered after it, so none skips a pause.
      this.deliveryFailure = this.deliveryFailure?.hard ? this.deliveryFailure : { cause, hard: true }
      this.fail(errorFromCause(cause, 'Speech delivery failed'))
    }
    finally {
      this.delivering--
    }
    if (this.delivering > 0)
      return

    // The end a listener asked for during the delivery follows it. The outermost delivery raises its error last.
    if (this.endRequested) {
      this.endRequested = false
      this.end()
    }
    const failure = this.deliveryFailure
    this.deliveryFailure = undefined
    if (failure)
      throw failure.cause
  }

  /** Delivery stops once the speech or its response is stopped. */
  private get stopped(): boolean {
    return this.signal.aborted || this.response.signal.aborted
  }

  /** Calls a notification callback; its error waits until the delivery ends, so the delivery goes on. */
  private notify(callback: () => void) {
    try {
      callback()
    }
    catch (cause) {
      this.deliveryFailure ??= { cause, hard: false }
    }
  }

  private deliverSegments(segments: readonly string[]) {
    for (const segment of segments) {
      const count = segment.split(controlMarker).length - 1
      const controls = this.controls.splice(0, count)
      const parts = toSpeechText(segment, { marker: controlMarker, language: this.output.language, before: this.spoken }).split(controlMarker)
      // Segments end inside a paragraph or between blocks. The space or the line break between them stays for TTS.
      const separator = /\n\s*$/.test(segment) ? '\n' : /[ \t]$/.test(segment) ? ' ' : ''
      for (const [index, text] of parts.entries()) {
        const last = index === parts.length - 1
        const spoken = last && text ? text + separator : text
        if (spoken && !this.stopped)
          this.deliverText(spoken)
        if (text.trim())
          this.spoken = text

        const control = controls[index]
        if (control && !last && !this.stopped)
          this.deliverControl(control)
      }
      for (const control of controls.slice(parts.length - 1)) {
        if (!this.stopped)
          this.deliverControl(control)
      }
      if (this.stopped)
        return
      // NOTICE:
      // The TTS chunker reads one grapheme past a sentence end, to tell `3.14` and `...` from an end. Without more text,
      // the last sentence of a segment waits for the next segment, which can be a long formula or code block.
      // Source: chunkTtsInput in packages/pipelines-audio/src/processors/tts-chunker.ts.
      // Remove when the chunker ends a chunk at the end of its input without lookahead.
      this.intent?.writeFlush()
    }
  }

  private deliverText(text: string) {
    if (!this.sections) {
      this.intent!.writeLiteral(text)
      return
    }

    // After a pause, only text to speak starts the next provider call, so a pause at the end opens none. A stop during
    // delivery, for example from a control, closes the sections, and no later text starts one.
    if (!this.section) {
      if (text.trim() && !this.sections.isClosed())
        this.openSection(text)
      return
    }

    this.writeSection(this.section, text)
  }

  private writeSection(section: StreamSection, text: string) {
    section.text.write(text)
    section.spoken ||= text.trim() !== ''
  }

  /**
   * Starts a provider call at once, with the pause written before it, so its audio is ready when that pause ends. The
   * section is open, holds `first`, and is queued before its `tts-request`, so a listener that ends the speech during
   * the event closes it like any other section and the text after it follows in order.
   */
  private openSection(first?: string) {
    const output = this.output as Extract<SpeechOutput, { stream: unknown }>
    const requestId = nanoid()
    const text = createPushStream<string>(() => {
      if (section.input === 'open')
        section.input = 'cancelled'
    })
    const signal = AbortSignal.any([this.signal, this.response.signal])
    // The provider starts after the section exists, so a provider that cancels its input at once is recorded, and not
    // at all when a listener stopped the speech during the request event.
    const audio = Promise.resolve().then(() => {
      signal.throwIfAborted()
      return output.stream(text.stream, signal)
    })
    // playStream reads it in order; until then a rejection must not count as unhandled.
    audio.catch(() => {})
    const section: StreamSection = { text, audio, requestId, pause: this.pause, spoken: false, input: 'open' }
    this.pause = undefined
    this.section = section
    this.sections!.write(section)
    if (first)
      this.writeSection(section, first)

    this.response.emit({ type: 'tts-request', segmentId: requestId, text: '' })
    // Registered after every listener has the request, so a listener that stops the speech during it cannot settle it
    // first; a stop settles it here instead.
    this.requests.add(requestId)
    if (signal.aborted)
      this.settleRequest(requestId, 'cancelled')
  }

  /** Emits the `tts-result` of a streamed request once; a later result for the same request is dropped. */
  private settleRequest(segmentId: string, status: 'audio' | 'cancelled' | 'failed', error?: Error) {
    if (!this.requests.delete(segmentId))
      return
    this.response.emit(status === 'failed' ? { type: 'tts-result', segmentId, status, error } : { type: 'tts-result', segmentId, status })
  }

  /** Ends the provider input of the open section, so the provider speaks all of it. */
  private closeSection() {
    if (this.section) {
      if (this.section.input === 'open')
        this.section.input = 'ended'
      this.section.text.close()
    }
    this.section = undefined
  }

  /**
   * The chunker orders special tokens with the audio. Streaming providers handle them outside their text transport, as
   * the text arrives; a BREAK or DELAY pause also ends the provider input before it, and the text after it plays after
   * the pause.
   */
  private deliverControl(control: SpeechControl) {
    const pauseMs = this.sections && control.type === 'special' ? speechPauseSeconds(control.value) * 1000 : 0
    if (pauseMs > 0) {
      if (this.section?.spoken)
        this.closeSection()
      const nowMs = this.output.playback.nowMs()
      this.pausesUntilMs = Math.max(this.pausesUntilMs ?? nowMs, nowMs) + pauseMs
      // A pause before any text joins the open first section; one after text waits for the next.
      const before = this.section ? this.section.pause : this.pause
      const pause = { ms: (before?.ms ?? 0) + pauseMs, untilMs: this.pausesUntilMs }
      if (this.section)
        this.section.pause = pause
      else
        this.pause = pause
    }

    if (control.type === 'flush') {
      this.intent?.writeFlush()
    }
    else if (this.intent) {
      this.intent.writeSpecial(control.value)
    }
    else {
      this.response.emit({ type: 'token-special', special: control.value })
      this.notify(() => this.output.onSpecial?.(control.value))
    }
  }

  cancel(reason: string) {
    this.settle({ status: 'cancelled', reason })
  }

  private fail(error: Error) {
    this.settle({ status: 'failed', error })
  }

  private settle(outcome: Outcome) {
    if (this.settled)
      return

    // Abort and tts-result listeners can synchronously write or cancel again. Close input and fix the outcome first.
    this.sealed = true
    this.settled = true
    clearTimeout(this.timer)

    try {
      if (outcome.status === 'finished')
        return

      const reason = outcome.status === 'failed' ? outcome.error : outcome.reason
      this.abort.abort(reason)
      this.closeSection()
      this.sections?.close()
      this.requests.forEach(id => this.settleRequest(id, 'cancelled'))
      void this.outputReader?.cancel('Speech producer closed').catch(() => {})
      this.intent?.cancel(typeof reason === 'string' ? reason : reason.message)
    }
    finally {
      // Keep completion callbacks behind work queued by the cleanup listeners.
      this.completion.resolve(outcome)
    }
  }
}

/** Speech producers synthesize concurrently. Their reserved playback order follows creation order. */
export class VoiceResponse {
  private readonly abort = new AbortController()
  private readonly lifetime = new AbortController()
  private readonly listeners = new Set<(event: SpeechOutputEvent) => void>()
  private readonly streams: SpeechStream[] = []
  private ordered: Promise<unknown>
  private sealed = false
  private outcome: 'finished' | 'cancelled' | 'interrupted' | 'failed' | undefined
  private finishing: Promise<'finished' | 'cancelled' | 'interrupted' | 'failed'> | undefined
  private silence: Promise<PlaybackReceipt> | undefined
  readonly signal = this.abort.signal
  /** Aborts after the response closes: its producers settled and its playback is silent. `signal` aborts only on a stop. */
  readonly closedSignal = this.lifetime.signal
  readonly playback: PlaybackGroup
  readonly turn: TurnRef
  /** Whether a buffer of this response has already been offered the opening lead-in. */
  private openingTaken = false

  /** Speech of this response plays only after `earlier` settles, for example after other responses close. */
  constructor(turn: TurnRef, private readonly output: SpeechOutput, private readonly onClosed: () => void, earlier: Promise<unknown> = Promise.resolve()) {
    this.turn = Object.freeze({ ...turn })
    this.ordered = earlier
    this.playback = output.playback.openGroup(`${turn.sessionId}:${turn.turnId}`)
  }

  get closed(): boolean { return this.outcome !== undefined }

  /** True for the first buffer of the response that asks, false after: the opening lead-in is offered once per turn. */
  takeOpening(): boolean {
    if (this.openingTaken)
      return false
    this.openingTaken = true
    return true
  }

  /** Receives the speech events of this response until the returned function runs. */
  subscribe(listener: (event: SpeechOutputEvent) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** The producers of this response report their speech here. A failing listener does not stop the speech. */
  emit(event: SpeechOutputEvent) {
    for (const listener of this.listeners) {
      try {
        listener(event)
      }
      catch (cause) {
        console.error('[VoiceResponse] Speech event listener failed', cause)
      }
    }
  }

  openSpeech(settings: { purpose: string, deadlineMs?: number }): SpeechStream {
    if (this.sealed)
      throw new Error('Response is closed to new speech')
    if (settings.deadlineMs !== undefined && (!Number.isFinite(settings.deadlineMs) || settings.deadlineMs < 0))
      throw new Error('Speech deadline must be finite and nonnegative')

    const previous = this.ordered
    const stream = new SpeechStream(this, settings.purpose, this.output)
    this.ordered = Promise.all([previous, stream.done])
    this.streams.push(stream)
    stream.start(previous, settings.deadlineMs)

    return stream
  }

  finish(): Promise<'finished' | 'cancelled' | 'interrupted' | 'failed'> {
    if (this.finishing)
      return this.finishing

    this.sealed = true
    this.finishing = (async () => {
      const results = await Promise.all(this.streams.map(stream => stream.done))
      const receipt = await (this.silence ?? this.playback.finish())
      this.outcome ??= receipt.status === 'failed' || results.some(result => result.status === 'failed') ? 'failed' : 'finished'
      return this.outcome
    })()

    const close = () => {
      this.lifetime.abort('Response closed')
      this.listeners.clear()
      this.onClosed()
    }
    void this.finishing.then(close, close)
    // Ended after `finishing` is set: a listener that finishes or cancels during the last text joins this completion.
    // Every producer ends before the first error a callback threw reaches the caller.
    let failure: { cause: unknown } | undefined
    for (const stream of this.streams) {
      try {
        stream.end()
      }
      catch (cause) {
        failure ??= { cause }
      }
    }
    if (failure)
      throw failure.cause
    return this.finishing
  }

  cancel(reason: string) {
    if (this.closed)
      return
    this.outcome = 'cancelled'
    this.stop(reason, 0)
    void this.finish().catch(() => {})
  }

  /** Triggering workflow: VoiceController.interrupt → close response delivery → fade playback and abort all producers. */
  interrupt(cause: string, fadeMs: number): Promise<PlaybackReceipt> {
    if (!this.closed) {
      this.outcome = 'interrupted'
      this.stop(cause, fadeMs)
      void this.finish().catch(() => {})
    }
    return this.silence ?? this.playback.finish()
  }

  private stop(reason: string, fadeMs: number) {
    this.sealed = true
    // The group installs its fade before stream cancellation requests individual clip stops.
    this.silence = this.playback.stop({ fadeMs })
    this.abort.abort(reason)
    this.streams.forEach(stream => stream.cancel(reason))
  }
}
