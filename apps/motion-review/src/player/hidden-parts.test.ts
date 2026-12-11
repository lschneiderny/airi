import type { PoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'

import type { PlayerModel } from './motion-player'

import { parsePoseRecording, PoseRecorder } from '@proj-airi/qa-tools/t2-3d/pose-recording'
import { Bone, BufferGeometry, Quaternion, Skeleton, SkinnedMesh, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { MEAN_POSE_WIDTH, meanPose } from './mean-pose'
import { MotionPlayer } from './motion-player'

const HZ = 60
const FRAME = 1 / HZ
const FRAMES = 600
const NAMES = ['上半身', '首', '頭', '髪', '左目', '左腕'] as const
const [TRUNK, NECK, HEAD, HAIR, EYE, ARM] = [0, 1, 2, 3, 4, 5]
const X = new Vector3(1, 0, 0)
const Y = new Vector3(0, 1, 0)
/** The trunk's turn on a frame, in radians. Every frame has its own, so a pose says which frame it is. */
const TRUNK_STEP = 0.001
/** The turn fake physics gives the hair. */
const HAIR_TURN = 1.5

/** A trunk with an arm and a neck; on the neck a head, and on the head hair that physics owns and an eye the model solves after physics. */
function rig(): SkinnedMesh {
  const bones = NAMES.map((name) => {
    const bone = new Bone()
    bone.name = name
    return bone
  })
  bones[TRUNK].add(bones[NECK], bones[ARM])
  bones[NECK].add(bones[HEAD])
  bones[HEAD].add(bones[HAIR], bones[EYE])
  const mesh = new SkinnedMesh(new BufferGeometry())
  mesh.add(bones[TRUNK])
  mesh.bind(new Skeleton(bones))
  return mesh
}

/**
 * Ten seconds in which the trunk turns a little further on every frame, and the neck, the head, the eye and the arm
 * swing about x, `swing` radians to either side of `middle`.
 */
function record(middle: number, swing: number): PoseRecording {
  const mesh = rig()
  const { bones } = mesh.skeleton
  const recorder = new PoseRecorder(mesh, { physicsOwned: [HAIR], afterPhysics: [EYE] })
  for (let frame = 0; frame < FRAMES; frame++) {
    const turn = middle + swing * Math.sin(frame / 60 * 2 * Math.PI)
    bones[TRUNK].quaternion.setFromAxisAngle(Y, TRUNK_STEP * frame)
    for (const index of [NECK, HEAD, ARM])
      bones[index].quaternion.setFromAxisAngle(X, turn)
    recorder.posed()
    bones[EYE].quaternion.setFromAxisAngle(X, -turn)
    recorder.stepped()
  }
  const { header, data } = recorder.finish({ source: { scenario: { id: 'walk', class: 'walk', seed: 1 }, gitSha: null, dirty: null }, assetSha256: null, hz: HZ, scoredFrom: 0 })
  return parsePoseRecording(header, data)
}

/** The generated recording, and a reference that swings about another middle. */
const generated = record(0.5, 0.4)
const reference = record(-0.2, 0.1)

/** The recorded frame the trunk's turn belongs to. */
const frameOf = (bones: Bone[]) => Math.round(2 * Math.atan2(Math.abs(bones[TRUNK].quaternion.y), bones[TRUNK].quaternion.w) / TRUNK_STEP)
const aboutX = (radians: number) => new Quaternion().setFromAxisAngle(X, radians)
/** The angle between two rotations in radians. */
const apart = (a: Quaternion, b: Quaternion) => 2 * Math.acos(Math.min(1, Math.abs(a.dot(b))))

/** A side: a player on a model whose physics notes what it was asked, with the frame and the head's rotation then. */
function side(recording: PoseRecording, held?: Float32Array) {
  const mesh = rig()
  const { bones } = mesh.skeleton
  const log: ({ reset: number, head: Quaternion } | { update: number, head: Quaternion })[] = []
  const model: PlayerModel = {
    mesh,
    physics: {
      reset: () => log.push({ reset: frameOf(bones), head: bones[HEAD].quaternion.clone() }),
      update: () => {
        log.push({ update: frameOf(bones), head: bones[HEAD].quaternion.clone() })
        bones[HAIR].quaternion.setFromAxisAngle(X, HAIR_TURN)
      },
    },
  }
  const player = new MotionPlayer()
  player.load(model, recording, held)
  return {
    player,
    model,
    bones,
    /** What physics was asked since the last call. */
    asked: () => log.splice(0),
  }
}

describe('hidden body parts', () => {
  it('holds the head and neck bones of both sides on one pose while the rest of the body plays', () => {
    const held = meanPose(generated)
    const sides = [side(generated, held), side(reference, held)]

    for (const seconds of [3, 3 + FRAME, 3 + 2 * FRAME, 7.25]) {
      for (const { player, bones } of sides) {
        player.pose(seconds, ['head'])

        // The mean of the generated swing is its middle, on the reference side too.
        expect(apart(bones[NECK].quaternion, aboutX(0.5))).toBeLessThan(1e-4)
        expect(apart(bones[HEAD].quaternion, aboutX(0.5))).toBeLessThan(1e-4)
        expect(frameOf(bones)).toBe(Math.round(seconds * HZ))
      }
      // The arm is not hidden: each side shows its own recording's.
      expect(apart(sides[0].bones[ARM].quaternion, sides[1].bones[ARM].quaternion)).toBeGreaterThan(0.1)
    }
  })

  it('holds a bone the model solves after physics when its part is hidden', () => {
    const { player, bones } = side(generated)

    player.pose(3.25, ['head'])

    // The eye's recorded rotation is the head's, turned the other way.
    expect(apart(bones[EYE].quaternion, aboutX(-0.5))).toBeLessThan(1e-4)
  })

  it('leaves hair on a hidden head to physics', () => {
    const { player, bones } = side(generated)

    player.pose(3, ['head'])

    expect(apart(bones[HAIR].quaternion, aboutX(HAIR_TURN))).toBeLessThan(1e-6)
  })

  it('resets physics and replays two seconds when a part is hidden, with the part held from the reset on', () => {
    const { player, asked } = side(generated)
    player.pose(5)
    asked()

    player.pose(5, ['head'])

    const steps = asked()
    expect(steps.map(step => 'reset' in step ? { reset: step.reset } : { update: step.update })).toEqual([{ reset: 180 }, ...Array.from({ length: 121 }, (_, index) => ({ update: 180 + index }))])
    expect(Math.max(...steps.map(step => apart(step.head, aboutX(0.5))))).toBeLessThan(1e-4)
  })

  it('plays on without a reset while the hidden parts stay the same', () => {
    const { player, asked } = side(generated)
    player.pose(5, ['head', 'left-arm'])
    asked()

    player.pose(5 + FRAME, ['left-arm', 'head'])
    player.pose(5 + FRAME, ['left-arm', 'head'])

    expect(asked().map(step => 'update' in step && step.update)).toEqual([301])
  })

  it('resets again when a part is shown, and plays its recorded motion from then on', () => {
    const { player, bones, asked } = side(generated)
    player.pose(5, ['head', 'left-arm'])
    asked()

    player.pose(5 + FRAME, ['left-arm'])

    expect(asked()[0]).toMatchObject({ reset: 181 })
    const recorded = aboutX(0.5 + 0.4 * Math.sin(301 / 60 * 2 * Math.PI))
    expect(apart(bones[HEAD].quaternion, recorded)).toBeLessThan(1e-4)
    expect(apart(bones[ARM].quaternion, aboutX(0.5))).toBeLessThan(1e-4)
  })

  it('shows every part again after a new load', () => {
    const { player, model, bones } = side(generated)
    player.pose(5, ['head'])

    player.load(model, generated)
    player.pose(5.25)

    expect(apart(bones[HEAD].quaternion, aboutX(0.9))).toBeLessThan(1e-4)
  })

  it('refuses a held pose of another skeleton', () => {
    expect(() => side(generated, new Float32Array(3 * MEAN_POSE_WIDTH))).toThrow('not the same rig')
  })
})
