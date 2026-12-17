import { Group, Matrix4, Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { bodyFixture } from '../body/fixture'
import { moveRootX } from '../stage-world'
import { createMMDSecondaryPhysics } from './physics'

/** The fixture's hair pendulum: a simulated bone hanging two units below the head, pointing straight down at rest. */
function hairFixture() {
  const fixture = bodyFixture(0, Math.PI, { hair: true })
  const physics = createMMDSecondaryPhysics(fixture.mmd)
  const head = fixture.bone('頭')
  const hair = fixture.bone('髪')
  /** The hair bone's world direction, from its head toward where it pointed at rest. */
  const hairDirection = () => {
    fixture.mesh.updateMatrixWorld(true)
    return new Vector3(0, -1, 0).applyQuaternion(hair.getWorldQuaternion(new Quaternion()))
  }
  return { ...fixture, physics, head, hair, hairDirection }
}

describe('createMMDSecondaryPhysics', () => {
  it('reports its updates and its substeps', () => {
    const { physics } = hairFixture()
    for (let frame = 0; frame < 60; frame++)
      physics.update(1 / 60)

    expect(physics.report.simulatedBones).toBe(1)
    expect(physics.stats()).toMatchObject({ updates: 60, substeps: 240 })
  })

  it('lets the hair sag toward gravity when the head tilts, and resets it to its drawn rotation', () => {
    const { physics, head, hair, hairDirection } = hairFixture()
    physics.update(1 / 60)
    head.quaternion.setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 3)
    const drawn = hairDirection()
    for (let frame = 0; frame < 180; frame++)
      physics.update(1 / 60)
    const down = new Vector3(0, -1, 0)
    const sag = drawn.angleTo(down) - hairDirection().angleTo(down)

    // The rest-sag rule lets gravity bend the joint about 8 degrees at rest, less on a tilted bone.
    expect(sag * 180 / Math.PI).toBeGreaterThan(3)
    expect(sag * 180 / Math.PI).toBeLessThan(10)

    physics.reset()
    expect(hair.quaternion.angleTo(new Quaternion())).toBeLessThan(1e-9)
    expect(hairDirection().angleTo(drawn)).toBeLessThan(1e-6)
  })

  it('carries the swinging hair through a teleport of its stage group, through the pipeline, as if she had not moved', () => {
    /** The fixture under a scaled, turned group, with the secondary service installed and the head swaying in a pose stage. */
    const stage = () => {
      const fixture = bodyFixture(0, Math.PI, { hair: true })
      const group = new Group()
      group.scale.setScalar(0.5)
      group.rotation.y = 0.7
      group.add(fixture.mesh)
      fixture.mmd.setPhysics(model => createMMDSecondaryPhysics(model))
      fixture.pipeline.options.physics = true
      let t = 0
      fixture.pipeline.poseStages.push({ id: 'sway', run: ({ dt }) => {
        t += dt
        fixture.bone('頭').quaternion.setFromAxisAngle(new Vector3(0, 0, 1), 0.6 * Math.sin(5 * t))
      } })
      return { ...fixture, group }
    }
    const still = stage()
    const moved = stage()
    // 50 Hz leaves the solver a fractional carry at every update.
    for (let frame = 0; frame < 40; frame++) {
      still.pipeline.step(1 / 50)
      moved.pipeline.step(1 / 50)
    }
    moved.pipeline.requestPhysicsRelocation(moveRootX(moved.group, 40, new Matrix4()))
    let largest = 0
    for (let frame = 0; frame < 20; frame++) {
      still.pipeline.step(1 / 50)
      moved.pipeline.step(1 / 50)
      largest = Math.max(largest, still.bone('髪').quaternion.angleTo(moved.bone('髪').quaternion))
    }

    // `angleTo` reads through `acos`, which resolves no finer than about 3e-8 near equal rotations.
    expect(largest).toBeLessThan(1e-6)
    // The hair was swinging, so a reset or a sweep would show.
    expect(still.bone('髪').quaternion.angleTo(new Quaternion())).toBeGreaterThan(0.01)
  })
})
