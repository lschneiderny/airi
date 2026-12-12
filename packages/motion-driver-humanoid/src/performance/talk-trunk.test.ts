import { describe, expect, it } from 'vitest'

import { BODY_TICK, DEG } from './channels'
import { TALK_HEAD_AXES } from './talk-head'
import { TALK_TRUNK_AXIS_BANDS, TALK_TRUNK_FIT, TalkTrunk } from './talk-trunk'

type Fit = NonNullable<ConstructorParameters<typeof TalkTrunk>[1]>

/** The hips' and the chest's values on each axis, radians, over `seconds` of ticks at a steady level. */
function play(trunk: TalkTrunk, seconds: number, level = 1) {
  const values = { hips: TALK_HEAD_AXES.map((): number[] => []), chest: TALK_HEAD_AXES.map((): number[] => []) }
  for (let tick = 0; tick < Math.round(seconds / BODY_TICK); tick++) {
    trunk.advance(BODY_TICK, level)
    TALK_HEAD_AXES.forEach((_, a) => {
      values.hips[a].push(trunk.hips[a])
      values.chest[a].push(trunk.chest[a])
    })
  }
  return values
}

function correlation(a: readonly number[], b: readonly number[]) {
  const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length
  const [meanA, meanB] = [mean(a), mean(b)]
  const sum = (f: (i: number) => number) => a.reduce((total, _, i) => total + f(i), 0)
  return sum(i => (a[i] - meanA) * (b[i] - meanB)) / Math.sqrt(sum(i => (a[i] - meanA) ** 2) * sum(i => (b[i] - meanB) ** 2))
}

describe('talk trunk', () => {
  it('replays the same motion for a seed, also after a reset, and another for another seed', () => {
    const trunk = new TalkTrunk(5)
    const first = play(trunk, 10)
    trunk.reset()
    expect(play(trunk, 10)).toEqual(first)
    expect(play(new TalkTrunk(5), 10)).toEqual(first)
    expect(play(new TalkTrunk(6), 10)).not.toEqual(first)
  })

  it('scales the hips and the chest by the level it is given', () => {
    const [whole, half] = [play(new TalkTrunk(1), 20), play(new TalkTrunk(1), 20, 0.5)]
    for (const part of ['hips', 'chest'] as const)
      TALK_HEAD_AXES.forEach((_, a) => expect(Math.max(...whole[part][a].map((value, i) => Math.abs(half[part][a][i] - 0.5 * value)))).toBeLessThan(1e-12))
  })

  it('keeps the chest within its reach on each axis', () => {
    for (const seed of [1, 2, 3]) {
      const trunk = new TalkTrunk(seed)
      for (let tick = 0; tick < 60 / BODY_TICK; tick++) {
        trunk.advance(BODY_TICK, 1.5)
        TALK_HEAD_AXES.forEach((axis, a) => expect(Math.abs(trunk.chest[a]), `seed ${seed}, ${axis}`).toBeLessThanOrEqual(trunk.reach[a]))
      }
      // No slow band on the turn (`TALK_TRUNK_AXIS_BANDS`): its reach is its two bands' gains alone.
      const { turn } = TALK_TRUNK_FIT.chest
      const link = TALK_TRUNK_FIT.link.turn
      expect(TALK_TRUNK_AXIS_BANDS.turn).toEqual(['mid', 'fast'])
      expect(trunk.reach[0]).toBeCloseTo(1.5 * 3 * (turn.mid + turn.fast) * (Math.abs(link) + Math.sqrt(1 - link ** 2)) * DEG, 12)
    }
  })

  it('gives the chest the hips\' own motion by the link, and none of it at a link of zero', () => {
    const gains = { turn: { mid: 1 }, nod: { mid: 1 }, tilt: { mid: 1 } }
    const linked = (link: number): Fit => ({ chest: gains, hips: gains, link: { turn: link, nod: link, tilt: link } })
    for (const link of [0, 0.6, -0.6, 1]) {
      const values = play(new TalkTrunk(2, linked(link)), 600)
      // Ten minutes of independent oscillators correlate by chance by under a tenth.
      TALK_HEAD_AXES.forEach((axis, a) => expect(Math.abs(correlation(values.hips[a], values.chest[a]) - link), `${axis} at ${link}`).toBeLessThan(0.1))
    }
  })
})
