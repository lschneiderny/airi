import { Bone, BufferAttribute, BufferGeometry, Quaternion, Skeleton, SkinnedMesh, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { parsePoseRecording, PoseRecorder } from '../pose-recording'
import { recordingPoint, RecordingSampler } from './sample'

const RUN = { source: { scenario: { id: 'test', class: 'walk' as const, seed: 1 }, gitSha: 'test', dirty: false }, assetSha256: null, hz: 60, scoredFrom: 0 }
const X = new Vector3(1, 0, 0)

function rig(): SkinnedMesh {
  const bones = ['center', 'arm'].map((name) => {
    const bone = new Bone()
    bone.name = name
    return bone
  })
  bones[0].add(bones[1])
  const geometry = new BufferGeometry()
  const morph = new BufferAttribute(new Float32Array(3), 3)
  morph.name = 'smile'
  geometry.morphAttributes.position = [morph]
  const mesh = new SkinnedMesh(geometry)
  mesh.add(bones[0])
  mesh.bind(new Skeleton(bones))
  return mesh
}

/** Three frames: the arm turns 0.2 then 0.4 rad about x, frame 2 stored with the opposite sign; centre, root and morph move linearly. */
function recording() {
  const mesh = rig()
  const [center, arm] = mesh.skeleton.bones
  const recorder = new PoseRecorder(mesh, { physicsOwned: [], afterPhysics: [] })
  for (let frame = 0; frame < 3; frame++) {
    mesh.position.x = frame
    mesh.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), 0.1 * frame)
    center.position.y = 2 * frame
    arm.quaternion.setFromAxisAngle(X, 0.2 * frame)
    // The same rotation with every component negated: an interpolation along the long arc would swing through 2π.
    if (frame === 2)
      arm.quaternion.set(-arm.quaternion.x, -arm.quaternion.y, -arm.quaternion.z, -arm.quaternion.w)
    recorder.posed()
    mesh.morphTargetInfluences![0] = frame / 2
    recorder.stepped()
  }
  const { header, data } = recorder.finish(RUN)
  return parsePoseRecording(JSON.parse(JSON.stringify(header)), data)
}

function angle(a: Quaternion, b: Quaternion) {
  const between = a.clone().conjugate().multiply(b)
  return 2 * Math.atan2(Math.hypot(between.x, between.y, between.z), Math.abs(between.w))
}

describe('recordingSampler', () => {
  it('interpolates translations and morphs linearly and rotations along the shortest arc', () => {
    const sampler = new RecordingSampler(recording())
    const mesh = rig()
    // Three quarters of the way from frame 1 to frame 2.
    sampler.apply(mesh, 1.75 / 60, 1.75 / 60)
    const [center, arm] = mesh.skeleton.bones
    expect(angle(arm.quaternion, new Quaternion().setFromAxisAngle(X, 0.35))).toBeLessThan(1e-6)
    expect(center.position.y).toBeCloseTo(3.5, 6)
    expect(mesh.morphTargetInfluences![0]).toBeCloseTo(0.875, 6)
    expect(mesh.position.x).toBeCloseTo(1.75, 6)
    expect(angle(mesh.quaternion, new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), 0.175))).toBeLessThan(1e-6)
  })

  it('takes the pose and the root from their own times, and moves the root by the offset', () => {
    const sampler = new RecordingSampler(recording())
    const mesh = rig()
    sampler.apply(mesh, 2 / 60, 0, 5)
    expect(angle(mesh.skeleton.bones[1].quaternion, new Quaternion().setFromAxisAngle(X, 0.4))).toBeLessThan(1e-6)
    expect(mesh.position.x).toBeCloseTo(5, 6)
  })

  it('holds the frame before a step until the step\'s own time', () => {
    const sampler = new RecordingSampler(recording(), [2])
    const mesh = rig()
    sampler.apply(mesh, 1.99 / 60, 1.99 / 60)
    expect(angle(mesh.skeleton.bones[1].quaternion, new Quaternion().setFromAxisAngle(X, 0.2))).toBeLessThan(1e-6)
    expect(mesh.skeleton.bones[0].position.y).toBeCloseTo(2, 6)
    sampler.apply(mesh, 2 / 60, 2 / 60)
    expect(angle(mesh.skeleton.bones[1].quaternion, new Quaternion().setFromAxisAngle(X, 0.4))).toBeLessThan(1e-6)
  })
})

describe('recordingPoint', () => {
  it('lands on a frame despite rounding in an accumulated clock, and refuses times outside the recording', () => {
    let clock = 0
    for (let k = 0; k < 720; k++)
      clock += 1 / 60
    expect(recordingPoint(clock, 60, 1000, new Set())).toEqual({ frame: 720, share: 0 })
    expect(recordingPoint(9 / 60, 60, 10, new Set())).toEqual({ frame: 9, share: 0 })
    expect(() => recordingPoint(-1, 60, 10, new Set())).toThrow(RangeError)
    expect(() => recordingPoint(1, 60, 10, new Set())).toThrow(RangeError)
  })
})
