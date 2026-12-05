import type { BodyTransform } from '@proj-airi/motion-driver-humanoid/performance'

import { BODY_CHANNELS, BodySkeleton, channelIndex } from '@proj-airi/motion-driver-humanoid/performance'
import { Matrix4, Quaternion, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { solveArmAngles } from './solve'

const DEG = Math.PI / 180
const v = (x: number, y: number, z: number) => ({ x, y, z })
const arm = (sigma: 1 | -1) => ({ shoulder: v(sigma * 1.2, 15, 0), clavicle: v(sigma * 0.2, 15.2, 0), upperArm: v(sigma * 1.4, -1.6, 0), forearm: v(sigma * 1.3, -1.5, 0.1), handLength: 0.8, fingers: 'full' as const, twist: true, restAbduct: 12 * DEG })
const foot = (sigma: 1 | -1) => ({ ankle: v(sigma, 1, 0), toe: null, heelBack: 0.3, toeBend: false, toeIk: false })
const skeleton = new BodySkeleton({ legLength: 9, hips: v(0, 11, 0), spineChain: [v(0, 11.5, 0), v(0, 12.5, 0), v(0, 13.5, 0)], spineParent: 'root', neck: v(0, 15.5, 0), head: v(0, 16.3, 0), eyes: null, arms: { left: arm(1), right: arm(-1) }, feet: { left: foot(1), right: foot(-1) }, legIk: true, legs: null, eyeYawLimit: 0.5, eyePitchLimit: 0.4 })

function rotation(frame: BodyTransform): Quaternion {
  return new Quaternion().setFromRotationMatrix(new Matrix4().set(frame[0], frame[1], frame[2], 0, frame[3], frame[4], frame[5], 0, frame[6], frame[7], frame[8], 0, 0, 0, 0, 1))
}

describe('solveArmAngles', () => {
  it('returns the angles the performer\'s forward kinematics posed the arm with', () => {
    let seed = 7
    const random = (min: number, max: number) => {
      seed = (seed * 16807) % 2147483647
      return (min + (max - min) * seed / 2147483647) * DEG
    }
    for (let trial = 0; trial < 40; trial++) {
      for (const side of ['left', 'right'] as const) {
        const channels = new Float64Array(BODY_CHANNELS.length)
        for (let c = 3; c < 15; c++)
          channels[c] = random(-8, 8)
        const expected = { flex: random(-30, 80), abduct: random(0, 60), twist: random(-40, 40), elbow: random(35, 120), pron: random(-60, 60), wflex: random(-40, 40), wdev: random(-15, 20) }
        const start = channelIndex(`${side}Flex`)
        Object.values(expected).forEach((angle, j) => channels[start + j] = angle)
        skeleton.update(channels)
        const pose = skeleton.arm(side, channels)
        const toChest = rotation(skeleton.frames.spine2).invert()
        const direction = (from: { x: number, y: number, z: number }, to: { x: number, y: number, z: number }) => new Vector3(to.x - from.x, to.y - from.y, to.z - from.z).normalize().applyQuaternion(toChest)
        const solved = solveArmAngles(side, direction(pose.shoulder, pose.elbow), direction(pose.elbow, pose.wrist), toChest.clone().multiply(rotation(pose.hand)))
        for (const key of Object.keys(expected) as (keyof typeof expected)[])
          expect(solved[key], `${side} ${key} trial ${trial}`).toBeCloseTo(expected[key], 5)
      }
    }
  })

  it('gives a straight arm\'s upper arm a share of the hand\'s roll', () => {
    const roll = 40 * DEG
    const hand = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), -roll)
    const solved = solveArmAngles('left', new Vector3(0, -1, 0), new Vector3(0, -1, 0), hand)
    expect(solved.elbow).toBeCloseTo(0, 6)
    expect(solved.twist + solved.pron).toBeCloseTo(roll, 6)
    expect(solved.twist).toBeCloseTo(0.35 * roll, 6)
  })
})
