import { Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { bodyFixture } from '../body/fixture'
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

  it('holds the drawn shape at zero gravity, and hangs further under more', () => {
    const turnAfterTilt = (gravity: number) => {
      const { physics, head, hairDirection } = hairFixture()
      physics.setGravity(new Vector3(0, -gravity, 0))
      physics.update(1 / 60)
      head.quaternion.setFromAxisAngle(new Vector3(0, 0, 1), Math.PI / 3)
      const drawn = hairDirection()
      for (let frame = 0; frame < 180; frame++)
        physics.update(1 / 60)
      return hairDirection().angleTo(drawn) * 180 / Math.PI
    }

    // The tilt is one jump of the head, so the hair still swings a little after three seconds.
    expect(turnAfterTilt(0)).toBeLessThan(0.5)
    expect(turnAfterTilt(98)).toBeGreaterThan(3)
    expect(turnAfterTilt(98 * 2)).toBeGreaterThan(turnAfterTilt(98))
  })
})
