import type { ClearancePose } from '../clearance/measure'
import type { SurfaceGarment, SurfaceMeshSource } from './surface-parts'

type Point = readonly [number, number, number]

/**
 * A small skinned body for the surface tests, in model units with +Y up. The left arm hangs from the upper arm at
 * (1, 14, 0) to the elbow at (1, 11, 0) and the wrist at (1, 8, 0). Bones: 0 hips, 1 spine, 2 head, 3 shoulder, 4 upper
 * arm, 5 elbow, 6 wrist, 7 a simulated coat bone on the spine, 8 a simulated hair bone on the head, 9 the left leg, 10 a
 * deform bone of its own root, outside every region, that copies the left leg in full as `左足D` does.
 *
 * Triangles, in order:
 * 0. `skin`: the forearm's outer surface, upright at x = 1.3 from y = 9.5 to 10.5, clear of the coat at rest.
 * 1. `coat`: a level coat panel at y = 10.2 from x = 1.15 outwards, clear of the arm at rest. Moved toward the body by
 *    `COAT_INTO_ARM`, it passes through the forearm's skin while the forearm's centreline at x = 1 stays clear of it.
 * 2. `sleeve`: a panel on the elbow bone that crosses the forearm's skin, as a sleeve worn around it.
 * 3. `skirt`: a coat panel that crosses the torso at rest, as a waistband does.
 * 4. `torso`: an upright spine panel at z = 0.
 * 5. `hair`: a panel on the hair bone, beside the head.
 * 6. `head`: a level head panel at y = 15.2, which the hair crosses once moved by `HAIR_INTO_HEAD`.
 * 7. `thigh`: a panel on the leg's deform bone.
 */
export function surfaceTestMesh(): SurfaceMeshSource {
  const bones: SurfaceMeshSource['bones'] = [
    { parent: -1, position: [0, 9, 0], simulated: false },
    { parent: 0, position: [0, 11, 0], simulated: false },
    { parent: 1, position: [0, 15, 0], simulated: false },
    { parent: 1, position: [0.5, 14, 0], simulated: false },
    { parent: 3, position: [1, 14, 0], simulated: false },
    { parent: 4, position: [1, 11, 0], simulated: false },
    { parent: 5, position: [1, 8, 0], simulated: false },
    { parent: 1, position: [1.5, 12, 0], simulated: true },
    { parent: 2, position: [0, 16, -1], simulated: true },
    { parent: 0, position: [0.4, 8.5, 0], simulated: false },
    { parent: -1, position: [0.4, 8.5, 0], simulated: false },
  ]
  const vertices: { at: Point, bone: number }[] = []
  const triangles: number[] = []
  const panel = (bone: number, corners: Point[]) => corners.forEach((at) => {
    triangles.push(vertices.length)
    vertices.push({ at, bone })
  })
  panel(5, [[1.3, 9.5, -0.3], [1.3, 9.5, 0.3], [1.3, 10.5, 0]])
  panel(7, [[1.15, 10.2, -0.5], [2, 10.2, -0.5], [1.6, 10.2, 0.5]])
  panel(5, [[1.2, 9.7, -0.5], [1.5, 9.7, 0.5], [1.4, 9.9, 0]])
  panel(7, [[-0.5, 10, -0.2], [0.5, 10, -0.2], [0, 10, 0.4]])
  panel(1, [[-0.6, 9.5, 0], [0.6, 9.5, 0], [0, 11.5, 0]])
  panel(8, [[-0.5, 14.5, -1], [0.5, 14.5, -1], [0, 15.5, -1]])
  panel(2, [[-0.5, 15.2, -0.5], [0.5, 15.2, -0.5], [0, 15.2, 0.5]])
  panel(10, [[0.2, 7, 0.3], [0.7, 7, 0.3], [0.4, 8, 0.3]])
  return {
    bones,
    regionRoots: { arm: [3, 4], head: [2], upper: [1], lower: [0] },
    arms: { left: { upper: 4, elbow: 5, wrist: 6, tip: null }, right: null },
    clothJoints: [],
    legs: { left: 9, right: null },
    follows: bones.map((_, bone) => bone === 10 ? 9 : -1),
    hips: 0,
    positions: vertices.flatMap(vertex => [...vertex.at]),
    skinIndex: vertices.flatMap(vertex => [vertex.bone, 0, 0, 0]),
    skinWeight: vertices.flatMap(() => [1, 0, 0, 0]),
    bindMatrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    triangles,
    triangleMaterials: [0, 1, 1, 1, 0, 2, 0, 0],
    materials: ['skin', 'coat', 'hair'],
  }
}

/** The coat (bone 7) is a garment on the spine. */
export const SURFACE_TEST_GARMENTS: readonly SurfaceGarment[] = [{ bones: [7], anchor: 'spine1' }]

/** Moves the coat 0.2 toward the body, so its panel passes through the forearm's skin and stays clear of its centreline. */
export const COAT_INTO_ARM = { 7: [-0.2, 0, 0] } as const
/** Moves the hair 0.8 forward, through the head panel. */
export const HAIR_INTO_HEAD = { 8: [0, 0, 0.8] } as const

/** A pose of the surface test mesh: every bone at its bind place except the moved ones, as world offsets. */
export function surfaceTestPose(moved: Record<number, Point> = {}): ClearancePose {
  const { bones } = surfaceTestMesh()
  const skin = new Float64Array(bones.length * 16)
  const joints = new Float64Array(bones.length * 3)
  bones.forEach((bone, i) => {
    const [x, y, z] = moved[i] ?? [0, 0, 0]
    skin.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1], i * 16)
    joints.set([bone.position[0] + x, bone.position[1] + y, bone.position[2] + z], i * 3)
  })
  return { skin, joints }
}
