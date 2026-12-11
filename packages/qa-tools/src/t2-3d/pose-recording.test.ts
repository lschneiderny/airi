import { Bone, BufferAttribute, BufferGeometry, Quaternion, Skeleton, SkinnedMesh, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { performerSha256 } from './performer-digest'
import { applyPoseAfterPhysics, applyPoseFrame, parsePoseRecording, PoseRecorder, PoseRecordingRefusal } from './pose-recording'

const NAMES = ['center', 'still', 'arm', 'hair', 'adjust']
const [CENTER, STILL, ARM, HAIR, ADJUST] = [0, 1, 2, 3, 4]
const RIG = { physicsOwned: [HAIR], afterPhysics: [ADJUST] }
const RUN = { source: { scenario: { id: 'test', class: 'idle' as const, seed: 1 }, gitSha: 'test', dirty: false }, assetSha256: null, hz: 60, scoredFrom: 0 }
const FRAMES = 4

/** Five bones in a chain under the mesh, with two morphs; `still` rests turned, so its base is not the identity. */
function rig(): SkinnedMesh {
  const bones = NAMES.map((name) => {
    const bone = new Bone()
    bone.name = name
    return bone
  })
  bones.forEach((bone, index) => index > 0 && bones[index - 1].add(bone))
  bones[STILL].quaternion.setFromAxisAngle(new Vector3(0, 0, 1), 0.3)
  const geometry = new BufferGeometry()
  geometry.morphAttributes.position = ['smile', 'blink'].map((name) => {
    const morph = new BufferAttribute(new Float32Array(3), 3)
    morph.name = name
    return morph
  })
  const mesh = new SkinnedMesh(geometry)
  mesh.add(bones[CENTER])
  mesh.bind(new Skeleton(bones))
  return mesh
}

/** The angle between two rotations, whatever their length: a recorded rotation is a float32 and not exactly a unit quaternion. */
function angle(a: Quaternion, b: Quaternion): number {
  const between = a.clone().conjugate().multiply(b)
  return 2 * Math.atan2(Math.hypot(between.x, between.y, between.z), Math.abs(between.w))
}

const turn = (frame: number) => new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), 0.1 * frame)

/**
 * A run of four frames: she walks from frame 0, her arm turns from frame 2, physics turns her hair, and `adjust` is solved
 * after physics. `physics` changes what the physics step does, and `arm` how far the performer turns her arm.
 */
function record({ physics = 5, arm = 0 } = {}) {
  const mesh = rig()
  const { bones } = mesh.skeleton
  const recorder = new PoseRecorder(mesh, RIG)
  for (let frame = 0; frame < FRAMES; frame++) {
    mesh.position.x = frame
    bones[CENTER].position.y = 0.5 * frame
    if (frame >= 2)
      bones[ARM].quaternion.copy(turn(frame + arm))
    bones[ADJUST].quaternion.identity()
    recorder.posed()
    bones[HAIR].quaternion.copy(turn(frame + physics))
    bones[ADJUST].quaternion.copy(turn(-frame * physics / 5))
    if (mesh.morphTargetInfluences)
      mesh.morphTargetInfluences[1] = frame === 3 ? 1 : 0
    recorder.stepped()
  }
  return recorder.finish(RUN)
}

describe('pose recording', () => {
  it('gives a track only to what moves, and none to a physics-owned bone', () => {
    const { header, data } = record()

    expect(header.frames).toBe(FRAMES)
    expect(header.rig.bones).toEqual(NAMES)
    expect(header.rig.morphs).toEqual(['smile', 'blink'])
    expect(header.rig.physicsOwned).toEqual([HAIR])
    expect(header.tracks).toEqual({ rotation: [ARM], translation: [CENTER], afterPhysics: [ADJUST], morph: [1] })
    // The base of five bones and two morphs, then four frames of the mesh, one rotation, one position, one rotation and one weight.
    expect(data.byteLength).toBe((5 * 7 + 2 + FRAMES * (7 + 4 + 3 + 4 + 1)) * 4)
  })

  it('sets another copy of the rig to each recorded frame, and leaves a physics-owned bone alone', () => {
    const { header, data } = record()
    const recording = parsePoseRecording(JSON.parse(JSON.stringify(header)), data)
    const mesh = rig()
    const { bones } = mesh.skeleton
    const held = turn(9)

    for (let frame = 0; frame < FRAMES; frame++) {
      // The pose another frame or another recording left behind.
      for (const bone of bones)
        bone.quaternion.copy(held)
      mesh.morphTargetInfluences?.fill(0.5)
      applyPoseFrame(recording, frame, mesh)

      expect(mesh.position.x).toBe(frame)
      expect(bones[CENTER].position.y).toBe(0.5 * frame)
      expect(angle(bones[STILL].quaternion, new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 0.3))).toBeLessThan(1e-6)
      expect(angle(bones[ARM].quaternion, frame >= 2 ? turn(frame) : new Quaternion())).toBeLessThan(1e-6)
      expect(bones[HAIR].quaternion.equals(held)).toBe(true)
      expect(angle(bones[ADJUST].quaternion, new Quaternion())).toBeLessThan(1e-6)
      expect(mesh.morphTargetInfluences).toEqual([0, frame === 3 ? 1 : 0])

      applyPoseAfterPhysics(recording, frame, mesh)

      expect(angle(bones[ADJUST].quaternion, turn(-frame))).toBeLessThan(1e-6)
    }
  })

  it('refuses a float block of another length, a frame outside the recording, and another rig', () => {
    const { header, data } = record()
    const recording = parsePoseRecording(header, data)
    const other = rig()
    other.morphTargetInfluences?.pop()

    expect(() => parsePoseRecording(header, data.subarray(4))).toThrow(PoseRecordingRefusal)
    expect(() => parsePoseRecording({ ...header, version: 2 }, data)).toThrow(PoseRecordingRefusal)
    expect(() => applyPoseFrame(recording, FRAMES, rig())).toThrow(PoseRecordingRefusal)
    expect(() => applyPoseFrame(recording, 0, other)).toThrow(PoseRecordingRefusal)
  })

  it('gives one performer digest whatever physics did, and another when the performer moves differently', () => {
    const digest = (run: ReturnType<typeof record>) => performerSha256(parsePoseRecording(run.header, run.data))

    expect(digest(record({ physics: 9 }))).toBe(digest(record()))
    expect(digest(record({ arm: 0.5 }))).not.toBe(digest(record()))
  })
})
