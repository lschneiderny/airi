import type { SkinnedMesh } from 'three'

import { Quaternion, Vector3 } from 'three'

/** The bone a `hold-turn` cue turns: MMD's standard upper body. */
const HOLD_TURN_BONE = '上半身'
const Z_AXIS = new Vector3(0, 0, 1)

/**
 * The runner's `hold` pose stage, last in the pose stages: from a `hold` cue on, every bone no physics body owns gets the
 * local transform it had at the end of the pose stages on the hold's first frame, and the mesh its place on the ground,
 * so IK, grants and physics see one still skeleton and only the simulated bones move. `hold-turn` cues turn the held
 * upper body about its own Z axis by their sum, all at once on the cue's frame.
 */
export class Motion3dHold {
  private held: { positions: Vector3[], quaternions: Quaternion[], root: Vector3, yaw: Quaternion } | null = null
  private readonly turn = new Quaternion()

  /** `physicsOwned`: the skeleton indices of the bones physics drives; the hold leaves them alone. */
  constructor(private readonly mesh: SkinnedMesh, private readonly physicsOwned: ReadonlySet<number>) {}

  /** `turnDegrees`: how far the held upper body has turned since the hold began. */
  run(holding: boolean, turnDegrees = 0): void {
    if (!holding)
      return
    const { mesh } = this
    const bones = mesh.skeleton.bones
    if (!this.held) {
      this.held = {
        positions: bones.map(bone => bone.position.clone()),
        quaternions: bones.map(bone => bone.quaternion.clone()),
        root: mesh.position.clone(),
        yaw: mesh.quaternion.clone(),
      }
      if (turnDegrees === 0)
        return
    }
    const { positions, quaternions, root, yaw } = this.held
    bones.forEach((bone, i) => {
      if (this.physicsOwned.has(i))
        return
      bone.position.copy(positions[i])
      bone.quaternion.copy(quaternions[i])
    })
    if (turnDegrees !== 0) {
      const upper = bones.find(bone => bone.name === HOLD_TURN_BONE)
      if (!upper)
        throw new TypeError(`a hold-turn cue needs the bone ${HOLD_TURN_BONE}, which this model does not have`)
      if (this.physicsOwned.has(bones.indexOf(upper)))
        throw new TypeError(`a hold-turn cue needs ${HOLD_TURN_BONE} held, but physics drives it on this model`)
      upper.quaternion.multiply(this.turn.setFromAxisAngle(Z_AXIS, turnDegrees * Math.PI / 180))
    }
    mesh.position.copy(root)
    mesh.quaternion.copy(yaw)
    mesh.updateMatrixWorld(true)
  }
}
