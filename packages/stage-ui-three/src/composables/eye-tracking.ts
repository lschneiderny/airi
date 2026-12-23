import type { CameraCalibration } from '@proj-airi/stage-shared/stage-world'
import type { PerspectiveCamera, Raycaster } from 'three'
import type { MaybeRefOrGetter } from 'vue'

import type { TrackingMode, Vec3 } from '../stores/model-store'

import { dipToPlane } from '@proj-airi/stage-shared/stage-world'
import { Vector2, Vector3 } from 'three'
import { computed, toValue } from 'vue'

interface VRMWorldContext {
  raycaster: Raycaster
  camera: PerspectiveCamera
  /** Where the classic window aims with nothing to look at: a fixed point past its camera. */
  defaultLookAt: Vector3
  /**
   * The desktop stage camera's calibration. Its camera draws orthographically, so the cursor's line of sight comes from
   * the calibration's viewer eye (`dipToPlane`), not from the camera's projection. Camera tracking aims at that eye too,
   * because the stored camera position belongs to the window.
   */
  calibration?: CameraCalibration
}

export interface VRMEyeFocusSource {
  x: number
  y: number
}

/**
 * Maps cursor and camera tracking modes into a VRM world-space eye focus target.
 *
 * Use when:
 * - A VRM model needs a look-at target derived from scene-local cursor coordinates.
 * - The scene owns the screen bounds used to normalize pointer coordinates.
 *
 * Expects:
 * - Source coordinates are relative to the browser viewport or Electron window that contains the scene.
 * - Screen bounds are in the same client coordinate space as the source.
 *
 * Returns:
 * - A computed Three.js vector suitable for VRM eye focus updates, or null on the desktop stage with nothing to look at:
 *   her body turns and walks there, so neutral is ahead of her (`pointAhead`) and no fixed point can stand for it.
 */
export function useVRMEyeFocusFor(options: {
  cameraPosition: MaybeRefOrGetter<Vec3>
  context: MaybeRefOrGetter<VRMWorldContext>
  screenBoundingBox: MaybeRefOrGetter<{ top: number, left: number, height: number, width: number }>
  source: MaybeRefOrGetter<VRMEyeFocusSource | null | undefined>
  trackingMode: MaybeRefOrGetter<TrackingMode>
}) {
  const focusPos = computed<Vector3 | null>(() => {
    const trackingMode = toValue(options.trackingMode)
    const ctx = toValue(options.context)
    if (trackingMode === 'camera') {
      const cameraPosition = ctx.calibration?.position ?? toValue(options.cameraPosition)
      return new Vector3(cameraPosition.x, cameraPosition.y, cameraPosition.z)
    }

    const neutral = ctx.calibration ? null : ctx.defaultLookAt
    const trackingSource = toValue(options.source)
    if (trackingMode === 'none' || !trackingSource)
      return neutral
    const screen = toValue(options.screenBoundingBox)
    if (trackingMode === 'mouse') {
      if (ctx.calibration)
        return viewerPointAt(ctx.calibration, { x: trackingSource.x - screen.left, y: trackingSource.y - screen.top })
      const castedPos = castScreenToCam(
        ctx,
        new Vector2(
          ((trackingSource.x - screen.left) / screen.width) * 2 - 1,
          -((trackingSource.y - screen.top) / screen.height) * 2 + 1,
        ),
      )
      return castedPos
    }
    return neutral
  })

  return focusPos
}

/** How far along the line of sight the eye focus sits, in camera near distances. */
const FOCUS_NEAR_DISTANCES = 8

function castScreenToCam(ctx: VRMWorldContext, point: Vector2): Vector3 {
  ctx.raycaster.setFromCamera(point, ctx.camera)
  const nearPlaneDistance = ctx.camera.near
  const direction = ctx.raycaster.ray.direction.clone().normalize().multiplyScalar(FOCUS_NEAR_DISTANCES)
  const pointOnNearPlane = ctx.raycaster.ray.origin.clone()
    .add(direction.multiplyScalar(nearPlaneDistance))
  return pointOnNearPlane
}

/**
 * The eye focus on the desktop stage for a cursor at window DIP `dip`: on the viewer's line of sight through that pixel,
 * as far from the eye as `castScreenToCam` puts it through a perspective camera at the eye.
 */
function viewerPointAt(calibration: CameraCalibration, dip: { x: number, y: number }): Vector3 {
  const eye = new Vector3(calibration.position.x, calibration.position.y, calibration.position.z)
  const onPlane = dipToPlane(calibration, dip, 0)
  return new Vector3(onPlane.x, onPlane.y, onPlane.z).sub(eye).normalize().multiplyScalar(FOCUS_NEAR_DISTANCES * calibration.frustum.near).add(eye)
}
