import process from 'node:process'

import { SECONDARY_MAX_SUBSTEPS } from '@proj-airi/motion-driver-humanoid/secondary-solver'
import { expect, it } from 'vitest'

import { parsePoseRecording } from '../pose-recording'
import { runMotion3dScenario } from '../runner/run'
import { motion3dScenarios } from '../scenarios'
import { planReplay, withoutTeleport } from './plan'
import { ReplayInputReference, replayRecording } from './replay'
import { commonSamples, inputGap, RELOCATION_TOLERANCE, relocationDifference } from './report'

const WARMUP = 1

it.runIf(process.env.AIRI_QA_MMD_MODEL)('replays a walk through the real service: repeatably, a direct stall in eight capped substeps, a wrap reset by the mixer\'s own loop', async () => {
  const model = process.env.AIRI_QA_MMD_MODEL
  if (!model)
    throw new Error('AIRI_QA_MMD_MODEL is required')
  const scenario = motion3dScenarios.find(candidate => candidate.id === 'walk')
  if (!scenario)
    throw new Error('no walk scenario')
  const { pose } = await runMotion3dScenario({ model, scenario, seed: 1, seconds: 8, warmupSeconds: WARMUP, acts: 'on', git: { gitSha: 'test', dirty: false }, signal: new AbortController().signal, recordPose: true, solver: 'secondary' })
  if (!pose)
    throw new Error('the run returned no pose recording')
  const recording = parsePoseRecording(JSON.parse(JSON.stringify(pose.header)), pose.data)

  const stallPlan = planReplay('stall-direct', 30, WARMUP)
  const stall = await replayRecording({ model, recording, plan: stallPlan })
  const again = await replayRecording({ model, recording, plan: stallPlan })
  expect(again.digest).toBe(stall.digest)
  const z = stallPlan.zeroUpdate
  expect(stall.updates.delta[z]).toBe(0.1)
  expect(stall.updates.advance[z]).toBe(0.1)
  expect(stall.updates.substeps[z]).toBe(SECONDARY_MAX_SUBSTEPS)
  expect(stall.updates.reset[z]).toBe(false)
  // Every later update gets its own interval, as the pipeline caps it, and never more.
  for (let k = z + 1; k < stall.updates.wall.length; k++)
    expect(stall.updates.delta[k]).toBeLessThanOrEqual(stall.updates.interval[k])

  const wrapPlan = planReplay('wrap', 30, WARMUP)
  const wrap = await replayRecording({ model, recording, plan: wrapPlan })
  // Only the event's update resets: the replay asked for nothing, so the mixer's loop did.
  expect(wrap.updates.reset.flatMap((reset, k) => reset ? [k] : [])).toEqual([wrapPlan.eventUpdate])
  expect(wrap.inputs.reset).not.toBeNull()

  // The window starts a lead before the first common sample and holds every simulated bone's rotation.
  expect(wrap.window.first).toBeLessThanOrEqual(commonSamples(wrap.updates.wall, wrapPlan)[0].update!)
  expect(wrap.window.rotations.length).toBe((wrap.updates.wall.length - wrap.window.first) * wrap.simulatedBones.length * 4)

  // A teleport without its reset sweeps the simulated points across the distance: its output leaves the same plan's
  // replay without the teleport, which a rigid relocation would match.
  const sweptPlan = planReplay('teleport-no-reset', 30, WARMUP)
  const swept = await replayRecording({ model, recording, plan: sweptPlan })
  const control = await replayRecording({ model, recording, plan: withoutTeleport(sweptPlan) })
  expect(relocationDifference(swept, control)[0]).toBeGreaterThan(RELOCATION_TOLERANCE)
  expect(swept.carryBreak).toBeNull()
  expect(stall.carryBreak).toBeNull()

  const reference = await ReplayInputReference.load(model, recording, [], { colliders: stall.colliderBones, anchors: stall.anchorBones })
  try {
    const exact = { root: 0, position: 0, degrees: expect.closeTo(0, 9) }
    expect(inputGap(stall.inputs.zero, reference.inputsAt(stallPlan.destination.pose, stallPlan.destination.root))).toEqual(exact)
    expect(inputGap(stall.inputs.before!, reference.inputsAt(stallPlan.before!.pose, stallPlan.before!.pose))).toEqual(exact)
    expect(inputGap(wrap.inputs.reset!, reference.inputsAt(wrapPlan.destination.pose, wrapPlan.destination.root))).toEqual(exact)
  }
  finally {
    reference.dispose()
  }
}, 300_000)
