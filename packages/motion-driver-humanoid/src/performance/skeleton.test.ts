import { describe, expect, it } from 'vitest'

import { spineControls, spineWeights } from './skeleton'

const chain = (n: number) => Array.from({ length: n }, (_, i) => ({ x: 0, y: 10 + 1.5 * i, z: 0 }))

describe('spine controls', () => {
  it('reads back the controls that posed a chain of three or more bones', () => {
    for (const n of [3, 4]) {
      const weights = spineWeights(chain(n))
      const controls = [0.1, -0.2, 0.3]
      const bones = Array.from({ length: n }, (_, i) => controls.reduce((sum, value, k) => sum + weights[i * 3 + k] * value, 0))
      const out = spineControls(weights, bones, new Float64Array(3))
      for (let k = 0; k < 3; k++)
        expect(out[k]).toBeCloseTo(controls[k], 4)
    }
  })

  it('splits a one-bone turn evenly between the controls, keeping its total', () => {
    const out = spineControls(spineWeights(chain(1)), [0.3], new Float64Array(3))
    for (let k = 0; k < 3; k++)
      expect(out[k]).toBeCloseTo(0.1, 4)
  })
})
