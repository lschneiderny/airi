import type { LibraryBone, MotionLibrary, Quat, Vec3 } from '@proj-airi/motion-library'

import type { LibraryBodyVolume } from './arm-clearance'
import type { LibraryPose } from './performer'
import type { LibraryRig, RigPose } from './rig'

import { IDENTITY, loadMotionLibrary, REST_HIPS_HEIGHT, rotate, solveWorld } from '@proj-airi/motion-library'
import { beforeAll, describe, expect, it } from 'vitest'

import { armTestCapsules, armTestSamples } from '../body-model'
import { colliderDistance } from '../performance'
import { ARM_CLEARANCE_MAX, createArmClearance } from './arm-clearance'
import { conjugateQ } from './math'
import { buildLibraryRig, createRigSolver, restingLibraryPose } from './rig'
import { createLibraryTrial } from './trial'

let library: MotionLibrary

beforeAll(async () => {
  library = await loadMotionLibrary()
})

const DT = 1 / 60
const SIDES = ['left', 'right'] as const

function jointsOf(rig: LibraryRig, pose: RigPose): Partial<Record<LibraryBone, Vec3>> {
  const at: Partial<Record<LibraryBone, Vec3>> = {}
  for (const bone of rig.bones) {
    const parent = rig.parent[bone]
    if (!parent) {
      at[bone] = pose.hips
      continue
    }
    const offset = rotate(pose.rotations[parent]!, [rig.rest[bone]![0] - rig.rest[parent]![0], rig.rest[bone]![1] - rig.rest[parent]![1], rig.rest[bone]![2] - rig.rest[parent]![2]])
    at[bone] = [at[parent]![0] + offset[0], at[parent]![1] + offset[1], at[parent]![2] + offset[2]]
  }
  return at
}

/** The arm test of one side against `volume` on the solved pose, as the renderers measure it: the deepest overlap, 0 when clear. */
function overlap(rig: LibraryRig, pose: RigPose, side: 'left' | 'right', volume: LibraryBodyVolume): number {
  const at = jointsOf(rig, pose)
  const v = (p: Vec3) => ({ x: p[0], y: p[1], z: p[2] })
  const turn = pose.rotations[volume.bone]!
  const centre = rotate(turn, volume.offset)
  const inverse = conjugateQ(turn)
  let depth = 0
  for (const { point, radius } of armTestSamples(armTestCapsules(v(at[`${side}UpperArm`]!), v(at[`${side}LowerArm`]!), v(at[`${side}Hand`]!)))) {
    const local = rotate(inverse, [point.x - at[volume.bone]![0] - centre[0], point.y - at[volume.bone]![1] - centre[1], point.z - at[volume.bone]![2] - centre[2]])
    depth = Math.max(depth, radius - colliderDistance(volume.shape, { x: local[0], y: local[1], z: local[2] }, { x: 0, y: 0, z: 0 }))
  }
  return depth
}

/** A pelvis on the hips, as a box `halfWidth` leg lengths to each side of the hip joint and a hand deep front to back. */
function pelvis(halfWidth: number, offset: Vec3 = [0, 0, 0]): LibraryBodyVolume {
  const halfSize = { x: halfWidth, y: 0.08, z: 0.12 }
  const shape = { bone: 'hips', shape: 'box', halfSize, centre: { x: 0, y: 0, z: 0 }, rotation: { yaw: 0, pitch: 0, roll: 0 } } as const
  return { bone: 'hips', offset, rotation: IDENTITY as Quat, shape, reach: Math.hypot(halfSize.x, halfSize.y, halfSize.z) }
}

/** A left arm hanging straight from a shoulder `x` to her left of the hips, its elbow at hip height. */
function hangingArm(x: number) {
  const joints: Partial<Record<LibraryBone, Vec3>> = { hips: [0, 1, 0], leftUpperArm: [x, 1.3, 0], leftLowerArm: [x, 1, 0], leftHand: [x, 0.75, 0] }
  const world: Partial<Record<LibraryBone, Quat>> = { hips: IDENTITY as Quat, leftUpperArm: IDENTITY as Quat, leftLowerArm: IDENTITY as Quat, leftHand: IDENTITY as Quat }
  return { joints, world }
}

