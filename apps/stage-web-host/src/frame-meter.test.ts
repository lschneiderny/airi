import { describe, expect, it } from 'vitest'

import { createFrameMeter } from './frame-meter'

describe('createFrameMeter', () => {
  it('reports one reading per window from the gaps between frames', () => {
    const meter = createFrameMeter(1000)
    const readings = []
    // 60 Hz frames, with one 100 ms hitch in the middle of the first window.
    let now = 0
    for (let frame = 0; frame < 130; frame += 1) {
      const reading = meter.frame(now)
      if (reading)
        readings.push(reading)
      now += frame === 30 ? 100 : 1000 / 60
    }

    expect(readings).toHaveLength(2)
    expect(readings[0].worstFrameMs).toBeCloseTo(100)
    expect(readings[0].longFrames).toBe(1)
    expect(readings[1].fps).toBeCloseTo(60, 0)
    expect(readings[1].longFrames).toBe(0)
  })
})
