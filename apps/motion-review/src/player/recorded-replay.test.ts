import type { SimulatedCapture } from '@proj-airi/qa-tools/t2-3d/simulated-capture'

import type { PlayerModel } from './motion-player'

import { parsePoseRecording, PoseRecorder } from '@proj-airi/qa-tools/t2-3d/pose-recording'
import { parseSimulatedCapture, SimulatedCaptureRecorder, SimulatedCaptureRefusal } from '@proj-airi/qa-tools/t2-3d/simulated-capture'
import { sealCapture } from '@proj-airi/qa-tools/t2-3d/simulated-capture-check'
import { Bone, BufferGeometry, Skeleton, SkinnedMesh, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { MotionPlayer } from './motion-player'

const HZ = 60
const FRAMES = 240
const WARMUP_FRAMES = 60
const [ARM, HAIR, ADJUST] = [0, 1, 2]
const X = new Vector3(1, 0, 0)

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

/**
 * A run whose hair follows the arm with lag, so each frame's hair depends on every frame before it, warm-up included:
 * a player that simulated again from a seek, or reset the hair, would show another pose. The bone solved after physics
 * follows the hair. Returns every bone's local rotation at the end of each frame, as the run left it.
 */
function capturedRun() {
  const mesh = rig()
  const { bones } = mesh.skeleton
  const poses = new PoseRecorder(mesh, { physicsOwned: [HAIR], afterPhysics: [ADJUST] })
  const capture = new SimulatedCaptureRecorder()
  const output: number[][] = []
  let hair = 0
  for (let frame = 0; frame < FRAMES; frame++) {
    const arm = Math.sin(frame / 7)
    bones[ARM].quaternion.setFromAxisAngle(X, arm)
    mesh.position.x = frame
    poses.posed()
    hair += 0.2 * (-arm - hair)
    bones[HAIR].quaternion.setFromAxisAngle(X, hair)
    bones[ADJUST].quaternion.setFromAxisAngle(X, -0.5 * hair)
    poses.stepped()
    capture.onFrame(frame, mesh)
    output.push(bones.flatMap(bone => bone.quaternion.toArray()))
  }
  const pose = poses.finish({ source: { scenario: { id: 'walk', class: 'walk', seed: 1 }, gitSha: null, dirty: null }, assetSha256: null, hz: HZ, scoredFrom: WARMUP_FRAMES / HZ })
  const simulated = sealCapture(capture.finish(mesh, {
    source: { scenario: { id: 'walk', class: 'walk', seed: 1 }, scenarioVersion: 1, seconds: 3, warmupSeconds: 1, recipe: {}, gitSha: null, dirty: null },
    solver: { backend: 'secondary', hangDegrees: 8 },
    assetSha256: null,
    pose: { sha256: 'a'.repeat(64), headerSha256: 'c'.repeat(64), performerSha256: 'b'.repeat(64) },
    hz: HZ,
    scoredFrom: WARMUP_FRAMES / HZ,
    capturedAt: '2026-12-13T10:00:00.000Z',
    omitted: [],
  }))
  return { recording: parsePoseRecording(pose.header, pose.data), capture: parseSimulatedCapture(simulated.header, simulated.data), output }
}

/** A model whose physics fails the test if it is asked anything: a recorded side simulates nothing. */
function model(): PlayerModel & { mesh: SkinnedMesh } {
  const refuse = () => {
    throw new Error('a recorded side asked physics')
  }
  return { mesh: rig(), physics: { reset: refuse, update: refuse } }
}

const rotations = (mesh: SkinnedMesh) => mesh.skeleton.bones.flatMap(bone => bone.quaternion.toArray())

function loaded(capture: SimulatedCapture, recording = capturedRun().recording) {
  const player = new MotionPlayer()
  const body = model()
  player.load(body, recording, undefined, { solver: 'recorded', capture })
  return { player, mesh: body.mesh }
}

describe('a recorded side', () => {
  const { recording, capture, output } = capturedRun()
  /** Every frame's rotations as continuous playback shows them, from the run's first frame on. */
  const played = (() => {
    const { player, mesh } = loaded(capture, recording)
    const shown = new Map<number, number[]>()
    for (let frame = 0; frame < FRAMES; frame++) {
      player.pose(frame / HZ)
      shown.set(frame, rotations(mesh))
    }
    return shown
  })()

  it('plays each frame as the run left it, warm-up included', () => {
    expect([...played.keys()].slice(0, 2)).toEqual([0, 1])
    for (const [frame, shown] of played) {
      shown.forEach((value, i) => expect(value).toBeCloseTo(output[frame][i], 6))
    }
  })

  it('shows the frame of a seek, a step back and a loop wrap as playing through to it shows it', () => {
    const { player, mesh } = loaded(capture, recording)
    // A seek forward, steps back, a wrap from the end to the start of a loop, and repeats of one time.
    // Frames before WARMUP_FRAMES are in the warm-up.
    const times = [200, 199, 198, 120, 180, 181, 182, 120, 121, 200, 200, 239, 30, 0, 59, 60, 150, 150]
    for (const frame of times) {
      player.pose(frame / HZ)
      expect(rotations(mesh)).toEqual(played.get(frame))
    }
  })

  it('refuses a capture of another run', () => {
    const short = capturedRun()
    const other = { ...short.capture, header: { ...short.capture.header, frames: FRAMES - 1 } }
    expect(() => loaded(other, recording)).toThrow(SimulatedCaptureRefusal)
  })
})
