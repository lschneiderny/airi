import type { RandomStream } from '../random'
import type { BodySide } from './channels'
import type { BodyPerformanceInput } from './contracts'

import { minJerk } from '../dynamics'
import { createDriftNoise, deriveSeed, gaussian } from '../noise'
import { createRandomStream } from '../random'
import { BODY_TICK, DEG, SIDES } from './channels'
import { blendHand, writeHandShape } from './hand-shapes'

/** A ZeroEGGS style's finger timing: moves per minute, the log of the time between moves (s), a move's seconds and size (degrees). */
export interface HandStyleFit {
  /** Share of the style's rest frames in each rest kind (`REST_KINDS`). */
  readonly weights: readonly [number, number, number, number]
  readonly movesPerMinute: number
  readonly holdLogMean: number
  readonly holdLogSd: number
  readonly moveSeconds: number
  readonly moveSize: number
}

export const REST_KINDS = ['open', 'relaxed', 'curled', 'closed'] as const
export type RestKind = typeof REST_KINDS[number]
export const HAND_STYLES = ['Neutral', 'Happy', 'Sad', 'Angry', 'Scared', 'Tired', 'Relaxed', 'Still'] as const
export type HandStyle = typeof HAND_STYLES[number]

/**
 * Finger constants fitted from the ZeroEGGS talk takes (one actor, 19 styles, glove capture; CC BY-NC-ND 4.0, Ghorbani
 * and others 2022) by `pnpm lab:motion3d fingers fit`, which writes `packages/lab-tools/fixtures/motion3d/fingers-v1.json`;
 * a lab-tools test holds these values to that file. Joints are in the reading's order: the index, middle, ring and little
 * knuckles, their middle joints, then the spread across the fan (index to little), degrees.
 *
 * - `rest`: the centres of the hand's rest frames (fingers and wrist still), clustered. A fifth cluster, bent back 20
 *   to 44 degrees at the knuckles with straight middle joints, mostly from the Tired, Disagreement and Threatening takes,
 *   is left out: a resting hand that hyperextends is likely the glove's, and it cannot be checked.
 * - `styles`: each style's rest-kind shares and move timing, for the moods a hand is read against.
 * - `synergies`: the first three principal components of all frames (88, 7 and 3 percent of the variance), unit
 *   vectors, and their standard deviations. The first closes the whole hand, the index a little more; the second fans
 *   the hand as it curls the little finger and opens the index; the third curls the index side against the little.
 */
export const HAND_FIT = {
  rest: {
    open: [-8.15, -5.36, -2.38, -1.01, 0.45, 0.41, 0.89, 2.41, 12.99],
    relaxed: [13.5, 14.23, 15.03, 13.32, 10.17, 9.74, 10.25, 10.12, 2.74],
    curled: [25.66, 25.07, 23.13, 18.46, 18.5, 17.22, 15.84, 13.74, 3.75],
    closed: [55.73, 57.29, 61.08, 60.39, 42.89, 41.66, 42.49, 41.67, 28.46],
  },
  styles: {
    Neutral: { weights: [0.007, 0.913, 0.079, 0], movesPerMinute: 19.809, holdLogMean: -0.854, holdLogSd: 1.036, moveSeconds: 1.267, moveSize: 7.975 },
    Happy: { weights: [0.083, 0.339, 0.421, 0.157], movesPerMinute: 18.445, holdLogMean: -1.158, holdLogSd: 0.651, moveSeconds: 1.425, moveSize: 16.429 },
    Sad: { weights: [0.002, 0.97, 0.022, 0.001], movesPerMinute: 23.896, holdLogMean: -0.39, holdLogSd: 1.156, moveSeconds: 0.6, moveSize: 2.736 },
    Angry: { weights: [0.063, 0.512, 0.308, 0.002], movesPerMinute: 16.421, holdLogMean: -0.91, holdLogSd: 0.855, moveSeconds: 1.283, moveSize: 4.459 },
    Scared: { weights: [0.176, 0.25, 0.535, 0.039], movesPerMinute: 33.421, holdLogMean: -0.63, holdLogSd: 0.913, moveSeconds: 0.617, moveSize: 5.587 },
    Tired: { weights: [0.182, 0.233, 0.175, 0.006], movesPerMinute: 28.748, holdLogMean: -0.322, holdLogSd: 0.982, moveSeconds: 0.7, moveSize: 5.606 },
    Relaxed: { weights: [0.092, 0.865, 0.019, 0.001], movesPerMinute: 29.893, holdLogMean: -0.626, holdLogSd: 0.962, moveSeconds: 0.717, moveSize: 5.429 },
    Still: { weights: [0, 1, 0, 0], movesPerMinute: 1.313, holdLogMean: 1.971, holdLogSd: 2.177, moveSeconds: 0.158, moveSize: 1.095 },
  } satisfies Record<HandStyle, HandStyleFit>,
  synergies: {
    components: [
      [0.4767, 0.4562, 0.4504, 0.4274, 0.2133, 0.2061, 0.2155, 0.2113, -0.0089],
      [-0.3432, -0.2171, 0.0273, 0.2375, 0.0951, 0.1225, 0.2159, 0.3016, 0.7851],
      [0.3679, 0.1812, -0.2406, -0.58, 0.4011, 0.2883, 0.0134, -0.2188, 0.3815],
    ],
    sd: [48.21, 13.89, 9.03],
  },
} as const

