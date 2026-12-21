import type { BodyCollider } from '@proj-airi/motion-driver-humanoid/performance'

import type { MMDTouchCollider } from '../touch/colliders'
import type { MMDArmVolume } from './rig-traits'

import { Matrix4 } from 'three'
import { describe, expect, it } from 'vitest'

import { buildMMDHeadColliders } from '../touch/colliders'
import { bodyFixture } from './fixture'
import { MMDBodyPerformer } from './performer'
import { MMDBodyPose } from './pose'
import { buildBodyRigTraits, fitMMDArmVolumes } from './rig-traits'

const degrees = Math.PI / 180
const defaultRest = { left: { abduct: 12 * degrees, limit: null }, right: { abduct: 12 * degrees, limit: null } }

function touchCollider(name: string, shape: MMDTouchCollider['shape'] = 'sphere', size: MMDTouchCollider['size'] = [1, 0, 0]): MMDTouchCollider {
  return { name, boneIndex: 2, region: 'body', shape, size, offset: new Matrix4().makeTranslation(1, 2, 3) }
}

/** Each volume with a stand-in copy, as the body model pairs them. */
function paired(volumes: readonly BodyCollider[]): MMDArmVolume[] {
  return volumes.map((body, index) => ({ body, collider: touchCollider(`volume-${index}`) }))
}

describe('buildBodyRigTraits', () => {
  it('hands the body model\'s volumes and each arm\'s rest abduction to the performer unchanged, with the leg IK joints that pose its leg volumes', () => {
    const { mmd, rig } = bodyFixture()
    const { skeleton, bindMatrix } = mmd.mesh
    const volumes: BodyCollider[] = [
      { bone: 'spine0', shape: 'capsule', radius: 0.8, length: 0.6, centre: { x: 0, y: 1, z: 0 }, rotation: { yaw: 0, pitch: 0, roll: Math.PI / 2 } },
      { bone: 'hips', shape: 'capsule', radius: 0.6, length: 5, centre: { x: 1, y: -2.5, z: 0 }, rotation: { yaw: 0, pitch: 0, roll: 0 }, leg: { side: 'left', segment: 'thigh' } },
    ]
    const traits = buildBodyRigTraits(mmd.pmx, rig, { volumes: paired(volumes), rest: { left: { abduct: 19 * degrees, limit: null }, right: { abduct: 14 * degrees, limit: null } } }, [], { boneInverses: skeleton.boneInverses, bindMatrix })?.traits

    expect(traits?.colliders).toEqual(volumes)
    expect(traits?.colliders[1]).toBe(volumes[1])
    expect(traits?.arms.left.restAbduct).toBe(19 * degrees)
    expect(traits?.arms.right.restAbduct).toBe(14 * degrees)
    expect(traits?.legs?.left).toEqual({ hip: { x: 1, y: 11, z: 0 }, knee: { x: 1, y: 6, z: -0.1 }, ankle: { x: 1, y: 1, z: 0 } })
    expect(traits?.arms.left.shoulder).toEqual({ x: 1.5, y: 16, z: 0 })
  })

  it('puts the author\'s head and neck bodies after the model\'s volumes, each on its nearest canonical bone', () => {
    const { mmd, rig } = bodyFixture(0, Math.PI, {
      bodies: true,
      extraBodies: [
        { name: 'throat', bone: '首', position: [0, 17.5, 0.2], radius: 0.4, collisionMask: 65535 },
        { name: 'skull', bone: '頭', position: [0.1, 19, 0], radius: 0.7, collisionMask: 65535 },
      ],
    })
    const { skeleton, bindMatrix } = mmd.mesh
    const head = buildMMDHeadColliders(mmd.pmx, skeleton.boneInverses, bindMatrix, rig)
    // The author's torso capsule, hip box and simulated skirt stay out.
    expect(head.map(collider => collider.name)).toEqual(['throat', 'skull'])
    const volumes: BodyCollider[] = [{ bone: 'spine0', shape: 'capsule', radius: 0.8, length: 0.6, centre: { x: 0, y: 1, z: 0 }, rotation: { yaw: 0, pitch: 0, roll: Math.PI / 2 } }]
    const built = buildBodyRigTraits(mmd.pmx, rig, { volumes: paired(volumes), rest: defaultRest }, head, { boneInverses: skeleton.boneInverses, bindMatrix })
    const traits = built?.traits

    expect(traits?.colliders).toHaveLength(3)
    // Each collider is paired with the MMD collider it was made with or from, in the same order.
    expect(built?.volumes.map(volume => volume.body)).toEqual(traits?.colliders)
    expect(built?.volumes.slice(1).map(volume => volume.collider)).toEqual(head)
    expect(traits?.colliders[0]).toBe(volumes[0])
    // The neck bone sits at 17 and the head bone at 18 in this fixture; a body's centre is relative to its bone.
    expect(traits?.colliders[1]).toMatchObject({ bone: 'neck', shape: 'sphere', radius: 0.4, centre: { x: expect.closeTo(0, 9), y: expect.closeTo(0.5, 9), z: expect.closeTo(0.2, 9) } })
    expect(traits?.colliders[2]).toMatchObject({ bone: 'head', shape: 'sphere', radius: 0.7, centre: { x: expect.closeTo(0.1, 9), y: expect.closeTo(1, 9), z: expect.closeTo(0, 9) } })
  })

  it.each([2, 4] as const)('hangs each arm from the spine link its clavicle hangs from, on a %i-link chain (issue 502)', (spine) => {
    // The fixture's clavicles hang from 上半身2: the last link of two, the second of four.
    const { mmd, rig } = bodyFixture(0, Math.PI, { spine })
    const { skeleton, bindMatrix } = mmd.mesh
    const traits = buildBodyRigTraits(mmd.pmx, rig, { volumes: [], rest: defaultRest }, [], { boneInverses: skeleton.boneInverses, bindMatrix })?.traits

    expect(traits?.spineChain).toHaveLength(spine)
    expect(traits?.arms.left.parentLink).toBe(1)
    expect(traits?.arms.right.parentLink).toBe(1)
  })

  it('returns null for a rig without arms', () => {
    const { mmd, rig } = bodyFixture(0, Math.PI, { arms: false })
    const { skeleton, bindMatrix } = mmd.mesh
    expect(buildBodyRigTraits(mmd.pmx, rig, { volumes: [], rest: defaultRest }, [], { boneInverses: skeleton.boneInverses, bindMatrix })).toBeNull()
  })
})

