/** Playback speeds, slowest first. The last one is real time. */
export const SPEEDS = [0.25, 0.5, 1] as const

/** A stretch of motion time in seconds, `from` included and `to` excluded. */
export interface TimeSpan {
  from: number
  to: number
}

/** What a pose recording's header says about its time. */
interface RecordingTiming {
  hz: number
  frames: number
  scoredFrom: number
}

/**
 * The motion time a scene plays: the scored part of the recording, on the recording's own clock, cut to the scored
 * part of the reference when that is shorter. `referenceOffsetSeconds` is added to the scene's time to get the
 * reference's, so both sides start their scored part together whatever their warm-ups. With `wholeRun`, as a replay
 * asks, both play from their first frame, warm-up included.
 */
export function sceneTiming(recording: RecordingTiming, reference?: RecordingTiming, wholeRun = false): { span: TimeSpan, hz: number, referenceOffsetSeconds: number } {
  if (wholeRun)
    return sceneTiming({ ...recording, scoredFrom: 0 }, reference && { ...reference, scoredFrom: 0 })
  const scoredSeconds = (timing: RecordingTiming) => timing.frames / timing.hz - timing.scoredFrom
  const seconds = Math.min(scoredSeconds(recording), reference ? scoredSeconds(reference) : Infinity)
  return {
    span: { from: recording.scoredFrom, to: recording.scoredFrom + seconds },
    hz: recording.hz,
    referenceOffsetSeconds: reference ? reference.scoredFrom - recording.scoredFrom : 0,
  }
}

/**
 * The page's one clock: the motion time every side shows. It advances only in `tick`, by the time the render loop
 * passes, so it never reads a clock of its own. Its fields are plain values, so a Vue `reactive` can wrap it.
 */
export class TransportClock {
  timeSeconds: number
  playing = false
  /** An index into `SPEEDS`. */
  speed = SPEEDS.length - 1
  /** The stretch that repeats, or null when the whole span does. */
  loop: TimeSpan | null = null

  /** `span` is the motion time the scene plays; `hz` is the recording's frame rate, which a frame step moves by. */
  constructor(readonly span: TimeSpan, readonly hz: number) {
    this.timeSeconds = span.from
  }

  /** The stretch the clock stays in: the loop, or the whole span. */
  get range(): TimeSpan {
    return this.loop ?? this.span
  }

  /** The recording frame at the clock's time. */
  get frame(): number {
    return Math.floor(this.timeSeconds * this.hz + 1e-6)
  }

  /** Advances a playing clock by `deltaSeconds` of render time at the current speed, and wraps at the end of the range. */
  tick(deltaSeconds: number): void {
    if (!this.playing)
      return
    const { from, to } = this.range
    const next = this.timeSeconds + deltaSeconds * SPEEDS[this.speed]
    this.timeSeconds = next >= to ? from : next
  }

  toggle(): void {
    this.playing = !this.playing
  }

  /** Moves to `timeSeconds`, kept inside the range: at most the start of the last recorded frame in it. Playing goes on from there. */
  seek(timeSeconds: number): void {
    const { from, to } = this.range
    const lastFrameSeconds = (Math.ceil(to * this.hz - 1e-6) - 1) / this.hz
    this.timeSeconds = Math.min(Math.max(timeSeconds, from), Math.max(from, lastFrameSeconds))
  }

  /** Pauses and moves one recorded frame back or forward. */
  step(direction: -1 | 1): void {
    this.playing = false
    this.seek((this.frame + direction) / this.hz)
  }

  /** Moves the speed one place slower or faster, and stays at either end. */
  shiftSpeed(direction: -1 | 1): void {
    this.speed = Math.min(Math.max(this.speed + direction, 0), SPEEDS.length - 1)
  }

  /** Sets where the loop starts or ends to the clock's time. A loop shorter than two frames is no loop. */
  markLoop(end: 'from' | 'to'): void {
    const current = this.range
    const next = end === 'from' ? { from: this.timeSeconds, to: current.to } : { from: current.from, to: this.timeSeconds }
    this.loop = next.to - next.from > 2 / this.hz ? next : null
  }

  clearLoop(): void {
    this.loop = null
  }
}
