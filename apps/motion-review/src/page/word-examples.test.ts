import type { Example } from '@proj-airi/lab-tools/t2-3d/review/store'

import { describe, expect, it } from 'vitest'

import { examplesByWord, exampleSides } from './word-examples'

function example(word: Example['word'], createdAt: string, commit = 'c0ffee00aa'): Example {
  const run = (name: string) => ({ commit, dirty: false, seed: 1, run: `/home/user/runs/${name}` })
  return {
    schema: 'airi.motion-review-example/v1',
    id: `example-${word}-${createdAt}`,
    createdAt,
    word,
    scenario: 'walk',
    rig: { assetSha256: 'a'.repeat(64) },
    broken: run('broken'),
    unbroken: run('unbroken'),
    recipe: { fault: 'arms-stepped', broken: 'stepped', arguments: [] },
  }
}

describe('examplesByWord', () => {
  it('shows each word\'s latest example and leaves a word without one missing', () => {
    const older = example('jerky', '2026-12-01T00:00:00.000Z')
    const newer = example('jerky', '2026-12-02T00:00:00.000Z')
    const sliding = example('sliding', '2026-12-01T00:00:00.000Z')
    expect(examplesByWord([newer, sliding, older])).toEqual({ jerky: newer, sliding })
  })
})

describe('exampleSides', () => {
  it('names the broken side and the unbroken side, in that order', () => {
    expect(exampleSides(example('jerky', '2026-12-01T00:00:00.000Z')).map(side => [side.key, side.title])).toEqual([['broken', 'Broken on purpose'], ['unbroken', 'Unbroken']])
  })
})
