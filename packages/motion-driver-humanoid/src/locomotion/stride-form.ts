import type { Foot } from '../foot-contact'
import type { RandomStream } from '../random'

import { deriveSeed, gaussian } from '../noise'
import { createRandomStream } from '../random'

/**
 * How much the walk's form differs from one stride to the next, as a stride reads: `upperArm`, `elbow` and `clavicle`
 * are the arm's swing, the elbow's bend and the clavicle's turn forward, `armTurn` and `forearmTurn` the upper arm's
 * twist and the forearm's roll that turn the palm with each stride (`WALK_HAND_FIT`), `chest` the chest's pitch with
 * each step and `travel` the pelvis's travel forward and back with each step.
 *
 * - `change`: the root mean square difference between two consecutive strides over the square root of two. A size's
 *   is a share of the size; a timing's is in strides, of where in the stride the part peaks.
 * - `carry`: how much of a stride's difference from the usual the next stride keeps: the mean square difference two
 *   strides apart over that one stride apart, less one. 0 for strides that do not follow each other.
 *
 * Fitted to the 14 everyday walks of 100STYLE by `lab:motion3d walk-strides fit`, over consecutive strides of one foot
 * between which the path keeps its curve and its speed: each `change` is the styles' median and each `carry` is read
 * from every style's steady runs of three strides together. `packages/lab-tools/fixtures/motion3d/walk-strides-v2.json`
 * holds the fit with its spread over the styles and its source, and a lab-tools test holds these numbers equal to it.
 * Change them only by fitting again.
 *
 * The travel's size `change` is its own, net of the stride's pace: the gait already carries each stride's time and
 * length (`WALK_PACE_FIT`) into the travel, and in the capture walks those differences explain 0.494 of the travel's
 * difference from stride to stride (fitted through zero over every style's steady pairs, `fit.travelNet`). The total
 * reads 0.151 at the styles' median and the travel's own part 0.092. Drawing the total on top of the pace counted the
 * pace twice (issue 292).
 *
 * The palm's two turns draw their own size and timing: in the capture walks they go their own way from the upper
 * arm's swing, which they followed exactly before (issue 294).
 *
 * The fit also reads the stride's own time and length (`WALK_PACE_FIT`); the thigh's swing, which follows the legs'
 * plan; the clavicle's rise, which rides the arm's swing; and the head, which the performer steadies (issue 271).
 */
export const WALK_STRIDE_FIT = {
  upperArm: { size: { change: 0.279, carry: 0.378 }, timing: { change: 0.04, carry: 0.509 } },
  elbow: { size: { change: 0.239, carry: 0.422 }, timing: { change: 0.046, carry: 0.215 } },
  clavicle: { size: { change: 0.338, carry: -0.09 }, timing: { change: 0.097, carry: 0.387 } },
  armTurn: { size: { change: 0.413, carry: 0.249 }, timing: { change: 0.111, carry: 0.268 } },
  forearmTurn: { size: { change: 0.459, carry: 0.206 }, timing: { change: 0.117, carry: 0.318 } },
  chest: { size: { change: 0.169, carry: 0.205 }, timing: { change: 0.017, carry: 0.068 } },
  travel: { size: { change: 0.092, carry: 0.234 }, timing: { change: 0.013, carry: 0.34 } },
} as const

export type StridePart = keyof typeof WALK_STRIDE_FIT

/**
 * How much the stride's own time and length differ from one stride to the next (`change`, a share of the stride's) and
 * how much of that the next stride keeps (`carry`), read as `WALK_STRIDE_FIT` is, from the same fit and fixture. The
 * capture walks' strides on one curve at one speed differ by about as much from one stride to the next as they do two
 * strides apart: what varies their pace is each step, not a slow drift. A spell that lasts longer than the capture
 * walks' few strides on one curve is not read by them, so nothing here drifts slower than a step.
 */
export const WALK_PACE_FIT = {
  time: { change: 0.023, carry: 0.117 },
  length: { change: 0.033, carry: 0.169 },
} as const

/**
 * What a stride reads of values drawn one a step and eased from each heel strike to the next (`StepDraw`), when each
 * draw keeps `carry` of the one before. A stride runs between two heel strikes of one foot, so it holds half of the
 * draw at the heel strike in its middle and a quarter of the draw at each end, and shares each end with its
 * neighbour. `share` is the stride's `change` over the draws' deviation, and `carry` the stride's `carry`, both from
 * the draws' covariance: independent draws read a carry of 0.2.
 */
