import { describe, expect, it } from 'vitest'

import { median, mulberry32, signFlipNoiseFloor } from './compare-stats'

describe('signFlipNoiseFloor', () => {
  it('does not depend on the generator for up to fourteen differences', () => {
    const differences = [3.6, 4.35, 3.85, 4.25, 3.55, 4.45, 3.7, 4.3, -0.4, 4.1, 3.95, 4.6, 3.8, 4.05]

    for (const count of [3, 8, 14]) {
      const floors = [1, 2, 3].map(seed => signFlipNoiseFloor(differences.slice(0, count), mulberry32(seed)))
      expect(new Set(floors).size).toBe(1)
    }
  })

  it('falls below the median of eight same-sign differences with distinct magnitudes, and not of seven', () => {
    const eight = [3.6, 4.35, 3.85, 4.25, 3.55, 4.45, 3.7, 4.3]
    const seven = eight.slice(0, 7)

    expect(signFlipNoiseFloor(eight, mulberry32(1))).toBeLessThan(median(eight))
    expect(signFlipNoiseFloor(seven, mulberry32(1))).toBeGreaterThanOrEqual(median(seven))
  })
})

// Known vectors taken from the code as it ships: a changed number changes every seeded interval and floor.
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

describe('mulberry32', () => {
  it('replays the known draws', () => {
    expect(bySeed(seed => firstThree(mulberry32(seed)))).toEqual(FIRST_DRAWS)
  })
})
