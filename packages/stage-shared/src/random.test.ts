import { describe, expect, it } from 'vitest'

import { createRandomStream, deriveSeed, gaussian, nextRandom, randomSource, seedRng } from './random'

// Known vectors: the motion drivers, the character mind and the usage statistics replay these numbers for a seed.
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
const DERIVED_SEEDS: Record<number, readonly number[]> = {
  0: [2462723854, 1020716019, 454327756],
  1: [920564995, 314344336, 697614773],
  42: [3856264912, 3549116748, 1397300444],
  4294967295: [996586154, 3352757786, 3834300474],
}
const FIRST_GAUSSIANS: Record<number, readonly number[]> = {
  0: [0.7871846599200555, 0.43143961704601397, -1.0777012643800048],
  1: [1.4043387784152637, 1.2157546192705377, -0.5103768768108126],
  42: [-1.2848381576290195, -0.9453528099747296, -0.6112802846514629],
  4294967295: [0.7904166437532407, 1.4889551557314555, -1.873642980929904],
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
  it('replays the known Mulberry32 draws from both closure forms', () => {
    expect(bySeed(seed => firstThree(createRandomStream(seed)))).toEqual(FIRST_DRAWS)
    expect(bySeed(seed => firstThree(randomSource(seed)))).toEqual(FIRST_DRAWS)
  })

  it('steps a checkpoint to the known draws and next checkpoints', () => {
    expect(bySeed((seed) => {
      let state = seedRng(seed)
      return firstThree(() => {
        const [value, next] = nextRandom(state)
        state = next
        return value
      })
    })).toEqual(FIRST_DRAWS)
    expect(bySeed((seed) => {
      let state = seedRng(seed)
      return firstThree(() => {
        state = nextRandom(state)[1]
        return state
      })
    })).toEqual(NEXT_STATES)
  })

  it('derives the known stream seeds', () => {
    expect(bySeed(seed => [0, 1, 2].map(index => deriveSeed(seed, index)))).toEqual(DERIVED_SEEDS)
  })

  it('draws the known gaussians', () => {
    expect(bySeed((seed) => {
      const random = createRandomStream(seed)
      return firstThree(() => gaussian(random))
    })).toEqual(FIRST_GAUSSIANS)
  })
})