describe('arm clearance', () => {
  const rest = { joints: { ...solveWorld([0, REST_HIPS_HEIGHT, 0], {}).position } }

  /** The pelvis the resting arms of `pose` just clear, widened by `by` leg lengths. */
  function widePelvis(by: number, pose: LibraryPose = restingLibraryPose()): LibraryBodyVolume {
    const rig = buildLibraryRig(rest)
    const solved = createRigSolver(rig).solve(pose, DT).pose
    let radius = 0
    // Widen until the resting arm touches, then by `by` more.
    while (overlap(rig, solved, 'left', pelvis(radius)) === 0)
      radius += 0.001
    return pelvis(radius + by)
  }

  it('opens an arm that her weight shifts, walk and turns carry into a wide pelvis just far enough to clear it', () => {
    const trial = createLibraryTrial({ library, seed: 1, start: { x: 0, z: 0, yaw: 0, restPhase: 0 }, cues: [{ at: 8, kind: 'goal', x: 3, urgency: 0.5 }, { at: 10, kind: 'wave', target: [3, 1.4, 2] }] })
    const frames = Array.from({ length: Math.round(16 / DT) }, () => trial.step(DT))
    // As wide as her idle rest just clears: her weight shifts, steps and turns then carry the hanging arms into it.
    const volume = widePelvis(0, frames[0]!.pose)
    const plain = buildLibraryRig(rest)
    const fitted = buildLibraryRig({ ...rest, body: [volume] })
    const before = createRigSolver(plain)
    const after = createRigSolver(fitted)
    let worstBefore = 0
    let worstAfter = 0
    let widest = 0
    let fastestRelease = 0
    let previous = { left: 0, right: 0 }
    const reach = { before: -Infinity, after: -Infinity }
    for (const { pose } of frames) {
      const a = before.solve(pose, DT).pose
      const solved = after.solve(pose, DT)
      for (const side of SIDES) {
        worstBefore = Math.max(worstBefore, overlap(plain, a, side, volume))
        worstAfter = Math.max(worstAfter, overlap(fitted, solved.pose, side, volume))
        const opening = solved.report.armClearance[side].opening
        widest = Math.max(widest, opening)
        fastestRelease = Math.max(fastestRelease, previous[side] - opening)
        expect(solved.report.armClearance[side].residual).toBe(0)
      }
      previous = { left: solved.report.armClearance.left.opening, right: solved.report.armClearance.right.opening }
      // The wave still reaches as high.
      reach.before = Math.max(reach.before, jointsOf(plain, a).leftHand![1], jointsOf(plain, a).rightHand![1])
      reach.after = Math.max(reach.after, jointsOf(fitted, solved.pose).leftHand![1], jointsOf(fitted, solved.pose).rightHand![1])
    }
    expect(worstBefore).toBeGreaterThan(0.01)
    expect(worstAfter).toBe(0)
    // The smallest opening that clears it is a few degrees, not a wider stance.
    expect(widest).toBeGreaterThan(0)
    expect(widest).toBeLessThan((8 * Math.PI) / 180)
    // An opening she no longer needs eases back rather than snapping.
    expect(fastestRelease).toBeLessThan(widest * 0.2)
    expect(Math.abs(reach.after - reach.before)).toBeLessThan(0.01)
  })

  it('leaves an arm that already clears her body where the library put it', () => {
    const fitted = buildLibraryRig({ ...rest, body: [pelvis(0.1)] })
    const plain = buildLibraryRig(rest)
    const pose = restingLibraryPose()
    const solved = createRigSolver(fitted).solve(pose, DT)
    expect(solved.report.armClearance).toEqual({ left: { opening: 0, residual: 0 }, right: { opening: 0, residual: 0 } })
    expect(solved.pose.rotations.leftLowerArm).toEqual(createRigSolver(plain).solve(pose, DT).pose.rotations.leftLowerArm)
  })

  it('stops at its widest opening and reports the overlap a body too wide for it leaves', () => {
    const solved = createRigSolver(buildLibraryRig({ ...rest, body: [widePelvis(0.2)] })).solve(restingLibraryPose(), DT)
    for (const side of SIDES) {
      expect(solved.report.armClearance[side].opening).toBeCloseTo(ARM_CLEARANCE_MAX, 6)
      expect(solved.report.armClearance[side].residual).toBeGreaterThan(0)
    }
  })

  it('keeps the opening that overlaps least when no opening clears', () => {
    // A volume outside the arm: opening it only goes deeper.
    const clearance = createArmClearance([pelvis(0.05, [0.24, 0, 0])], 1)
    const { joints, world } = hangingArm(0.2)
    const { left } = clearance.clear(joints, world, [0, 0, 1], DT)
    expect(left.opening).toBe(0)
    expect(left.residual).toBeGreaterThan(0)
    expect(world.leftLowerArm).toEqual(IDENTITY)
  })

  it('eases an opening it no longer needs back to none within its release', () => {
    const clearance = createArmClearance([pelvis(0.2)], 1)
    const opened = clearance.clear(hangingArm(0.2).joints, hangingArm(0.2).world, [0, 0, 1], DT).left.opening
    expect(opened).toBeGreaterThan(0)
    const openings = Array.from({ length: Math.round(0.2 / DT) }, () => clearance.clear(hangingArm(0.6).joints, hangingArm(0.6).world, [0, 0, 1], DT).left.opening)
    expect(openings[0]).toBeGreaterThan(0)
    expect(openings.at(-1)).toBe(0)
  })
})
