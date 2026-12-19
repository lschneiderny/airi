import type { StageRowInput, StageRowSlot } from './index'

import { describe, expect, it } from 'vitest'

import {
  calibrateCamera,
  dipToPlane,
  groundLineOf,
  layoutStageRow,
  nearestRowSlot,
  placementRectAt,
  rowKeepsRoot,
  screenToRowX,
  slotHomeX,
  slotScreenToWorldX,
  STAGE_ROW_OFFSTAGE_MODEL_HEIGHTS,
  stageDisplayFor,
  worldToDip,
} from './index'

const laptop = { id: 'laptop', workArea: { x: 0, y: 25, width: 1440, height: 875 } }
const monitor = { id: 'monitor', workArea: { x: 1440, y: 0, width: 2560, height: 1400 } }

const character = { modelHeight: 20, characterHeightDip: 560, toeMarginDip: 8, halfWidth: 6, soleReserve: 0 }
const input = (displays: StageRowInput['displays']): StageRowInput => ({ ...character, displays })
const offstage = STAGE_ROW_OFFSTAGE_MODEL_HEIGHTS * character.modelHeight

describe('layoutStageRow', () => {
  it('gives a single display the calibration and the ground line it has without a row', () => {
    const { slots } = layoutStageRow(input([laptop]))
    const calibration = calibrateCamera({
      workArea: { width: 1440, height: 875 },
      modelHeight: 20,
      characterHeightDip: 560,
      floorRowDip: 875 - 8,
    })

    expect(slots).toHaveLength(1)
    expect(slots[0]!.calibration).toEqual(calibration)
    expect(slots[0]!.ground).toEqual(groundLineOf({ width: 1440, height: 875 }, calibration, character.halfWidth))
  })

  it('raises the floor row by her sole reserve at the configured height', () => {
    // 0.5 units of a 20-unit model at 560 DIP is 14 DIP, above the 8 DIP margin.
    const [slot] = layoutStageRow({ ...input([laptop]), soleReserve: 0.5 }).slots

    expect(slot!.calibration.floorRowDip).toBeCloseTo(875 - 8 - 14, 9)
  })

  it('scales the sole reserve with her when the work area caps her height', () => {
    // 1200 DIP does not fit 720: she is drawn at 0.9 of the floor row, and the reserve is 0.05 of that drawn height.
    const short = { id: 'short', workArea: { x: 0, y: 0, width: 1280, height: 720 } }
    const [slot] = layoutStageRow({ ...input([short]), characterHeightDip: 1200, soleReserve: 1 }).slots
    const { floorRowDip, unitsPerDip } = slot!.calibration
    const drawnDip = 20 / unitsPerDip

    expect(drawnDip).toBeCloseTo(0.9 * floorRowDip, 9)
    expect(720 - 8 - floorRowDip).toBeCloseTo(0.05 * drawnDip, 9)
  })

  it('separates neighbours by both half widths and the unseen stretch', () => {
    const [left, right] = layoutStageRow(input([monitor, laptop])).slots
    const { halfWidth } = character

    expect([left!.id, right!.id]).toEqual(['laptop', 'monitor'])
    expect(left!.calibration.originX).toBe(0)
    expect(left!.visible.maxX).toBeCloseTo(1440 * left!.calibration.unitsPerDip + halfWidth, 9)
    expect(right!.visible.minX - left!.visible.maxX).toBeCloseTo(offstage, 9)
    expect(right!.calibration.originX - left!.visible.maxX).toBeCloseTo(offstage + halfWidth, 9)
    expect(right!.ground.minX).toBeCloseTo(right!.calibration.originX + halfWidth, 9)
  })

  it('keeps each display its own scale when a short display shrinks her', () => {
    const short = { id: 'short', workArea: { x: 1440, y: 0, width: 1920, height: 400 } }
    const [tall, squat] = layoutStageRow(input([laptop, short])).slots

    expect(tall!.calibration.unitsPerDip).toBeCloseTo(20 / 560, 12)
    expect(squat!.calibration.unitsPerDip).toBeCloseTo(20 / (0.9 * 392), 12)
    // Her half width is in model units, so the wing keeps it on both sides whatever each display's scale.
    const wing = squat!.calibration.originX - (tall!.calibration.originX + 1440 * tall!.calibration.unitsPerDip)
    expect(wing).toBeCloseTo(2 * character.halfWidth + offstage, 9)
  })

  it('orders stacked displays by their vertical centre and lays them side by side', () => {
    const upper = { id: 'upper', workArea: { x: 0, y: 0, width: 1920, height: 1080 } }
    const lower = { id: 'lower', workArea: { x: 0, y: 1080, width: 1920, height: 1040 } }
    const { slots } = layoutStageRow(input([lower, upper]))

    expect(slots.map(slot => slot.id)).toEqual(['upper', 'lower'])
    expect(slots[1]!.visible.minX - slots[0]!.visible.maxX).toBeCloseTo(offstage, 9)
  })

  it('treats a gap between displays like any other wing', () => {
    const far = { id: 'far', workArea: { x: 9000, y: 0, width: 1440, height: 875 } }
    const { slots } = layoutStageRow(input([laptop, far]))

    expect(slots[1]!.visible.minX - slots[0]!.visible.maxX).toBeCloseTo(offstage, 9)
  })

  it('round-trips a point on the second display through its own camera', () => {
    const right = layoutStageRow(input([laptop, monitor])).slots[1]!
    const point = { x: 812, y: 300 }

    const back = worldToDip(right.calibration, dipToPlane(right.calibration, point, 0))
    expect(back.x).toBeCloseTo(point.x, 9)
    expect(back.y).toBeCloseTo(point.y, 9)
    expect(dipToPlane(right.calibration, { x: 0, y: right.calibration.floorRowDip }, 0).x).toBeCloseTo(right.calibration.originX, 9)
  })
})

