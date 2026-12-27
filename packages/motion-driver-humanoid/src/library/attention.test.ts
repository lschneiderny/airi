import { describe, expect, it } from 'vitest'

import { createAttention, REST_ATTENTION } from './attention'

const DEG = Math.PI / 180

describe('createAttention', () => {
  // Issue 687: one explicit spring step per frame diverged once frames lasted longer than about 90 ms.
  it.each([
    { frames: 20, seconds: 0.15 },
    { frames: 1, seconds: 3 },
  ])('settles a turned head within its limits over $frames frames of $seconds s', ({ frames, seconds }) => {
    const attention = createAttention()
    let head = { yaw: 0, pitch: 0 }
    for (let i = 0; i < 60; i++)
      head = attention.step(1 / 60, { yaw: 40 * DEG, pitch: 15 * DEG }, REST_ATTENTION).head
    expect(head.yaw).toBeGreaterThan(30 * DEG)

    for (let i = 0; i < frames; i++) {
      head = attention.step(seconds, { yaw: -40 * DEG, pitch: -15 * DEG }, REST_ATTENTION).head
      expect(Math.abs(head.yaw)).toBeLessThanOrEqual(REST_ATTENTION.headYaw)
      expect(Math.abs(head.pitch)).toBeLessThanOrEqual(REST_ATTENTION.headPitch)
    }

    // The eyes keep the last 7 degrees of a gaze shift.
    expect(head.yaw).toBeCloseTo(-33 * DEG, 3)
    expect(head.pitch).toBeCloseTo(-8 * DEG, 3)
  })

  it('turns the eyes toward a goal across from a held look within one long frame', () => {
    const attention = createAttention()
    for (let i = 0; i < 120; i++)
      attention.step(1 / 60, { yaw: 80 * DEG, pitch: 0 }, REST_ATTENTION)
    const { eyes, head } = attention.step(0.55, { yaw: -80 * DEG, pitch: 0 }, REST_ATTENTION)
    expect(head.yaw).toBeLessThan(0)
    expect(eyes.yaw).toBeLessThan(0)
  })
})
