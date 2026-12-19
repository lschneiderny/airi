import type { CameraCalibration, CameraCalibrationInput, Vec3 } from './types'

const DEFAULT_DISTANCE_IN_MODEL_HEIGHTS = 5
const DEFAULT_EYE_HEIGHT_IN_MODEL_HEIGHTS = 0.5
/** Her drawn height never exceeds this fraction of the floor row's distance from the top of the work area. */
export const MAX_CHARACTER_FLOOR_FRACTION = 0.9

/**
 * Builds the stage camera: an off-axis orthographic projection that maps every plane z = const to the window by the same
 * pure scale, so her depth off the ground line never changes where or how large she is drawn, and the viewer's eye that
 * her gaze aims at. Units are right-handed with +Y up; x = `originX` (default 0) is the work area's left edge and y = 0
 * is the floor.
 */
export function calibrateCamera(input: CameraCalibrationInput): CameraCalibration {
  const { workArea, modelHeight, characterHeightDip, floorRowDip } = input
  const topMarginDip = input.topMarginDip ?? 0
  const unitsPerDip = Math.max(
    modelHeight / characterHeightDip,
    modelHeight / (MAX_CHARACTER_FLOOR_FRACTION * (floorRowDip - topMarginDip)),
  )
  const distance = (input.distanceInModelHeights ?? DEFAULT_DISTANCE_IN_MODEL_HEIGHTS) * modelHeight
  const eyeHeight = input.eyeHeightInModelHeights === null
    ? unitsPerDip * (floorRowDip - workArea.height / 2)
    : (input.eyeHeightInModelHeights ?? DEFAULT_EYE_HEIGHT_IN_MODEL_HEIGHTS) * modelHeight
  const originX = input.originX ?? 0
  // The frustum edges are relative to the eye, so the origin moves the eye and nothing else.
  const halfWidth = unitsPerDip * workArea.width / 2
  const near = 0.1 * distance

  // The work area at any depth, relative to the eye: what a perspective camera at the eye showed on the z = 0 plane.
  const left = -halfWidth
  const right = halfWidth
  const bottom = -unitsPerDip * (workArea.height - floorRowDip) - eyeHeight
  const top = unitsPerDip * floorRowDip - eyeHeight

  return {
    unitsPerDip,
    originX,
    position: { x: originX + halfWidth, y: eyeHeight, z: distance },
    floorRowDip,
    frustum: { left, right, bottom, top, near, far: 2 * distance },
    aspect: workArea.width / workArea.height,
    verticalFov: Math.atan(top / distance) - Math.atan(bottom / distance),
  }
}

/** Projects a world point to the window DIP the stage camera draws it at. Depth does not move it. */
export function worldToDip(calibration: CameraCalibration, point: Vec3): { x: number, y: number } {
  const { unitsPerDip: s, originX, floorRowDip } = calibration

  return {
    x: (point.x - originX) / s,
    y: floorRowDip - point.y / s,
  }
}

/**
 * Unprojects window DIP onto the plane z = planeZ along the viewer's line of sight: the ray from the calibration's eye
 * through the same pixel on z = 0.
 *
 * Use when:
 * - Something she looks at, such as the cursor, needs a place in front of her that the viewer sees at that pixel
 * - A screen point needs its x on the ground line (planeZ 0), where this agrees with `worldToDip`
 *
 * Returns:
 * - On z = 0 the point the stage camera draws at that pixel. Off it, not a drawn point: the camera draws every depth at
 *   the same pixel, so `stageRayAt` gives the drawn ray instead.
 */
export function dipToPlane(calibration: CameraCalibration, point: { x: number, y: number }, planeZ: number): Vec3 {
  const { unitsPerDip: s, originX, position, floorRowDip } = calibration
  const x0 = originX + s * point.x
  const y0 = s * (floorRowDip - point.y)
  const t = (position.z - planeZ) / position.z

  return {
    x: position.x + (x0 - position.x) * t,
    y: position.y + (y0 - position.y) * t,
    z: planeZ,
  }
}

/**
 * The ray the stage camera draws at a window DIP point: from the near plane along -Z, so every point on it is drawn at
 * that pixel. Raycasts that pick what is drawn there, such as a touch, use it; gaze uses `dipToPlane`.
 */
export function stageRayAt(calibration: CameraCalibration, point: { x: number, y: number }): { origin: Vec3, direction: Vec3 } {
  const { unitsPerDip: s, originX, position, floorRowDip, frustum } = calibration
  return {
    origin: { x: originX + s * point.x, y: s * (floorRowDip - point.y), z: position.z - frustum.near },
    direction: { x: 0, y: 0, z: -1 },
  }
}
