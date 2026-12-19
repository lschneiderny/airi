import type { LiveAudioSource, PcmBlock } from './audio-input'

import { nanoid } from 'nanoid/non-secure'

import { AudioInput } from './audio-input'

/**
 * How much of one clip was rendered, and when, on the driver clock.
 *
 * A caller aligns later output with `interval`, for example a clip that starts 2 seconds after this one ends.
 * Estimated rendered position is not proof of perception or an exact spoken word boundary.
 */
export interface PlayedAudio {
  readonly throughMs: number
  /** Driver clock milliseconds of the first and last rendered sample. Undefined when no audio was rendered. */
  readonly interval?: { readonly startMs: number, readonly endMs: number }
}

/** The group's output state when it settled, with the rendered audio of each clip that started. */
export type PlaybackReceipt = {
  readonly groupId: string
  readonly played: readonly ({ readonly clipId: string } & PlayedAudio)[]
} & ({ readonly status: 'silent' } | { readonly status: 'failed', readonly error: Error })

/** Clip cancellation stops only its audio and preserves the containing group's remaining queue. */
export interface PlaybackClip {
  readonly id: string
  readonly audio: Blob | ReadableStream<PcmBlock>
  readonly signal?: AbortSignal
  /**
   * Earliest driver clock time, in milliseconds, for the first sample. Omission starts when audio is ready.
   * A group still starts clips in order, so a clip never starts before the previous clip ends.
   */
  readonly startAtMs?: number
  /**
   * Silence, milliseconds, between the end of the group's clip before this one and this clip's first sample, on the
   * driver clock. Absent means none: the clip follows without a gap once its audio is ready.
   */
  readonly pauseBeforeMs?: number
  /**
   * The driver calls this once, when the clip's first sample becomes audible on the driver clock: not when it is
   * scheduled, so a sample scheduled for later announces nothing until it plays, and a clip stopped before then never
   * starts. `startedAtMs` is the driver clock time of that sample.
   */
  readonly onStart?: (startedAtMs: number) => void
  /**
   * The driver calls this for each buffer of the clip once its samples are decoded and before it schedules them, in
   * order. It returns the lead-in, in milliseconds, that the first buffer waits after it could otherwise play; the
   * driver clamps it to `maxLeadMs` and ignores it for later buffers, which follow back to back.
   */
  readonly onReady?: (audio: ReadyAudio) => number | void
  /** The most lead-in the clip's first buffer may take, milliseconds. Absent means none. */
  readonly maxLeadMs?: number
}

/** One decoded buffer of a clip, before it is scheduled. */
export interface ReadyAudio {
  /** The first channel's samples. Read them during the call; the driver may reuse the memory afterwards. */
  readonly samples: Float32Array
  readonly sampleRate: number
  /** Where this buffer starts in the clip, milliseconds of audio. */
  readonly offsetMs: number
  /** Driver clock time, milliseconds, at which this buffer would play without a lead-in. */
  readonly playableAtMs: number
  /** Whether this is the clip's first buffer, the only one a lead-in applies to. */
  readonly first: boolean
}

/**
 * Decides on the audio clock whether a group's audio was heard. A gate passes the group's audio until something cancels
 * it: when no sample of the group has passed it yet, it stays silent for good, otherwise it keeps passing and a stop
 * fades the audio as usual. Its decision is the only one: a clip of the group counts as started only when the gate
 * passed audio, so a group withdrawn before its first sample shows no start, however late its stop reaches the clips.
 *
 * Another thread can withdraw the same gate before the thread that plays the clips takes the stop; `TNode` is the node
 * of the platform graph that the group's clips play into.
 */
export interface PlaybackGate<TNode = never> {
  readonly node: TNode
  /**
   * Silences the gate for good when it has passed no audio yet. Resolves `withdrawn` in that case and `audible` when
   * audio already passed; the decision never changes once made.
   */
  withdraw: () => Promise<PlaybackGateVerdict>
  /** Resolves once the gate passed audio or was withdrawn, whichever came first. */
  readonly decided: Promise<PlaybackGateVerdict>
  /** The decision as this thread already knows it, so a stop of a withdrawn gate's clips need not fade silence. */
  readonly verdict?: PlaybackGateVerdict
  /** The gate's state now, after every sample rendered so far: `open` while it has passed no audio and is not withdrawn. */
  check: () => Promise<PlaybackGateVerdict | 'open'>
  /** Releases the gate once its group settled; the group calls it. */
  close?: () => void
}

