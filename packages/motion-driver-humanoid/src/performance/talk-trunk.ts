import type { TalkForm } from './talk-head'

import { deriveSeed } from '../noise'
import { createRandomStream } from '../random'
import { DEG } from './channels'
import { TALK_FORM, TALK_HEAD_AXES, TALK_HEAD_BANDS, TalkOscillators } from './talk-head'

/** The rates of the talking trunk's motion, hertz: the head's two bands and, under them, a slow one that a nod or a lean of about a second and longer falls in. */
export const TALK_TRUNK_BANDS = { slow: [0.1, 0.5], ...TALK_HEAD_BANDS } as const
export type TalkTrunkBand = keyof typeof TALK_TRUNK_BANDS
const BANDS = Object.keys(TALK_TRUNK_BANDS) as TalkTrunkBand[]

/**
 * The bands the motion has on each axis. The turn has no slow band: the phrase's hold turns the trunk toward the hand
 * that gestures, and the lab reads a turn against the facing, which follows the hips' slow turn.
 */
export const TALK_TRUNK_AXIS_BANDS = {
  turn: ['mid', 'fast'],
  nod: ['slow', 'mid', 'fast'],
  tilt: ['slow', 'mid', 'fast'],
} as const satisfies Record<typeof TALK_HEAD_AXES[number], readonly TalkTrunkBand[]>

/**
 * The chest's and the hips' motion while she talks, fitted to capture of people talking: for each one's yaw (`turn`),
 * pitch (`nod`) and roll (`tilt`), the gain in degrees of the motion in each band of `TALK_TRUNK_BANDS`. With these
 * gains and the talking head's vigour the motion alone reads the median over the speakers in each band, as the lab
 * reads a talking trunk. `link` is the speakers' median correlation of the hips' motion with the chest's on each axis:
 * that share of the chest's motion is the hips' own, and under zero the chest goes against the hips.
 * `lab:motion3d talk fit` writes them to lab-tools' `fixtures/motion3d/talk-v2.json`, and a lab-tools test holds this
 * copy equal to that file.
 */
export const TALK_TRUNK_FIT = {
  chest: {
    turn: { mid: 0.645, fast: 0.085 },
    nod: { slow: 1.061, mid: 0.379, fast: 0.046 },
    tilt: { slow: 1.039, mid: 0.28, fast: 0.034 },
  },
  hips: {
    turn: { mid: 0.475, fast: 0.096 },
    nod: { slow: 0.912, mid: 0.268, fast: 0.066 },
    tilt: { slow: 0.858, mid: 0.201, fast: 0.045 },
  },
  link: { turn: 0.856, nod: 0.224, tilt: -0.041 },
} as const

type AxisGains = Readonly<Record<typeof TALK_HEAD_AXES[number], Readonly<Partial<Record<TalkTrunkBand, number>>>>>
export interface TalkTrunkFit {
  readonly chest: AxisGains
  readonly hips: AxisGains
  readonly link: Readonly<Record<typeof TALK_HEAD_AXES[number], number>>
}

/**
 * How the chest's turn, nod and tilt spread over the lower, mid and upper trunk, fitted to the same capture: on each
 * axis, the share of a talking chest's motion that each link carries, as the lab solver reads the trunk's channels
 * from a pose. The three shares of an axis add to one. The fixture and the test are `TALK_TRUNK_FIT`'s.
 */
export const TALK_TRUNK_SPLIT = {
  turn: [0.728, 0.237, 0.035],
  nod: [0.616, 0.26, 0.124],
  tilt: [0.515, 0.33, 0.155],
} as const satisfies Record<typeof TALK_HEAD_AXES[number], readonly [number, number, number]>

/**
 * A talking person's chest and hips: each one's turn, nod and tilt in radians, as a seeded pure function of the time
 * it has been advanced by and of the vigour's level it is given. It has the talking head's form (`TalkOscillators`)
 * with a slow band under the head's two, and it is scaled by the head's level, so a livelier second is livelier in
 * head and trunk. At gain 1 it is the fitted motion; the caller scales and gates it.
 */
export class TalkTrunk {
  /** The hips' turn, nod and tilt at the last `advance`, radians. */
  readonly hips = new Float64Array(TALK_HEAD_AXES.length)
  /** The chest's, radians: the hips' own motion by `link` and a part of its own. */
  readonly chest = new Float64Array(TALK_HEAD_AXES.length)
  /** The largest size each of the chest's can have at the level of the last `advance`, radians: all its oscillators at their peaks together. */
  readonly reach = new Float64Array(TALK_HEAD_AXES.length)
  /** The hips' largest size at that level, radians, for a rig whose spine, and so whose head, hangs from the hips. */
  readonly hipsReach = new Float64Array(TALK_HEAD_AXES.length)
  /** The hips' axes, then the axes of the chest's own part. */
  private readonly oscillators: TalkOscillators

  /** The lab's fit passes its own gains and form to read them. */
  constructor(private readonly seed: number, private readonly fit: TalkTrunkFit = TALK_TRUNK_FIT, form: TalkForm = TALK_FORM) {
    this.oscillators = new TalkOscillators(2 * TALK_HEAD_AXES.length, Object.values(TALK_TRUNK_BANDS), form)
    this.reset()
  }

  reset(): void {
    this.hips.fill(0)
    this.chest.fill(0)
    this.reach.fill(0)
    this.hipsReach.fill(0)
    this.oscillators.reset(createRandomStream(deriveSeed(this.seed, 146)))
  }

  /** Advances the motion by `dt` seconds at the vigour's `level` (`TalkHead.level`). */
  advance(dt: number, level: number): void {
    this.oscillators.advance(dt)
    const { chest, hips, link } = this.fit
    TALK_HEAD_AXES.forEach((axis, a) => {
      const [carried, own] = [this.oscillators.sums[a], this.oscillators.sums[TALK_HEAD_AXES.length + a]]
      const apart = Math.sqrt(1 - link[axis] ** 2)
      let [low, high, most, lowest] = [0, 0, 0, 0]
      BANDS.forEach((band, b) => {
        low += (hips[axis][band] ?? 0) * carried[b]
        lowest += (hips[axis][band] ?? 0) * this.oscillators.form.count
        high += (chest[axis][band] ?? 0) * (link[axis] * carried[b] + apart * own[b])
        most += (chest[axis][band] ?? 0) * this.oscillators.form.count * (Math.abs(link[axis]) + apart)
      })
      this.hips[a] = level * low * DEG
      this.chest[a] = level * high * DEG
      this.reach[a] = level * most * DEG
      this.hipsReach[a] = level * lowest * DEG
    })
  }
}
