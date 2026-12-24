import { SecondarySolver } from '@proj-airi/motion-driver-humanoid/secondary-solver'
import { describe, expect, it } from 'vitest'

import { motionRecipe } from '../secondary-stress/motion'
import { buildRig, RIGS } from '../secondary-stress/rigs'
import { driveSolver } from '../secondary-stress/run'
import { SOLVER_METHODS } from '../solver-internals'
import { captureSolver, STAGES } from './instrument'
import { countWork, inputDigest, outputDigest, replayCapture } from './replay'
import { buildProfileReport, groupTables, SHARED } from './report'

const layered = buildRig(RIGS.find(rig => rig.id === 'layered-garment')!)

/** Drives the layered garment through a crouch at 60 Hz with every solver call captured. */
async function capture(instrument = false) {
  return captureSolver(async () => driveSolver(layered, motionRecipe('crouch', 2, 1), 60), outputDigest, inputDigest, { instrument })
}

/** A clock that advances one unit per read, so every interval is a count of the reads inside it. */
function countingClock() {
  let now = 0
  return () => now++
}

describe('secondary profile', () => {
  it('leaves the solver outputs bit-identical with the profiler and restores the class afterwards', async () => {
    const shipped = SOLVER_METHODS.map(method => Reflect.get(SecondarySolver.prototype, method))
    const plain = await capture()
    const timed = await capture(true)
    expect(timed.capture.outputs).toEqual(plain.capture.outputs)
    expect(timed.capture.substeps).toEqual(plain.capture.substeps)
    expect(timed.profile!.updates).toHaveLength(plain.capture.substeps.length)
    expect(SOLVER_METHODS.map(method => Reflect.get(SecondarySolver.prototype, method))).toEqual(shipped)

    const replayed = replayCapture(plain.capture)
    const profiled = replayCapture(plain.capture, { profile: true })
    expect(replayed.outputs).toEqual(plain.capture.outputs)
    expect(profiled.outputs).toEqual(plain.capture.outputs)
    expect(profiled.substeps).toEqual(plain.capture.substeps)
  })

  it('times the first update too when the solver steps before any other call', async () => {
    const { profile } = await captureSolver(async () => {
      const solver = new SecondarySolver(layered.rig)
      for (let k = 0; k < 3; k++)
        solver.step(1 / 60)
    }, outputDigest, inputDigest, { instrument: true })
    expect(profile!.updates).toHaveLength(3)
  })

  it('counts each clock interval once: the stages of an update add up to its whole step', async () => {
    const { capture: captured } = await capture()
    const result = replayCapture(captured, { profile: true, clock: countingClock() })
    const substep = STAGES.findIndex(stage => stage.id === 'integration')
    const search = STAGES.findIndex(stage => stage.id === 'search.colliders')
    result.stages!.forEach((update, k) => {
      // The step wrapper's own interval spans every read but its first.
      expect(update.ms.reduce((sum, value) => sum + value, 0)).toBe(result.clockReads![k] - 1)
      expect(update.calls[substep]).toBe(result.substeps[k])
      expect(update.calls[search]).toBe(result.substeps[k] > 0 ? 1 : 0)
    })
  })

  it('refuses a second solver inside one capture', async () => {
    const twice = captureSolver(async () => {
      driveSolver(layered, motionRecipe('control', null, 1), 60)
      driveSolver(layered, motionRecipe('control', null, 1), 60)
    }, outputDigest, inputDigest)
    await expect(twice).rejects.toThrow(/second secondary solver/)
  })

  it('keeps contact between the two garments shared and never gives it to one of them', async () => {
    const { capture: captured } = await capture()
    const work = countWork(captured)
    expect(work.outputs).toEqual(captured.outputs)
    const pairs = new Set(work.counts.flatMap(count => [...count.contactsByGroupPair.keys()]))
    expect(pairs.size).toBeGreaterThan(0)
    for (const pair of pairs) {
      const [a, b] = pair.split('|').map(Number)
      expect(a).not.toBe(b)
    }
    const tables = groupTables(layered.rig)
    expect(tables.has(SHARED)).toBe(false)
    expect([...tables.values()].reduce((sum, entry) => sum + entry.segments, 0)).toBe(layered.rig.segments.count)

    const off = replayCapture(captured)
    const on = replayCapture(captured, { profile: true })
    const report = buildProfileReport({
      capture: captured,
      groupLabels: new Map(),
      warmup: [],
      timed: [{ side: 'off', result: off }, { side: 'on', result: on }, { side: 'on', result: on }, { side: 'off', result: off }],
      counts: work.counts,
      checks: { replayMatchesLive: true, timedReplaysMatch: true, countsReplayMatches: true, solverRestored: true },
      clockReadNs: 30,
    })
    expect(report.categories.reduce((sum, category) => sum + (category.shareOfStep ?? 0), 0)).toBeCloseTo(1, 3)
    expect(report.groups.reduce((sum, group) => sum + group.colliderTests, 0)).toBe(work.counts.reduce((sum, count) => sum + count.activeCandidates * count.substeps, 0))
    expect(report.timeByGroup.measured).toBe(false)
  })
})