export type PlaybackGateVerdict = 'audible' | 'withdrawn'

/** Stop resolves only after silence. Driver failure rejects instead of reporting false silence. */
export interface PlayingAudio {
  readonly done: Promise<PlayedAudio>
  /**
   * Resolves once every sample of the clip is scheduled, with the driver clock time, milliseconds, at which its last
   * sample ends; undefined when the clip stopped or failed first. A group starts the next clip then, at that time, so
   * the two play back to back however late the first one's `done` arrives. A driver that cannot tell leaves it out,
   * and the group starts the next clip after `done`.
   */
  readonly scheduled?: Promise<number | undefined>
  stop: (options: { fadeMs: number }) => Promise<PlayedAudio>
}

/**
 * The platform owns the audio clock, decoding, audio-clock fades, and owned node cleanup.
 *
 * `TNode` is the node type of the platform audio graph, for example `AudioNode` in a browser. A driver without a graph keeps `never`.
 */
export interface PlaybackDriver<TNode = never> {
  /** Current audio clock time in milliseconds. `startAtMs` and `PlayedAudio.interval` use this clock. */
  nowMs: () => number
  /** Plays `clip`, into `gate` when its group has one. */
  play: (clip: PlaybackClip, gate?: PlaybackGate<TNode>) => PlayingAudio
  /**
   * The mixed audio of every clip that this driver plays, as it leaves the driver.
   * A driver that cannot read its own output leaves it out.
   */
  readonly output?: LiveAudioSource
  /**
   * Connects a node of the platform graph to the mixed audio, after the fades of each clip. Returns the disconnection.
   * Use it for consumers that need a graph node, such as a lip sync worklet. A driver without a graph leaves it out.
   */
  connect?: (node: TNode) => () => void
}

/** Group identity is fresh even when labels match. Finished and stopped groups cannot reopen. */
export interface PlaybackGroup {
  readonly id: string
  /** The caller's name for diagnostics, for example a conversation turn. It does not affect playback. */
  readonly label: string
  enqueue: (clip: PlaybackClip) => Promise<'ended' | 'stopped' | 'failed'>
  finish: () => Promise<PlaybackReceipt>
  stop: (options: { fadeMs: number }) => Promise<PlaybackReceipt>
}

/** Conversation ownership stays outside this audio-only contract. */
export interface AudioPlayback<TNode = never> {
  /** Current driver clock time in milliseconds, for callers that compute `startAtMs`. */
  nowMs: () => number
  /** `gate`, when given, belongs to this group alone; the group withdraws it when it stops or fails. */
  openGroup: (label: string, options?: { gate?: PlaybackGate<TNode> }) => PlaybackGroup
  /** The played audio as a shared input. Undefined when the driver cannot read its output. */
  readonly output?: AudioInput
  /** Connects a platform graph node to the played audio, see {@link PlaybackDriver.connect}. */
  readonly connect?: (node: TNode) => () => void
}

interface PendingClip {
  readonly clip: PlaybackClip
  readonly result: ReturnType<typeof Promise.withResolvers<'ended' | 'stopped' | 'failed'>>
}

function releaseClip(clip: PlaybackClip) {
  if (clip.audio instanceof ReadableStream)
    return clip.audio.cancel('Playback discarded the clip').catch(() => {})
}

interface ActiveClip {
  readonly entry: PendingClip
  readonly audio: PlayingAudio
  release: () => void
  /** Driver clock time its last sample ends, once all of it is scheduled. */
  endMs?: number
  /** Its start notice, held until every clip ahead of it started, and `'done'` once delivered or when it has none. */
  start?: (() => void) | 'done'
}

/**
 * Plays its clips in order. The next clip starts as soon as the one ahead of it has scheduled all of its samples, at the
 * time that clip ends plus the next one's `pauseBeforeMs`, so consecutive clips meet on the driver clock instead of
 * after a JavaScript end callback. It goes ahead only for a clip under the same abort signal, which a cancellation
 * stops together with the clip ahead; any other clip waits for the end of the one before it.
 */
