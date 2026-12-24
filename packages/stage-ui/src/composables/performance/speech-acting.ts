import type { ReadyAudio, SpeechAccentTracker } from '@proj-airi/pipelines-audio'

import { SPEECH_SYNC_SECONDS } from '@proj-airi/motion-driver-humanoid/acting'
import { createSpeechAccentTracker } from '@proj-airi/pipelines-audio'

/** A stress of her speech, seconds from now, and how strong it is, 0 to 1. */
export interface SpeechStress {
  /** The same in every delivery that lists this stress, and no other stress's. */
  readonly id: string
  /** Negative when the stress sounded that long ago. */
  readonly in: number
  readonly strength: number
}

/**
 * The body that acts her speech: Natural's library performer on MMD or VRM. A scene that has none, or whose mode does
 * not act speech, gives null, and speech then plays as it always did.
 */
export interface SpeechActingBody {
  /** Seconds the first sound should wait for a beat to prepare the first of these stresses it acts, given `allowance`. */
  speechLead: (stresses: readonly Omit<SpeechStress, 'id'>[], allowanceSeconds: number) => number
  /**
   * The stresses still to come and those that just sounded, from now; null when she has nothing more to say for now. A
   * stress not listed is withdrawn.
   */
  speak: (stresses: readonly SpeechStress[] | null) => void
  /** Speech stopped before it ended: drop what was prepared, from where the body is. */
  cancelSpeech: () => void
}

/** What speech acting did with one decoded buffer, or a clip that stopped early; for the dev QA event log. */
export type SpeechActingReport
  = | { phase: 'ready', opening: boolean, acting: boolean, leadMs: number, firstStressMs: number | null, stresses: number }
    | { phase: 'cancel', status: 'stopped' | 'failed' | 'withdrawn' }

/** A stress of one clip, on the playback clock. */
interface ClipStress { id: string, atMs: number, strength: number }

interface ClipState {
  tracker: SpeechAccentTracker
  /** Playback clock time of the clip's first sample, as scheduled, then as played; before it, the clip has none. */
  startMs: number | null
  stresses: ClipStress[]
}

/**
 * Times the body's speech acting to the played audio. Each decoded buffer is read for stresses before it is scheduled;
 * the turn's opening buffer may ask the playback for a lead-in, as long as a beat on the first stress it acts still needs to
 * prepare (never longer than `allowanceMs`, which the playback also caps). Stresses are kept on the playback clock and
 * handed to the body as seconds from now, again once the clip is audible, so the body follows the audio as it plays. One
 * that sounded stays in the list for `SPEECH_SYNC_SECONDS`, the most by which a beat may miss it.
 * A clip withdrawn before it was heard cancels what the body prepared; a stopped clip cancels too.
 */
export class SpeechActing {
  private readonly clips = new Map<string, ClipState>()
  /** The stresses of clips that played out, while they still count as just sounded. */
  private played: ClipStress[] = []

  constructor(private readonly options: {
    /** The body that acts speech now, or null. */
    body: () => SpeechActingBody | null
    /** The playback clock, milliseconds. */
    nowMs: () => number
    /** The most lead-in to ask for, milliseconds. */
    allowanceMs: number
    /** Told what each buffer and early stop did, for the dev QA event log. */
    onReport?: (report: SpeechActingReport) => void
  }) {}

  /** A buffer of clip `clipId` is decoded and about to be scheduled. Returns the lead-in to ask for, milliseconds. */
  ready(clipId: string, audio: ReadyAudio & { readonly opening: boolean }): number {
    const body = this.options.body()
    let clip = this.clips.get(clipId)
    if (!clip) {
      clip = { tracker: createSpeechAccentTracker(), startMs: null, stresses: [] }
      this.clips.set(clipId, clip)
    }
    // Each buffer plays from its own scheduled time: a streamed block that arrives late starts after a gap.
    let bufferAtMs = audio.playableAtMs
    const found = clip.tracker.push(audio.samples, audio.sampleRate, audio.offsetMs / 1000)
    let leadMs = 0
    const fromPlayable = found.map(accent => ({ in: accent.at - audio.offsetMs / 1000, strength: accent.strength }))
    if (body && audio.opening && fromPlayable.length > 0) {
      const lead = body.speechLead(fromPlayable, this.options.allowanceMs / 1000)
      leadMs = Math.max(0, Math.min(this.options.allowanceMs, lead * 1000))
      bufferAtMs += leadMs
    }
    clip.startMs ??= bufferAtMs - audio.offsetMs
    const known = clip.stresses.length
    clip.stresses.push(...found.map((accent, index) => ({ id: `${clipId}/${known + index}`, atMs: bufferAtMs + accent.at * 1000 - audio.offsetMs, strength: accent.strength })))
    if (body && found.length > 0)
      this.deliver(body)
    this.options.onReport?.({ phase: 'ready', opening: audio.opening, acting: body !== null, leadMs, firstStressMs: fromPlayable.length === 0 ? null : Math.round(fromPlayable[0]!.in * 1000), stresses: found.length })
    return leadMs
  }

  /** The clip's first sample is audible at `startedAtMs`: its stresses follow the played audio from here. */
  started(clipId: string, startedAtMs: number): void {
    const clip = this.clips.get(clipId)
    if (!clip || clip.startMs === null)
      return
    const shift = startedAtMs - clip.startMs
    clip.startMs = startedAtMs
    for (const stress of clip.stresses)
      stress.atMs += shift
    const body = this.options.body()
    if (body)
      this.deliver(body)
  }

  /** The clip played out. A clip that was stopped, failed or withdrawn before it was heard cancels the body's speech. */
  ended(clipId: string, status: 'ended' | 'stopped' | 'failed' | 'withdrawn'): void {
    const clip = this.clips.get(clipId)
    if (!clip)
      return
    this.clips.delete(clipId)
    if (status === 'ended')
      this.played = this.listed([...this.played, ...clip.stresses])
    else
      this.options.onReport?.({ phase: 'cancel', status })
    const body = this.options.body()
    if (!body)
      return
    if (status !== 'ended')
      body.cancelSpeech()
    this.deliver(body)
  }

  /**
   * Every clip is gone because the turn left. A clip still here was interrupted before it played out, and its own
   * withdrawal or stop arrives only after this, so the body drops what it prepared now.
   */
  clear(): void {
    const had = this.clips.size > 0
    this.clips.clear()
    this.played = []
    if (had)
      this.options.body()?.cancelSpeech()
  }

  /** Those of `stresses` that are still to come or just sounded. */
  private listed(stresses: ClipStress[]): ClipStress[] {
    const oldestMs = this.options.nowMs() - SPEECH_SYNC_SECONDS * 1000
    return stresses.filter(stress => stress.atMs >= oldestMs)
  }

  private deliver(body: SpeechActingBody): void {
    const now = this.options.nowMs()
    const stresses = this.listed([...[...this.clips.values()].flatMap(clip => clip.stresses), ...this.played])
      .sort((a, b) => a.atMs - b.atMs)
      .map(stress => ({ id: stress.id, in: (stress.atMs - now) / 1000, strength: stress.strength }))
    body.speak(this.clips.size > 0 ? stresses : null)
  }
}