describe('fitMMDArmVolumes', () => {
  it('scales each volume\'s copy by its own body\'s fit, whatever order the performer\'s colliders came in', () => {
    // A hair-collision body on the neck that reaches round the upper arm of the rest hang, so the corrector shrinks it.
    const skull = { name: 'skull', bone: '頭', position: [0, 19, 0] as [number, number, number], radius: 0.7, collisionMask: 65535 }
    const collar = { name: 'collar', bone: '首', position: [0.9, 15.4, 0] as [number, number, number], radius: 1.5, collisionMask: 65535 }
    const { body, mmd, rig } = bodyFixture(0, Math.PI, { arms: true, bodies: true, skin: true, extraBodies: [skull, collar] })
    const { skeleton, bindMatrix } = mmd.mesh
    const model = body.bodyModel
    if (!model)
      throw new TypeError('The fixture rig must yield a body model')
    const built = buildBodyRigTraits(mmd.pmx, rig, { volumes: model.volumes, rest: model.model.rest }, buildMMDHeadColliders(mmd.pmx, skeleton.boneInverses, bindMatrix, rig), { boneInverses: skeleton.boneInverses, bindMatrix })
    if (!built)
      throw new TypeError('The fixture rig must yield body traits')
    const fitted = (colliders: readonly BodyCollider[]) => fitMMDArmVolumes(built.volumes, new MMDBodyPerformer(new MMDBodyPose(mmd, rig), { ...built.traits, colliders }, { seed: 1, onEvent: () => {} }).colliderFit())

    const inOrder = fitted(built.traits.colliders)
    const size = (colliders: readonly MMDTouchCollider[], name: string) => colliders.find(collider => collider.name === name)?.size[0]
    expect(size(inOrder, 'collar')).toBeLessThan(collar.radius)
    // The head and neck bodies first: a fit matched by position would shrink a volume and leave the collar whole.
    const reordered = fitted([...built.traits.colliders.slice(model.volumes.length), ...built.traits.colliders.slice(0, model.volumes.length)])
    expect(reordered).toEqual(inOrder)
  })

  it('scales each copy about its own centre, leaves out one fitted to nothing, and refuses one the fit does not know', () => {
    const body = (radius: number): BodyCollider => ({ bone: 'spine0', shape: 'sphere', radius, centre: { x: 0, y: 0, z: 0 }, rotation: { yaw: 0, pitch: 0, roll: 0 } })
    const volumes = [touchCollider('sphere', 'sphere', [2, 0, 0]), touchCollider('capsule', 'capsule', [1, 4, 0]), touchCollider('box', 'box', [1, 2, 3]), touchCollider('gone')].map((collider, index) => ({ body: body(index + 1), collider }))
    const fit = new Map(volumes.map(({ body }, index) => [body, [1, 0.5, 0.25, 0][index]]))
    const scaled = fitMMDArmVolumes(volumes, fit)

    expect(scaled).toHaveLength(3)
    // A copy the rest hang clears stays the same object.
    expect(scaled[0]).toBe(volumes[0].collider)
    // The capsule's radius and cylinder height, and the box's half extents; the centre stays.
    expect(scaled[1]).toEqual({ ...volumes[1].collider, size: [0.5, 2, 0] })
    expect(scaled[2]).toEqual({ ...volumes[2].collider, size: [0.25, 0.5, 0.75] })
    expect(scaled[1].offset).toBe(volumes[1].collider.offset)

    expect(() => fitMMDArmVolumes([...volumes, { body: body(9), collider: touchCollider('stranger') }], fit)).toThrow(/stranger/)
  })
})
