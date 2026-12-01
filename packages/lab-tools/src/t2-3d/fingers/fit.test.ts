import { describe, expect, it } from 'vitest'

import { kMeans } from './fit'

describe('kMeans', () => {
  it('finds well-separated clusters whatever the seed', () => {
    const points = [0, 10, 20].flatMap(c => Array.from({ length: 30 }, (_, i) => [c + (i % 5) * 0.1, c - (i % 3) * 0.1]))
    for (const seed of [1, 2, 3]) {
      const { centres } = kMeans(points, 3, seed)
      expect(centres.map(c => Math.round(c[0] / 10) * 10).sort((a, b) => a - b)).toEqual([0, 10, 20])
    }
  })
})
