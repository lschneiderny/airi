import type { MMDTouchSource } from './colliders'

import { calibrateCamera, worldToDip } from '@proj-airi/stage-shared/stage-world'
import { Bone, Box3, BoxGeometry, BufferAttribute, Group, MeshBasicMaterial, PerspectiveCamera, Skeleton, SkinnedMesh, Vector3 } from 'three'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import { describe, expect, it } from 'vitest'

import { MMDTouch } from './touch'

const viewport = { x: 0, y: 0, width: 1000, height: 800 }
// One DIP is 0.02 model units.
const calibration = calibrateCamera({ workArea: { width: 1000, height: 800 }, modelHeight: 10, characterHeightDip: 500, floorRowDip: 760 })
const camera = new PerspectiveCamera()

const SPHERE = 0
const BOX = 1

type Side = 'left' | 'right'
type Vec3 = [number, number, number]
const signOf = (side: Side) => side === 'left' ? 1 : -1

const boneTable: { name: string, parent: number, at: Vec3 }[] = [
  { name: 'hips', parent: -1, at: [0, 5, 0] },
  { name: 'head', parent: 0, at: [0, 9, 0] },
  ...(['left', 'right'] as const).flatMap((side, i) => [
    { name: `${side}Knee`, parent: 0, at: [signOf(side), 3, 0] as Vec3 },
    { name: `${side}Ankle`, parent: 2 + 2 * i, at: [signOf(side), 1, 0] as Vec3 },
  ]),
]
const boneIndex = (name: string) => boneTable.findIndex(bone => bone.name === name)
const rig = {
  bones: { hips: 'hips', head: 'head', leftLowerLeg: 'leftKnee', leftFoot: 'leftAnkle', rightLowerLeg: 'rightKnee', rightFoot: 'rightAnkle' },
  legIk: { left: null, right: null },
  toeIk: { left: null, right: null },
}

interface Part { bone: string, size: Vec3, at: Vec3, material?: MeshBasicMaterial }

/** Each shoe is 1 wide, 0.8 high and 2.4 long, its toe toward +Z. The leg above it is 0.4 wide. */
const shoeSize: Vec3 = [1, 0.8, 2.4]
const shoeCentre = (side: Side): Vec3 => [signOf(side), 0.4, 0.6]
const bodyParts: Part[] = [
  { bone: 'hips', size: [2.4, 3, 1], at: [0, 6.5, 0] },
  { bone: 'head', size: [1.6, 1.6, 1.6], at: [0, 9.2, 0] },
  ...(['left', 'right'] as const).flatMap((side): Part[] => [
    { bone: `${side}Knee`, size: [0.4, 2.2, 0.4], at: [signOf(side), 1.9, 0] },
    { bone: `${side}Ankle`, size: shoeSize, at: shoeCentre(side) },
  ]),
]

function body(name: string, bone: string, shapeType: number, shapeSize: Vec3, shapePosition: Vec3): MMDTouchSource['rigidBodies'][number] {
  return { name, boneIndex: boneIndex(bone), shapeType, shapeSize, shapePosition, shapeRotation: [0, 0, 0] }
}

/** The torso and head bodies reach past the drawn torso and fall short of the drawn head. */
const upperBodies = [
  body('torso', 'hips', BOX, [1.5, 1.5, 0.5], [0, 6.5, 0]),
  body('skull', 'head', SPHERE, [0.4, 0, 0], [0, 9.2, 0]),
]
/** A small body in the middle of each shoe, so its toe, heel and edges have no body. */
const shortFeet = (['left', 'right'] as const).map(side => body(`${side}Short`, `${side}Ankle`, SPHERE, [0.2, 0, 0], shoeCentre(side)))
/** A foot body and a shin body that both reach 0.4 past each side of the shoe. */
const wideFeet = (['left', 'right'] as const).map(side => body(`${side}Wide`, `${side}Ankle`, BOX, [0.9, 0.3, 1.6], shoeCentre(side)))
const wideShins = (['left', 'right'] as const).map(side => body(`${side}Shin`, `${side}Knee`, BOX, [0.9, 1.5, 1.6], [signOf(side), 1.5, 0.6]))

