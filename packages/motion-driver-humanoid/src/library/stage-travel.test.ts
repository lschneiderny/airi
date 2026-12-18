import type { LibraryBone, MotionLibrary, Vec3 } from '@proj-airi/motion-library'

import { LIBRARY_BONES, loadMotionLibrary, multiply, REST_HIPS_HEIGHT, rotate, solveWorld } from '@proj-airi/motion-library'
import { beforeAll, describe, expect, it } from 'vitest'

import { yawQuat } from './math'
import { createLibraryPerformer } from './performer'
import { buildLibraryRig, createRigSolver } from './rig'
import { createStageTravel } from './stage-travel'

let library: MotionLibrary

beforeAll(async () => {
  library = await loadMotionLibrary()
})

const DT = 1 / 60

/** The reference body at twice its size, so model units and leg lengths differ. */
function bigRig() {
  const joints: Partial<Record<LibraryBone, Vec3>> = {}
  for (const [bone, at] of Object.entries(solveWorld([0, REST_HIPS_HEIGHT, 0], {}).position) as [LibraryBone, Vec3][])
    joints[bone] = [at[0] * 2, at[1] * 2, at[2] * 2]
  return buildLibraryRig({ joints })
}

describe('stage travel', () => {
  it('walks to a goal in model units, then turns to face the viewer and rests', () => {
    const rig = bigRig()
    const travel = createStageTravel({ library, rig, seed: 1, start: { x: 0, yaw: Math.PI / 2 } })
    const goalX = 4 * rig.legLength
    const modes = new Set<string>()
    let last
    for (let index = 0; index < 900; index++) {
      last = travel.step(DT, { act: null }, { goal: index < 480 ? { x: goalX, urgency: 0.5 } : null, facing: 0 })
      modes.add(last.mode)
    }
    expect(modes).toEqual(new Set(['idle', 'starting', 'walking', 'stopping', 'turning']))
    expect(last!.mode).toBe('idle')
    expect(Math.abs(last!.root.x - goalX)).toBeLessThan(0.3 * rig.legLength)
    expect(Math.abs(last!.root.yaw)).toBeLessThan((20 * Math.PI) / 180)
    expect(travel.root).toEqual(last!.root)
  })

  it('takes the root out of the pose exactly: root and pose together make the solver world pose', () => {
    const rig = bigRig()
    const travel = createStageTravel({ library, rig, seed: 3 })
    // The same performer and solver, stepped alongside, give the world pose.
    const performer = createLibraryPerformer({ library, seed: 3, start: { x: 0, z: 0, yaw: 0, restPhase: 0 } })
    const solver = createRigSolver(rig)
    for (let index = 0; index < 240; index++) {
      const frame = travel.step(DT, { act: null }, { goal: { x: -3 * rig.legLength, urgency: 0.5 }, facing: null })
      const world = solver.solve(performer.step(DT, { goal: { x: -3, z: 0, urgency: 0.5 }, act: null }).pose, DT).pose
      const turn = yawQuat(frame.root.yaw)
      const hips = rotate(turn, [frame.pose.hips[0], 0, frame.pose.hips[2]])
      expect(hips[0] + frame.root.x).toBeCloseTo(world.hips[0], 6)
      expect(hips[2] + frame.root.z).toBeCloseTo(world.hips[2], 6)
      expect(frame.pose.hips[1]).toBeCloseTo(world.hips[1], 6)
      for (const bone of LIBRARY_BONES) {
        const rotation = world.rotations[bone]
        if (rotation)
          multiply(turn, frame.pose.rotations[bone]!).forEach((value, axis) => expect(value).toBeCloseTo(rotation[axis]!, 9))
      }
    }
  })

  it('places her somewhere new and holds a rig that cannot walk where it stands', () => {
    const rig = bigRig()
    const travel = createStageTravel({ library, rig, seed: 1 })
    travel.place(5, 0.3)
    expect(travel.root).toEqual({ x: 5, z: 0, yaw: 0.3 })
    const frame = travel.step(DT, { act: null }, { goal: null, facing: null })
    expect(frame.root.x).toBeCloseTo(5, 1)

    const lame = buildLibraryRig({ joints: { ...Object.fromEntries(Object.entries(solveWorld([0, REST_HIPS_HEIGHT, 0], {}).position)), leftLowerLeg: undefined } })
    expect(lame.travel.available).toBe(false)
    const still = createStageTravel({ library, rig: lame, seed: 1 })
    for (let index = 0; index < 120; index++)
      expect(still.step(DT, { act: null }, { goal: { x: 4, urgency: 0.5 }, facing: null }).mode).toBe('idle')
  })
})
