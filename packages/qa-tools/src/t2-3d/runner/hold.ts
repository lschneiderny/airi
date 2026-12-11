import type { Quaternion, SkinnedMesh, Vector3 } from 'three'

/**
 * The runner's `hold` pose stage, last in the pose stages: from a `hold` cue on, every bone no physics body owns gets the
 * local transform it had at the end of the pose stages on the hold's first frame, and the mesh its place on the ground,
 * so IK, grants and physics see one still skeleton and only the simulated bones move.
 */
export class Motion3dHold {
  private held: { positions: Vector3[], quaternions: Quaternion[], root: Vector3, yaw: Quaternion } | null = null

  /** `physicsOwned`: the skeleton indices of the bones physics drives; the hold leaves them alone. */
  constructor(private readonly mesh: SkinnedMesh, private readonly physicsOwned: ReadonlySet<number>) {}

  run(holding: boolean): void {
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
      return
    }
    const { positions, quaternions, root, yaw } = this.held
    bones.forEach((bone, i) => {
      if (this.physicsOwned.has(i))
        return
      bone.position.copy(positions[i])
      bone.quaternion.copy(quaternions[i])
    })
    mesh.position.copy(root)
    mesh.quaternion.copy(yaw)
    mesh.updateMatrixWorld(true)
  }
}
