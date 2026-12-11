import type { Profile } from 'wlipsync'

/**
 * The app's lip-sync mouth level for a recorded voice: what `Stage.vue` hands Natural as `voice.level` while that
 * recording plays. It runs wLipSync's analysis module as its audio worklet does, smooths its volume and phoneme weights
 * as its audio node does, and derives the mouth level as `createLive2DLipSync` does with the stage's options.
 */

// NOTICE:
// Repeats code that runs only in a browser's audio graph, which Node lacks: wLipSync's worklet and node, and the stage's mouth level.
// Source: `wlipsync/dist/audio-processor.js` and `wlipsync/dist/wlipsync.js` (1.3.1), `model-driver-lipsync/src/live2d/index.ts`, and `Stage.vue`'s options.
// Remove when the lip-sync package gives its level as a function of samples.

/** The audio graph's render quantum, samples. */
const QUANTUM = 128
/** The worklet's default `blockSize`: it analyses once per this many new samples. */
const BLOCK = 512
/** The sample rate the analysis runs at: the usual rate of an output device's `AudioContext`. */
export const CONTEXT_RATE = 48_000
/** `WLipSyncAudioNode` defaults: log10 volume mapped from `min` to `max` onto [0, 1], smoothed over `smoothness` seconds. */
const NODE = { minVolume: -2.5, maxVolume: -1.5, smoothness: 0.05 }
/** `createLive2DLipSync` defaults with the stage's `mouthUpdateIntervalMs` and `mouthLerpWindowMs`, in seconds. */
const MOUTH = { cap: 0.7, volumeScale: 0.9, volumeExponent: 0.7, updateInterval: 0.05, lerpWindow: 0.05 }

interface AnalysisExports {
  load_profile: (rate: number, samples: number, channels: number, method: number, count: number, dataCount: number, standardize: number) => number
  precompute_profile: () => void
  set_input: (rate: number) => void
  get_input_buffer: () => number
  get_input_buffer_size: () => number
  get_volume_ptr: () => number
  execute: (index: number) => number
}

/** Unity's `SmoothDamp`, as wLipSync's node carries it. */
function smoothDamp(current: number, target: number, velocity: number, smoothTime: number, dt: number): [value: number, velocity: number] {
  const omega = 2 / smoothTime
  const x = omega * dt
  const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x)
  const change = current - target
  const step = (velocity + omega * change) * dt
  return [target + (change + step) * decay, (velocity - omega * step) * decay]
}

/**
 * The mouth level at `hz` for `frames` frames of mono samples in [-1, 1] at `sampleRate`, which must divide
 * `CONTEXT_RATE`. `wasm` is `wlipsync/wlipsync.wasm` and `profile` the app's phoneme profile.
 */
export async function mouthLevel(samples: Float32Array, sampleRate: number, hz: number, frames: number, wasm: BufferSource, profile: Profile): Promise<Float64Array> {
  const up = CONTEXT_RATE / sampleRate
  if (!Number.isInteger(up))
    throw new RangeError(`sample rate ${sampleRate} must divide ${CONTEXT_RATE}`)
  if (!profile.mfccs.every(entry => entry.mfccCalibrationDataList))
    throw new TypeError('expected a JSON profile with calibration data')
  const memory = new WebAssembly.Memory({ initial: 4 })
  const { instance } = await WebAssembly.instantiate(wasm, { env: { memory } })
  const analysis = instance.exports as WebAssembly.Exports & AnalysisExports
  const at = analysis.load_profile(profile.targetSampleRate, profile.sampleCount, profile.melFilterBankChannels, profile.compareMethod, profile.mfccs.length, profile.mfccDataCount, profile.useStandardization ? 1 : 0)
  const calibration = profile.mfccs.flatMap(entry => entry.mfccCalibrationDataList.flatMap(data => data.array))
  new Float32Array(memory.buffer, at, calibration.length).set(calibration)
  analysis.precompute_profile()
  analysis.set_input(CONTEXT_RATE)
  const size = analysis.get_input_buffer_size()
  const ring = new Float32Array(memory.buffer, analysis.get_input_buffer(), size)
  const volumeAt = analysis.get_volume_ptr()

  const names = [...new Set(profile.mfccs.map(entry => entry.name))]
  const weights = new Map(names.map(name => [name, { value: 0, velocity: 0 }]))
  let volume = 0
  let volumeVelocity = 0
  let lastMessage = 0
  let write = 0
  let analysed = 0
  let raw = 0
  let rawAt = Number.NEGATIVE_INFINITY
  let mouth = 0
  let mouthAt = 0
  let sample = 0
  const total = samples.length * up
  const level = new Float64Array(frames)
  for (let frame = 0; frame < frames; frame++) {
    const now = frame / hz
    // The audio thread runs up to this frame's time.
    while (sample + QUANTUM <= Math.min(total, now * CONTEXT_RATE)) {
      for (let i = 0; i < QUANTUM; i++, sample++) {
        const position = sample / up
        const low = Math.floor(position)
        const next = samples[Math.min(samples.length - 1, low + 1)]
        ring[write] = samples[low] + (next - samples[low]) * (position - low)
        write = (write + 1) % size
      }
      if ((write + size - analysed) % size !== BLOCK)
        continue
      const winner = profile.mfccs[analysis.execute(write)].name
      analysed = write
      const heard = new DataView(memory.buffer, volumeAt, 4).getFloat32(0, true)
      const time = sample / CONTEXT_RATE
      const dt = time - lastMessage
      lastMessage = time
      const target = Math.max(0, Math.min(1, (Math.log10(Number.isNaN(heard) ? 0 : heard) - NODE.minVolume) / (NODE.maxVolume - NODE.minVolume)))
      ;[volume, volumeVelocity] = smoothDamp(volume, target, volumeVelocity, NODE.smoothness, dt)
      for (const [name, weight] of weights)
        [weight.value, weight.velocity] = smoothDamp(weight.value, name === winner ? 1 : 0, weight.velocity, NODE.smoothness, dt)
    }
    // The stage's animation frame reads the mouth.
    if (now - rawAt >= MOUTH.updateInterval) {
      const amp = Math.min(volume * MOUTH.volumeScale, 1) ** MOUTH.volumeExponent
      raw = Math.max(0, ...Array.from(weights.values(), weight => Math.min(MOUTH.cap, weight.value * amp)))
      rawAt = now
    }
    mouth += (raw - mouth) * Math.min(1, (now - mouthAt) / MOUTH.lerpWindow)
    mouthAt = now
    level[frame] = mouth
  }
  return level
}
