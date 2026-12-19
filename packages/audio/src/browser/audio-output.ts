import type { PcmBlock, PlayedAudio, PlayingAudio, ReadyAudio } from '@proj-airi/pipelines-audio'

/**
 * One clip on a Web Audio context.
 *
 * Blocks are scheduled back to back on the context clock. The rendered interval comes from scheduled
 * node times, not from JavaScript timers. The first block may wait a lead-in that `onReady` asks for; the clip
 * announces its start only once the context clock reaches its first sample, and a stop before then keeps it silent.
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
      this.announced = true
      this.options?.onStart?.(start * 1000)
      return
    }
    // A timer can fire before the audio clock gets there, so each wake checks the clock again.
    this.announceTimer = setTimeout(() => {
      this.announceTimer = undefined
      this.announce(start)
    }, Math.max(1, wait * 1000))
  }

  stop(options: { fadeMs: number }): Promise<PlayedAudio> {
    if (this.stopped || this.settled)
      return this.done
    // The first sample may already be audible while the announcement timer still waits: it started, so it fades, and its
    // start is announced once the stop is in place, so an observer that throws cannot leave the clip playing.
    const unannounced = !this.announced && this.firstStart !== undefined && this.context.currentTime >= this.firstStart
    if (unannounced)
      this.announced = true
    try {
      return this.stopNow(options)
    }
    finally {
      if (unannounced)
        this.options?.onStart?.(this.firstStart! * 1000)
    }
  }

  private stopNow(options: { fadeMs: number }): Promise<PlayedAudio> {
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
    // A clip stopped before its first sample plays stays silent: no fade lets it in.
    const end = start + (this.announced ? options.fadeMs / 1000 : 0)
    clearTimeout(this.announceTimer)
    this.announceTimer = undefined
    this.stoppedAt = end
    this.gain.gain.cancelScheduledValues(start)
    this.gain.gain.setValueAtTime(this.gain.gain.value, start)
    this.gain.gain.linearRampToValueAtTime(0, end)
    this.nodes.forEach((_entry, source) => source.stop(end))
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
    if (error)
      this.completion.reject(error)
    else if (this.firstStart === undefined || this.renderedEnd === undefined)
      this.completion.resolve({ throughMs: this.throughMs })
    else
      this.completion.resolve({ throughMs: this.throughMs, interval: { startMs: this.firstStart * 1000, endMs: this.renderedEnd * 1000 } })
    // A long main-thread task can hold the start timer until after the clip ended: it still played, so announce it.
    if (!error && !this.announced && this.renderedEnd !== undefined) {
      this.announced = true
      this.options?.onStart?.(this.firstStart! * 1000)
    }
  }
}
