import type { GestureWeights } from './runtime'

import { describe, expect, it } from 'vitest'

import { POSE_CHANNELS } from '../realism/body-pose'
import { GESTURE_POSE, gesturePose, writeGesturePose } from './pose'
import { GestureGenerator, parseGestureWeights } from './runtime'
import { readWav, VOICE_INPUTS, voiceInputs } from './voice'

function tinyWeights(): GestureWeights {
  const hidden = 3
  const inputs = VOICE_INPUTS.length + GESTURE_POSE.length
  const P = GESTURE_POSE.length
  const fill = (length: number, scale: number) => Array.from({ length }, (_, i) => Math.sin(i * 1.7 + scale) * scale)
  const layer = (width: number) => ({ wih: fill(3 * hidden * width, 0.3), whh: fill(3 * hidden * hidden, 0.2), bih: fill(3 * hidden, 0.1), bhh: fill(3 * hidden, 0.05) })
  return {
    kind: 'gesture-model',
    version: 1,
    voice: [...VOICE_INPUTS],
    pose: [...GESTURE_POSE],
    hidden,
    inputMean: Array.from<number>({ length: inputs }).fill(0),
    inputStd: Array.from<number>({ length: inputs }).fill(1),
    deltaMean: Array.from<number>({ length: P }).fill(0),
    deltaStd: Array.from<number>({ length: P }).fill(0.01),
    poseMean: Array.from<number>({ length: P }).fill(0.1),
    gru: [layer(inputs), layer(hidden)],
    head: { w: fill(2 * P * hidden, 0.4), b: fill(2 * P, 0.1) },
    logStdRange: [-6, 2],
    check: { voice: [], pose: [], logStd: [] },
    training: {},
  }
}

describe('gesture model runtime', () => {
  it('accepts weights whose check it replays and refuses weights it computes differently', () => {
    const weights = tinyWeights()
    const voice = Array.from({ length: 5 }, (_, f) => [f / 5, f / 6, f / 7, 0.01])
    const generator = new GestureGenerator(weights, 1, 0)
    const pose: number[][] = []
    const logStd: number[][] = []
    for (const v of voice) {
      pose.push(Array.from(generator.step(v)))
      logStd.push(Array.from(generator.logStd))
    }
    weights.check = { voice, pose, logStd }
    expect(() => parseGestureWeights(weights)).not.toThrow()

    weights.check.pose[3][2] += 1e-3
    expect(() => parseGestureWeights(weights)).toThrow(/frame 3/)
    weights.check.pose[3][2] -= 1e-3
    weights.check.logStd[1][0] += 1e-3
    expect(() => parseGestureWeights(weights)).toThrow(/frame 1/)
  })

  it('clamps the log standard deviation to the range the trainer clamps it to', () => {
    const weights = tinyWeights()
    weights.head.b.fill(10, GESTURE_POSE.length)
    const generator = new GestureGenerator(weights, 1)
    generator.step([0.5, 0.4, 0.3, 0.1])
    expect(Math.max(...generator.logStd)).toBe(2)
  })

  it('draws the same performance from the same seed', () => {
    const weights = tinyWeights()
    const run = (seed: number) => {
      const generator = new GestureGenerator(weights, seed)
      return Array.from({ length: 20 }, () => Array.from(generator.step([0.5, 0.4, 0.3, 0.1]))).flat()
    }
    expect(run(7)).toEqual(run(7))
    expect(run(7)).not.toEqual(run(8))
  })

  it('pins the poses a seed draws at temperature 1', () => {
    const generator = new GestureGenerator(tinyWeights(), 7)
    const poses = Array.from({ length: 3 }, () => Array.from(generator.step([0.5, 0.4, 0.3, 0.1])))
    // Math.log, cos and exp may differ in the last bit between runtimes, so this pin alone allows a tolerance far below a changed draw.
    const pinned = [
      [0.1268863604613153, 0.10044557153163818, 0.09062775033269083],
      [0.13253761581867318, 0.08901978055292405, 0.10373219956463144],
      [0.14227785106688806, 0.08779575693198248, 0.11036614784295035],
    ]
    pinned.forEach((values, step) => values.forEach((value, c) => expect(Math.abs(poses[step][c] - value)).toBeLessThan(1e-13)))
    expect(Math.abs(poses.flat().reduce((total, value) => total + value, 0) - 5.682323622419613)).toBeLessThan(1e-12)
  })
})

describe('gesture pose', () => {
  it('turns body channels into segment directions and back', () => {
    const channels = [0, 0.1, -0.2, 0.05, 0.3, -0.1, 0.02, 0.7, 0.4, 0.5, 1.1, 0.4, 0.9, 0.3, 0.2, 0.6]
    const track = { hz: 60, frames: 1, values: Float32Array.from(channels), times: Float64Array.from([0]) }
    const values = new Float32Array(POSE_CHANNELS.length)
    writeGesturePose(gesturePose(track, 0), values, 0, { left: 0, right: 0 })
    // The pelvis is not generated.
    expect(Array.from(values.subarray(2)).map(v => v.toFixed(4))).toEqual(channels.slice(2).map(v => v.toFixed(4)))
  })
})

describe('voice inputs', () => {
  it('reads 16-bit PCM and 32-bit float on one channel and refuses other formats', () => {
    const wav = (channels: number, float = false) => {
      const bytes = new Uint8Array(44 + (float ? 8 : 4))
      const view = new DataView(bytes.buffer)
      bytes.set([...'RIFF'].map(c => c.charCodeAt(0)), 0)
      bytes.set([...'WAVEfmt '].map(c => c.charCodeAt(0)), 8)
      view.setUint32(16, 16, true)
      view.setUint16(20, float ? 3 : 1, true)
      view.setUint16(22, channels, true)
      view.setUint32(24, 16000, true)
      view.setUint16(34, float ? 32 : 16, true)
      bytes.set([...'data'].map(c => c.charCodeAt(0)), 36)
      view.setUint32(40, float ? 8 : 4, true)
      if (float) {
        view.setFloat32(44, -2 / 32768, true)
        view.setFloat32(48, 300 / 32768, true)
      }
      else {
        view.setInt16(44, -2, true)
        view.setInt16(46, 300, true)
      }
      return bytes
    }
    expect(readWav(wav(1))).toEqual({ samples: Int16Array.from([-2, 300]), sampleRate: 16000 })
    // Float samples come back on the 16-bit scale.
    expect(readWav(wav(1, true))).toEqual({ samples: Int16Array.from([-2, 300]), sampleRate: 16000 })
    expect(() => readWav(wav(2))).toThrow(/one channel/)
  })

  it('marks an onset when the level rises and none while it holds', () => {
    const level = Array.from({ length: 120 }, (_, f) => f < 60 ? 0 : 0.8)
    const inputs = voiceInputs(level, 60)
    const onset = (frame: number) => inputs[frame * VOICE_INPUTS.length + 3]
    expect(onset(59)).toBe(0)
    expect(onset(63)).toBeGreaterThan(0.3)
    expect(onset(119)).toBeLessThan(0.05)
  })
})
