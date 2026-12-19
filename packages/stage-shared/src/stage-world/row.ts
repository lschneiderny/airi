import type { PlacementRect } from '../stage-placement'
import type { CameraCalibration, GroundLine } from './types'

import { calibrateCamera, MAX_CHARACTER_FLOOR_FRACTION, worldToDip } from './camera'
import { groundLineOf } from './ground'

/**
 * The stretch of a wing in which no display shows her, in model heights. A leg is about half the model height, so
 * this is about 0.6 leg lengths: under a second at a walk, which is the time the stage window has to change display.
 */
export const STAGE_ROW_OFFSTAGE_MODEL_HEIGHTS = 0.3

/** One display the character can stand on. */
export interface StageRowDisplay {
  readonly id: string
  /** The work area in screen DIP. */
  readonly workArea: PlacementRect
}

export interface StageRowInput {
  readonly displays: readonly StageRowDisplay[]
  /** Measured model height from the sole plane to the crown, in world units. */
  readonly modelHeight: number
  /** On-screen character height in DIP. */
  readonly characterHeightDip: number
  /** The floor row sits this far above the bottom of each work area, in DIP. */
  readonly toeMarginDip: number
  /** Half the width kept clear for her on each side of the root, in model units (`stageHalfWidth`). */
  readonly halfWidth: number
  /** How far below the sole plane her drawn soles may reach, in model units; the floor row rises by it above the margin. */
  readonly soleReserve: number
}

/** One display's place on the row's world x axis. */
export interface StageRowSlot {
  readonly id: string
  /** The work area in screen DIP. */
  readonly workArea: PlacementRect
  /** The camera of this display; its `originX` is the world x of the work area's left edge. */
  readonly calibration: CameraCalibration
  /** The reachable root x range on this display. */
  readonly ground: GroundLine
  /** The root x range in which this display shows some of her: the work area grown by her half width on each side. */
  readonly visible: GroundLine
}

/**
 * Every display on one continuous world x axis, left to right. Neighbours are separated by a wing no display shows:
 * she walks off one display's edge, crosses the wing, and walks in from the next display's edge.
 */
export interface StageRow {
  readonly slots: readonly StageRowSlot[]
}

/**
 * Lays the displays out left to right on one world x axis.
 *
 * Use when:
 * - The displays, the model height, or the character height changed
 *
 * Expects:
 * - Work areas in screen DIP. Their positions decide the order only: the centre x, then the centre y, so stacked
 *   displays and displays with a gap between them become side-by-side neighbours too
 *
 * Returns:
 * - One slot per display. The first slot's origin is 0, so a row of one is the calibration and the ground line a
 *   single display always had. Each wing is both neighbours' half widths plus the unseen stretch
 *   ({@link STAGE_ROW_OFFSTAGE_MODEL_HEIGHTS}), so she is never drawn on two displays at once.
 */
export function layoutStageRow(input: StageRowInput): StageRow {
  const ordered = [...input.displays].sort((a, b) =>
    (a.workArea.x + a.workArea.width / 2) - (b.workArea.x + b.workArea.width / 2)
    || (a.workArea.y + a.workArea.height / 2) - (b.workArea.y + b.workArea.height / 2))
  const offstage = STAGE_ROW_OFFSTAGE_MODEL_HEIGHTS * input.modelHeight

  const slots: StageRowSlot[] = []
  let previous: StageRowSlot | undefined
  const { halfWidth } = input
  for (const display of ordered) {
    const calibration = calibrateCamera({
      workArea: display.workArea,
      modelHeight: input.modelHeight,
      characterHeightDip: input.characterHeightDip,
      floorRowDip: floorRowOf(display.workArea.height, input),
      originX: previous ? previous.visible.maxX + offstage + halfWidth : 0,
    })
    const maxX = calibration.originX + calibration.unitsPerDip * display.workArea.width
    previous = {
      id: display.id,
      workArea: { ...display.workArea },
      calibration,
      ground: groundLineOf(display.workArea, calibration, halfWidth),
      visible: { minX: calibration.originX - halfWidth, maxX: maxX + halfWidth },
    }
    slots.push(previous)
  }
  return { slots }
}

/**
 * Whether a root at `rootX` on `previous` stands at the same place on `next`, so the host can leave her where she is.
 *
 * Use when:
 * - The row was laid out anew, for example after a Dock, panel or output height change
 *
 * Returns:
 * - `true` when every display keeps its id, order, origin and scale on the world x axis, so `rootX`, a walk goal and a
 *   home keep their screen column, no ground line shrinks, so a goal she could reach stays reachable, and `rootX` is
 *   within reach: on a ground line or in a wing between two
 * - `false` for any other change: a display that arrived or left, one whose x axis moved, a new drawn size, a shorter
 *   ground line, or a place she cannot reach. The host then places her at home again
 */
export function rowKeepsRoot(previous: StageRow, next: StageRow, rootX: number): boolean {
  if (previous.slots.length !== next.slots.length || next.slots.length === 0)
    return false
  const sameAxis = next.slots.every((slot, index) => {
    const before = previous.slots[index]!
    return slot.id === before.id
      && slot.calibration.originX === before.calibration.originX
      && slot.calibration.unitsPerDip === before.calibration.unitsPerDip
      && slot.ground.minX <= before.ground.minX
      && slot.ground.maxX >= before.ground.maxX
  })
  return sameAxis && rootX >= next.slots[0]!.ground.minX && rootX <= next.slots.at(-1)!.ground.maxX
}