/**
 * How the fitted joints reach a side's hand channels (indexed 9 to 25 of its arm block, `writeHandShape`):
 *
 * - A knuckle and a middle joint are the curl channels of the same joint. A trace has no fingertip, and the glove
 *   moves the last joint with the middle one, so the last joint takes `DISTAL` of the middle joint's change, the share
 *   the relaxed shape holds (9 of 20 to 15 of 32 degrees).
 * - The spread channel fans the index one spread out and the little finger two the other way (the MMD adapter's
 *   `SPREAD_FAN`), so the measured angle across the fan is three spreads.
 * - The glove reads no thumb; the thumb flexes with the hand's closure, `THUMB` of the four knuckles' mean at its
 *   middle and last joints.
 */
const DISTAL = 0.46
const SPREAD_SPAN = 3
const THUMB = 0.4

/** Adds `scale` of a fitted joint vector (`HAND_FIT` order) to a side's hand channels, indexed 9 to 25. */
export function addFitted(joints: readonly number[], scale: number, out: Float64Array): void {
  for (let f = 0; f < 4; f++) {
    out[12 + f * 3] += scale * joints[f] * DEG
    out[13 + f * 3] += scale * joints[4 + f] * DEG
    out[14 + f * 3] += scale * DISTAL * joints[4 + f] * DEG
  }
  out[24] += scale * joints[8] / SPREAD_SPAN * DEG
  const knuckles = (joints[0] + joints[1] + joints[2] + joints[3]) / 4
  out[10] += scale * THUMB * knuckles * DEG
  out[11] += scale * THUMB * knuckles * DEG
}

/**
 * The rest hand of each kind, channels 9 to 25 in radians. The fit's relaxed centre is a flatter hand than the
 * performer's `relaxed` shape, which keeps the cascade a relaxed hand shows (arm and hand plan, H6, reviewed on ten
 * rigs), so each kind is the `relaxed` shape plus that kind's difference from the fit's relaxed centre, its thumb and
 * spread included. The curled and closed clusters' spread grows as the fingers fold off the palm plane, where the
 * reading cannot tell a fan from a fold, so those kinds keep the relaxed fan.
 */
export const REST_HANDS: Readonly<Record<RestKind, Float64Array>> = Object.fromEntries(REST_KINDS.map((kind) => {
  const hand = new Float64Array(26)
  writeHandShape('relaxed', hand)
  const difference = HAND_FIT.rest[kind].map((v, j) => v - HAND_FIT.rest.relaxed[j])
  if (kind !== 'open')
    difference[8] = 0
  addFitted(difference, 1, hand)
  for (let j = 9; j < 26; j++)
    hand[j] = Math.max(j === 24 ? -15 * DEG : 0, hand[j])
  return [kind, hand]
})) as Record<RestKind, Float64Array>

