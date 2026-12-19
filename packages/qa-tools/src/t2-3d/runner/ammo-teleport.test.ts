import { MMD, PmxObject } from '@moeru/three-mmd'
import { initAmmo, MMDAmmoPhysics } from '@moeru/three-mmd-physics-ammo'
import { Bone, BufferGeometry, MeshBasicMaterial, Skeleton, SkinnedMesh, Vector3 } from 'three'
import { expect, it } from 'vitest'

/** Spheres side by side along the floor line, each on its own simulated bone under the center: hair or cloth seen from Ammo. */
const SPHERES = 1000
const SPACING = 1
const RADIUS = 0.4

function spheresModel() {
  const mesh = new SkinnedMesh(new BufferGeometry(), new MeshBasicMaterial())
  const center = new Bone()
  center.name = 'センター'
  center.position.set(0, 10, 0)
  mesh.add(center)
  const bones = [center]
  for (let index = 0; index < SPHERES; index++) {
    const bone = new Bone()
    bone.name = `sphere${index}`
    bone.position.set((index - SPHERES / 2) * SPACING, 0, 0)
    center.add(bone)
    bones.push(bone)
  }
  mesh.updateMatrixWorld(true)
  mesh.bind(new Skeleton(bones))
  const pmx: PmxObject = {
    header: {
      additionalVec4Count: 0,
      boneIndexSize: 4,
      comment: '',
      encoding: PmxObject.Header.Encoding.Utf8,
      englishComment: '',
      englishModelName: '',
      materialIndexSize: 4,
      modelName: 'spheres',
      morphIndexSize: 4,
      rigidBodyIndexSize: 4,
      signature: 'PMX',
      textureIndexSize: 4,
      version: 2,
      vertexIndexSize: 4,
    },
    bones: bones.map((bone, index) => ({
      name: bone.name,
      englishName: '',
      position: bone.getWorldPosition(new Vector3()).toArray(),
      parentBoneIndex: index === 0 ? -1 : 0,
      transformOrder: 0,
      flag: 0,
      tailPosition: -1,
      appendTransform: undefined,
      axisLimit: undefined,
      localVector: undefined,
      externalParentTransform: undefined,
      ik: undefined,
    })),
    displayFrames: [],
    indices: new Uint8Array(),
    joints: [],
    materials: [],
    morphs: [],
    rigidBodies: bones.slice(1).map((bone, index) => ({
      name: bone.name,
      englishName: '',
      boneIndex: index + 1,
      collisionGroup: 0,
      collisionMask: 0xFFFF,
      shapeType: PmxObject.RigidBody.ShapeType.Sphere,
      shapeSize: [RADIUS, 0, 0],
      shapePosition: bone.getWorldPosition(new Vector3()).toArray(),
      shapeRotation: [0, 0, 0],
      mass: 1,
      linearDamping: 0.5,
      angularDamping: 0.5,
      repulsion: 0,
      friction: 0.5,
      physicsMode: PmxObject.RigidBody.PhysicsMode.Physics,
    })),
    softBodies: [],
    textures: [],
    vertices: [],
  }
  return { mmd: new MMD(pmx, mesh), mesh, bones }
}

// Issue 440: a refused desktop crossing resets physics far from her last place. Before the adapter patch, the reset
// swept every dynamic body's bounds across the jump, and the paired bodies exhausted Ammo's fixed 64 MiB heap.
it('keeps simulating dynamic bodies after a reset far from their last place', async () => {
  await initAmmo()
  const { mmd, mesh, bones } = spheresModel()
  mmd.setPhysics(MMDAmmoPhysics)
  const physics = mmd.physics!
  const step = () => physics.update(2 / 65)
  try {
    for (let frame = 0; frame < 10; frame++)
      step()

    mesh.position.x = 68
    mesh.updateMatrixWorld(true)
    physics.reset!()
    for (let frame = 0; frame < 4; frame++)
      step()

    const placed = bones.slice(1).map(bone => bone.getWorldPosition(new Vector3()))
    // Each sphere stays where the reset put it, beside the new root, not dragged back along the jump.
    placed.forEach((point, index) => expect(Math.abs(point.x - 68 - (index - SPHERES / 2) * SPACING)).toBeLessThan(RADIUS))
    // The reset ends with the bodies dynamic again: gravity keeps pulling them down.
    for (let frame = 0; frame < 10; frame++)
      step()
    bones.slice(1).forEach((bone, index) => expect(bone.getWorldPosition(new Vector3()).y).toBeLessThan(placed[index]!.y))
  }
  finally {
    mmd.dispose()
  }
})
