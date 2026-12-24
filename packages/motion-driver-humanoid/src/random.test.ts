import { describe, expect, it } from 'vitest'

import { createRandomStream } from './random'

// Known vectors taken from the stream as it ships: a changed number changes the performer's motion for that seed.
const FIRST_DRAWS: Record<number, readonly number[]> = {
  0: [0.26642920868471265, 0.0003297457005828619, 0.2232720274478197],
  1: [0.6270739405881613, 0.002735721180215478, 0.5274470399599522],
  42: [0.6011037519201636, 0.44829055899754167, 0.8524657934904099],
  4294967295: [0.8964226141106337, 0.189478256739676, 0.7156526781618595],
}

const SEEDS = [0, 1, 42, 4294967295]

/** Applies `read` to each pinned seed, keyed by seed like the tables. */
function bySeed<T>(read: (seed: number) => T): Record<number, T> {
  return Object.fromEntries(SEEDS.map(seed => [seed, read(seed)]))
}

function firstThree(draw: () => number) {
  return [draw(), draw(), draw()]
}

describe('seeded random', () => {
  it('replays the known Mulberry32 draws', () => {
    expect(bySeed(seed => firstThree(createRandomStream(seed)))).toEqual(FIRST_DRAWS)
  })
})