describe('screenToRowX', () => {
  const row = layoutStageRow(input([laptop, monitor]))
  const [left, right] = row.slots

  it('maps a screen point to the world x of the display that holds it', () => {
    expect(screenToRowX(row, { x: 720, y: 400 })).toBeCloseTo(720 * left!.calibration.unitsPerDip, 9)
    expect(screenToRowX(row, { x: 1440 + 100, y: 1200 })).toBeCloseTo(right!.calibration.originX + 100 * right!.calibration.unitsPerDip, 9)
  })

  it('maps dead space to null', () => {
    // Above the laptop's work area (its menu bar), below it (beside the taller monitor), and past the last display.
    expect(screenToRowX(row, { x: 720, y: 10 })).toBeNull()
    expect(screenToRowX(row, { x: 720, y: 1200 })).toBeNull()
    expect(screenToRowX(row, { x: 5000, y: 400 })).toBeNull()
  })

  it('extrapolates a column beside the work area on a named slot', () => {
    expect(slotScreenToWorldX(right!, 1440 - 30)).toBeCloseTo(right!.calibration.originX - 30 * right!.calibration.unitsPerDip, 9)
  })

  it('finds the slot that holds a point, and the closest one for dead space', () => {
    expect(nearestRowSlot(row, { x: 2000, y: 700 })?.id).toBe('monitor')
    // Below the laptop's work area, 100 DIP from it and 720 DIP from the monitor.
    expect(nearestRowSlot(row, { x: 720, y: 1000 })?.id).toBe('laptop')
    expect(nearestRowSlot({ slots: [] }, { x: 0, y: 0 })).toBeNull()
  })
})

describe('placementRectAt', () => {
  const [left, right] = layoutStageRow(input([laptop, { id: 'short', workArea: { x: 1440, y: 0, width: 1920, height: 400 } }])).slots
  const column = (slot: typeof left, x: number) => worldToDip(slot!.calibration, { x, y: 0, z: 0 }).x
  const rootX = left!.ground.minX + 3
  // A rectangle 100 DIP left of her root column and 500 DIP above the floor row of the laptop.
  const rect = { x: column(left, rootX) - 100, y: left!.calibration.floorRowDip - 500, width: 200, height: 510 }

  it('shifts the rectangle with the root on one display', () => {
    const moved = placementRectAt(rect, { calibration: left!.calibration, rootX }, { calibration: left!.calibration, rootX: rootX + 6 })

    expect(moved.x - rect.x).toBeCloseTo(6 / left!.calibration.unitsPerDip, 9)
    expect(moved.y).toBeCloseTo(rect.y, 9)
    expect(moved.width).toBeCloseTo(200, 9)
    expect(moved.height).toBeCloseTo(510, 9)
  })

  it('lands in the other display\'s window, at the size that display draws her', () => {
    const homeX = right!.ground.minX + 2
    const scale = left!.calibration.unitsPerDip / right!.calibration.unitsPerDip
    const home = placementRectAt(rect, { calibration: left!.calibration, rootX }, { calibration: right!.calibration, rootX: homeX })

    expect(scale).toBeLessThan(1)
    expect(home.x).toBeCloseTo(column(right, homeX) - 100 * scale, 9)
    expect(home.y).toBeCloseTo(right!.calibration.floorRowDip - 500 * scale, 9)
    expect(home.width).toBeCloseTo(200 * scale, 9)
    expect(home.height).toBeCloseTo(510 * scale, 9)
  })
})

