import type { VRMCore } from '@pixiv/three-vrm-core'
import type { Object3D } from 'three'

import { Quaternion, Vector3 } from 'three'

import { facingFlip } from './library'

/**
 * The turn that points a loaded model's look-at front along -Z, toward the classic window's camera and the preview's.
 * A model without a look-at keeps the orientation of its file.
 */
export function loadedTurn(vrm: VRMCore): Quaternion {
  const turn = new Quaternion()
  return vrm.lookAt
    ? turn.setFromUnitVectors(vrm.lookAt.faceFront.clone().normalize(), new Vector3(0, 0, -1))
    : turn
}

/**
 * Turns the model's group as the classic window shows it at the saved yaw, in radians. The yaw replaces the Y angle of
 * the loaded turn, so it turns a VRM 1.0 with a look-at the other way round. Users have set their saved yaw against that
 * view, so it is kept (issue 551).
 */
export function turnForWindow(group: Object3D, vrm: VRMCore, yaw: number): void {
  group.quaternion.copy(loadedTurn(vrm))
  group.rotation.y = yaw
}

/**
 * Turns the model's group to face the desktop stage's camera, which looks along -Z. It sets every angle, because the
 * loaded half turn reads as (180, 0, 180) degrees and a new Y angle alone would leave it standing.
 */
export function turnForStage(group: Object3D, vrm: VRMCore): void {
  group.rotation.set(0, facingFlip(vrm) ? Math.PI : 0, 0)
}

/** How far ahead of her body `pointAhead` lies, in model units: as far as the window's fixed point lies from its origin. */
const AHEAD_REACH = 100

/**
 * The point far ahead of her body at world height `height`, written to `out`. Her body is `vrm.scene`, which her travel
 * moves and turns, so read it again after each frame's motion.
 */
export function pointAhead(vrm: VRMCore, height: number, out: Vector3): Vector3 {
  return vrm.scene.localToWorld(out.set(0, 0, facingFlip(vrm) ? -AHEAD_REACH : AHEAD_REACH)).setY(height)
}