/**
 * The hand's timing away from speech. The Still takes are the only ones that do not gesture: their hands hold one shape
 * and move about once a minute (P10 to P90 of the takes' hands 0.55 to 2.3), a degree at a time. Standing idle, she
 * moves `rate` times a minute at the neutral mood, within that band, more with arousal and tension and less when tired;
 * `resettle` of those moves goes to another rest kind, the rest adjust the hand by `adjust` degrees of closure along the
 * synergies. A move takes `seconds`, a re-settle `resettleSeconds`, and a move home cut short by the end of speech
 * `homeSeconds`.
 */
const IDLE = { rate: 2, resettle: 0.35, adjust: 2, seconds: [0.2, 0.45], resettleSeconds: [0.45, 0.7], homeSeconds: 0.5 } as const

/**
 * The hand while she speaks: each move takes the fitted style mix's timing, and its target is a fresh point along the
 * synergies. `gain` sizes the synergy draw so a move's median size matches the style's (the difference of two Gaussian
 * draws along the first synergy has a median RMS change of 0.337 of its scale over the eight joints), and `share`
 * leaves part of the human motion to the gesture layer's own hand shapes. A move re-settles the rest kind `resettle` of
 * the time, so a free hand changes shape while she talks. Holds and moves are clamped to `hold` and `seconds`.
 */
const SPEAKING = { gain: 1 / 0.337, share: 0.7, resettle: 0.15, hold: [0.1, 3], seconds: [0.3, 2], size: [2, 12] } as const

/**
 * The small finger habits a still, hanging hand shows (idle variance plan, family A "finger fidget"; Ekman and Friesen
 * 1969, self-adaptors), drawn `rate` times a minute at the neutral mood, more with tension and arousal and less when
 * tired, never on both hands at once and never while a hand moves or she speaks or walks.
 */
const FIDGET = { rate: 0.6, gaitWeight: 0.3 } as const
export const FIDGET_KINDS = ['thumb-rub', 'curl-release', 'ripple', 'tap'] as const
export type FidgetKind = typeof FIDGET_KINDS[number]

/**
 * The tremor of a still hand: the first two synergies drift (degrees, at a fully active gate), so neighbouring fingers
 * move together as people's do (neighbour correlation 0.92 to 0.99 across the Still takes' hands), and each joint adds
 * a smaller drift of its own.
 */
const TREMOR = { synergies: [0.9, 0.5], own: 0.2 } as const

interface Fidget {
  readonly kind: FidgetKind
  readonly seconds: number
  /** Repeats (thumb rub cycles, ripple waves, taps) and the tapping finger. */
  readonly count: number
  readonly finger: number
  t: number
}

interface SideLife {
  /** The rest hand now, and the move's ends, each a side's arm block (channels 9 to 25 used). */
  readonly hand: Float64Array
  readonly from: Float64Array
  readonly to: Float64Array
  /** Synergy coordinates (degrees along each unit synergy) now and at the move's ends. */
  readonly offset: Float64Array
  readonly offsetFrom: Float64Array
  readonly offsetTo: Float64Array
  kind: RestKind
  moving: boolean
  t: number
  seconds: number
  /** Seconds until the next move. */
  wait: number
  speaking: boolean
  /** The hand holds a speaking move's articulation, which goes home soon once she stops. */
  articulated: boolean
  fidget: Fidget | null
  /** Seconds until the next fidget draw, at the neutral rate. */
  fidgetWait: number
  readonly tremor: readonly ReturnType<typeof createDriftNoise>[]
  readonly own: readonly ReturnType<typeof createDriftNoise>[]
}

