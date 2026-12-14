import type { SkinnedMesh } from 'three'

import process from 'node:process'

import { createHash } from 'node:crypto'

import { parsePoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'
import { loadHeadlessMMD } from '@proj-airi/qa-tools/t2-3d/runner/loader'
import { runMotion3dScenario } from '@proj-airi/qa-tools/t2-3d/runner/run'
import { motion3dScenarios } from '@proj-airi/qa-tools/t2-3d/scenarios'
import { parseSimulatedCapture, SimulatedCaptureRecorder } from '@proj-airi/qa-tools/t2-3d/simulated-capture'
import { sealCapture } from '@proj-airi/qa-tools/t2-3d/simulated-capture-check'
import { describe, expect, it } from 'vitest'

import { MotionPlayer } from './motion-player'

const model = process.env.AIRI_QA_MMD_MODEL
const walk = motion3dScenarios.find(scenario => scenario.id === 'walk')
const WARMUP_SECONDS = 2
const SECONDS = 4

/** The mesh's own pose and every bone's local rotation and position, as float32: what a frame draws. */
function skeletonOf(mesh: SkinnedMesh): Float32Array {
  const { bones } = mesh.skeleton
  const values = new Float32Array(7 + bones.length * 7)
  mesh.quaternion.toArray(values, 0)
  mesh.position.toArray(values, 4)
  bones.forEach((bone, index) => {
    bone.quaternion.toArray(values, 7 + index * 7)
    bone.position.toArray(values, 7 + index * 7 + 4)
  })
  return values
}

function run(onFrame: (frame: number, mesh: SkinnedMesh) => void) {
  if (!model || !walk)
    throw new Error('AIRI_QA_MMD_MODEL and the walk scenario are required')
  return runMotion3dScenario({
    model,
    scenario: walk,
    seed: 1,
    seconds: SECONDS,
    warmupSeconds: WARMUP_SECONDS,
    acts: 'on',
    git: { gitSha: 'test', dirty: false },
    signal: new AbortController().signal,
    solver: 'secondary',
    hangDegrees: 0,
    recordPose: true,
    onFrame,
  })
}

describe.runIf(model)('a recorded replay of a real rig', () => {
  it('leaves the run as it is, and replays its final skeleton exactly through seeks, steps back and loops', async () => {
    // Every frame's whole skeleton after the pipeline step, as the run left it.
    const truth: Float32Array[] = []
    const plain = createHash('sha256')
    const withoutCapture = await run((_, mesh) => plain.update(skeletonOf(mesh)))
    const capture = new SimulatedCaptureRecorder()
    const captured = await run((frame, mesh) => {
      truth.push(skeletonOf(mesh))
      capture.onFrame(frame, mesh)
    })

    // The capture only reads: the trace, the pose recording and every bone of every frame are the same without it.
    const blocks = (trace: typeof captured.trace) => JSON.stringify([trace.rot, trace.root, trace.channels])
    expect(blocks(captured.trace)).toEqual(blocks(withoutCapture.trace))
    expect(captured.pose?.data).toEqual(withoutCapture.pose?.data)
    const watched = createHash('sha256')
    truth.forEach(values => watched.update(values))
    expect(watched.digest('hex')).toEqual(plain.digest('hex'))

    if (!captured.pose)
      throw new Error('the run recorded no pose')
    const recording = parsePoseRecording(captured.pose.header, captured.pose.data)
    const loaded = await loadHeadlessMMD(model!)
    try {
      const { mesh } = loaded.mmd
      const simulated = sealCapture(capture.finish(mesh, {
        source: { scenario: { id: 'walk', class: 'walk', seed: 1 }, scenarioVersion: walk!.version, seconds: SECONDS, warmupSeconds: WARMUP_SECONDS, recipe: {}, gitSha: 'test', dirty: false },
        solver: { backend: 'secondary', hangDegrees: 0 },
        assetSha256: recording.header.rig.assetSha256,
        pose: { sha256: 'a'.repeat(64), headerSha256: 'c'.repeat(64), performerSha256: 'b'.repeat(64) },
        hz: recording.header.hz,
        scoredFrom: recording.header.scoredFrom,
        capturedAt: new Date().toISOString(),
        omitted: [],
      }))
      const backend = { solver: 'recorded' as const, capture: parseSimulatedCapture(simulated.header, simulated.data) }

      // The active interval: the second of scored frames in which the captured bones turn the most.
      const owned = recording.header.rig.physicsOwned
      const turn = (frame: number) => owned.reduce((sum, index) => {
        const at = 7 + index * 7
        return sum + Math.abs(truth[frame][at] - truth[frame - 1][at]) + Math.abs(truth[frame][at + 1] - truth[frame - 1][at + 1]) + Math.abs(truth[frame][at + 2] - truth[frame - 1][at + 2])
      }, 0)
      const warmup = WARMUP_SECONDS * 60
      let from = warmup + 1
      let best = -1
      for (let start = warmup + 1; start + 60 <= truth.length; start += 6) {
        let sum = 0
        for (let frame = start; frame < start + 60; frame++)
          sum += turn(frame)
        if (sum > best)
          [best, from] = [sum, start]
      }
      const to = from + 60

      // A model without physics: the replay must ask none.
      const player = new MotionPlayer()
      player.load({ mesh }, recording, undefined, backend)
      const played = new Map<number, Float32Array>()
      for (let frame = from; frame < to; frame++) {
        player.pose(frame / 60)
        played.set(frame, skeletonOf(mesh))
      }
      let largest = 0
      for (const [frame, values] of played) {
        values.forEach((value, i) => {
          largest = Math.max(largest, Math.abs(value - truth[frame][i]))
        })
      }
      // The run's own float32 values, put back as they were.
      expect(largest).toBe(0)

      // Direct seeks, single steps back, a loop wrap from its end to its start, repeats, and a seek out of the interval and back.
      const order = [to - 1, from + 30, from + 29, from + 28, to - 1, from, from + 1, from + 1, to - 2, from + 45, warmup, from + 10]
      for (const frame of order) {
        player.pose(frame / 60)
        expect(skeletonOf(mesh)).toEqual(played.get(frame) ?? truth[frame])
      }
      console.info(JSON.stringify({ activeInterval: { fromSeconds: (from - warmup) / 60, toSeconds: (to - warmup) / 60, frames: to - from }, physicsOwned: owned.length, bones: mesh.skeleton.bones.length, largestDifference: largest, seeks: order.length }))
    }
    finally {
      loaded.dispose()
    }
  }, 300_000)
})
