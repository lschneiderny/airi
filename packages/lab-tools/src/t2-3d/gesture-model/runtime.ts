import * as v from 'valibot'

import { GESTURE_POSE } from './pose'
import { VOICE_INPUTS } from './voice'

const numbers = v.array(v.number())
const weightsSchema = v.object({
  kind: v.literal('gesture-model'),
  version: v.literal(1),
  voice: v.array(v.string()),
  pose: v.array(v.string()),
  hidden: v.number(),
  inputMean: numbers,
  inputStd: numbers,
  deltaMean: numbers,
  deltaStd: numbers,
  poseMean: numbers,
  /** PyTorch `nn.GRU` layout per layer: gates r, z, n stacked by rows; matrices row-major. */
  gru: v.array(v.object({ wih: numbers, whh: numbers, bih: numbers, bhh: numbers })),
  /** Linear head to the delta mean and log standard deviation of every pose channel. */
  head: v.object({ w: numbers, b: numbers }),
  /** The trainer clamps the head's log standard deviation to this range. */
  logStdRange: v.tuple([v.number(), v.number()]),
  /** Voice inputs, and the pose and clamped log standard deviation the trainer's network gives them at temperature 0, frame by frame. */
  check: v.object({ voice: v.array(numbers), pose: v.array(numbers), logStd: v.array(numbers) }),
  training: v.record(v.string(), v.union([v.string(), v.number()])),
})
export type GestureWeights = v.InferOutput<typeof weightsSchema>

/** How far the replayed check may differ from the trainer's (pose units, and log units for the deviation): float32 training weights, float64 here. */
const CHECK_TOLERANCE = 1e-4

/**
 * Parses trained weights and replays their check rollout, so a layout or gate-order mismatch between the trainer's
 * network and this one is refused instead of generating plausible-looking nonsense.
 */
export function parseGestureWeights(input: unknown): GestureWeights {
  const weights = v.parse(weightsSchema, input)
  if (weights.voice.join() !== VOICE_INPUTS.join() || weights.pose.join() !== GESTURE_POSE.join())
    throw new Error('Gesture weights were trained on other voice inputs or pose channels')
  const generator = new GestureGenerator(weights, 1, 0)
  for (const [frame, voice] of weights.check.voice.entries()) {
    const pose = generator.step(voice)
    const error = Math.max(
      ...weights.check.pose[frame].map((value, c) => Math.abs(value - pose[c])),
      ...weights.check.logStd[frame].map((value, c) => Math.abs(value - generator.logStd[c])),
    )
    if (!(error <= CHECK_TOLERANCE))
      throw new Error(`Gesture weights do not replay their check: frame ${frame} is off by ${error}`)
  }
  return weights
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x))

/** Seeded uniform stream (mulberry32) and standard normal draws from it. */
function normal(seed: number): () => number {
  let state = seed >>> 0
  const uniform = () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return (((t ^ (t >>> 14)) >>> 0) + 0.5) / 4294967296
  }
  return () => Math.sqrt(-2 * Math.log(uniform())) * Math.cos(2 * Math.PI * uniform())
}

/**
 * An autoregressive gesture generator: each frame it reads the voice inputs and its own last pose, steps a GRU, and
 * draws the pose's change from the Gaussian its head predicts. It owns its recurrent state and its random stream; one
 * instance generates one performance.
 */
export class GestureGenerator {
  private readonly hidden: Float64Array[]
  private readonly pose: Float64Array
  private readonly draw: () => number
  /** The clamped log standard deviation of each pose channel's normalised change at the last step. */
  readonly logStd: Float64Array

  constructor(private readonly weights: GestureWeights, seed: number, private readonly temperature = 1) {
    this.hidden = weights.gru.map(() => new Float64Array(weights.hidden))
    // The pose starts where the training data rests on average; its normalised value is 0.
    this.pose = new Float64Array(GESTURE_POSE.length)
    this.draw = normal(seed)
    this.logStd = new Float64Array(GESTURE_POSE.length)
  }

  /** Advances one frame; `voice` holds `VOICE_INPUTS` values. Returns the pose in `GESTURE_POSE` order. */
  step(voice: ArrayLike<number>): Float64Array {
    const { weights } = this
    const H = weights.hidden
    const P = GESTURE_POSE.length
    let x = Float64Array.from({ length: voice.length + P }, (_, i) =>
      ((i < voice.length ? voice[i] : this.pose[i - voice.length]) - weights.inputMean[i]) / weights.inputStd[i])
    for (const [layer, cell] of weights.gru.entries()) {
      const h = this.hidden[layer]
      const gate = (row: number) => {
        let ih = cell.bih[row]
        for (let k = 0; k < x.length; k++)
          ih += cell.wih[row * x.length + k] * x[k]
        let hh = cell.bhh[row]
        for (let k = 0; k < H; k++)
          hh += cell.whh[row * H + k] * h[k]
        return [ih, hh] as const
      }
      const next = new Float64Array(H)
      for (let j = 0; j < H; j++) {
        const [ri, rh] = gate(j)
        const [zi, zh] = gate(H + j)
        const [ni, nh] = gate(2 * H + j)
        const r = sigmoid(ri + rh)
        const z = sigmoid(zi + zh)
        const n = Math.tanh(ni + r * nh)
        next[j] = (1 - z) * n + z * h[j]
      }
      h.set(next)
      x = next
    }
    for (let c = 0; c < P; c++) {
      let mean = weights.head.b[c]
      let logStd = weights.head.b[P + c]
      for (let k = 0; k < H; k++) {
        mean += weights.head.w[c * H + k] * x[k]
        logStd += weights.head.w[(P + c) * H + k] * x[k]
      }
      const [low, high] = weights.logStdRange
      this.logStd[c] = Math.max(low, Math.min(high, logStd))
      const delta = mean + this.temperature * Math.exp(this.logStd[c]) * this.draw()
      this.pose[c] += delta * weights.deltaStd[c] + weights.deltaMean[c]
    }
    return Float64Array.from(this.pose, (value, c) => value + weights.poseMean[c])
  }
}