/** The state factors the hand reads, as `walkStyleFrom` reads them: arousal with vigour, valence, tension above rest, fatigue. */
function factors(input: BodyPerformanceInput) {
  const unit = (x: number) => Math.max(-1, Math.min(1, Number.isFinite(x) ? x : 0))
  const vigor = (Math.max(0, Math.min(1, input.energy.level)) - 0.5) * 2
  const a = unit(input.mood.arousal + 0.4 * vigor)
  const v = unit(input.mood.valence)
  const t = Math.max(0, Math.min(1, input.mood.tension) - 0.4) / 0.6
  const f = 0.6 * Math.max(0, -vigor)
  return { up: Math.max(0, a), down: Math.max(0, -a), glad: Math.max(0, v), sad: Math.max(0, -v), t, f }
}

/**
 * Which ZeroEGGS styles her state reads as, as weights summing to 1. The mapping is the plan's (hand-life, 2.5), not a
 * fit: Neutral holds a constant share; gladness reads as Happy, sadness without arousal as Sad, tension with arousal as
 * Angry and without it as Scared, fatigue as Tired, and calm low arousal as Relaxed.
 */
export function handStyleMix(input: BodyPerformanceInput): Record<Exclude<HandStyle, 'Still'>, number> {
  const { up, down, glad, sad, t, f } = factors(input)
  const raw = {
    Neutral: 1,
    Happy: 2 * glad,
    Sad: 2 * sad * (1 - up),
    Angry: 2 * t * up,
    Scared: 2 * t * (1 - up),
    Tired: 2 * f,
    Relaxed: 2 * down * (1 - t) * (1 - sad),
  }
  const total = Object.values(raw).reduce((a, b) => a + b, 0)
  return Object.fromEntries(Object.entries(raw).map(([k, w]) => [k, w / total])) as Record<Exclude<HandStyle, 'Still'>, number>
}

function mixed(mix: Record<string, number>, key: Exclude<keyof HandStyleFit, 'weights'>): number {
  let sum = 0
  for (const [style, w] of Object.entries(mix))
    sum += w * HAND_FIT.styles[style as HandStyle][key]
  return sum
}

const syn = HAND_FIT.synergies
const synergyChannels = syn.components.map((c) => {
  const out = new Float64Array(26)
  addFitted(c, 1, out)
  return out
})
/** RMS over the eight flexions of the first synergy, per degree along it, so an idle adjust is sized in degrees of joint change. */
const SYNERGY_RMS = Math.sqrt(syn.components[0].slice(0, 8).reduce((a, b) => a + b * b, 0) / 8)

const clamp = (x: number, [low, high]: readonly [number, number]) => Math.max(low, Math.min(high, x))
/** A smooth bump over `u` in [0, 1]: in over the first `edge`, out over the last. */
const bump = (u: number, edge = 0.25) => u <= 0 || u >= 1 ? 0 : minJerk(Math.min(1, u / edge)) * minJerk(Math.min(1, (1 - u) / edge))

/** The curl and release's closure over its length (share of its length, closure): close, hold, open a little past rest, settle. */
const CURL_RELEASE = [[0, 0], [0.35, 1], [0.5, 1], [0.8, -0.15], [1, 0]] as const

/**
 * Writes fidget `f` at its time into `out` (channels 9 to 25, radians, added). Each is a short figure on a hanging hand:
 *
 * - `thumb-rub`: the index and middle fingertips come in to the thumb, which rubs across them `count` times.
 * - `curl-release`: the fingers close loosely, hold, open a little past the rest hand and settle.
 * - `ripple`: a curl runs from the little finger to the index, 0.12 s apart, `count` times.
 * - `tap`: one finger (`finger`) lifts and taps `count` times, 0.38 s apart.
 */
