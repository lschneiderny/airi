import { describe, expect, it } from 'vitest'

import { clampStageFrameCenterX, stageFrameRect } from './frame'

describe('stageFrameRect', () => {
  const workArea = { width: 1440, height: 875 }

  it('stands on the floor row at the saved centre, three quarters as wide as tall', () => {
    expect(stageFrameRect({ workArea, floorRowDip: 875, heightDip: 600, centerXDip: 700 }))
      .toEqual({ x: 475, y: 275, width: 450, height: 600 })
  })

  it('moves inward at the left and right edges', () => {
    expect(stageFrameRect({ workArea, floorRowDip: 875, heightDip: 600, centerXDip: 10 }).x).toBe(0)
    expect(stageFrameRect({ workArea, floorRowDip: 875, heightDip: 600, centerXDip: 1430 }).x).toBe(1440 - 450)
  })

  it('is no taller than the space above the floor row', () => {
    expect(stageFrameRect({ workArea, floorRowDip: 500, heightDip: 600, centerXDip: 700 }))
      .toEqual({ x: 700 - 187.5, y: 0, width: 375, height: 500 })
  })

  it('is no wider than a narrow work area', () => {
    expect(stageFrameRect({ workArea: { width: 720, height: 1280 }, floorRowDip: 1280, heightDip: 1200, centerXDip: 100 }))
      .toEqual({ x: 0, y: 1280 - 960, width: 720, height: 960 })
  })

  it('centres a frame wider than the work area', () => {
    expect(clampStageFrameCenterX(300, 450, 10)).toBe(150)
  })
})
