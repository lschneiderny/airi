import { Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { bodyFixture } from './fixture'
import { MMDBodyPose } from './pose'

describe('mmd body pose', () => {
  it('reads a bone\'s bind position while she stands posed away from the scene origin', () => {
    const { mmd, mesh, bones, rig } = bodyFixture()
    const pose = new MMDBodyPose(mmd, rig)
    const bone = (name: string) => bones.find(candidate => candidate.name === name)!
    const knee = bone('左ひざ')
    const bind = pose.localPosition(knee)
    // The stage lowers the model onto its floor line and moves and turns it; Natural lowers the hips and bends the legs.
    mesh.position.set(5, -0.4, 2)
    mesh.rotation.y = 0.5
    bone('センター').position.y -= 0.8
    bone('左足').quaternion.setFromAxisAngle(new Vector3(1, 0, 0), 0.5)
    mesh.updateMatrixWorld(true)
    expect(pose.localPosition(knee).distanceTo(bind)).toBeGreaterThan(0.5)
    expect(pose.restPosition(knee).distanceTo(bind)).toBeLessThan(1e-6)
  })
})
