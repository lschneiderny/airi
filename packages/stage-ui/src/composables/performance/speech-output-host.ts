import type { SpeechClip, SpeechClipEnd, SpeechOutput, TurnRef } from '@proj-airi/core-agent'
import type { AudioPlayback, ReadyAudio } from '@proj-airi/pipelines-audio'

import type { useVoiceStore } from '../../stores/voice'
import type { SpeechActingBody, SpeechActingReport } from './speech-acting'
import type { StagePerformanceConductor } from './use-stage-performance-conductor'

import { BrowserPlayback } from '@proj-airi/audio/browser'
import { SPEECH_LEAD_LIMIT_MS } from '@proj-airi/core-agent'
import { Playback } from '@proj-airi/pipelines-audio'

import { SpeechActing } from './speech-acting'

/** The playback and the callbacks of one response, before a provider is chosen for it. */
export type SpeechClipOutput = Omit<SpeechOutput, 'synthesize' | 'stream' | 'language'>

/** What the stage does for its speech output host. The host calls each one synchronously and waits for none. */
export interface SpeechOutputStage {
  /** Whether a clip of this session may move the character on stage. The host asks again at each clip event. */
  movesStage: (sessionId: string) => boolean
  /** Plays a special token that the speech reached. It runs before the next clip starts. */
  playSpecial: (special: string, turn: TurnRef) => void
  /** Adds spoken or displayed text to the caption. The host stops calling it once the user stops the turn. */
  showText: (turn: TurnRef, text: string) => void
  /** Clears the caption of a turn that the user stopped, once per turn. */
  clearText: (turn: TurnRef) => void
  /**
   * Counts a clip that became audible, after the body and the conductor heard of it. It runs for every session, and
   * also for a clip of a stopped turn, for which `showText` does nothing.
   */
  clipStarted: (showText: (text: string) => void, text: string) => void
  /** Counts the end of a clip that `clipStarted` counted, however it ended. */
  clipEnded: () => void
  /** Adds the speech provider of the turn's character, or a silent one. It runs after the output is built. */
  selectProvider: (turn: TurnRef, output: SpeechClipOutput) => SpeechOutput
}

export interface SpeechOutputHostOptions {
  audioContext: AudioContext
  /** The node that the speech plays into, for example the volume. The caller owns it. */
  destination: AudioNode
  voice: Pick<ReturnType<typeof useVoiceStore>, 'connectOutput' | 'openSpeechGate'>
  conductor: Pick<StagePerformanceConductor, 'clipStart' | 'clipEnd'>
  /** The body that acts speech now, or null. The host reads it again for each clip event. */
  body: () => SpeechActingBody | null
  onActingReport: (report: SpeechActingReport) => void
}

/**
 * Plays the replies of one stage and times her acting to them. It owns the playback, the gate of each response, the
 * speech acting, the clips that she acts to, and which turns still have a caption reset to come. The stage keeps the
 * captions, the speaking state, the audio graph after the playback, and every watcher.
 *
 * Create one per stage in its setup, call `trackActedClips` and then `connect` once, call `trackDeferredSurfaceResets`
 * before the chat hooks, and call the function that `connect` returns on unmount. Each mount needs a new host.
 */
export class SpeechOutputHost {
  private readonly browserPlayback: BrowserPlayback
  private readonly playback: Playback<AudioNode>
  private readonly speechActing: SpeechActing
  /** The playing clips that the body on stage acts to: those of a stage session. */
  private actedClips!: Set<string>
  /**
   * Unprompted turns of the active session whose speech surface is reset at their first literal.
   * A declined turn emits no literal, so the previous caption stays.
   */
  private deferredSurfaceResets!: Set<string>

  constructor(private readonly options: SpeechOutputHostOptions) {
    this.browserPlayback = new BrowserPlayback(options.audioContext, { destination: options.destination })
    this.playback = new Playback(this.browserPlayback)
    // A turn's first sound may wait up to the limit for an opening beat to prepare, and the body follows the stresses on
    // the playback clock.
    this.speechActing = new SpeechActing({
      body: options.body,
      nowMs: () => this.playback.nowMs(),
      allowanceMs: SPEECH_LEAD_LIMIT_MS,
      onReport: options.onActingReport,
    })
  }