describe('stageDisplayFor', () => {
  const row = layoutStageRow(input([laptop, monitor]))
  const [left, right] = row.slots
  const unseen = (left!.visible.maxX + right!.visible.minX) / 2

  it('keeps the current display while it shows any of her', () => {
    expect(stageDisplayFor(row, 'laptop', left!.ground.minX, 1)).toBe('laptop')
    // Past the edge of the ground line but not yet a half width off the work area: her trailing side is still drawn.
    expect(stageDisplayFor(row, 'laptop', left!.visible.maxX - 0.01, 1)).toBe('laptop')
  })

  it('hands her to the neighbour once she is fully off the current display toward it', () => {
    expect(stageDisplayFor(row, 'laptop', left!.visible.maxX + 0.01, 1)).toBe('monitor')
    expect(stageDisplayFor(row, 'monitor', right!.visible.minX - 0.01, -1)).toBe('laptop')
  })

  it('follows a reversal inside the wing without flapping', () => {
    // She walked right off the laptop, the window moved to the monitor, and she keeps walking: it stays there.
    expect(stageDisplayFor(row, 'monitor', unseen, 1)).toBe('monitor')
    // She turns back in the unseen stretch: the window returns before the laptop shows her.
    expect(stageDisplayFor(row, 'monitor', unseen, -1)).toBe('laptop')
    expect(stageDisplayFor(row, 'laptop', unseen, -1)).toBe('laptop')
  })

  it('keeps a bordering current display for a root at rest in the wing', () => {
    expect(stageDisplayFor(row, 'laptop', unseen, 0)).toBe('laptop')
    expect(stageDisplayFor(row, 'monitor', unseen, 0)).toBe('monitor')
  })

  it('picks the display that shows her when the current one does not, whatever the heading', () => {
    expect(stageDisplayFor(row, 'laptop', right!.ground.minX, -1)).toBe('monitor')
    expect(stageDisplayFor(row, null, left!.ground.maxX, 0)).toBe('laptop')
    expect(stageDisplayFor(row, 'gone', unseen, 0)).toBe('laptop')
  })

  it('keeps her on the end displays beyond the row, and has no answer for an empty row', () => {
    expect(stageDisplayFor(row, 'monitor', left!.visible.minX - 50, -1)).toBe('laptop')
    expect(stageDisplayFor(row, 'laptop', right!.visible.maxX + 50, 1)).toBe('monitor')
    expect(stageDisplayFor({ slots: [] }, 'laptop', 0, 0)).toBeNull()
  })

  it('stays on the only display of a row of one wherever the root is', () => {
    const single = layoutStageRow(input([laptop]))
    for (const x of [-100, 0, 20, 500])
      expect(stageDisplayFor(single, 'laptop', x, 1)).toBe('laptop')
  })
})

