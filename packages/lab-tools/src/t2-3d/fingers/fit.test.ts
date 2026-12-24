import type { FingerModel } from './fit'

import { readFileSync } from 'node:fs'

import { HAND_FIT, HAND_STYLES, REST_KINDS } from '@proj-airi/motion-driver-humanoid/performance'
import { describe, expect, it } from 'vitest'

import { kMeans } from './fit'

describe('the performer\'s hand fit', () => {
  it('holds the values of the committed finger model', () => {
    const model = JSON.parse(readFileSync(new URL('../../../fixtures/motion3d/fingers-v1.json', import.meta.url), 'utf8')) as FingerModel
    // The model's shapes are ordered by closure; the first, the hyperextended cluster, is left out of the performer.
    REST_KINDS.forEach((kind, k) => expect(HAND_FIT.rest[kind]).toEqual(model.rest.shapes[k + 1]))
    for (const style of HAND_STYLES) {
      const { weights, ...timing } = HAND_FIT.styles[style]
      expect(weights).toEqual(model.rest.styleWeights[style].slice(1))
      expect(timing).toEqual({ ...model.timing[style], moveSizeP90: undefined })
    }
    expect(HAND_FIT.synergies.components).toEqual(model.synergies.components)
    expect(HAND_FIT.synergies.sd).toEqual(model.synergies.sd)
  })
})

describe('kMeans', () => {
  it('finds well-separated clusters whatever the seed', () => {
    const points = [0, 10, 20].flatMap(c => Array.from({ length: 30 }, (_, i) => [c + (i % 5) * 0.1, c - (i % 3) * 0.1]))
    for (const seed of [1, 2, 3]) {
      const { centres } = kMeans(points, 3, seed)
      expect(centres.map(c => Math.round(c[0] / 10) * 10).sort((a, b) => a - b)).toEqual([0, 10, 20])
    }
  })

  it('pins the centres and labels a seed gives', () => {
    // A ring has no natural three clusters, so the seeding draws decide where the centres settle.
    const points = [
      [2, 0],
      [2.15, 0.57],
      [1.95, 1.2],
      [2.05, 1.84],
      [0.82, 2.42],
      [0.14, 1.93],
      [0, 2.2],
      [-1.03, 2.32],
      [-1.32, 2.25],
      [-1.63, 1.98],
      [-2.37, 1],
      [-2.89, 0.57],
      [-2, 0],
      [-2.15, -0.67],
      [-1.95, -1.4],
      [-2.05, -1.41],
      [-0.82, -1.91],
      [-0.14, -2.32],
      [0, -2.6],
      [1.03, -2.7],
      [1.32, -1.73],
      [1.63, -1.56],
      [2.37, -1.2],
      [2.89, -0.67],
    ]
    const { centres, labels } = kMeans(points, 3, 5)
    expect(centres).toEqual([
      [-0.12249999999999994, -1.95375],
      [-1.912857142857143, 1.0642857142857145],
      [1.5966666666666667, 0.9211111111111112],
    ])
    expect(Array.from(labels)).toEqual([2, 2, 2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 2, 2])
  })
})