const roots = [
  { root: 'home', x: 10, z: 0, yaw: 0 },
  { root: 'turned', x: 14, z: 1.5, yaw: 1.1 },
]
const cases = (['left', 'right'] as const).flatMap(side => roots.map(root => ({ side, ...root })))

function stage(rigidBodies: MMDTouchSource['rigidBodies'], root: { x: number, z: number, yaw: number }, extraParts: Part[] = []) {
  const parts = [...bodyParts, ...extraParts]
  const plain = new MeshBasicMaterial()
  const geometry = mergeGeometries(parts.map((part) => {
    const box = new BoxGeometry(...part.size).translate(...part.at)
    const count = box.getAttribute('position').count
    box.clearGroups()
    box.setAttribute('skinIndex', new BufferAttribute(new Uint16Array(count * 4).map((_, i) => i % 4 ? 0 : boneIndex(part.bone)), 4))
    box.setAttribute('skinWeight', new BufferAttribute(new Float32Array(count * 4).map((_, i) => i % 4 ? 0 : 1), 4))
    return box
  }), true)
  const bones = boneTable.map(({ name }) => Object.assign(new Bone(), { name }))
  boneTable.forEach(({ parent, at }, i) => {
    const from = boneTable[parent]?.at ?? [0, 0, 0]
    bones[i].position.set(at[0] - from[0], at[1] - from[1], at[2] - from[2])
    bones[parent]?.add(bones[i])
  })
  const mesh = new SkinnedMesh(geometry, parts.map(part => part.material ?? plain))
  mesh.add(bones[0])
  mesh.bind(new Skeleton(bones))
  const group = new Group()
  group.add(mesh)
  group.updateMatrixWorld(true)
  // The scene measures the mesh once at load, and three keeps those bounds.
  new Box3().setFromObject(group)
  mesh.computeBoundingSphere()

  const place = () => {
    group.position.set(root.x, 0, root.z)
    group.rotation.y = root.yaw
    group.updateMatrixWorld(true)
  }
  place()
  const touch = new MMDTouch(mesh, { bones: boneTable.map(({ name, parent }) => ({ name, parentBoneIndex: parent, appendTransform: undefined })), rigidBodies }, rig)

  let timeMs = 0
  return {
    mesh,
    /** Swings the shin forward about the knee. */
    kick(side: Side) {
      bones[boneIndex(`${side}Knee`)].rotation.x = -1.4
      place()
    },
    /** The window DIP that draws a point given in a bone's bind space. */
    dip(bone: string, [x, y, z]: Vec3) {
      const at = boneTable[boneIndex(bone)].at
      return worldToDip(calibration, bones[boneIndex(bone)].localToWorld(new Vector3(x - at[0], y - at[1], z - at[2])))
    },
    /** The drawn rectangle of an unkicked shoe: its box stays upright, so the outline is the rectangle of its corners. */
    shoeRect(side: Side) {
      const centre = shoeCentre(side)
      const corners = [-0.5, 0.5].flatMap(x => [-0.5, 0.5].flatMap(y => [-0.5, 0.5].map(z =>
        this.dip(`${side}Ankle`, [centre[0] + x * shoeSize[0], centre[1] + y * shoeSize[1], centre[2] + z * shoeSize[2]]))))
      const [xs, ys] = [corners.map(p => p.x), corners.map(p => p.y)]
      return { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) }
    },
    /** Presses, holds past the hover poke, and releases. Returns every report the press earned. */
    press(point: { x: number, y: number }) {
      timeMs += 10000
      const event = (type: string, dt: number) => ({ type, button: 0, clientX: point.x, clientY: point.y, timeStamp: timeMs + dt })
      return [
        ...touch.pointer(event('pointerdown', 0), camera, viewport, calibration),
        ...touch.update(timeMs + 100),
        ...touch.pointer(event('pointerup', 120), camera, viewport, calibration),
      ].map(report => report.gesture === 'poke' ? `poke ${report.region}` : report.gesture)
    },
  }
}

