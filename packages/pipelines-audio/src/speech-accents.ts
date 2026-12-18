/** A rise of the voice above its recent level: where a stressed syllable starts. */
export interface SpeechAccent {
  /** Seconds from the start of the clip. */
  readonly at: number
  /** How loud the syllable gets against the loudest voice heard so far in the clip, 0 to 1. */
  readonly strength: number
}

/** Seconds per level frame. */
const HOP = 0.01
/** Envelope time constants, seconds: the fast one follows syllables, the slow one the phrase level. */
const FAST = 0.04
const SLOW = 0.25
/** An onset crosses `TRIGGER` of the reference level and rearms once it falls below `REARM`. */
const TRIGGER = 0.12
const REARM = 0.05
/** The fewest seconds between two accents. */
const MIN_GAP = 0.12
/** Seconds after an onset over which its syllable's loudness is read. */
const PEAK_WINDOW = 0.12
/** Below this RMS the clip is treated as silence and has no accents. */
const SILENCE = 0.003

/**
 * Finds the accents of one clip's audio as its buffers arrive, before they play. Each buffer is read in 10 ms frames;
 * a fast and a slow envelope of the frames' loudness, relative to the loudest frame heard so far in the clip, give an
 * onset where the voice rises above its recent level, as the stage's lip-sync onset detector does with the mouth level,
 * dated back to where that rise began.
 * Buffers must arrive in order. A streamed clip's accents depend only on the audio already pushed, so an early buffer
 * knows only its own accents. A partial frame at the end of a buffer is carried into the next, so streamed blocks of
 * any size read as the whole clip would.
 */
export function createSpeechAccentTracker() {
  let fast = 0
  let slow = 0
  let armed = true
  let reference = 0
  let lastAt = Number.NEGATIVE_INFINITY
  /** Clip seconds of the last frame before the voice began to rise: where the syllable that crosses next starts. */
  let riseAt = 0
  /** Samples of a partial frame left at the end of the last buffer, and the clip seconds where they start. */
  let carry = new Float32Array(0)
  let carryAt = 0

  /** The accents of the next buffer, which starts `offset` seconds into the clip. */
  function push(buffer: Float32Array, sampleRate: number, bufferOffset: number): SpeechAccent[] {
    const hop = Math.max(1, Math.round(sampleRate * HOP))
    let samples = buffer
    let offset = bufferOffset
    if (carry.length > 0) {
      samples = new Float32Array(carry.length + buffer.length)
      samples.set(carry)
      samples.set(buffer, carry.length)
      offset = carryAt
    }
    const frames = Math.floor(samples.length / hop)
    carry = samples.slice(frames * hop)
    carryAt = offset + frames * hop / sampleRate
    const levels = new Float32Array(frames)
    for (let frame = 0; frame < frames; frame++) {
      let sum = 0
      for (let i = frame * hop; i < (frame + 1) * hop; i++)
        sum += samples[i]! * samples[i]!
      levels[frame] = Math.sqrt(sum / hop)
    }
    // The whole buffer is known before it plays, so its loudest frame may set the reference for its own onsets.
    for (const level of levels)
      reference = Math.max(reference, level)
    if (reference < SILENCE) {
      // Silence so far: a syllable that rises next starts after it.
      riseAt = carryAt
      return []
    }
    const seconds = hop / sampleRate
    const kFast = Math.exp(-seconds / FAST)
    const kSlow = Math.exp(-seconds / SLOW)
    const peakFrames = Math.max(1, Math.round(PEAK_WINDOW / seconds))
    const accents: SpeechAccent[] = []
    for (let frame = 0; frame < frames; frame++) {
      const level = levels[frame]! / reference
      fast = level + (fast - level) * kFast
      slow = level + (slow - level) * kSlow
      const onset = fast - slow
      if (onset < REARM) {
        armed = true
        riseAt = offset + frame * seconds
      }
      if (!armed || onset < TRIGGER)
        continue
      armed = false
      // The accent is where the rise began, not where it crossed the trigger: a quiet syllable crosses later.
      const at = riseAt
      if (at - lastAt < MIN_GAP)
        continue
      lastAt = at
      let peak = 0
      for (let i = frame; i < Math.min(frames, frame + peakFrames); i++)
        peak = Math.max(peak, levels[i]! / reference)
      accents.push({ at: Math.round(at * 1000) / 1000, strength: Math.round(Math.min(1, peak) * 1000) / 1000 })
    }
    return accents
  }

  return { push }
}

export type SpeechAccentTracker = ReturnType<typeof createSpeechAccentTracker>
