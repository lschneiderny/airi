import type { PlacementRect } from '../stage-placement'
import type { StageRow, StageRowSlot } from './row'
import type { CameraCalibration, GroundLine, WorldFrame } from './types'

import { worldToDip } from './camera'
import { homeDipToWorldX } from './ground'
import { nearestRowSlot, screenToRowX, slotScreenToWorldX } from './row'

/** The part of a three `Matrix4` the stage camera writes its projection with. */
export interface StageProjection {
  makeOrthographic: (left: number, right: number, top: number, bottom: number, near: number, far: number) => unknown
}

/** The part of a three `PerspectiveCamera` the stage camera sets, so this module needs no renderer. */
export interface StageCamera<Matrix extends StageProjection = StageProjection> {
  position: { set: (x: number, y: number, z: number) => unknown }
  aspect: number
  near: number
  far: number
  fov: number
  lookAt: (x: number, y: number, z: number) => void
  projectionMatrix: Matrix
  projectionMatrixInverse: { copy: (matrix: Matrix) => { invert: () => unknown } }
  updateMatrixWorld: (force?: boolean) => void
}

/** The part of a three `Object3D` the stage root sets. */
export interface StageRootNode {
  scale: { setScalar: (scalar: number) => unknown }
  rotation: { y: number }
  position: { set: (x: number, y: number, z: number) => unknown }
}

/** The desktop stage's world for one scene: the work area, its camera calibration, the reachable ground and the resting root x. */
export interface StageWorld extends WorldFrame {
  /** Resting root x in model units; the scene places the root here when the model loads. */
  readonly homeX: number
  /**
   * Every display she can walk to. The host sets it only while it can move the stage window between displays.
   * `workArea`, `calibration`, and `ground` stay those of the display the window covers; `homeX` and her goals may lie
   * on any slot. Absent, she never leaves `ground`.
   */
  readonly row?: StageRow
}

/** The director inputs that come from screen positions while she can walk along a row of displays. */
export interface StageRowInputs {
  /** Every display's ground line, for the director's `reach`. */
  reach: GroundLine[]
  /** The cursor's world x on the display under it; `null` without a cursor or in dead space. */
  cursorX: number | null
  cursorOnStage: boolean
  /** The chat's left and right edges in world x and the ground line of the display it is on; `null` without a chat. */
  chat: { minX: number, maxX: number, ground: GroundLine } | null
}

/**
 * Places the cursor and the chat on the row, whichever display they are on.
 *
 * Both are in screen DIP. A chat that hangs off every work area belongs to the nearest display.
 */
export function rowInputs(row: StageRow, screen: { cursor: { x: number, y: number } | null, chat: PlacementRect | null }): StageRowInputs {
  const cursorX = screen.cursor ? screenToRowX(row, screen.cursor) : null
  const { chat } = screen
  const chatSlot = chat ? nearestRowSlot(row, { x: chat.x + chat.width / 2, y: chat.y + chat.height / 2 }) : null
  return {
    reach: row.slots.map(slot => slot.ground),
    cursorX,
    cursorOnStage: cursorX !== null,
    chat: chat && chatSlot
      ? { minX: slotScreenToWorldX(chatSlot, chat.x), maxX: slotScreenToWorldX(chatSlot, chat.x + chat.width), ground: chatSlot.ground }
      : null,
  }
}

/** Root-relative extent of the character, measured once per load with the root at the origin. */
export interface StageExtent {
  readonly minX: number
  readonly maxX: number
  readonly minZ: number
  readonly maxZ: number
  /** Crown height above the sole plane in model units. */
  readonly height: number
}

export interface CalibratedCamera {
  readonly position: { x: number, y: number, z: number }
  readonly aspect: number
  readonly near: number
  readonly far: number
  /** Column-major projection matrix elements, exactly what `Matrix4.makeOrthographic` writes. */
  readonly projection: readonly number[]
}

/** Closed-form camera for a calibration: eye position and the off-axis orthographic projection matrix elements. */
export function applyCalibrationToCamera(calibration: CameraCalibration): CalibratedCamera {
  const { left, right, top, bottom, near, far } = calibration.frustum
  return {
    position: { ...calibration.position },
    aspect: calibration.aspect,
    near,
    far,
    projection: [
      2 / (right - left),
      0,
      0,
      0,
      0,
      2 / (top - bottom),
      0,
      0,
      0,
      0,
      -2 / (far - near),
      0,
      -(right + left) / (right - left),
      -(top + bottom) / (top - bottom),
      -(far + near) / (far - near),
      1,
    ],
  }
}

/**
 * Points a three camera along -Z with the calibration's off-axis orthographic frustum, from the viewer's eye.
 *
 * Expects:
 * - A `PerspectiveCamera`. It keeps its type, so three still shades from the eye as it would through a perspective lens,
 *   and `fov` holds the viewer's field of view. Three's `Raycaster.setFromCamera` reads the type, not the matrix, so a
 *   raycast that picks what is drawn uses `stageRayAt` instead. `updateProjectionMatrix` would rebuild a perspective
 *   frustum from `fov`, so callers must not invoke it afterwards.
 */
export function applyStageCamera<Matrix extends StageProjection>(camera: StageCamera<Matrix>, calibration: CameraCalibration): void {
  const { position, aspect, near, far } = applyCalibrationToCamera(calibration)
  camera.position.set(position.x, position.y, position.z)
  camera.aspect = aspect
  camera.near = near
  camera.far = far
  camera.fov = calibration.verticalFov * 180 / Math.PI
  camera.lookAt(position.x, position.y, 0)
  const { left, right, top, bottom } = calibration.frustum
  camera.projectionMatrix.makeOrthographic(left, right, top, bottom, near, far)
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert()
  camera.updateMatrixWorld(true)
}

