/** A frame is as wide as three quarters of its height, the shape of the classic 450x600 window. */
export const STAGE_FRAME_ASPECT = 0.75

export interface StageFrameInput {
  /** The work area of the display the frame stands on, in DIP. */
  workArea: { width: number, height: number }
  /** The floor row in DIP from the work area's top edge: the frame's bottom edge. */
  floorRowDip: number
  /** The frame height the user chose (the desktop stage's character height), in DIP. */
  heightDip: number
  /** The frame's centre in DIP from the work area's left edge: the saved home of the display. */
  centerXDip: number
}

/**
 * Returns the rectangle a 2D renderer draws into on the desktop stage, in DIP from the work area's top left.
 *
 * Use when:
 * - A renderer that is fitted to its canvas (Live2D) stands on the desktop stage
 *
 * Expects:
 * - `floorRowDip` lies inside the work area
 *
 * Returns:
 * - A frame whose bottom edge stands on the floor row, no taller than the space above it, no wider than the work area,
 *   and moved inward so it stays inside the work area.
 */
export function stageFrameRect(input: StageFrameInput): { x: number, y: number, width: number, height: number } {
  const height = Math.max(0, Math.min(input.heightDip, input.floorRowDip, input.workArea.width / STAGE_FRAME_ASPECT))
  const width = STAGE_FRAME_ASPECT * height
  return {
    x: clampStageFrameCenterX(input.workArea.width, width, input.centerXDip) - width / 2,
    y: input.floorRowDip - height,
    width,
    height,
  }
}

/** Clamps a frame centre so a frame `frameWidth` wide stays inside a work area `workAreaWidth` wide. */
export function clampStageFrameCenterX(workAreaWidth: number, frameWidth: number, centerXDip: number): number {
  const half = frameWidth / 2
  if (workAreaWidth <= frameWidth)
    return workAreaWidth / 2
  return Math.min(Math.max(centerXDip, half), workAreaWidth - half)
}