  /** Starts the record of acted clips. The stage calls it before it registers its turn and card watches. */
  trackActedClips() {
    this.actedClips = new Set()
  }

  /** Starts the record of deferred surface resets. The stage calls it before it registers its chat hooks. */
  trackDeferredSurfaceResets() {
    this.deferredSurfaceResets = new Set()
  }

  /** Leaves the caption as it is until the first literal of this turn. */
  deferSurfaceReset(turnId: string) {
    this.deferredSurfaceResets.add(turnId)
  }

  /** Forgets the deferred reset of a turn. Returns whether it had one, which the caller then performs if the turn speaks. */
  endDeferredSurfaceReset(turnId: string): boolean {
    return this.deferredSurfaceResets.delete(turnId)
  }

  /** Drops what the body prepared, because no turn is active. A clip that still ends reports its end. */
  clearActing() {
    this.speechActing.clear()
  }

  /** Stops the acting for another character. The voice plays on, and no clip that still plays reports its end. */
  releaseActing() {
    this.speechActing.clear()
    this.actedClips.clear()
  }

  /**
   * The playback of one response. Its group plays behind a gate of its own, which the voice host's stop worker can
   * withdraw on the audio thread while a render frame holds this page, so a Stop pressed before her first sound keeps
   * the reply silent. Without a loaded gate the group plays as before.
   */
  private responsePlayback(turn: TurnRef): AudioPlayback<AudioNode> {
    const { browserPlayback, playback } = this
    const { voice } = this.options
    return {
      nowMs: () => playback.nowMs(),
      output: playback.output,
      connect: playback.connect,
      openGroup: (label) => {
        const gate = browserPlayback.openGate()
        if (!gate)
          return playback.openGroup(label)
        voice.openSpeechGate(turn, gate.remote())
        return playback.openGroup(label, { gate })
      },
    }
  }

  /**
   * Registers the voice output of this window. Returns the voice store's disconnection, which also cancels every
   * response. The voice store throws when an output is already connected.
   */
  connect(stage: SpeechOutputStage) {
    const { speechActing, actedClips } = this
    const { conductor, voice } = this.options
    return voice.connectOutput((turn, userStop) => {
      // A Stop clears the caption at once. A clip can still report its start while the playback stops, and that start must
      // not bring the text back, but the mouth and the playback state follow it.
      const showText = (text: string) => {
        if (!userStop.aborted)
          stage.showText(turn, text)
      }
      userStop.addEventListener('abort', () => stage.clearText(turn), { once: true })
      const output = {
        playback: this.responsePlayback(turn),
        onSpecial: (special: string) => stage.playSpecial(special, turn),
        // An ASCII face alone in a segment is never spoken, so no clip carries it to the caption.
        onDisplayText: showText,
        onPlaybackReady: ({ id }: SpeechClip, audio: ReadyAudio & { readonly opening: boolean }) => stage.movesStage(turn.sessionId) ? speechActing.ready(id, audio) : undefined,
        onPlaybackStart: ({ id, text, sentenceStart }: SpeechClip, startedAtMs: number) => {
          if (stage.movesStage(turn.sessionId)) {
            actedClips.add(id)
            speechActing.started(id, startedAtMs)
            conductor.clipStart(turn.turnId, id, sentenceStart)
          }
          stage.clipStarted(showText, text)
        },
        onPlaybackEnd: ({ id }: SpeechClip, end: SpeechClipEnd) => {
          speechActing.ended(id, end.status)
          // The end of a clip cues a pause gesture, so only a clip that she acted to reports it.
          if (actedClips.delete(id))
            conductor.clipEnd(turn.turnId, id, end.status)
          stage.clipEnded()
        },
        // A clip stopped during its lead-in was never heard: nothing was announced, and its prepared beat eases out.
        onPlaybackWithdrawn: ({ id }: SpeechClip) => speechActing.ended(id, 'withdrawn'),
      }
      return stage.selectProvider(turn, output)
    }, this.playback)
  }
}
