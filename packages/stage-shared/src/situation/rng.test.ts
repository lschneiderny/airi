import { describe, expect, it } from 'vitest'

import { nextRandom, randomSource, seedRng } from './rng'

describe('checkpointed situation RNG', () => {
  it('normalizes seeds to uint32, including zero and wrapped seeds', () => {
    expect(seedRng(0)).toBe(0)
    expect(seedRng(-1)).toBe(0xFFFFFFFF)
    expect(seedRng(2 ** 32 + 42.9)).toBe(42)
  })

  it('replays the same stream from a serialized checkpoint', () => {
    let state = seedRng(42)
    for (let i = 0; i < 20; i++)
      [, state] = nextRandom(state)

    const checkpoint: number = JSON.parse(JSON.stringify(state))
    expect(nextRandom(checkpoint)).toEqual(nextRandom(state))
    expect(nextRandom(seedRng(42))).toEqual(nextRandom(seedRng(42)))
    // Known Mulberry32 vector pins the algorithm as well as determinism.
    expect(nextRandom(seedRng(1))).toEqual([0.6270739405881613, 0x6D2B79F6])
    expect(nextRandom(seedRng(0xFFFFFFFF))[1]).toBe(0x6D2B79F4)
  })

  it('keeps 10000 seeded tickets in [0, 1) with a mean close to 0.5', () => {
    let state = seedRng(8675309)
    let sum = 0
    for (let i = 0; i < 10_000; i++) {
      const [value, next] = nextRandom(state)
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThan(1)
      expect(next).toBe(next >>> 0)
      sum += value
      state = next
    }
    expect(Math.abs(sum / 10_000 - 0.5)).toBeLessThanOrEqual(0.02)
  })
})

// Known vectors taken from the code as it ships: a changed number changes the urge gate and the mind for that seed.
const FIRST_DRAWS: Record<number, readonly number[]> = {
  0: [0.26642920868471265, 0.0003297457005828619, 0.2232720274478197],
  1: [0.6270739405881613, 0.002735721180215478, 0.5274470399599522],
  42: [0.6011037519201636, 0.44829055899754167, 0.8524657934904099],
  4294967295: [0.8964226141106337, 0.189478256739676, 0.7156526781618595],
}
const NEXT_STATES: Record<number, readonly number[]> = {
  0: [1831565813, 3663131626, 1199730143],
  1: [1831565814, 3663131627, 1199730144],
  42: [1831565855, 3663131668, 1199730185],
  4294967295: [1831565812, 3663131625, 1199730142],
}

const SEEDS = [0, 1, 42, 4294967295]

/** Applies `read` to each pinned seed, keyed by seed like the tables. */
function bySeed<T>(read: (seed: number) => T): Record<number, T> {
  return Object.fromEntries(SEEDS.map(seed => [seed, read(seed)]))
}

function firstThree(draw: () => number) {
  return [draw(), draw(), draw()]
}

describe('situation RNG known vectors', () => {
  it('steps a checkpoint to the known draws and next checkpoints', () => {
    const steps = bySeed((seed) => {
      let state = seedRng(seed)
      return firstThree(() => {
        const [value, next] = nextRandom(state)
        state = next
        return value
      })
    })
    const checkpoints = bySeed((seed) => {
      let state = seedRng(seed)
      return firstThree(() => {
        state = nextRandom(state)[1]
        return state
      })
    })
    expect(steps).toEqual(FIRST_DRAWS)
    expect(checkpoints).toEqual(NEXT_STATES)
  })

  it('replays the known draws from randomSource', () => {
    expect(bySeed(seed => firstThree(randomSource(seed)))).toEqual(FIRST_DRAWS)
  })
})
