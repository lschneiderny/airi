import { describe, expect, it } from 'vitest'

import { BODY_TICK, DEG } from './channels'
import { TALK_HEAD_AXES, TALK_HEAD_BANDS, TALK_HEAD_FIT, TALK_HEAD_VIGOUR, TalkHead } from './talk-head'

type Gains = NonNullable<ConstructorParameters<typeof TalkHead>[1]>

/** Each axis's values, radians, over `seconds` of ticks. */
function play(head: TalkHead, seconds: number): number[][] {
  const values: number[][] = TALK_HEAD_AXES.map(() => [])
  for (let tick = 0; tick < Math.round(seconds / BODY_TICK); tick++) {
    head.advance(BODY_TICK)
    TALK_HEAD_AXES.forEach((_, a) => values[a].push(head.value[a]))
  }
  return values
}

/** The fitted gains with one band set to zero. */
function onlyBand(band: keyof typeof TALK_HEAD_BANDS): Gains {
  const keep = (axis: typeof TALK_HEAD_AXES[number]) => band === 'mid' ? { mid: TALK_HEAD_FIT[axis].mid, fast: 0 } : { mid: 0, fast: TALK_HEAD_FIT[axis].fast }
  return { turn: keep('turn'), nod: keep('nod'), tilt: keep('tilt') }
}

/** The highest rate an oscillator of `band` reaches, hertz: the top of the band's middle `inner` (0.8) share, on a log scale. */
function topRate(band: keyof typeof TALK_HEAD_BANDS): number {
  const [low, high] = TALK_HEAD_BANDS[band]
  return low * (high / low) ** 0.9
}

const COUNT = 3
/** The highest level the vigour draws: the top of the middle nine tenths of its log-normal. */
const TOP_LEVEL = Math.exp(1.645 * TALK_HEAD_VIGOUR.spread)
/** A steady vigour, to read the oscillators alone. */
const STEADY = { spread: 0, seconds: 1 }

describe('talk head', () => {
  it('replays the same motion for a seed, also after a reset, and another for another seed', () => {
    const head = new TalkHead(5)
    const first = play(head, 10)
    head.reset()
    expect(play(head, 10)).toEqual(first)
    expect(play(new TalkHead(5), 10)).toEqual(first)
    expect(play(new TalkHead(6), 10)).not.toEqual(first)
  })

  it('keeps each axis within the sum of its oscillators\' gains at the vigour\'s highest level', () => {
    for (const seed of [1, 2, 3]) {
      const values = play(new TalkHead(seed), 60)
      TALK_HEAD_AXES.forEach((axis, a) => {
        const reach = TOP_LEVEL * COUNT * (TALK_HEAD_FIT[axis].mid + TALK_HEAD_FIT[axis].fast) * DEG
        expect(Math.max(...values[a].map(Math.abs)), `seed ${seed}, ${axis}`).toBeLessThanOrEqual(reach)
      })
    }
  })

  it('moves with no step in its speed', () => {
    // Smooth oscillators change speed per tick by at most the sum of rate^2 x gain x tick, and that change by at most
    // the sum of rate^3 x gain x tick^2, at each band's top rate. An unglided rate or a phase jump exceeds the second.
    for (const seed of [1, 2, 3]) {
      const values = play(new TalkHead(seed, TALK_HEAD_FIT, STEADY), 60)
      TALK_HEAD_AXES.forEach((axis, a) => {
        const bound = (power: number) => 1.2 * (['mid', 'fast'] as const).reduce((sum, band) => sum + COUNT * TALK_HEAD_FIT[axis][band] * DEG * (2 * Math.PI * topRate(band)) ** power, 0)
        const speed = values[a].slice(1).map((v, i) => (v - values[a][i]) / BODY_TICK)
        const change = speed.slice(1).map((s, i) => s - speed[i])
        const turn = change.slice(1).map((c, i) => c - change[i])
        expect(Math.max(...change.map(Math.abs)), `seed ${seed}, ${axis}`).toBeLessThanOrEqual(bound(2) * BODY_TICK)
        expect(Math.max(...turn.map(Math.abs)), `seed ${seed}, ${axis}`).toBeLessThanOrEqual(bound(3) * BODY_TICK ** 2)
      })
    }
  })

  it('raises and lowers the whole head\'s motion by one level that moves smoothly between its drawn levels', () => {
    for (const seed of [1, 2, 3]) {
      const lively = play(new TalkHead(seed), 60)
      const steady = play(new TalkHead(seed, TALK_HEAD_FIT, STEADY), 60)
      // The level is the same on every axis at a tick, wherever the steady motion is not near zero.
      const levels = lively[0].map((_, i) => TALK_HEAD_AXES.flatMap((__, a) => Math.abs(steady[a][i]) > 0.1 * DEG ? [lively[a][i] / steady[a][i]] : []))
      for (const level of levels.filter(level => level.length > 1))
        expect(Math.max(...level) - Math.min(...level), `seed ${seed}`).toBeLessThan(1e-9)
      // From one tick to the next it moves no faster than a minimum-jerk move across its whole range does at its middle.
      const fastest = 1.875 * (TOP_LEVEL - 1 / TOP_LEVEL) * BODY_TICK / TALK_HEAD_VIGOUR.seconds
      for (let i = 1; i < levels.length; i++) {
        if (levels[i].length && levels[i - 1].length)
          expect(Math.abs(levels[i][0] - levels[i - 1][0]), `seed ${seed}`).toBeLessThanOrEqual(fastest + 1e-9)
      }
      const level = levels.flatMap(own => own.length ? [own[0]] : [])
      expect(Math.min(...level), `seed ${seed}`).toBeGreaterThanOrEqual(1 / TOP_LEVEL - 1e-9)
      expect(Math.max(...level), `seed ${seed}`).toBeLessThanOrEqual(TOP_LEVEL + 1e-9)
      // Over a minute it reaches well under and well over the steady motion.
      expect(Math.min(...level), `seed ${seed}`).toBeLessThan(0.5)
      expect(Math.max(...level), `seed ${seed}`).toBeGreaterThan(2)
    }
  })

  it('moves only in the band whose gains are not zero, and the bands add up to the whole motion', () => {
    // A sum of oscillators no faster than f crosses zero at most 2 f times a second; one no slower than f, at least 2 f.
    const crossings = (values: readonly number[]) => values.filter((v, i) => i > 0 && Math.sign(v) !== Math.sign(values[i - 1])).length / 60
    for (const seed of [1, 2, 3]) {
      const whole = play(new TalkHead(seed), 60)
      const mid = play(new TalkHead(seed, onlyBand('mid')), 60)
      const fast = play(new TalkHead(seed, onlyBand('fast')), 60)
      const steady = play(new TalkHead(seed, onlyBand('mid'), STEADY), 60)
      TALK_HEAD_AXES.forEach((axis, a) => {
        expect(crossings(mid[a]), `seed ${seed}, ${axis}`).toBeLessThan(2 * TALK_HEAD_BANDS.mid[1])
        // The vigour scales the motion and never turns it over: it crosses zero where the steady motion does.
        expect(crossings(mid[a]), `seed ${seed}, ${axis}`).toBe(crossings(steady[a]))
        expect(crossings(fast[a]), `seed ${seed}, ${axis}`).toBeGreaterThan(2 * TALK_HEAD_BANDS.fast[0])
        expect(Math.max(...whole[a].map((v, i) => Math.abs(v - mid[a][i] - fast[a][i]))), `seed ${seed}, ${axis}`).toBeLessThan(1e-12)
      })
    }
  })
})
