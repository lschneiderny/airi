import { Bone, Box3, BoxGeometry, BufferGeometry, Group, InstancedMesh, Line, Matrix4, Mesh, MeshBasicMaterial, Points, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { measureStageBounds } from './stage-bounds'

/**
 * A body box standing on the ground, an ankle bone at 0.08 with a visible shoe buckle, and the other geometry a model
 * can draw: a line, points, and an instanced mesh whose instance stands out to the side.
 */
function figure() {
  const scene = new Group()
  const body = new Mesh(new BoxGeometry(0.4, 1.5, 0.3))
  body.position.set(0, 0.75, 0)
  const ankle = new Bone()
  ankle.position.set(0.1, 0.08, 0)
  const buckle = new Mesh(new BoxGeometry(0.02, 0.02, 0.02))
  buckle.position.set(0.12, 0, 0)
  ankle.add(buckle)
  const line = new Line(new BufferGeometry().setFromPoints([new Vector3(0, 1.5, 0), new Vector3(0, 1.7, 0)]))
  const points = new Points(new BufferGeometry().setFromPoints([new Vector3(-0.4, 1, 0)]))
  const instanced = new InstancedMesh(new BoxGeometry(0.1, 0.1, 0.1), undefined, 1)
  instanced.setMatrixAt(0, new Matrix4().makeTranslation(0.6, 1, 0))
  scene.add(body, ankle, line, points, instanced)
  scene.updateMatrixWorld(true)
  return { scene, ankle }
}

describe('measureStageBounds', () => {
  it('bounds the same figure whether or not an interaction box protrudes from her ankle', () => {
    const bare = figure()
    const fitted = figure()
    // The app's foot collider: 0.125 below the ankle, so 0.045 below her soles, and hidden only by its material.
    const collider = new Mesh(new BoxGeometry(0.15, 0.15, 0.25), new MeshBasicMaterial({ visible: false }))
    collider.position.set(0, -0.05, -0.08)
    fitted.ankle.add(collider)
    fitted.scene.updateMatrixWorld(true)

    const expected = new Box3().setFromObject(bare.scene, true)
    expect(new Box3().setFromObject(fitted.scene, true).min.y).toBeCloseTo(-0.045, 6)
    expect(measureStageBounds(bare.scene, new Set())).toEqual(expected)
    expect(measureStageBounds(fitted.scene, new Set([collider]))).toEqual(expected)
    expect([expected.min.x, expected.max.x, expected.max.y]).toEqual([-0.4, 0.65, 1.7].map(v => expect.closeTo(v, 6)))
  })
})