export function addFidget(f: Fidget, out: Float64Array): void {
  const u = f.t / f.seconds
  const d = DEG
  switch (f.kind) {
    case 'thumb-rub': {
      const e = bump(u)
      const rub = Math.sin(2 * Math.PI * f.count * u) * e
      for (const finger of [0, 1]) {
        out[12 + finger * 3] += 10 * d * e
        out[13 + finger * 3] += 18 * d * e
        out[14 + finger * 3] += 10 * d * e
      }
      out[25] += (18 * e + 5 * rub) * d
      out[10] += 10 * d * e
      out[11] += (8 * e + 8 * rub) * d
      return
    }
    case 'curl-release': {
      let c = 0
      for (let k = 1; k < CURL_RELEASE.length; k++) {
        if (u <= CURL_RELEASE[k][0]) {
          const [t0, v0] = CURL_RELEASE[k - 1]
          const [t1, v1] = CURL_RELEASE[k]
          c = v0 + (v1 - v0) * minJerk((u - t0) / (t1 - t0))
          break
        }
      }
      for (let finger = 0; finger < 4; finger++) {
        out[12 + finger * 3] += 28 * d * c
        out[13 + finger * 3] += 32 * d * c
        out[14 + finger * 3] += 15 * d * Math.max(0, c)
      }
      out[10] += 10 * d * c
      out[11] += 8 * d * c
      return
    }
    case 'ripple': {
      const wave = f.seconds / f.count
      for (let finger = 0; finger < 4; finger++) {
        let c = 0
        for (let n = 0; n < f.count; n++)
          c += bump((f.t - n * wave - 0.1 - (3 - finger) * 0.12) / 0.4, 0.5)
        out[12 + finger * 3] += 18 * d * c
        out[13 + finger * 3] += 14 * d * c
        out[14 + finger * 3] += 7 * d * c
      }
      return
    }
    case 'tap': {
      let c = 0
      for (let n = 0; n < f.count; n++)
        c += bump((f.t - 0.15 - n * 0.38) / 0.36, 0.5)
      // A tap starts with a small lift of the finger before it comes down.
      const lift = bump(f.t / 0.36, 0.5) * 0.3
      out[12 + f.finger * 3] += (14 * c - 6 * lift) * d
      out[13 + f.finger * 3] += 8 * d * c
      out[14 + f.finger * 3] += 4 * d * c
    }
  }
}

/** A fidget's whole length, seconds. */
function fidgetSeconds(kind: FidgetKind, count: number, random: RandomStream): number {
  switch (kind) {
    case 'thumb-rub': return 1.2 + 0.45 * count + 0.4 * random()
    case 'curl-release': return 1 + 0.4 * random()
    // A wave runs 0.1 s in, 0.36 s across the fingers and 0.4 s through the index, so each takes at least 0.9 s.
    case 'ripple': return count * (0.9 + 0.2 * random())
    case 'tap': return 0.55 + 0.38 * count
  }
}

const fidgetScratch = new Float64Array(26)

/**
 * Each hand's life between the layers that pose it (hand-life plan, section 2): which rest shape it holds, the moves
 * that re-settle it, the articulation it keeps while she speaks, its fidgets, and its tremor. `step` writes one side's
 * living hand into `base` (the arm layer's rest, which a layer that poses the hand replaces: a gesture's hand shape is
 * the articulation while it holds) and the tremor that rides under any layer into `ride`, as the arm noise rides, both
 * at 9 to 25 from `start`.
 */
export class HandLife {
  private readonly random: RandomStream
  private readonly sides: Record<BodySide, SideLife>

  constructor(seed: number) {
    this.random = createRandomStream(deriveSeed(seed, 600))
    const side = (index: number): SideLife => {
      const hand = REST_HANDS.relaxed.slice()
      return {
        hand,
        from: hand.slice(),
        to: hand.slice(),
        offset: new Float64Array(3),
        offsetFrom: new Float64Array(3),
        offsetTo: new Float64Array(3),
        kind: 'relaxed',
        moving: false,
        t: 0,
        seconds: 0,
        wait: 0,
        speaking: false,
        articulated: false,
        fidget: null,
        fidgetWait: 0,
        tremor: [0, 1].map(k => createDriftNoise({ seed: deriveSeed(seed, 601 + index * 2 + k) })),
        own: Array.from({ length: 17 }, (_, j) => createDriftNoise({ seed: deriveSeed(seed, 610 + index * 20 + j) })),
      }
    }
    this.sides = { left: side(0), right: side(1) }
    for (const s of SIDES) {
      this.sides[s].wait = this.idleHold(1)
      this.sides[s].fidgetWait = this.exponential(FIDGET.rate / 60)
    }
  }

