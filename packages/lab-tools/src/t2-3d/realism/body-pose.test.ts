import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { Quat } from '@proj-airi/qa-tools/t2-3d/metrics/types'

import { solveArmKey } from '@proj-airi/motion-driver-humanoid/performance'
import { analyticTrace } from '@proj-airi/qa-tools/t2-3d/metrics/test-trace'
import { Euler, Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { armAnglesFromSegments, armSegmentsFromAngles, poseChannel, poseFromTrace } from './body-pose'

const DEG = Math.PI / 180
const BONES: readonly MotionTraceBone[] = ['hips', 'spine', 'chest', 'neck', 'head', 'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand', 'leftUpperLeg', 'rightUpperLeg']

describe('armAnglesFromSegments', () => {
  it('inverts the performer arm rotation while abduction stays under 90 degrees', () => {
    for (const side of ['left', 'right'] as const) {
      for (const flex of [-40, 0, 35, 90, 130]) {
        for (const abduct of [-10, 0, 40, 85]) {
          for (const twist of [-60, 0, 45]) {
            for (const elbow of [10, 70, 140]) {
              const angles = { flex: flex * DEG, abduct: abduct * DEG, twist: twist * DEG, elbow: elbow * DEG }
              const { upper, forearm } = armSegmentsFromAngles(angles, side)
              const read = armAnglesFromSegments(upper, forearm, side)
              expect(read.flex).toBeCloseTo(angles.flex, 9)
              expect(read.abduct).toBeCloseTo(angles.abduct, 9)
              expect(read.twist).toBeCloseTo(angles.twist, 9)
              expect(read.elbow).toBeCloseTo(angles.elbow, 9)
            }
          }
        }
      }
    }
  })

  it('reads back the angles solveArmKey gives a hand target, and those angles reach the target', () => {
    const rig = { upperLength: 0.55, forearmLength: 0.45 }
    const keys = [
      { hand: [0.1, -0.6, 0.35], swivel: 0 },
      { hand: [0.3, -0.2, 0.5], swivel: 20 * DEG },
      { hand: [-0.15, 0.05, 0.45], swivel: -15 * DEG },
      { hand: [0.2, 0.4, 0.3], swivel: 40 * DEG },
    ] as const
    for (const side of ['left', 'right'] as const) {
      const sigma = side === 'left' ? 1 : -1
      for (const key of keys) {
        const solved = solveArmKey({ ...key, pron: 0, wflex: 0, wdev: 0 }, { side, ...rig })
        expect(solved).not.toBeNull()
        const { upper, forearm } = armSegmentsFromAngles(solved!, side)
        const hand = new Vector3(...upper).multiplyScalar(rig.upperLength).addScaledVector(new Vector3(...forearm), rig.forearmLength)
        expect(hand.x).toBeCloseTo(sigma * key.hand[0], 9)
        expect(hand.y).toBeCloseTo(key.hand[1], 9)
        expect(hand.z).toBeCloseTo(key.hand[2], 9)
        const read = armAnglesFromSegments(upper, forearm, side)
        expect(read.flex).toBeCloseTo(solved!.flex, 9)
        expect(read.abduct).toBeCloseTo(solved!.abduct, 9)
        expect(read.twist).toBeCloseTo(solved!.twist, 9)
        expect(read.elbow).toBeCloseTo(solved!.elbow, 9)
      }
    }
  })

  it('keeps the bend direction at 90 degrees of abduction, where flex is arbitrary', () => {
    for (const side of ['left', 'right'] as const) {
      const sigma = side === 'left' ? 1 : -1
      const angles = armAnglesFromSegments([sigma, 0, 0], [0, 1, 0], side)
      const { upper, forearm } = armSegmentsFromAngles(angles, side)
      expect(new Vector3(...upper).distanceTo(new Vector3(sigma, 0, 0))).toBeLessThan(1e-9)
      expect(new Vector3(...forearm).distanceTo(new Vector3(0, 1, 0))).toBeLessThan(1e-9)
    }
  })

  it('reports no twist for a straight arm', () => {
    expect(armAnglesFromSegments([0, -1, 0], [0, -1, 0], 'left').twist).toBeNaN()
  })
})

const quat = (q: Quaternion): Quat => [q.x, q.y, q.z, q.w]
/** World rotation taking a rest direction onto a target direction, by the shortest arc. */
const onto = (rest: Vector3, target: Vector3) => new Quaternion().setFromUnitVectors(rest.clone().normalize(), target.clone().normalize())

/**
 * The same physical body bound in two rest poses: arms hanging (an MMD-like A pose taken to the limit) or straight out
 * (a capture T pose). Each arm bone's world rotation turns its rest offset onto the posed segment, so the posed joint
 * positions are identical whichever rest the source used.
 */
function heldArmTrace(rest: 'hanging' | 'out', posed: { upper: Vector3, forearm: Vector3 }, body: Quaternion, leftClavicle = new Quaternion()) {
  const offsets: Record<string, [number, number, number]> = {
    hips: [0, 1, 0],
    spine: [0, 0.15, 0],
    chest: [0, 0.15, 0],
    neck: [0, 0.2, 0],
    head: [0, 0.1, 0],
    leftShoulder: [0.05, 0.18, 0],
    rightShoulder: [-0.05, 0.18, 0],
    leftUpperLeg: [0.1, -0.05, 0],
    rightUpperLeg: [-0.1, -0.05, 0],
  }
  for (const [side, sign] of [['left', 1], ['right', -1]] as const) {
    offsets[`${side}UpperArm`] = [sign * 0.1, 0, 0]
    offsets[`${side}LowerArm`] = rest === 'hanging' ? [0, -0.3, 0] : [sign * 0.3, 0, 0]
    offsets[`${side}Hand`] = rest === 'hanging' ? [0, -0.25, 0] : [sign * 0.25, 0, 0]
  }
  const world = (bone: MotionTraceBone): Quat => {
    const side = bone.startsWith('left') ? 'left' : 'right'
    const sign = side === 'left' ? 1 : -1
    const restDirection = rest === 'hanging' ? new Vector3(0, -1, 0) : new Vector3(sign, 0, 0)
    // The right arm mirrors the left's posed segments across the body's midline.
    const mirror = (v: Vector3) => new Vector3(sign * v.x, v.y, v.z)
    if (bone.endsWith('UpperArm'))
      return quat(body.clone().multiply(onto(restDirection, mirror(posed.upper))))
    if (bone.endsWith('LowerArm') || bone.endsWith('Hand'))
      return quat(body.clone().multiply(onto(restDirection, mirror(posed.forearm))))
    if (bone === 'leftShoulder')
      return quat(body.clone().multiply(leftClavicle))
    return quat(body)
  }
  const input = analyticTrace({ seconds: 0.1, bones: BONES, world })
  return { ...input, trace: { ...input.trace, rig: { ...input.trace.rig, restOffsets: BONES.map(b => offsets[b]) } } }
}

describe('poseFromTrace', () => {
  const angles = { flex: 50 * DEG, abduct: 25 * DEG, twist: 15 * DEG, elbow: 80 * DEG }
  const left = armSegmentsFromAngles(angles, 'left')
  const posed = { upper: new Vector3(...left.upper), forearm: new Vector3(...left.forearm) }

  it('reads the same arm channels whatever rest pose the source binds in', () => {
    for (const rest of ['hanging', 'out'] as const) {
      const track = poseFromTrace(heldArmTrace(rest, posed, new Quaternion()))
      for (const side of ['left', 'right'] as const) {
        expect(poseChannel(track, `${side}Flex`)[0]).toBeCloseTo(angles.flex, 5)
        expect(poseChannel(track, `${side}Abduct`)[0]).toBeCloseTo(angles.abduct, 5)
        expect(poseChannel(track, `${side}Twist`)[0]).toBeCloseTo(angles.twist, 5)
        expect(poseChannel(track, `${side}Elbow`)[0]).toBeCloseTo(angles.elbow, 5)
      }
    }
  })

  it('reads the arms in the chest frame, so a leaning body keeps its arm channels', () => {
    const body = new Quaternion().setFromEuler(new Euler(12 * DEG, 0, 0, 'YXZ'))
    const track = poseFromTrace(heldArmTrace('out', posed, body))
    expect(poseChannel(track, 'leftFlex')[0]).toBeCloseTo(angles.flex, 5)
    expect(poseChannel(track, 'rightElbow')[0]).toBeCloseTo(angles.elbow, 5)
    // The pelvis frame keeps only the facing, so the trunk reads the whole lean, forward positive.
    expect(poseChannel(track, 'trunkPitch')[0]).toBeCloseTo(12 * DEG, 5)
    expect(poseChannel(track, 'headPitch')[0]).toBeCloseTo(0, 5)
  })

  it('keeps the chest frame and the other arm still when one clavicle shrugs', () => {
    const shrug = new Quaternion().setFromEuler(new Euler(0, 0, 30 * DEG, 'YXZ'))
    const track = poseFromTrace(heldArmTrace('out', posed, new Quaternion(), shrug))
    expect(poseChannel(track, 'trunkRoll')[0]).toBeCloseTo(0, 5)
    expect(poseChannel(track, 'rightAbduct')[0]).toBeCloseTo(angles.abduct, 5)
    expect(poseChannel(track, 'leftAbduct')[0]).toBeCloseTo(angles.abduct, 5)
  })
})
