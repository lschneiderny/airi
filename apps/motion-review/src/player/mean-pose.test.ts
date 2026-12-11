import type { PoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'

import { parsePoseRecording, PoseRecorder } from '@proj-airi/qa-tools/t2-3d/pose-recording'
import { Bone, BufferGeometry, Quaternion, Skeleton, SkinnedMesh, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { MEAN_POSE_WIDTH, meanPose } from './mean-pose'

const HZ = 60
const [SWING, STILL, HAIR, ADJUST] = [0, 1, 2, 3]
const X = new Vector3(1, 0, 0)
const Y = new Vector3(0, 1, 0)

/**
 * Records `frames` frames of a four-bone rig: `pose` sets the bones before physics and `solve` the bone the model
 * solves after physics. `STILL` holds one pose, and `HAIR` is physics's.
 */
function record(frames: number, scoredFrom: number, pose: (bones: Bone[], frame: number) => void, solve: (bones: Bone[], frame: number) => void = () => {}): PoseRecording {
  const bones = Array.from({ length: 4 }, () => new Bone())
  const mesh = new SkinnedMesh(new BufferGeometry())
  mesh.add(...bones)
  mesh.bind(new Skeleton(bones))
  bones[STILL].quaternion.setFromAxisAngle(Y, 0.4)
  bones[STILL].position.set(0, 2, 0)
  const recorder = new PoseRecorder(mesh, { physicsOwned: [HAIR], afterPhysics: [ADJUST] })
  for (let frame = 0; frame < frames; frame++) {
    pose(bones, frame)
    recorder.posed()
    solve(bones, frame)
    recorder.stepped()
  }
  const { header, data } = recorder.finish({ source: { scenario: { id: 'walk', class: 'walk', seed: 1 }, gitSha: null, dirty: null }, assetSha256: null, hz: HZ, scoredFrom })
  return parsePoseRecording(header, data)
}

const rotation = (mean: Float32Array, bone: number) => new Quaternion().fromArray(mean, bone * MEAN_POSE_WIDTH)
const position = (mean: Float32Array, bone: number) => [...mean.subarray(bone * MEAN_POSE_WIDTH + 4, bone * MEAN_POSE_WIDTH + 7)]
/** The angle between two rotations in radians, whatever the signs of their quaternions. */
const apart = (a: Quaternion, b: Quaternion) => 2 * Math.acos(Math.min(1, Math.abs(a.dot(b))))

describe('mean pose', () => {
  it('takes the middle of a swing as a bone\'s mean rotation, and the mean of its positions', () => {
    // A swing about x between 0.1 and 0.9 rad, over whole cycles.
    const recording = record(240, 0, (bones, frame) => {
      bones[SWING].quaternion.setFromAxisAngle(X, 0.5 + 0.4 * Math.sin(frame / 60 * 2 * Math.PI))
      bones[SWING].position.set(frame % 2 === 0 ? 1 : 3, 0, 0)
    })

    const mean = meanPose(recording)

    expect(apart(rotation(mean, SWING), new Quaternion().setFromAxisAngle(X, 0.5))).toBeLessThan(1e-4)
    expect(position(mean, SWING)).toEqual([2, 0, 0])
  })

  it('counts a quaternion and its negative as the one rotation they are', () => {
    // Every second frame holds the same rotation with all four signs turned. A plain mean of the numbers would be zero.
    const recording = record(120, 0, (bones, frame) => {
      const quaternion = bones[SWING].quaternion.setFromAxisAngle(X, 0.6)
      if (frame % 2 === 1)
        quaternion.set(-quaternion.x, -quaternion.y, -quaternion.z, -quaternion.w)
    })

    expect(apart(rotation(meanPose(recording), SWING), new Quaternion().setFromAxisAngle(X, 0.6))).toBeLessThan(1e-4)
  })

  it('gives a bone that never moves the pose it holds', () => {
    const mean = meanPose(record(30, 0, (bones, frame) => bones[SWING].quaternion.setFromAxisAngle(X, 0.01 * frame)))

    expect(apart(rotation(mean, STILL), new Quaternion().setFromAxisAngle(Y, 0.4))).toBeLessThan(1e-6)
    expect(position(mean, STILL)).toEqual([0, 2, 0])
  })

  it('reads the scored frames only', () => {
    // One second of warm-up at 1.2 rad, then the scored part at 0.2 rad.
    const recording = record(180, 1, (bones, frame) => bones[SWING].quaternion.setFromAxisAngle(X, frame < 60 ? 1.2 : 0.2))

    expect(apart(rotation(meanPose(recording), SWING), new Quaternion().setFromAxisAngle(X, 0.2))).toBeLessThan(1e-4)
  })

  it('counts a bone the model solves after physics with its solved rotation', () => {
    const recording = record(60, 0, bones => bones[ADJUST].quaternion.identity(), bones => bones[ADJUST].quaternion.setFromAxisAngle(X, 0.3))

    expect(apart(rotation(meanPose(recording), ADJUST), new Quaternion().setFromAxisAngle(X, 0.3))).toBeLessThan(1e-4)
  })
})
