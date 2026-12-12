import type { RandomStream } from '../random'

import { minJerk } from '../dynamics'
import { deriveSeed, gaussian } from '../noise'
import { createRandomStream } from '../random'
import { DEG } from './channels'

/**
 * The head's motion while she talks, fitted to capture of people talking: for the head's yaw (`turn`), pitch (`nod`)
 * and roll (`tilt`) against the chest, the gain in degrees of the motion in each band of `TALK_HEAD_BANDS`. With these
 * gains and `TALK_HEAD_VIGOUR` the motion alone reads the median over the speakers in each band, as the lab reads a
 * talking head.
 * `lab:motion3d talk fit` writes them to lab-tools' `fixtures/motion3d/talk-v2.json`, and a lab-tools test holds this
 * copy equal to that file.
 */
export const TALK_HEAD_FIT = {
  turn: { mid: 0.847, fast: 0.143 },
  nod: { mid: 0.636, fast: 0.139 },
  tilt: { mid: 0.633, fast: 0.112 },
} as const

/**
 * How the head's vigour rises and falls, fitted to the same capture: the whole motion is scaled by a level that moves
 * from one drawn level to the next every `seconds`. A level is log-normal about 1 with `spread` as the deviation of
 * its logarithm. With these values the motion alone reads the speakers' median variety of the head's speed from
 * second to second, and their median carry of one second's speed into the next. The fixture and the test are
 * `TALK_HEAD_FIT`'s.
 */
export const TALK_HEAD_VIGOUR = { spread: 0.668, seconds: 0.719 } as const

export const TALK_HEAD_AXES = ['turn', 'nod', 'tilt'] as const
/** The rates the lab splits a talking head's rotation by, in hertz (`TALK_BANDS` in lab-tools' talk reading). */
export const TALK_HEAD_BANDS = { mid: [0.5, 2], fast: [2, 6] } as const

/**
 * The form: in each band of each axis, `count` oscillators of equal size whose rates wander inside the band's middle
 * `inner` share, on a log scale. Each rate eases toward a drawn rate with time constant `glide` seconds and draws the
 * next after `cycles[0]` to `cycles[1]` of its cycles, so no stretch repeats and the speed has no step. The talking
 * trunk (`talk-trunk.ts`) has the same form.
 *
 * Not fitted: the speakers cannot tell these values apart. Refitted to the speakers at each end of these ranges, one
 * value at a time: a count of 2 and 10, an inner share of 0.5 and 1, a glide of 0.1 and 2 s, and cycles of 0.5 to 1
 * and 6 to 12, the head's and the trunk's motion alone reads every quantity `talk-form` judges of it within a
 * quarter of the spread of the speakers' medians of each, where other seeds of this form move them by up to 0.14 of it. The fit sets the bands by its gains, and so
 * the head's travel that the trunk's bands carry, and the head's vigour by `TALK_HEAD_VIGOUR`, whatever the form. A
 * single oscillator, or rates held to 0.3 of the band, move the head's vigour with the chest's by more. `the talking
 * form` in lab-tools' `talk/fit.test.ts` holds this.
 */
export const TALK_FORM = { count: 3, inner: 0.8, glide: 0.5, cycles: [1, 3] } as const
export interface TalkForm { readonly count: number, readonly inner: number, readonly glide: number, readonly cycles: readonly [number, number] }

interface Oscillator {
  phase: number
  rate: number
  target: number
  /** Cycles left before the next rate is drawn. */
  left: number
}

/**
 * The form's oscillators for `axes` axes in each of `bands`, drawn from one stream: `sums[axis][band]` is the sum of
 * that band's oscillators at the last `advance`, each between -1 and 1.
 */
export class TalkOscillators {
  readonly sums: readonly Float64Array[]
  private oscillators: Oscillator[][][] = []
  private random: RandomStream = () => 0

  constructor(axes: number, private readonly bands: readonly (readonly [number, number])[], readonly form: TalkForm = TALK_FORM) {
    this.sums = Array.from({ length: axes }, () => new Float64Array(bands.length))
  }

  /** Draws every oscillator anew from `random`, which `advance` goes on drawing from. */
  reset(random: RandomStream): void {
    this.random = random
    for (const sums of this.sums)
      sums.fill(0)
    this.oscillators = this.sums.map(() => this.bands.map(band => Array.from({ length: this.form.count }, () => {
      const rate = this.draw(band)
      return { phase: 2 * Math.PI * this.random(), rate, target: this.draw(band), left: this.cycles() }
    })))
  }