export function strideReading(carry: number): { share: number, carry: number } {
  const own = (3 + 4 * carry + carry ** 2) / 8
  const next = (1 + carry) ** 4 / 16
  return { share: Math.sqrt(own - next), carry: next * (1 - carry ** 2) / (own - next) }
}

/**
 * The draws, one a step, that a stride reads as `fit`: their deviation and how much of each the next keeps. A carry at
 * or under what independent draws read is taken as independent draws: steps do not draw against each other.
 */
export function stepDraws(fit: { readonly change: number, readonly carry: number }): { spread: number, carry: number } {
  let low = 0
  let high = 0.95
  if (fit.carry <= strideReading(low).carry)
    return { spread: fit.change / strideReading(low).share, carry: low }
  for (let k = 0; k < 40; k++) {
    const mid = (low + high) / 2
    if (strideReading(mid).carry < fit.carry)
      low = mid
    else
      high = mid
  }
  const carry = (low + high) / 2
  return { spread: fit.change / strideReading(carry).share, carry }
}

const smoothstep = (value: number) => value * value * (3 - 2 * value)

/**
 * One quantity that differs from step to step: a value drawn for each heel strike and eased from one heel strike's to
 * the next's, so it never steps. The draws follow each other as an autoregression of the first order.
 */
class StepDraw {
  private deviation: number
  private from: number
  /** The value at the coming heel strike. */
  private next: number
  /** The value now. */
  value: number
  /** The value's variance now over the walk's steps, for a value that is its deviation: least half-way between two heel strikes. */
  variance: number
  private fromVariance: number
  private nextVariance: number
  /** How much the value at the coming heel strike follows the one it sets out from: all of it while it holds. */
  private link: number

  constructor(private readonly random: RandomStream, private readonly spread: number, private readonly carry: number, private readonly valueOf: (deviation: number) => number) {
    this.deviation = gaussian(random)
    this.from = this.next = this.value = valueOf(spread * this.deviation)
    this.variance = this.fromVariance = this.nextVariance = spread ** 2
    this.link = carry
  }

  /** A heel strike has passed: the value sets out for the next one's draw. */
  strike() {
    this.deviation = this.carry * this.deviation + Math.sqrt(1 - this.carry ** 2) * gaussian(this.random)
    this.from = this.next
    this.next = this.valueOf(this.spread * this.deviation)
    this.fromVariance = this.nextVariance
    this.nextVariance = this.spread ** 2
    this.link = this.carry
  }

  /** The steps are counted afresh: the value stays where it is until the next heel strike. */
  hold() {
    this.from = this.next = this.value
    this.fromVariance = this.nextVariance = this.variance
    this.link = 1
  }

  ease(progress: number) {
    this.value = this.from + (this.next - this.from) * progress
    this.variance = (1 - progress) ** 2 * this.fromVariance + progress ** 2 * this.nextVariance
      + 2 * progress * (1 - progress) * this.link * Math.sqrt(this.fromVariance * this.nextVariance)
  }
}

/**
 * One part's swing in this stride: its size as a share of the fitted size, and how far later in the stride it peaks,
 * strides.
 *
 * Swings that peak at different times average to a mean stride smaller than any of them: over the capture walks the
 * upper arm's mean stride is 0.82 of a stride's own size at the median, and 0.999 in this walk before its strides
 * varied. The fitted sizes are the mean stride's (`WALK_ARM_FIT`, `WALK_PITCH_FIT`, `WALK_TRAVEL_FIT`), so `gain` holds
 * `keep`, the factor that leaves the mean stride at its fitted size: the inverse of what the timing's deviation takes
 * out of a sinusoid. A sinusoid `n` times the part's own rate loses that to the power `n * n`, so it takes
 * `keep ** (n * n - 1)` more.
 */
export interface StrideSwing {
  readonly gain: number
  readonly shift: number
  readonly keep: number
}

/** The swing a walk without variation makes. */
export const STEADY_SWING: StrideSwing = { gain: 1, shift: 0, keep: 1 }

