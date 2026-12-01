import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { hingeAngle, readHand } from './read'

/**
 * A hand in a T-pose with the palm down: the left hand points along +x, the right along -x, the thumb side forward (+z)
 * on both, so the palm faces -y. Each finger's knuckle sits one palm length out, the index forward of the little finger.
 */
function hand(side: 'left' | 'right', flex: { mcp: number, pip: number }, spread = 0) {
  const out = side === 'left' ? 1 : -1
  const wrist = new Vector3(0, 0, 0)
  const lateral = [0.03, 0.01, -0.01, -0.03]
  const fan = [1.5, 0.5, -0.5, -1.5]
  const knuckles = lateral.map(z => new Vector3(out * 0.1, 0, z))
  const bend = (angle: number, yaw: number) => new Vector3(out * Math.cos(angle) * Math.cos(yaw), -Math.sin(angle), Math.cos(angle) * Math.sin(yaw))
  const middles = knuckles.map((k, f) => k.clone().addScaledVector(bend(flex.mcp, fan[f] * spread), 0.04))
  const distals = middles.map((m, f) => m.clone().addScaledVector(bend(flex.mcp + flex.pip, fan[f] * spread), 0.03))
  return { wrist, knuckles, middles, distals }
}

describe('readHand', () => {
  it('reads flexion toward the palm as positive on both hands', () => {
    for (const side of ['left', 'right'] as const) {
      const h = hand(side, { mcp: 30 * Math.PI / 180, pip: 20 * Math.PI / 180 })
      const out = new Float64Array(9)
      readHand(h.wrist, h.knuckles, h.middles, h.distals, side === 'left' ? 1 : -1, out)
      for (let f = 0; f < 4; f++) {
        expect(out[f]).toBeCloseTo(30, 5)
        expect(out[4 + f]).toBeCloseTo(20, 5)
      }
    }
  })

  it('reads a finger bent back as negative and a fan as spread', () => {
    const h = hand('right', { mcp: -15 * Math.PI / 180, pip: 0 }, 4 * Math.PI / 180)
    const out = new Float64Array(9)
    readHand(h.wrist, h.knuckles, h.middles, h.distals, -1, out)
    // The fan tilts the phalanx off the hinge plane, so its projected bend reads a little larger.
    expect(out[0]).toBeCloseTo(-15, 0)
    expect(out[8]).toBeCloseTo(12, 1)
  })

  it('takes the hinge angle about the axis only', () => {
    const axis = new Vector3(0, 0, 1)
    expect(hingeAngle(new Vector3(1, 0, 0.5), new Vector3(0, 1, -0.5), axis)).toBeCloseTo(Math.PI / 2, 6)
  })
})
