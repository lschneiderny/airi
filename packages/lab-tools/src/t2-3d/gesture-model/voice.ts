/**
 * The voice inputs a gesture model sees, built only from what the app hands the body at runtime: the lip-sync mouth
 * level in [0, 1] (`level`), and the two envelopes and the onset of Natural's `SpeechOnsetDetector`, recomputed here with
 * its constants so training and runtime read the same signal.
 */
export const VOICE_INPUTS = ['level', 'fast', 'slow', 'onset'] as const

/** `SpeechOnsetDetector` envelope time constants, seconds (`motion-driver-natural/src/speech-emphasis.ts`). */
const ENVELOPE = { fast: 0.04, slow: 0.25 }

/** Frame-major `VOICE_INPUTS.length` values per frame. */
export function voiceInputs(level: ArrayLike<number>, hz: number): Float32Array {
  const out = new Float32Array(level.length * VOICE_INPUTS.length)
  const dt = 1 / hz
  let fast = 0
  let slow = 0
  for (let i = 0; i < level.length; i++) {
    const input = Math.max(0, Math.min(1, Number.isFinite(level[i]) ? level[i] : 0))
    fast = input + (fast - input) * Math.exp(-dt / ENVELOPE.fast)
    slow = input + (slow - input) * Math.exp(-dt / ENVELOPE.slow)
    out.set([input, fast, slow, Math.max(0, fast - slow)], i * VOICE_INPUTS.length)
  }
  return out
}

/** Log10 RMS at or under this share of a clip's frames counts as silence when the level is normalised. */
const SILENCE_SHARE = 0.1
/** Log10 RMS at this share of a clip's frames reads as a fully open mouth. */
const LOUD_SHARE = 0.95
/** Smoothing of the level, seconds; the app's vowel driver eases its weights over about this long. */
const LEVEL_SMOOTHING = 0.06

/**
 * Approximates the lip-sync mouth level of a recorded voice: per output frame, the log RMS of mono 16-bit PCM, mapped
 * from the clip's quiet floor (`SILENCE_SHARE`) to its loud level (`LOUD_SHARE`) onto [0, 1], then eased. The app's
 * level comes from wLipSync's vowel weights, which are volume-gated the same way; the mapping is per clip because the
 * recordings' gain differs from the TTS voice's.
 */
export function levelFromPcm(samples: Int16Array, sampleRate: number, hz: number, frames: number): Float64Array {
  const per = sampleRate / hz
  const loudness = Float64Array.from({ length: frames }, (_, frame) => {
    const from = Math.floor(frame * per)
    const to = Math.min(samples.length, Math.floor((frame + 1) * per))
    let sum = 0
    for (let i = from; i < to; i++)
      sum += (samples[i] / 32768) ** 2
    return Math.log10(Math.sqrt(sum / Math.max(1, to - from)) + 1e-6)
  })
  const sorted = Float64Array.from(loudness).sort()
  const floor = sorted[Math.floor(SILENCE_SHARE * (frames - 1))]
  const loud = sorted[Math.floor(LOUD_SHARE * (frames - 1))]
  const span = Math.max(1e-6, loud - floor)
  const ease = Math.exp(-1 / (hz * LEVEL_SMOOTHING))
  let eased = 0
  return Float64Array.from(loudness, (value) => {
    const target = Math.max(0, Math.min(1, (value - floor) / span))
    eased = target + (eased - target) * ease
    return eased
  })
}

/**
 * Reads a one-channel WAV file of 16-bit integer samples or of 32-bit float samples, which some
 * of BEAT's voice files hold. Float samples come back on the 16-bit scale.
 */
export function readWav(bytes: Uint8Array): { samples: Int16Array, sampleRate: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4))
  if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE')
    throw new Error('Not a RIFF WAVE file')
  let sampleRate = 0
  let float = false
  for (let at = 12; at + 8 <= bytes.length;) {
    const size = view.getUint32(at + 4, true)
    if (tag(at) === 'fmt ') {
      const format = view.getUint16(at + 8, true)
      const channels = view.getUint16(at + 10, true)
      const bits = view.getUint16(at + 22, true)
      float = format === 3 && bits === 32
      if (channels !== 1 || (!float && (format !== 1 || bits !== 16)))
        throw new Error(`Expected 16-bit PCM or 32-bit float on one channel, found format ${format}, ${channels} channels, ${bits} bits`)
      sampleRate = view.getUint32(at + 12, true)
    }
    else if (tag(at) === 'data') {
      if (!sampleRate)
        throw new Error('WAVE data before its format chunk')
      const samples = new Int16Array(Math.floor(size / (float ? 4 : 2)))
      for (let i = 0; i < samples.length; i++) {
        samples[i] = float
          ? Math.max(-32768, Math.min(32767, Math.round(view.getFloat32(at + 8 + 4 * i, true) * 32768)))
          : view.getInt16(at + 8 + 2 * i, true)
      }
      return { samples, sampleRate }
    }
    at += 8 + size + (size & 1)
  }
  throw new Error('WAVE file has no data chunk')
}