class Swing implements StrideSwing {
  /** `cycles`: how many times a stride the part swings. */
  constructor(private readonly size: StepDraw, private readonly timing: StepDraw, private readonly cycles: number) {}

  get gain() {
    return this.size.value * this.keep
  }

  get shift() {
    return this.timing.value
  }

  get keep() {
    return Math.exp((2 * Math.PI * this.cycles) ** 2 * this.timing.variance / 2)
  }
}

/** `deriveSeed` index of the first stride-form stream; the others follow in the order `StrideForm` makes them. */
const firstStream = 4
/** `deriveSeed` indices of the stride's time and length; 2 and 3 were each arm's lag drift and stay unused. */
const paceStreams = { time: 0, length: 1 } as const

/**
 * The walk's form from stride to stride (`WALK_STRIDE_FIT`): each arm's swing, elbow and clavicle, the chest's pitch
 * and the pelvis's travel each draw a size and a timing for every step, on streams of their own, since the capture
 * walks' parts go their own way from one stride to the next. A size is drawn about 1 with a mean of 1 and a timing
 * about 0, and each part's mean stride stays the fitted one (`StrideSwing`). `share` scales every deviation: 1 is the
 * fit and 0 no variation.
 *
 * `time` and `length` are the stride's own (`WALK_PACE_FIT`): the logarithm of the step's time and of its length as a
 * share of the cadence law's, drawn for each step on streams of their own, each with a mean of 1 once taken out of the
 * logarithm, so the walk keeps its cadence law's pace on average. `paceShare` scales them as `share` scales the form.
 */
export class StrideForm {
  private step: number | null = null
  private readonly draws: StepDraw[] = []
  readonly arms: Readonly<Record<Foot, Readonly<Record<'upperArm' | 'elbow' | 'clavicle' | 'armTurn' | 'forearmTurn', Swing>>>>
  readonly chest: Swing
  readonly travel: Swing
  /** The logarithm of this step's time and of its length, as shares of the cadence law's: 0 for a walk without variation. */
  readonly time: { readonly value: number }
  readonly length: { readonly value: number }

  constructor(seed: number, share: number, paceShare: number) {
    let stream = firstStream
    const draw = (fit: { readonly change: number, readonly carry: number }, valueOf: (deviation: number, spread: number) => number, scale = share, index = stream++) => {
      const { spread, carry } = stepDraws(fit)
      const made = new StepDraw(createRandomStream(deriveSeed(seed, index)), scale * spread, carry, deviation => valueOf(deviation, scale * spread))
      this.draws.push(made)
      return made
    }
    const logNormal = (deviation: number, spread: number) => deviation - spread ** 2 / 2
    const swing = (part: StridePart, cycles: number) => new Swing(
      // Log-normal with a mean of 1: a size is never below 0, and its mean is the fitted size.
      draw(WALK_STRIDE_FIT[part].size, (deviation, spread) => Math.exp(logNormal(deviation, spread))),
      draw(WALK_STRIDE_FIT[part].timing, deviation => deviation),
      cycles,
    )
    // The arm swings once a stride; the chest pitches and the pelvis travels with each step.
    const arm = () => ({ upperArm: swing('upperArm', 1), elbow: swing('elbow', 1), clavicle: swing('clavicle', 1) })
    const left = arm()
    const right = arm()
    this.chest = swing('chest', 2)
    this.travel = swing('travel', 2)
    this.time = draw(WALK_PACE_FIT.time, logNormal, paceShare, paceStreams.time)
    this.length = draw(WALK_PACE_FIT.length, logNormal, paceShare, paceStreams.length)
    // The palm's turns come last, so the streams before them draw as they did before the turns had their own.
    const turns = () => ({ armTurn: swing('armTurn', 1), forearmTurn: swing('forearmTurn', 1) })
    this.arms = { left: { ...left, ...turns() }, right: { ...right, ...turns() } }
  }

  /** Brings every draw to `steps`, the gait's count of steps, whole at a heel strike. */
  follow(steps: number) {
    const step = Math.floor(steps)
    if (step !== this.step) {
      const next = this.step !== null && step === this.step + 1
      for (const draw of this.draws)
        next ? draw.strike() : draw.hold()
      this.step = step
    }
    const progress = smoothstep(steps - step)
    for (const draw of this.draws)
      draw.ease(progress)
  }
}