  /** The rest kind a side holds now (devtools and tests). */
  kind(side: BodySide): RestKind {
    return this.sides[side].kind
  }

  /** Whether a side's hand is in a move now (tests). */
  moving(side: BodySide): boolean {
    return this.sides[side].moving
  }

  /** The fidget a side plays now, if any. */
  fidget(side: BodySide): FidgetKind | null {
    return this.sides[side].fidget?.kind ?? null
  }

  private exponential(perSecond: number): number {
    return -Math.log(1 - this.random()) / Math.max(1e-6, perSecond)
  }

  /** The idle move rate's multiplier for her state (`IDLE`). */
  private static idleScale(input: BodyPerformanceInput): number {
    const { up, t, f } = factors(input)
    return Math.exp(0.8 * up + 0.9 * t - 0.8 * f)
  }

  /** A hold between idle moves: log-normal about the rate's mean interval, so moves neither tick nor clump. */
  private idleHold(scale: number): number {
    return Math.max(2, Math.min(120, 0.7 * 60 / (IDLE.rate * scale) * Math.exp(0.8 * gaussian(this.random))))
  }

  /** Draws a rest kind by the style mix's rest shares. */
  private drawKind(mix: Record<string, number>, current: RestKind): RestKind {
    const weights = REST_KINDS.map((_, k) => {
      let sum = 0
      for (const [style, w] of Object.entries(mix))
        sum += w * HAND_FIT.styles[style as HandStyle].weights[k]
      return sum
    })
    // A re-settle that keeps its kind moves only along the synergies; weighting it down makes most re-settles show.
    weights[REST_KINDS.indexOf(current)] *= 0.25
    let pick = this.random() * weights.reduce((a, b) => a + b, 0)
    for (let k = 0; k < REST_KINDS.length; k++) {
      pick -= weights[k]
      if (pick <= 0)
        return REST_KINDS[k]
    }
    return current
  }

  /** Starts a side's next move. */
  private startMove(s: SideLife, input: BodyPerformanceInput): void {
    const mix = handStyleMix(input)
    s.from.set(s.hand)
    s.offsetFrom.set(s.offset)
    s.moving = true
    s.t = 0
    s.articulated = s.speaking
    if (s.speaking) {
      const size = clamp(mixed(mix, 'moveSize'), SPEAKING.size) * SPEAKING.share * SPEAKING.gain
      for (let k = 0; k < 3; k++)
        s.offsetTo[k] = gaussian(this.random) * size * syn.sd[k] / syn.sd[0]
      if (this.random() < SPEAKING.resettle)
        s.kind = this.drawKind(mix, s.kind)
      s.to.set(REST_HANDS[s.kind])
      s.seconds = clamp(mixed(mix, 'moveSeconds') * Math.exp(0.25 * gaussian(this.random)), SPEAKING.seconds)
      return
    }
    const resettle = this.random() < IDLE.resettle
    if (resettle)
      s.kind = this.drawKind(mix, s.kind)
    s.to.set(REST_HANDS[s.kind])
    for (let k = 0; k < 3; k++)
      s.offsetTo[k] = gaussian(this.random) * IDLE.adjust / SYNERGY_RMS * syn.sd[k] / syn.sd[0]
    const [low, high] = resettle ? IDLE.resettleSeconds : IDLE.seconds
    s.seconds = low + (high - low) * this.random()
  }

  /** Turns a side's articulating move into a move home from where the hand is: its rest kind, no synergy offset. */
  private goHome(s: SideLife): void {
    s.from.set(s.hand)
    s.to.set(REST_HANDS[s.kind])
    s.offsetFrom.set(s.offset)
    s.offsetTo.fill(0)
    s.moving = true
    s.t = 0
    s.seconds = IDLE.homeSeconds
    s.articulated = false
  }

