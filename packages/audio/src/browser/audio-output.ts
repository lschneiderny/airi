import type { PcmBlock, PlaybackGate, PlayedAudio, PlayingAudio, ReadyAudio } from '@proj-airi/pipelines-audio'

/**
 * One clip on a Web Audio context.
 *
 * Blocks are scheduled back to back on the context clock. The rendered interval comes from scheduled
 * node times, not from JavaScript timers. The first block may wait a lead-in that `onReady` asks for; the clip
 * announces its start only once the context clock reaches its first sample, and a stop before then keeps it silent.
 *
 * With a gate, the clip plays into the gate, and its start is announced only once the gate passed audio: a group whose
 * gate was withdrawn before its first sample shows no start, even when its stop reaches this clip after that sample's time.
 */
export class AudioOutput implements PlayingAudio {
  private readonly completion = Promise.withResolvers<PlayedAudio>()
  private readonly scheduling = Promise.withResolvers<number | undefined>()
  private readonly gain: GainNode
  private readonly nodes = new Map<AudioBufferSourceNode, { start: number, duration: number }>()
  private reader: ReadableStreamDefaultReader<PcmBlock> | undefined
  private nextStart: number
  private throughMs = 0
  /** Context seconds of the first scheduled sample and of the last rendered sample. */
  private firstStart: number | undefined
  private renderedEnd: number | undefined
  private ended = false
  private stopped = false
  private stoppedAt: number | undefined
  private settled = false
  private started = false
  /** Whether `onStart` ran: the first sample became audible. */
  private announced = false
  /** The gate's decision on the start, once the clock reached the first sample: it announces the start when audio passed. */
  private starting: Promise<void> | undefined
  /** Resolved when the clip settles, so a start still waiting for audio asks the gate where it stands. */
  private readonly ending = Promise.withResolvers<void>()
  private announceTimer: ReturnType<typeof setTimeout> | undefined
  /** Seconds of audio scheduled so far, where the next buffer starts in the clip. */
  private offset = 0
  readonly done = this.completion.promise
  readonly scheduled = this.scheduling.promise

  constructor(private readonly context: AudioContext, audio: Blob | ReadableStream<PcmBlock>, destination: AudioNode, private readonly options?: {
    /** Earliest context time, in milliseconds, for the first sample. */
    startAtMs?: number
    onStart?: (startedAtMs: number) => void
    onReady?: (audio: ReadyAudio) => number | void
    maxLeadMs?: number
    /** The gate of the clip's group, which `destination` belongs to. */
    gate?: PlaybackGate<AudioNode>
  }) {
    this.gain = context.createGain()
    this.gain.connect(destination)
    this.nextStart = Math.max(context.currentTime, (options?.startAtMs ?? 0) / 1000)
    context.addEventListener('statechange', this.contextChanged)
    void this.load(audio).catch(cause => this.finish(cause instanceof Error ? cause : new Error('Audio playback failed', { cause })))
  }

  private async load(audio: Blob | ReadableStream<PcmBlock>) {
    if (this.context.state !== 'running')
      throw new Error('Playback requires a running audio context')
    if (audio instanceof Blob) {
      const decoded = await this.context.decodeAudioData(await audio.arrayBuffer())
      if (!this.stopped)
        this.schedule(decoded)
    }
    else {
      this.reader = audio.getReader()
      try {
        while (!this.stopped) {
          const result = await this.reader.read()
          if (result.done || this.stopped)
            break
          const block = result.value
          const buffer = this.context.createBuffer(block.channels.length, block.channels[0].length, block.sampleRate)
          block.channels.forEach((channel, index) => buffer.copyToChannel(new Float32Array(channel), index))
          this.schedule(buffer)
        }
      }
      finally {
        this.reader.releaseLock()
        this.reader = undefined
      }
    }
    this.ended = true
    this.scheduling.resolve(this.stopped || this.firstStart === undefined ? undefined : this.nextStart * 1000)
    if (!this.nodes.size)
      this.finish()
  }

  private schedule(buffer: AudioBuffer) {
    if (this.stopped || this.settled)
      return
    const source = this.context.createBufferSource()
    source.buffer = buffer
    source.connect(this.gain)
    const playable = Math.max(this.context.currentTime, this.nextStart)
    const first = this.firstStart === undefined
    const lead = this.options?.onReady?.({ samples: buffer.getChannelData(0), sampleRate: buffer.sampleRate, offsetMs: this.offset * 1000, playableAtMs: playable * 1000, first })
    this.offset += buffer.duration
    // The callback may have stopped the clip.
    if (this.stopped || this.settled)
      return
    // The lead-in counts from when the buffer could play, so time the callback took is part of it. A start the clock
    // passed while the callback ran moves to now: a source started in the past plays late, and the next one would overlap it.
    const asked = first && typeof lead === 'number' && lead > 0 ? playable + Math.min(lead, this.options?.maxLeadMs ?? 0) / 1000 : playable
    const start = Math.max(this.context.currentTime, asked)
    this.nextStart = start + buffer.duration
    this.nodes.set(source, { start, duration: buffer.duration })
    this.firstStart ??= start
    /** Triggering workflow: scheduled source ends → rendered interval → output drain or silence receipt. */
    source.onended = () => {
      const entry = this.nodes.get(source)
      if (!entry)
        return
      // A node that no fade stopped played its whole buffer. Do not measure it with `currentTime`, because Chromium can
      // fire `ended` before `currentTime` passes the end.
      const rendered = Math.max(0, Math.min(entry.duration, (this.stoppedAt ?? entry.start + entry.duration) - entry.start))
      this.throughMs += rendered * 1000
      // A node that a fade stopped before its start rendered nothing and must not extend the interval.
      if (rendered > 0)
        this.renderedEnd = Math.max(this.renderedEnd ?? 0, entry.start + rendered)
      this.nodes.delete(source)
      source.disconnect()
      if (!this.nodes.size && (this.ended || this.stopped))
        this.finish()
    }
    source.start(start)
    if (!this.started) {
      this.started = true
      this.announce(start)
    }
  }