/**
 * The floor row on a work area `height` DIP tall: the toe margin, plus the sole reserve at the height she is drawn. A
 * work area too short for the configured height draws her smaller, at most {@link MAX_CHARACTER_FLOOR_FRACTION} of the
 * floor row, and the reserve shrinks with her, so the cap and the reserve are solved together.
 */
function floorRowOf(height: number, input: StageRowInput): number {
  const base = height - input.toeMarginDip
  const reservePerDip = input.soleReserve / input.modelHeight
  const drawnDip = Math.min(input.characterHeightDip, MAX_CHARACTER_FLOOR_FRACTION * base / (1 + MAX_CHARACTER_FLOOR_FRACTION * reservePerDip))
  return base - reservePerDip * drawnDip
}

/**
 * The display the stage window should cover for a root at `rootX`.
 *
 * Use when:
 * - Deciding each frame whether the stage window must move to another display
 *
 * Expects:
 * - `currentId` is the display the window is confirmed to cover
 * - `heading` is the sign of her last movement along x: 1 to the right, -1 to the left, 0 before she has moved
 *
 * Returns:
 * - `currentId` while the current display shows any of her, so the window never leaves while she is seen
 * - Another display's id once that display shows some of her
 * - In the unseen stretch of a wing, the display she is heading for. The heading keeps the answer stable there: with
 *   the root alone, each neighbour would hand her to the other. Without a heading, the current display if it borders
 *   the wing, otherwise the nearer one
 * - `null` only for an empty row
 */
export function stageDisplayFor(row: StageRow, currentId: string | null, rootX: number, heading: number): string | null {
  const { slots } = row
  if (slots.length === 0)
    return null

  const current = slots.find(slot => slot.id === currentId)
  if (current && rootX >= current.visible.minX && rootX <= current.visible.maxX)
    return current.id

  const right = slots.findIndex(slot => rootX <= slot.visible.maxX)
  if (right === -1)
    return slots.at(-1)!.id
  const rightSlot = slots[right]!
  if (right === 0 || rootX >= rightSlot.visible.minX)
    return rightSlot.id

  // The unseen stretch between two neighbours.
  const leftSlot = slots[right - 1]!
  if (heading > 0)
    return rightSlot.id
  if (heading < 0)
    return leftSlot.id
  if (current === leftSlot || current === rightSlot)
    return current.id
  return rootX - leftSlot.visible.maxX <= rightSlot.visible.minX - rootX ? leftSlot.id : rightSlot.id
}

/**
 * The world x under a screen point, on the display whose work area holds it.
 *
 * Returns `null` for a point in dead space: off every work area, as in a gap between displays, under a taskbar, or
 * beside a smaller display. Such a point has no place on the row.
 */
export function screenToRowX(row: StageRow, point: { x: number, y: number }): number | null {
  const slot = row.slots.find(({ workArea }) =>
    point.x >= workArea.x && point.x <= workArea.x + workArea.width
    && point.y >= workArea.y && point.y <= workArea.y + workArea.height)
  return slot ? slotScreenToWorldX(slot, point.x) : null
}

/**
 * Where a character rectangle lands when her root stands at another x, on the same camera or on another display's.
 *
 * `rect` is in the window DIP of `from.calibration`, drawn with the root at `from.rootX`. The result is in the window
 * DIP of `to.calibration`, with the root at `to.rootX`: the rectangle keeps its offset from her root column and from
 * the floor row, scaled when the two displays draw her at different sizes.
 */
export function placementRectAt(
  rect: PlacementRect,
  from: { calibration: CameraCalibration, rootX: number },
  to: { calibration: CameraCalibration, rootX: number },
): PlacementRect {
  const scale = from.calibration.unitsPerDip / to.calibration.unitsPerDip
  const fromColumn = worldToDip(from.calibration, { x: from.rootX, y: 0, z: 0 }).x
  const toColumn = worldToDip(to.calibration, { x: to.rootX, y: 0, z: 0 }).x
  return {
    x: toColumn + (rect.x - fromColumn) * scale,
    y: to.calibration.floorRowDip + (rect.y - from.calibration.floorRowDip) * scale,
    width: rect.width * scale,
    height: rect.height * scale,
  }
}

/**
 * The slot whose work area is nearest to a screen point: the one that holds it, or the closest one for a point in
 * dead space. `null` only for an empty row.
 */
export function nearestRowSlot(row: StageRow, point: { x: number, y: number }): StageRowSlot | null {
  let nearest: StageRowSlot | null = null
  let distance = Infinity
  for (const slot of row.slots) {
    const { workArea } = slot
    const dx = Math.max(workArea.x - point.x, 0, point.x - (workArea.x + workArea.width))
    const dy = Math.max(workArea.y - point.y, 0, point.y - (workArea.y + workArea.height))
    if (Math.hypot(dx, dy) < distance) {
      nearest = slot
      distance = Math.hypot(dx, dy)
    }
  }
  return nearest
}

/** The world x of screen column `screenX` on `slot`'s floor line; columns beside the work area extrapolate. */
export function slotScreenToWorldX(slot: StageRowSlot, screenX: number): number {
  return slot.calibration.originX + slot.calibration.unitsPerDip * (screenX - slot.workArea.x)
}
