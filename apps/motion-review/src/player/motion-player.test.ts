import type { PoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'

import type { PlayerModel } from './motion-player'

import { parsePoseRecording, PoseRecorder } from '@proj-airi/qa-tools/t2-3d/pose-recording'
import { Bone, BufferGeometry, Skeleton, SkinnedMesh, Vector3 } from 'three'
import { describe, expect, expectTypeOf, it } from 'vitest'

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

/**
 * A model whose physics notes what it was asked and which recorded frame the arm held at that moment. A step turns the
 * hair, as real physics would move it; a reset leaves it where it is.
 */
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

/**
 * What physics is asked on a jump from the pose of frame `from` to that of frame `to`: a reset before the model moves,
 * a reset after, and one fixed step, which moves nothing because the reset holds every body for it.
 */
const jump = (from: number, to: number) => [{ reset: from }, { reset: to }, { update: to, deltaSeconds: 1 / 65 }]

describe('motion player', () => {
  expectTypeOf<keyof MotionPlayer>().toEqualTypeOf<'load' | 'pose'>()

  it('shows the recorded pose of a time: the mesh, the posed bones, and the bones solved after physics', () => {
    const { player, mesh, bones } = loaded()

    player.pose(5 + 0.6 * FRAME)

    expect(mesh.position.x).toBe(300)
    expect(frameOf(bones[ARM])).toBe(300)
    expect(frameOf(bones[ADJUST])).toBe(300)
    expect(bones[ADJUST].quaternion.x).toBeLessThan(0)
  })

  it('moves the physics bodies onto the first pose with one step, and replays nothing', () => {
    const { player, asked } = loaded()

    player.pose(5)

    expect(asked()).toEqual(jump(0, 300))
  })

  it('plays on from one time to the next with one physics step of the time between them', () => {
    const { player, asked, bones } = loaded()
    player.pose(5)
    asked()

    player.pose(5 + FRAME)
    player.pose(5 + 1.25 * FRAME)

    const steps = asked()
    expect(steps.map(step => 'update' in step && step.update)).toEqual([301, 301])
    expect(steps.map(step => 'update' in step && step.deltaSeconds)).toEqual([expect.closeTo(FRAME), expect.closeTo(0.25 * FRAME)])
    // The hair is physics's: the recording does not move it.
    expect(bones[HAIR].quaternion.x).toBeCloseTo(Math.sin(HAIR_TURN / 2))
  })

  it('leaves physics alone while the time stands still', () => {
    const { player, asked } = loaded()
    player.pose(5)
    asked()

    player.pose(5)

    expect(asked()).toEqual([])
  })

  it('shows the pose of a seek at once: the bodies move onto it, and physics simulates nothing before it', () => {
    const { player, asked, bones, mesh } = loaded()
    player.pose(3)
    asked()

    player.pose(3.5)

    expect(asked()).toEqual(jump(180, 210))
    expect(frameOf(bones[ARM])).toBe(210)
    expect(frameOf(bones[ADJUST])).toBe(210)
    expect(mesh.position.x).toBe(210)
  })

  it('plays through a loop wrap without a replay: the pose of the loop start, then one step for each frame', () => {
    const { player, asked, bones } = loaded()
    player.pose(8 - FRAME)
    player.pose(8)
    asked()

    player.pose(4)
    player.pose(4 + FRAME)

    expect(asked()).toEqual([...jump(480, 240), { update: 241, deltaSeconds: expect.closeTo(FRAME) }])
    expect(frameOf(bones[ARM])).toBe(241)
  })

  it('keeps hair and cloth as they hang through a jump, and does not put them back at rest', () => {
    const { player, playerModel, bones } = loaded()
    player.pose(5)
    player.pose(5 + FRAME)
    const hung = bones[HAIR].quaternion.clone()
    expect(hung.x).not.toBe(0)
    const hairAtResets: number[] = []
    playerModel.physics!.reset = () => hairAtResets.push(bones[HAIR].quaternion.x)

    player.pose(2)

    expect(hairAtResets).toEqual([hung.x, hung.x])
    expect(bones[HAIR].quaternion.equals(hung)).toBe(true)
  })

  it('simulates at most two physics steps for one late frame', () => {
    const { player, asked } = loaded()
    player.pose(5)
    asked()

    player.pose(5.05)

    expect(asked()).toEqual([{ update: 303, deltaSeconds: 2 / 65 }])
  })

  it('gives the secondary solver a late frame whole, since it caps its own substeps', () => {
    const player = new MotionPlayer()
    const { playerModel, asked } = model()
    player.load(playerModel, record(), undefined, { solver: 'secondary', hangDegrees: 8 })
    player.pose(5)
    asked()

    player.pose(5.05)

    expect(asked()).toEqual([{ update: 303, deltaSeconds: expect.closeTo(0.05) }])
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

    expect(asked()).toEqual(jump(300, 300))
  })

  it('plays a model without physics', () => {
    const player = new MotionPlayer()
    const mesh = rig()
    player.load({ mesh }, record())

    player.pose(2)

    expect(frameOf(mesh.skeleton.bones[ARM])).toBe(120)
  })
})
