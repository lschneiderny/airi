import type { PoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'

import type { PlayerModel } from './motion-player'

import { parsePoseRecording, PoseRecorder } from '@proj-airi/qa-tools/t2-3d/pose-recording'
import { Bone, BufferGeometry, Skeleton, SkinnedMesh, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { MotionPlayer } from './motion-player'

const HZ = 60
const FRAME = 1 / HZ
const FRAMES = 600
const [ARM, HAIR, ADJUST] = [0, 1, 2]
const X = new Vector3(1, 0, 0)
/** The arm's turn on a frame, in radians. Every frame has its own, so a pose says which frame it is. */
const ARM_STEP = 0.001
/** The turn fake physics gives the hair, which no recorded frame holds. */
const HAIR_TURN = 1.5

/** An arm, a hair bone that physics owns, and a bone the model solves after physics, in a chain under the mesh. */
function rig(): SkinnedMesh {
  const bones = ['arm', 'hair', 'adjust'].map((name) => {
    const bone = new Bone()
    bone.name = name
    return bone
  })
  bones[ARM].add(bones[HAIR])
  bones[HAIR].add(bones[ADJUST])
  const mesh = new SkinnedMesh(new BufferGeometry())
  mesh.add(bones[ARM])
  mesh.bind(new Skeleton(bones))
  return mesh
}

/** Ten seconds in which the mesh walks along x and the arm turns a little further on every frame. */
function record(): PoseRecording {
  const mesh = rig()
  const { bones } = mesh.skeleton
  const recorder = new PoseRecorder(mesh, { physicsOwned: [HAIR], afterPhysics: [ADJUST] })
  for (let frame = 0; frame < FRAMES; frame++) {
    mesh.position.x = frame
    bones[ARM].quaternion.setFromAxisAngle(X, ARM_STEP * frame)
    recorder.posed()
    bones[ADJUST].quaternion.setFromAxisAngle(X, -ARM_STEP * frame)
    recorder.stepped()
  }
  const { header, data } = recorder.finish({ source: { scenario: { id: 'walk', class: 'walk', seed: 1 }, gitSha: null, dirty: null }, assetSha256: null, hz: HZ, scoredFrom: 0 })
  return parsePoseRecording(header, data)
}

/** The recorded frame a bone's turn about x belongs to. */
const frameOf = (bone: Bone) => Math.round(2 * Math.atan2(Math.abs(bone.quaternion.x), bone.quaternion.w) / ARM_STEP)

/** A model whose physics notes what it was asked and which recorded frame the arm held at that moment. */
function model() {
  const mesh = rig()
  const { bones } = mesh.skeleton
  const log: ({ reset: number } | { update: number, deltaSeconds: number })[] = []
  const playerModel: PlayerModel = {
    mesh,
    physics: {
      reset: () => log.push({ reset: frameOf(bones[ARM]) }),
      update: (deltaSeconds) => {
        log.push({ update: frameOf(bones[ARM]), deltaSeconds })
        bones[HAIR].quaternion.setFromAxisAngle(X, HAIR_TURN)
      },
    },
  }
  return {
    playerModel,
    mesh,
    bones,
    /** What physics was asked since the last call. */
    asked: () => log.splice(0),
  }
}

function loaded() {
  const player = new MotionPlayer()
  const body = model()
  player.load(body.playerModel, record())
  return { player, ...body }
}

const updates = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, index) => ({ update: from + index, deltaSeconds: FRAME }))

describe('motion player', () => {
  it('shows the recorded pose of a time: the mesh, the posed bones, and the bones solved after physics', () => {
    const { player, mesh, bones } = loaded()

    player.pose(5 + 0.6 * FRAME)

    expect(mesh.position.x).toBe(300)
    expect(frameOf(bones[ARM])).toBe(300)
    expect(frameOf(bones[ADJUST])).toBe(300)
    expect(bones[ADJUST].quaternion.x).toBeLessThan(0)
    // The hair is physics's: the recording does not move it.
    expect(bones[HAIR].quaternion.x).toBeCloseTo(Math.sin(HAIR_TURN / 2))
  })

  it('resets physics on the first pose and replays the two seconds before it', () => {
    const { player, asked } = loaded()

    player.pose(5)

    expect(asked()).toEqual([{ reset: 180 }, ...updates(180, 300)])
  })

  it('plays on from one time to the next with one physics step of the time between them', () => {
    const { player, asked } = loaded()
    player.pose(5)
    asked()

    player.pose(5 + FRAME)
    player.pose(5 + 1.25 * FRAME)

    const steps = asked()
    expect(steps.map(step => 'update' in step && step.update)).toEqual([301, 301])
    expect(steps.map(step => 'update' in step && step.deltaSeconds)).toEqual([expect.closeTo(FRAME), expect.closeTo(0.25 * FRAME)])
  })

  it('leaves physics alone while the time stands still', () => {
    const { player, asked } = loaded()
    player.pose(5)
    asked()

    player.pose(5)

    expect(asked()).toEqual([])
  })

  it('resets and replays on a jump back, as a loop wrap is', () => {
    const { player, asked, bones } = loaded()
    player.pose(8)
    asked()

    player.pose(4)

    expect(asked()).toEqual([{ reset: 120 }, ...updates(120, 240)])
    expect(frameOf(bones[ARM])).toBe(240)
  })

  it('puts the bones physics owns back at rest before the reset of a jump', () => {
    const { player, playerModel, bones } = loaded()
    player.pose(5)
    expect(bones[HAIR].quaternion.x).not.toBe(0)
    let hairTurnAtReset: number | undefined
    playerModel.physics!.reset = () => hairTurnAtReset = bones[HAIR].quaternion.x

    player.pose(2)

    expect(hairTurnAtReset).toBe(0)
  })

  it('resets and replays on a jump forward', () => {
    const { player, asked } = loaded()
    player.pose(3)
    asked()

    player.pose(3.5)

    expect(asked()).toEqual([{ reset: 90 }, ...updates(90, 210)])
  })

  it('holds the first frame for the part of the replay the recording does not have', () => {
    const { player, asked } = loaded()

    player.pose(0.5)

    const steps = asked()
    expect(steps).toHaveLength(1 + 121)
    expect(steps[0]).toEqual({ reset: 0 })
    expect(steps.slice(1, 92)).toEqual(Array.from({ length: 91 }, () => ({ update: 0, deltaSeconds: FRAME })))
    expect(steps.slice(92)).toEqual(updates(1, 30))
  })

  it('simulates at most two physics steps for one late frame', () => {
    const { player, asked } = loaded()
    player.pose(5)
    asked()

    player.pose(5.05)

    expect(asked()).toEqual([{ update: 303, deltaSeconds: 2 / 65 }])
  })

  it('shows the last frame for a time after the recording', () => {
    const { player, bones } = loaded()

    player.pose(60)

    expect(frameOf(bones[ARM])).toBe(FRAMES - 1)
  })

  it('treats the first pose after a load as a jump, also at the time shown before', () => {
    const { player, playerModel, asked } = loaded()
    player.pose(5)
    asked()

    player.load(playerModel, record())
    player.pose(5)

    expect(asked()).toEqual([{ reset: 180 }, ...updates(180, 300)])
  })

  it('plays a model without physics', () => {
    const player = new MotionPlayer()
    const mesh = rig()
    player.load({ mesh }, record())

    player.pose(2)

    expect(frameOf(mesh.skeleton.bones[ARM])).toBe(120)
  })
})