  private draw([low, high]: readonly [number, number]): number {
    const margin = (1 - this.form.inner) / 2
    return low * (high / low) ** (margin + this.form.inner * this.random())
  }

  private cycles(): number {
    return this.form.cycles[0] + (this.form.cycles[1] - this.form.cycles[0]) * this.random()
  }

  /** Advances every oscillator by `dt` seconds. */
  advance(dt: number): void {
    const ease = 1 - Math.exp(-dt / this.form.glide)
    this.oscillators.forEach((axis, a) => {
      axis.forEach((band, b) => {
        let sum = 0
        for (const oscillator of band) {
          oscillator.rate += (oscillator.target - oscillator.rate) * ease
          oscillator.phase += 2 * Math.PI * oscillator.rate * dt
          oscillator.left -= oscillator.rate * dt
          if (oscillator.left <= 0) {
            oscillator.target = this.draw(this.bands[b])
            oscillator.left = this.cycles()
          }
          sum += Math.sin(oscillator.phase)
        }
        this.sums[a][b] = sum
      })
    })
  }
}

/** The standard normal's 95th percentile: a vigour level is drawn no further out than it, in the middle nine tenths. */
const NINE_TENTHS = 1.645

export type TalkHeadGains = Readonly<Record<typeof TALK_HEAD_AXES[number], { readonly mid: number, readonly fast: number }>>
export interface TalkHeadVigour { readonly spread: number, readonly seconds: number }

/**
 * A talking head's turn, nod and tilt against the chest, in radians, as a seeded pure function of the time it has
 * been advanced by. At gain 1 it is the fitted motion; the caller scales and gates it.
 */
export class TalkHead {
  /** Turn, nod and tilt at the last `advance`, radians. */
  readonly value = new Float64Array(TALK_HEAD_AXES.length)
  /** The largest size each of them can have at the vigour's level of the last `advance`, radians: all its oscillators at their peaks together. */
  readonly reach = new Float64Array(TALK_HEAD_AXES.length)
  /** The vigour's level at the last `advance`, which the talking trunk moves by too (`TalkTrunk`). */
  level = 1
  private levels
  private readonly oscillators: TalkOscillators
  /** The vigour's level moves from `from` to `to`; `at` is how far, 0 to 1. */
  private course = { from: 1, to: 1, at: 0 }

  /** `gains` are degrees for each axis and band; the lab's fit passes its own gains, vigour and form to read them. */
  constructor(private readonly seed: number, private readonly gains: TalkHeadGains = TALK_HEAD_FIT, private readonly vigour: TalkHeadVigour = TALK_HEAD_VIGOUR, form: TalkForm = TALK_FORM) {
    this.oscillators = new TalkOscillators(TALK_HEAD_AXES.length, Object.values(TALK_HEAD_BANDS), form)
    this.levels = createRandomStream(deriveSeed(seed, 145))
    this.reset()
  }

  reset(): void {
    this.levels = createRandomStream(deriveSeed(this.seed, 145))
    this.course = { from: this.drawLevel(), to: this.drawLevel(), at: 0 }
    this.level = this.course.from
    this.value.fill(0)
    TALK_HEAD_AXES.forEach((axis, a) => this.reach[a] = this.level * this.oscillators.form.count * (this.gains[axis].mid + this.gains[axis].fast) * DEG)
    this.oscillators.reset(createRandomStream(deriveSeed(this.seed, 144)))
  }

  private drawLevel(): number {
    let normal: number
    do
      normal = gaussian(this.levels)
    while (Math.abs(normal) > NINE_TENTHS)
    return Math.exp(this.vigour.spread * normal)
  }

  /** Advances the motion by `dt` seconds. */
  advance(dt: number): void {
    const course = this.course
    course.at += dt / this.vigour.seconds
    if (course.at >= 1)
      this.course = { from: course.to, to: this.drawLevel(), at: course.at - 1 }
    this.level = this.course.from + (this.course.to - this.course.from) * minJerk(this.course.at)
    this.oscillators.advance(dt)
    TALK_HEAD_AXES.forEach((axis, a) => {
      const [mid, fast] = this.oscillators.sums[a]
      this.value[a] = this.level * (this.gains[axis].mid * mid + this.gains[axis].fast * fast) * DEG
      this.reach[a] = this.level * this.oscillators.form.count * (this.gains[axis].mid + this.gains[axis].fast) * DEG
    })
  }
}