class OutputGroup<TNode> implements PlaybackGroup {
  readonly id = nanoid()
  private readonly completion = Promise.withResolvers<PlaybackReceipt>()
  private readonly pending: PendingClip[] = []
  private readonly played = new Map<string, PlayedAudio>()
  private readonly ids = new Set<string>()
  /** Clips handed to the driver that have not settled, in play order. */
  private readonly active: ActiveClip[] = []
  /** Driver clock time the last clip handed to the driver ends, once known. */
  private tailEndMs: number | undefined
  private sealed = false
  private stopping = false
  private settled = false

  constructor(private readonly driver: PlaybackDriver<TNode>, readonly label: string, private readonly gate?: PlaybackGate<TNode>) {}

  enqueue(clip: PlaybackClip) {
    if (clip.startAtMs !== undefined && !Number.isFinite(clip.startAtMs)) {
      void releaseClip(clip)
      throw new Error('Clip start time must be finite')
    }
    if (clip.pauseBeforeMs !== undefined && (!Number.isFinite(clip.pauseBeforeMs) || clip.pauseBeforeMs < 0)) {
      void releaseClip(clip)
      throw new Error('Clip pause must be finite and nonnegative')
    }
    if (this.sealed || clip.signal?.aborted) {
      void releaseClip(clip)
      return Promise.resolve('stopped' as const)
    }
    if (this.ids.has(clip.id)) {
      void releaseClip(clip)
      return Promise.resolve('failed' as const)
    }
    this.ids.add(clip.id)
    const entry = { clip, result: Promise.withResolvers<'ended' | 'stopped' | 'failed'>() }
    this.pending.push(entry)
    this.next()
    return entry.result.promise
  }

  finish() {
    this.sealed = true
    this.next()
    return this.completion.promise
  }

  stop(options: { fadeMs: number }) {
    if (!Number.isFinite(options.fadeMs) || options.fadeMs < 0)
      throw new Error('Fade duration must be finite and nonnegative')
    if (this.stopping || this.settled)
      return this.completion.promise
    this.sealed = true
    this.stopping = true
    // The gate decides on the audio clock whether anything was heard, before any clip takes the stop.
    void this.gate?.withdraw().catch(() => {})
    for (const entry of this.pending.splice(0)) {
      void releaseClip(entry.clip)
      entry.result.resolve('stopped')
    }
    const active = this.active.splice(0)
    if (active.length === 0) {
      this.complete()
    }
    else {
      // A clip still waiting for its first sample stops silently; the one that plays fades.
      void Promise.all(active.map(clip => Promise.resolve().then(() => clip.audio.stop(options)).then((receipt) => {
        clip.release()
        this.played.set(clip.entry.clip.id, receipt)
        clip.entry.result.resolve('stopped')
      }, (cause) => {
        clip.release()
        clip.entry.result.resolve('failed')
        throw cause
      }))).then(() => this.complete(), cause => this.fail(cause))
    }
    return this.completion.promise
  }