  /** Calls `onStart` once the context clock reaches `start`, the first sample. */
  private announce(start: number) {
    if (this.stopped || this.settled)
      return
    const wait = start - this.context.currentTime
    if (wait <= 0) {
      this.confirmStart(start)
      return
    }
    // A timer can fire before the audio clock gets there, so each wake checks the clock again.
    this.announceTimer = setTimeout(() => {
      this.announceTimer = undefined
      this.announce(start)
    }, Math.max(1, wait * 1000))
  }

  /**
   * Announces the start of the sample at `start`, context seconds, which the clock reached: at once without a gate, and
   * with one once the gate passed audio. A gate that was withdrawn first, or that passed nothing by the time the clip
   * settles, leaves the clip unannounced.
   */
  private confirmStart(start: number) {
    if (this.announced || this.starting)
      return
    const gate = this.options?.gate
    if (!gate) {
      this.announced = true
      this.options?.onStart?.(start * 1000)
      return
    }
    this.starting = Promise.race([gate.decided, this.ending.promise.then(() => gate.check())]).then((state) => {
      if (state === 'audible' && !this.announced) {
        this.announced = true
        try {
          this.options?.onStart?.(start * 1000)
        }
        catch (error) {
          // Reported as an announcement timer's throw would be; the clip plays on and settles.
          reportError(error)
        }
      }
    }, () => {})
  }

  stop(options: { fadeMs: number }): Promise<PlayedAudio> {
    if (this.stopped || this.settled)
      return this.done
    // The first sample may already be audible while the announcement timer still waits: it started, so it fades, and its
    // start is announced once the stop is in place, so an observer that throws cannot leave the clip playing.
    const unannounced = !this.announced && this.firstStart !== undefined && this.context.currentTime >= this.firstStart
    if (unannounced && !this.options?.gate)
      this.announced = true
    try {
      return this.stopNow(options, unannounced)
    }
    finally {
      if (unannounced) {
        if (this.options?.gate)
          this.confirmStart(this.firstStart!)
        else
          this.options?.onStart?.(this.firstStart! * 1000)
      }
    }
  }

  private stopNow(options: { fadeMs: number }, reached = false): Promise<PlayedAudio> {
    this.stopped = true
    void this.reader?.cancel('Playback stopped').catch(() => {})
    if (!this.nodes.size) {
      this.finish()
      return this.done
    }
    if (this.context.state !== 'running') {
      this.finish(new Error('Playback context cannot confirm fade completion'))
      return this.done
    }
    const start = this.context.currentTime
    // A clip stopped before its first sample stays silent: no fade lets it in. Once the clock reached that sample it
    // fades as any heard clip, unless its gate is known to be withdrawn and so passes nothing.
    const fades = (this.announced || reached || this.starting) && this.options?.gate?.verdict !== 'withdrawn'
    const end = start + (fades ? options.fadeMs / 1000 : 0)
    clearTimeout(this.announceTimer)
    this.announceTimer = undefined
    this.stoppedAt = end
    this.gain.gain.cancelScheduledValues(start)
    this.gain.gain.setValueAtTime(this.gain.gain.value, start)
    this.gain.gain.linearRampToValueAtTime(0, end)
    this.nodes.forEach((_entry, source) => source.stop(end))
    // The gate's verdict can reach this thread after the stop: a withdrawn gate passed nothing, so the fade ends now.
    const gate = this.options?.gate
    if (fades && gate) {
      void gate.decided.then((verdict) => {
        if (verdict !== 'withdrawn' || this.settled)
          return
        const now = this.context.currentTime
        this.stoppedAt = Math.min(this.stoppedAt ?? now, now)
        this.nodes.forEach((_entry, source) => source.stop(now))
      }, () => {})
    }
    return this.done
  }

  /** Triggering workflow: browser suspends or closes the audio context → fail pending playback and silence receipt. */
  private readonly contextChanged = () => {
    if (this.context.state !== 'running' && !this.settled)
      this.finish(new Error('Audio context stopped during playback'))
  }

  private finish(error?: Error) {
    if (this.settled)
      return
    this.settled = true
    this.stopped = true
    this.scheduling.resolve(undefined)
    clearTimeout(this.announceTimer)
    this.announceTimer = undefined
    void this.reader?.cancel(error).catch(() => {})
    this.context.removeEventListener('statechange', this.contextChanged)
    this.nodes.forEach((_entry, source) => {
      source.onended = null
      source.stop()
      source.disconnect()
    })
    this.nodes.clear()
    this.gain.disconnect()
    if (error) {
      // A failed clip announces nothing more.
      this.announced = true
      this.completion.reject(error)
      return
    }
    // A long main-thread task can hold the start timer until after the clip ended: it still played, so announce it.
    if (!this.announced && this.renderedEnd !== undefined)
      this.confirmStart(this.firstStart!)
    this.ending.resolve()
    const played = this.firstStart === undefined || this.renderedEnd === undefined
      ? { throughMs: this.throughMs }
      : { throughMs: this.throughMs, interval: { startMs: this.firstStart * 1000, endMs: this.renderedEnd * 1000 } }
    // The start comes first: a caller that reads the result sees whether the clip was heard. Behind a gate, a clip
    // that never started rendered nothing anyone heard.
    const settle = () => this.completion.resolve(this.options?.gate && !this.announced ? { throughMs: 0 } : played)
    if (this.starting)
      void this.starting.then(settle)
    else
      settle()
  }
}