  /** The hold after a move ends. */
  private holdAfter(s: SideLife, input: BodyPerformanceInput): number {
    if (!s.speaking)
      return this.idleHold(HandLife.idleScale(input))
    const mix = handStyleMix(input)
    return clamp(Math.exp(mixed(mix, 'holdLogMean') + mixed(mix, 'holdLogSd') * gaussian(this.random)), SPEAKING.hold)
  }

  private startFidget(s: SideLife): void {
    const kind = FIDGET_KINDS[Math.floor(this.random() * FIDGET_KINDS.length)]
    const count = kind === 'curl-release' ? 1 : kind === 'ripple' ? 1 + Math.floor(this.random() * 2) : 2 + Math.floor(this.random() * 2)
    const finger = this.random() < 0.7 ? 0 : 1
    s.fidget = { kind, count, finger, seconds: fidgetSeconds(kind, count, this.random), t: 0 }
  }

  /** Advances one side one tick and writes it; `gate` is the side's idle activity (0 to 1), which scales the tremor. */
  step(side: BodySide, input: BodyPerformanceInput, gate: number, start: number, base: Float64Array, ride: Float64Array): void {
    const s = this.sides[side]
    const speaking = input.voice.speaking
    if (speaking !== s.speaking) {
      s.speaking = speaking
      // Speech starts: the hand starts to articulate soon. Speech ends: an articulated hand goes home at once, from a
      // hold or from a move still under way; a hand that never articulated keeps its idle timing.
      if (!speaking && s.articulated)
        this.goHome(s)
      else if (speaking && !s.moving)
        s.wait = Math.min(s.wait, this.holdAfter(s, input))
    }
    if (s.moving) {
      s.t += BODY_TICK
      const share = Math.min(1, s.t / s.seconds)
      blendHand(s.from, s.to, share, s.hand)
      const eased = minJerk(share)
      for (let k = 0; k < 3; k++)
        s.offset[k] = s.offsetFrom[k] + eased * (s.offsetTo[k] - s.offsetFrom[k])
      if (share >= 1) {
        s.moving = false
        s.wait = this.holdAfter(s, input)
      }
    }
    // A fidget holds the idle moves back; speech does not wait for it, and its moves run under the fidget's end.
    else if (!s.fidget || speaking) {
      s.wait -= BODY_TICK
      if (s.wait <= 0)
        this.startMove(s, input)
    }
    if (s.fidget) {
      s.fidget.t += BODY_TICK
      // A fidget plays out once begun, even into speech: it is short, and ending it early would snap the fingers home.
      if (s.fidget.t >= s.fidget.seconds)
        s.fidget = null
    }
    else if (!speaking && !s.moving && (input.gait?.weight ?? 0) <= FIDGET.gaitWeight && input.directive.rest !== 'doze' && input.directive.stance !== 'sleep') {
      const { up, t, f } = factors(input)
      s.fidgetWait -= BODY_TICK * Math.exp(1.2 * t + 0.5 * up - 0.6 * f)
      if (s.fidgetWait <= 0) {
        s.fidgetWait = this.exponential(FIDGET.rate / 60)
        if (!this.sides[side === 'left' ? 'right' : 'left'].fidget)
          this.startFidget(s)
      }
    }
    fidgetScratch.fill(0)
    if (s.fidget)
      addFidget(s.fidget, fidgetScratch)
    const tremor0 = s.tremor[0].step(BODY_TICK) * TREMOR.synergies[0] * gate
    const tremor1 = s.tremor[1].step(BODY_TICK) * TREMOR.synergies[1] * gate
    for (let j = 9; j < 26; j++) {
      let hand = s.hand[j] + fidgetScratch[j]
      for (let k = 0; k < 3; k++)
        hand += s.offset[k] * synergyChannels[k][j]
      base[start + j] = hand
      ride[start + j] = s.own[j - 9].step(BODY_TICK) * TREMOR.own * DEG * gate + tremor0 * synergyChannels[0][j] + tremor1 * synergyChannels[1][j]
    }
  }
}