describe('slotHomeX', () => {
  const display = { id: 'display', workArea: { x: 0, y: 0, width: 1920, height: 1080 } }
  const sized = (characterHeightDip: number, displays: StageRowInput['displays'] = [display]) => layoutStageRow({
    displays,
    modelHeight: 2,
    characterHeightDip,
    toeMarginDip: 8,
    soleReserve: 0,
    halfWidth: 0.6,
  }).slots
  const column = (slot: StageRowSlot, x: number) => worldToDip(slot.calibration, { x, y: 0, z: 0 }).x

  it('rests at the nearer end of the ground line while she is too wide for a saved edge home, and at the home again once she shrinks', () => {
    for (const [saved, grownDip] of [[80, 270], [1850, 1650]]) {
      const [small] = sized(200)
      expect(column(small!, slotHomeX(small!, saved!))).toBeCloseTo(saved!, 9)
      const [grown] = sized(900)
      expect(column(grown!, slotHomeX(grown!, saved!))).toBeCloseTo(grownDip!, 9)
      const [shrunk] = sized(200)
      expect(column(shrunk!, slotHomeX(shrunk!, saved!))).toBeCloseTo(saved!, 9)
    }
  })

  it('keeps an ordinary home at its saved column', () => {
    const [slot] = sized(900)
    expect(column(slot!, slotHomeX(slot!, 960))).toBeCloseTo(960, 9)
  })

  it('keeps the home on its own display when a home off the work area lies nearer a neighbour', () => {
    const neighbour = { id: 'neighbour', workArea: { x: 1920, y: 0, width: 1920, height: 1080 } }
    const [left, right] = sized(900, [display, neighbour])
    // A home saved before the display narrowed lies past its right edge, nearer the neighbour's ground line.
    const x = slotHomeX(left!, 1920 + 1200)
    expect(x).toBe(left!.ground.maxX)
    expect(x).toBeLessThan(right!.ground.minX)
  })
})

describe('rowKeepsRoot', () => {
  const row = layoutStageRow(input([laptop, monitor]))
  const onMonitor = (row.slots[1]!.ground.minX + row.slots[1]!.ground.maxX) / 2

  it('keeps her when only the floor row moves', () => {
    // A Dock or panel 3 DIP taller moves the floor; every display keeps its x axis.
    const shorter = layoutStageRow(input([{ ...laptop, workArea: { ...laptop.workArea, height: 872 } }, monitor]))

    expect(shorter.slots[0]!.calibration.floorRowDip).not.toBe(row.slots[0]!.calibration.floorRowDip)
    expect(rowKeepsRoot(row, shorter, onMonitor)).toBe(true)
    expect(rowKeepsRoot(shorter, row, row.slots[0]!.ground.minX)).toBe(true)
  })

  it('keeps her in the unseen wing of a crossing', () => {
    const wing = (row.slots[0]!.ground.maxX + row.slots[1]!.ground.minX) / 2
    const shorter = layoutStageRow(input([laptop, { ...monitor, workArea: { ...monitor.workArea, height: 1397 } }]))

    expect(rowKeepsRoot(row, shorter, wing)).toBe(true)
  })

  it('keeps her when the last display widens', () => {
    const wider = layoutStageRow(input([laptop, { ...monitor, workArea: { ...monitor.workArea, width: 2700 } }]))

    expect(rowKeepsRoot(row, wider, row.slots[1]!.ground.maxX)).toBe(true)
  })

  it('places her again when a ground line shrinks, even where she stands, because her goal may lie beyond it', () => {
    const narrower = layoutStageRow(input([laptop, { ...monitor, workArea: { ...monitor.workArea, width: 2400 } }]))

    expect(rowKeepsRoot(row, narrower, row.slots[1]!.ground.minX)).toBe(false)
  })

  it('places her again when a display\'s x axis moves', () => {
    const wider = layoutStageRow(input([{ ...laptop, workArea: { ...laptop.workArea, width: 1600 } }, monitor]))

    expect(rowKeepsRoot(row, wider, onMonitor)).toBe(false)
  })

  it('places her again when she is drawn at another size', () => {
    const taller = layoutStageRow({ ...input([laptop, monitor]), characterHeightDip: 600 })
    // A short work area caps her drawn height, so its scale follows the floor row.
    const capped = layoutStageRow({ ...input([laptop, monitor]), characterHeightDip: 800 })
    const cappedShorter = layoutStageRow({ ...input([{ ...laptop, workArea: { ...laptop.workArea, height: 872 } }, monitor]), characterHeightDip: 800 })

    expect(rowKeepsRoot(row, taller, row.slots[0]!.ground.minX)).toBe(false)
    expect(rowKeepsRoot(capped, cappedShorter, capped.slots[0]!.ground.minX)).toBe(false)
  })

  it('places her again when a display arrives or leaves', () => {
    const alone = layoutStageRow(input([laptop]))

    expect(rowKeepsRoot(row, alone, row.slots[0]!.ground.minX)).toBe(false)
    expect(rowKeepsRoot(alone, row, row.slots[0]!.ground.minX)).toBe(false)
  })
})