// Issue 436: the author's rigid bodies neither cover the drawn shoe nor stop at its outline.
describe('mmd stage press at a shoe', () => {
  it.each(cases)('pokes once on the $side shoe where no body lies, root $root', ({ side, ...root }) => {
    const scene = stage([...upperBodies, ...shortFeet], root)
    const [x, , z] = shoeCentre(side)

    expect(scene.press(scene.dip(`${side}Ankle`, [x, 0.4, z + 1.1]))).toEqual(['poke body'])
    expect(scene.press(scene.dip(`${side}Ankle`, [x, 0.05, z]))).toEqual(['poke body'])
  })

  it.each(cases)('pokes once on the $side shoe where a body lies, root $root', ({ side, ...root }) => {
    const scene = stage([...upperBodies, ...wideFeet], root)

    expect(scene.press(scene.dip(`${side}Ankle`, shoeCentre(side)))).toEqual(['poke body'])
  })

  it.each(cases.flatMap(root => [{ ...root, over: 'foot', bodies: wideFeet }, { ...root, over: 'shin', bodies: wideShins }]))('ignores a $over body that reaches past the $side shoe, root $root', ({ side, bodies, ...root }) => {
    const scene = stage([...upperBodies, ...bodies], root)
    const { left, right, top, bottom } = scene.shoeRect(side)
    const y = (top + bottom) / 2
    // The outer side: the other shoe can stand behind the inner one.
    const x = side === 'left' ? right : left
    const outward = signOf(side)

    expect(scene.press({ x: x - 3 * outward, y })).toEqual(['poke body'])
    expect(scene.press({ x: x + 3 * outward, y })).toEqual([])
    expect(scene.press({ x: x + 9 * outward, y })).toEqual([])
  })

  it.each(cases)('finds the $side shoe kicked out of the bounds measured at load, root $root', ({ side, ...root }) => {
    const scene = stage([...upperBodies, ...shortFeet], root)
    const loadBox = scene.mesh.boundingBox!.clone()
    const [x, , z] = shoeCentre(side)
    scene.kick(side)

    // The toe end of the sole, which the swing lifts and carries forward the most.
    expect(scene.press(scene.dip(`${side}Ankle`, [x, 0.1, z + 1.1]))).toEqual(['poke body'])
    // The renderer culls by these bounds, so a press leaves them alone.
    expect(scene.mesh.boundingBox).toEqual(loadBox)
  })

  it('keeps a torso body that reaches past its drawn surface beside a raised shoe', () => {
    // Reaches down to the raised shoe and 0.7 past the drawn torso.
    const hipBody = body('hip', 'hips', BOX, [1.9, 1.2, 0.5], [0, 4.6, 0])
    const scene = stage([...upperBodies, hipBody, ...shortFeet], roots[0])
    scene.kick('left')

    // 5 DIP outside the raised shoe, over nothing drawn.
    expect(scene.press(scene.dip('hips', [1.6, 4, 0]))).toEqual(['poke body'])
  })

  it('leaves a shoe behind a drawn garment to the bodies', () => {
    const garment: Part = { bone: 'hips', size: [6, 2, 0.1], at: [0, 1, 3] }
    const at = (scene: ReturnType<typeof stage>) => scene.dip('leftAnkle', [1, 0.4, 1.7])
    const bare = stage([...upperBodies], roots[0])
    const covered = stage([...upperBodies], roots[0], [garment])
    const hidden = stage([...upperBodies], roots[0], [{ ...garment, material: new MeshBasicMaterial({ transparent: true, opacity: 0 }) }])

    expect(bare.press(at(bare))).toEqual(['poke body'])
    expect(covered.press(at(covered))).toEqual([])
    expect(hidden.press(at(hidden))).toEqual(['poke body'])
  })

  it.each(roots)('keeps the torso and head to their bodies, root $root', (root) => {
    const scene = stage([...upperBodies, ...wideFeet], root)

    // Beside the drawn torso, on its body; then the drawn head outside its body.
    expect(scene.press(scene.dip('hips', [1.4, 6.5, 0]))).toEqual(['poke body'])
    expect(scene.press(scene.dip('head', [0, 9.2, 0]))).toEqual(['poke head'])
    expect(scene.press(scene.dip('head', [0, 9.8, 0]))).toEqual([])
  })
})
