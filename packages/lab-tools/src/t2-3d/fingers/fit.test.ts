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
})