  /** Triggering workflow: group enqueue, a clip fully scheduled, or driver completion → next owned clip → platform playback. */
  private next() {
    if (this.settled || this.stopping)
      return
    let entry = this.pending.shift()
    while (entry?.clip.signal?.aborted) {
      void releaseClip(entry.clip)
      entry.result.resolve('stopped')
      entry = this.pending.shift()
    }
    if (!entry) {
      if (this.sealed && this.active.length === 0)
        this.complete()
      return
    }
    const ahead = this.active.at(-1)
    if (ahead && (ahead.endMs === undefined || ahead.entry.clip.signal !== entry.clip.signal)) {
      this.pending.unshift(entry)
      return
    }
    const { clip } = entry
    try {
      const pause = clip.pauseBeforeMs ?? 0
      const after = this.tailEndMs !== undefined ? this.tailEndMs + pause : pause > 0 ? this.driver.nowMs() + pause : undefined
      const startAtMs = after === undefined ? clip.startAtMs : Math.max(clip.startAtMs ?? after, after)
      // Starts are delivered in play order: on a busy main thread a short clip's start timer can run after the next clip's.
      let active: ActiveClip | undefined
      let early: (() => void) | undefined
      const onStart = clip.onStart && ((startedAtMs: number) => {
        const start = () => clip.onStart!(startedAtMs)
        if (!active) {
          early = start
        }
        else if (!this.active.includes(active)) {
          start()
        }
        else {
          active.start = start
          this.announce()
        }
      })
      active = { entry, audio: this.driver.play({ ...clip, startAtMs, onStart }, this.gate), release: () => {}, start: onStart ? early : 'done' }
      this.active.push(active)
      this.announce()
      this.tailEndMs = undefined
      let cancelled = false
      const finish = (receipt: PlayedAudio, status: 'ended' | 'stopped') => {
        active.release()
        const index = this.active.indexOf(active)
        if (index < 0 || this.stopping)
          return
        this.played.set(clip.id, receipt)
        // A clip that stopped early ends where its audio did, and one stopped before its first sample ends nowhere; the
        // next one keeps its pause after that.
        if (index === this.active.length - 1)
          this.tailEndMs = receipt.interval?.endMs ?? (status === 'ended' ? active.endMs : undefined)
        this.active.splice(index, 1)
        this.announce()
        entry.result.resolve(status)
        this.next()
      }
      const abort = () => {
        if (this.stopping || !this.active.includes(active) || cancelled)
          return
        cancelled = true
        void Promise.resolve().then(() => active.audio.stop({ fadeMs: 0 })).then(receipt => finish(receipt, 'stopped'), cause => this.fail(cause))
      }
      active.release = () => clip.signal?.removeEventListener('abort', abort)
      clip.signal?.addEventListener('abort', abort, { once: true })
      void active.audio.scheduled?.then((endMs) => {
        if (endMs === undefined || cancelled || !this.active.includes(active))
          return
        active.endMs = endMs
        if (this.active.at(-1) === active)
          this.tailEndMs = endMs
        this.next()
      }, () => {})
      void active.audio.done.then((receipt) => {
        if (!cancelled)
          finish(receipt, 'ended')
      }, cause => this.fail(cause))
      if (clip.signal?.aborted)
        abort()
    }
    catch (cause) {
      void releaseClip(clip)
      entry.result.resolve('failed')
      this.fail(cause)
    }
  }

  /** Delivers held start notices in play order, up to the first clip ahead that has not started. */
  private announce() {
    for (const active of this.active) {
      if (active.start === undefined)
        return
      if (active.start !== 'done') {
        const start = active.start
        active.start = 'done'
        start()
      }
    }
  }

  private fail(cause: unknown) {
    if (this.settled)
      return
    this.sealed = true
    void this.gate?.withdraw().catch(() => {})
    // Clips scheduled behind the one that failed still hold the driver: silence them.
    for (const active of this.active.splice(0)) {
      active.release()
      void Promise.resolve().then(() => active.audio.stop({ fadeMs: 0 })).catch(() => {})
      active.entry.result.resolve('failed')
    }
    this.pending.splice(0).forEach((entry) => {
      void releaseClip(entry.clip)
      entry.result.resolve('failed')
    })
    this.complete(cause instanceof Error ? cause : new Error('Playback failed', { cause }))
  }

  private complete(error?: Error) {
    if (this.settled)
      return
    this.settled = true
    this.gate?.close?.()
    const played = [...this.played].map(([clipId, audio]) => ({ clipId, ...audio }))
    this.completion.resolve(error ? { groupId: this.id, played, status: 'failed', error } : { groupId: this.id, played, status: 'silent' })
  }
}

/** Keeps group queues independent. It does not interpret speech signals or notify an agent. */
export class Playback<TNode = never> implements AudioPlayback<TNode> {
  /**
   * The played audio as a shared input, for observers such as a level meter. Undefined when the driver cannot read its output.
   *
   * The first subscriber opens the tap of the driver and the last one closes it, so an unobserved playback costs nothing.
   */
  readonly output: AudioInput | undefined
  readonly connect: ((node: TNode) => () => void) | undefined

  constructor(private readonly driver: PlaybackDriver<TNode>) {
    this.output = driver.output ? new AudioInput(driver.output) : undefined
    this.connect = driver.connect ? node => driver.connect!(node) : undefined
  }

  nowMs() {
    return this.driver.nowMs()
  }

  openGroup(label: string, options?: { gate?: PlaybackGate<TNode> }): PlaybackGroup {
    return new OutputGroup(this.driver, label, options?.gate)
  }
}
