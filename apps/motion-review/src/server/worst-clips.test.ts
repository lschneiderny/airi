import { describe, expect, it } from 'vitest'

import { realTimeFrames } from './worst-clips'

describe('realTimeFrames', () => {
  it('keeps the peak frame when the video plays at half the recording rate, whatever its parity', () => {
    for (const peak of [1500, 1501]) {
      const frames = realTimeFrames(1440, 1560, peak, 60, 30)
      expect(frames).toContain(peak)
      expect(frames.every((frame, index) => index === 0 || frame - frames[index - 1] === 2)).toBe(true)
    }
  })
})