/**
 * Puts the model root on the floor line: unit scale, feet at `y = 0`, and the locomotion's yaw (0 faces the camera).
 * The classic scale, rotation and position settings never apply in stage mode, so every stage placement of the root goes
 * through here.
 */
export function applyStageRoot(group: StageRootNode, rootX: number, footBaselineY: number, yaw = 0): void {
  group.scale.setScalar(1)
  group.rotation.y = yaw
  group.position.set(rootX, -footBaselineY, 0)
}

/** A goal x on the reachable ground line: a goal beyond either edge stops at that edge. */
export function clampToGround(ground: WorldFrame['ground'], x: number): number {
  return Math.min(ground.maxX, Math.max(ground.minX, x))
}

/**
 * Where she rests for a home saved at `xDip` on `slot`: the saved column while she can stand there, otherwise the nearer
 * end of that slot's ground line.
 *
 * Use when:
 * - A saved home becomes the scene's `homeX`. A taller character has a shorter ground line, so a home saved at a smaller
 *   size can lie beyond it, and her return, her arrival and the chat's clearance must all use the same reachable point
 *
 * Returns:
 * - A world x on `slot.ground`, even when another slot's ground line is nearer. The saved `xDip` is not changed, so she
 *   stands at it again once she is small enough
 */
export function slotHomeX(slot: StageRowSlot, xDip: number): number {
  return clampToGround(slot.ground, homeDipToWorldX(slot.calibration, xDip, slot.calibration.floorRowDip))
}

/**
 * The root x range in which a drag keeps her drawn rectangle on the work area and her root on the ground line.
 *
 * Use when:
 * - A drag moves her root, and the pose she shows is wider than the half width the ground line assumes
 *
 * Expects:
 * - `rect` is her placement rectangle in work-area DIP with her root at `rootX`
 *
 * Returns:
 * - The ground line narrowed so that `rect`, moved with the root, stays within `widthDip`. A rectangle wider than the
 *   work area keeps its center on the work area's center, clamped to the ground line.
 */
export function dragRangeOf(calibration: CameraCalibration, ground: WorldFrame['ground'], widthDip: number, rect: PlacementRect, rootX: number): WorldFrame['ground'] {
  // One DIP is `unitsPerDip` units at any depth, so the rectangle moves with the root exactly.
  const fitMinX = rootX - rect.x * calibration.unitsPerDip
  const fitMaxX = rootX + (widthDip - rect.x - rect.width) * calibration.unitsPerDip
  if (fitMinX > fitMaxX) {
    const x = clampToGround(ground, (fitMinX + fitMaxX) / 2)
    return { minX: x, maxX: x }
  }
  const minX = Math.max(ground.minX, fitMinX)
  const maxX = Math.min(ground.maxX, fitMaxX)
  // A rectangle that fits only beyond the ground line keeps the ground line's nearer end.
  if (minX > maxX) {
    const x = fitMinX > ground.maxX ? ground.maxX : ground.minX
    return { minX: x, maxX: x }
  }
  return { minX, maxX }
}

/** Splits skeleton frame bounds, measured with the root at the origin, into the root-relative extent and the foot baseline. */
export function measureStageExtent(bounds: { center: readonly number[], size: readonly number[] }): { extent: StageExtent, footBaselineY: number } {
  const [centerX, centerY, centerZ] = bounds.center
  const [sizeX, sizeY, sizeZ] = bounds.size
  return {
    footBaselineY: centerY - sizeY / 2,
    extent: { minX: centerX - sizeX / 2, maxX: centerX + sizeX / 2, minZ: centerZ - sizeZ / 2, maxZ: centerZ + sizeZ / 2, height: sizeY },
  }
}

/**
 * The toe pitch, about a held ankle, that a sole reserve allows: a foot pitched this far down drops its farthest vertex
 * by sin(15°) of its reach from the ankle. Live, at rest and walking, the development MMD rig's soles reached 0.34 units
 * below its sole plane with a 2.03-unit foot (sin 9.6°) and the untuned MMD rig's 0.47 units with a 1.90-unit foot
 * (sin 14.3°). Walking, the soles of the bundled VRM reached 0.016 m below the bottom of its standing mesh with a foot
 * reaching 0.143 m from the ankle (sin 6.4°), and an untuned VRM's 0.019 m live with a 0.154 m foot (sin 6.9°).
 */
export const TOE_PITCH_ALLOWANCE = Math.sin(15 * Math.PI / 180)

/**
 * Window DIP bounds of the character's extent with the root at `rootX`, feet on the floor line, reaching `soleReserve`
 * model units below it where her soles draw. The camera is orthographic, so the bounds hold at whatever depth she stands.
 */
export function projectCharacterPlacement(calibration: CameraCalibration, extent: StageExtent, rootX: number, soleReserve = 0): PlacementRect {
  const min = worldToDip(calibration, { x: rootX + extent.minX, y: extent.height, z: 0 })
  const max = worldToDip(calibration, { x: rootX + extent.maxX, y: -soleReserve, z: 0 })
  return { x: min.x, y: min.y, width: max.x - min.x, height: max.y - min.y }
}

/** Her half width about the root for the ground line's inset, model units: the wider side of her measured extent. */
export function stageHalfWidth(extent: StageExtent): number {
  return Math.max(-extent.minX, extent.maxX)
}

/** Caps the stage drawing buffer at one pixel per DIP, so a full-screen work area at a 2x backing scale is not rendered at 4x the pixels. */
export function stagePixelRatio(devicePixelRatio: number, renderScale: number): number {
  return Math.min(devicePixelRatio * renderScale, 1)
}
