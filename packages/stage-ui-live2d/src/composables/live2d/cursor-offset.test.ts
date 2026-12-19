import { NaturalCursorAttention } from '@proj-airi/motion-driver-natural/cursor-attention'
import { describe, expect, it } from 'vitest'

import { CursorOffset } from './cursor-offset'

describe('cursorOffset', () => {
  it('holds the offset of a resting pointer while her head moves the eye anchor', () => {
    const offset = new CursorOffset()
    let anchorX = 100
    const first = offset.read(900, 50, () => ({ anchorX, anchorY: 200, unit: 120 }))
    anchorX = 112
    expect(offset.read(900, 50, () => ({ anchorX, anchorY: 200, unit: 110 }))).toEqual(first)
  })

  it('measures again from the current anchor once the pointer moves', () => {
    const offset = new CursorOffset()
    offset.read(900, 50, () => ({ anchorX: 100, anchorY: 200, unit: 100 }))
    expect(offset.read(910, 50, () => ({ anchorX: 112, anchorY: 200, unit: 100 }))).toEqual({ x: 7.98, y: 1.5 })
  })

  it('measures again after a reset', () => {
    const offset = new CursorOffset()
    offset.read(900, 50, () => ({ anchorX: 100, anchorY: 200, unit: 100 }))
    offset.reset()
    expect(offset.read(900, 50, () => ({ anchorX: 300, anchorY: 200, unit: 100 }))).toEqual({ x: 6, y: 1.5 })
  })

  it('reports no new cursor to notice while a resting pointer meets a moving head', () => {
    // Her head sways 0.1 head widths every second; the pointer stays put far to her side.
    const attention = new NaturalCursorAttention()
    const offset = new CursorOffset()
    const reports: number[] = []
    for (let step = 0; step <= 600; step++) {
      const at = step / 60
      const anchorX = 100 + 10 * Math.sin(at * Math.PI)
      const result = attention.step(1 / 60, at, { cursor: offset.read(800, 100, () => ({ anchorX, anchorY: 200, unit: 100 })), permission: 'full' })
      reports.push(...result.reports.map(report => report.requestId))
      for (const requestId of result.reports.map(report => report.requestId))
        attention.order({ requestId, episode: { band: 'far', engaging: false, span: 1, dwell: 0.3, cooldown: 4 } })
    }
    // Only the pointer's first appearance is a notice.
    expect(reports).toHaveLength(1)
  })
})
