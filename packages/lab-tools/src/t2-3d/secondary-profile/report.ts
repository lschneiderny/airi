import type { SecondaryRig } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import type { SolverCapture, StageCategory } from './instrument'
import type { ReplayResult, WorkCounts } from './replay'

import { createHash } from 'node:crypto'

import { mean, median } from '@proj-airi/qa-tools/t2-3d/metrics/math'

import { quantile } from '../fingers/features'
import { STAGES } from './instrument'
import { rigDigest } from './replay'

export const PROFILE_REPORT_NAME = 'motion3d-secondary-profile'
export const PROFILE_REPORT_VERSION = 1

/** A particle or table entry the sample groups do not place: no sample sits on it. */
export const UNASSIGNED = -1
/** A table entry whose two ends lie in different joint groups. */
export const SHARED = -2

export interface TimedReplay {
  readonly side: 'off' | 'on'
  readonly result: ReplayResult
}

export interface ProfileChecks {
  /** The untimed solver, fed the captured calls, reproduced the live run's outputs at every update. */
  readonly replayMatchesLive: boolean
  /** Every timed replay, with and without the profiler, reproduced the live run's outputs and substeps at every update. */
  readonly timedReplaysMatch: boolean
  /** The counting replay reproduced them as well. */
  readonly countsReplayMatches: boolean
  /** The class's methods were the shipped ones after profiling, and no instance kept a wrapper. */
  readonly solverRestored: boolean
}

const us = (ms: number) => ms * 1000
const round = (value: number, digits = 3) => Number.isFinite(value) ? Number(value.toFixed(digits)) : null

function distribution(values: readonly number[]) {
  return {
    mean: round(mean(values)),
    median: round(median(values)),
    p95: round(quantile(values, 0.95)),
    max: round(values.reduce((largest, value) => Math.max(largest, value), Number.NEGATIVE_INFINITY)),
  }
}

/** Per particle, the joint group of the samples on it, `UNASSIGNED` when none, `SHARED` when samples of two groups are. */
export function particleGroups(rig: SecondaryRig): Int32Array {
  const groups = new Int32Array(rig.particleCount).fill(UNASSIGNED)
  const { samples } = rig
  for (let s = 0; s < samples.count; s++) {
    for (const particle of [samples.a[s], samples.b[s]]) {
      if (rig.inverseMass[particle] === 0)
        continue
      const group = samples.group[s]
      groups[particle] = groups[particle] === UNASSIGNED || groups[particle] === group ? group : SHARED
    }
  }
  return groups
}

const pairGroup = (a: number, b: number) => a === UNASSIGNED || b === UNASSIGNED ? UNASSIGNED : a === b ? a : SHARED

/**
 * What the rig's tables hold per joint group: the work each substep repeats for it. Segments and bend limits go to the
 * group of the particle they move; links to the group both ends share. Work on particles no sample sits on stays
 * unassigned, and links across two groups stay shared, never split.
 */
export function groupTables(rig: SecondaryRig) {
  const particle = particleGroups(rig)
  const tally = new Map<number, { samples: number, segments: number, links: number, bends: number }>()
  const entry = (group: number) => {
    let found = tally.get(group)
    if (!found)
      tally.set(group, found = { samples: 0, segments: 0, links: 0, bends: 0 })
    return found
  }
  for (let s = 0; s < rig.samples.count; s++)
    entry(rig.samples.group[s]).samples++
  for (let s = 0; s < rig.segments.count; s++)
    entry(particle[rig.segments.to[s]]).segments++
  for (let l = 0; l < rig.links.count; l++)
    entry(pairGroup(particle[rig.links.a[l]], particle[rig.links.b[l]])).links++
  for (let k = 0; k < rig.bends.count; k++)
    entry(particle[rig.bends.b[k]]).bends++
  return tally
}

export interface ProfileReportInput {
  readonly capture: SolverCapture
  /** A readable name per joint group, from the bones it swings. */
  readonly groupLabels: ReadonlyMap<number, string>
  readonly warmup: readonly TimedReplay[]
  readonly timed: readonly TimedReplay[]
  readonly counts: readonly WorkCounts[]
  readonly checks: ProfileChecks
  /** One clock read's cost, nanoseconds, measured in this process. */
  readonly clockReadNs: number
}

/**
 * Builds the report from a capture, its timed replays and its counting replay. Times read only updates that ran a
 * substep; a step that only carries time does no solver work, and the report counts those apart.
 */
export function buildProfileReport(input: ProfileReportInput) {
  const { capture, timed, counts } = input
  const working = capture.substeps.flatMap((taken, k) => taken > 0 ? [k] : [])
  const pick = (values: ArrayLike<number>) => working.map(k => values[k])
  const off = timed.filter(entry => entry.side === 'off')
  const on = timed.filter(entry => entry.side === 'on')
  const sideSummary = (entries: readonly TimedReplay[]) => {
    const repeats = entries.map((entry) => {
      const step = pick(entry.result.stepMs).map(us)
      return { totalMs: round(step.reduce((sum, value) => sum + value, 0) / 1000), ...distribution(step) }
    })
    const totals = repeats.map(repeat => repeat.totalMs ?? Number.NaN)
    const totalMean = mean(totals)
    return {
      repeats,
      medianTotalMs: round(median(totals)),
      totalSpreadMs: { min: round(Math.min(...totals)), max: round(Math.max(...totals)) },
      /** Standard deviation of the repeats' totals over their mean. */
      totalCv: round(Math.sqrt(mean(totals.map(total => (total - totalMean) ** 2))) / totalMean, 4),
      perUpdate: distribution(entries.flatMap(entry => pick(entry.result.stepMs).map(us))),
    }
  }
  const offSummary = sideSummary(off)
  const onSummary = sideSummary(on)

  // Stages, pooled over every profiled repeat.
  const stageUs = STAGES.map((_stage, index) => on.flatMap(entry => working.map(k => us(entry.result.stages![k].ms[index]))))
  const stageCalls = STAGES.map((_stage, index) => mean(on.flatMap(entry => working.map(k => entry.result.stages![k].calls[index]))))
  const stageTotal = stageUs.reduce((sum, values) => sum + mean(values), 0)
  const stages = STAGES.map((stage, index) => ({
    id: stage.id,
    category: stage.category,
    description: stage.description,
    ...distribution(stageUs[index]),
    shareOfStep: round(mean(stageUs[index]) / stageTotal, 4),
    callsPerUpdate: round(stageCalls[index], 3),
    perRepeatMeanUs: on.map(entry => round(mean(working.map(k => us(entry.result.stages![k].ms[index]))))),
  }))
  const categories = [...new Set(STAGES.map(stage => stage.category))].map((category: StageCategory) => {
    const members = STAGES.flatMap((stage, index) => stage.category === category ? [index] : [])
    const meanUs = members.reduce((sum, index) => sum + mean(stageUs[index]), 0)
    return { category, stages: members.map(index => STAGES[index].id), meanUs: round(meanUs), shareOfStep: round(meanUs / stageTotal, 4) }
  })
  // Time the outside timer saw that no stage holds: the wrapper's entry and exit around `step`.
  const outside = on.flatMap(entry => working.map(k => us(entry.result.stepMs[k]) - STAGES.reduce((sum, _stage, index) => sum + us(entry.result.stages![k].ms[index]), 0)))
  const clockReads = mean(on.flatMap(entry => working.map(k => entry.result.clockReads![k])))

  // Work counts over the same updates.
  const workingCounts = working.map(k => counts[k])
  const rig = capture.rig
  const candidateTests = workingCounts.map(count => count.activeCandidates * count.substeps)
  const contactTests = workingCounts.map(count => count.contactPairs * count.substeps)
  const tables = groupTables(rig)
  const candidatesByGroup = new Map<number, number>()
  const contactsByPair = new Map<string, number>()
  for (const count of workingCounts) {
    count.candidatesByGroup.forEach((value, group) => candidatesByGroup.set(group, (candidatesByGroup.get(group) ?? 0) + value * count.substeps))
    count.contactsByGroupPair.forEach((value, pair) => contactsByPair.set(pair, (contactsByPair.get(pair) ?? 0) + value * count.substeps))
  }
  const totalCandidateTests = candidateTests.reduce((sum, value) => sum + value, 0)
  const totalContactTests = contactTests.reduce((sum, value) => sum + value, 0)
  const label = (group: number) => group === UNASSIGNED ? 'unassigned' : group === SHARED ? 'shared' : input.groupLabels.get(group) ?? `group ${group}`
  const groups = [...tables.keys()].sort((a, b) => a - b).map((group) => {
    const own = tables.get(group)!
    const contactsWith = [...contactsByPair].filter(([pair]) => pair.split('|').map(Number).includes(group))
    return {
      group: group === UNASSIGNED ? 'unassigned' : group === SHARED ? 'shared' : group,
      label: label(group),
      tables: own,
      colliderTests: candidatesByGroup.get(group) ?? 0,
      colliderTestShare: round((candidatesByGroup.get(group) ?? 0) / (totalCandidateTests || 1), 4),
      /** Contact tests with samples of another group, shared by both groups and counted whole in each. */
      sharedContactTests: contactsWith.reduce((sum, [, value]) => sum + value, 0),
    }
  })

  return {
    kind: PROFILE_REPORT_NAME,
    version: PROFILE_REPORT_VERSION,
    units: {
      time: 'microseconds of wall time per update that ran at least one substep',
      counts: 'operations, summed over every substep of the updates that ran one',
      note: 'Every distribution gives mean, median, p95 and max in its section\'s unit: time under step, stages, categories and observer; counts under work and groups. Work counts tally loop iterations and are not measured time. Time is measured per stage only.',
    },
    rig: {
      digest: rigDigest(rig),
      particles: rig.particleCount,
      dynamicParticles: rig.inverseMass.filter(value => value > 0).length,
      segments: rig.segments.count,
      links: rig.links.count,
      bends: rig.bends.count,
      samples: rig.samples.count,
      colliders: rig.colliders.count,
      candidateEntries: rig.samples.candidates.length,
      jointGroups: new Set(rig.samples.group).size,
    },
    samples: {
      /** A digest of every captured update's input digest, output digest and substep count: equal across invocations that fed the solver the same run. */
      captureDigest: createHash('sha256').update(JSON.stringify([capture.inputDigests, capture.outputs, capture.substeps])).digest('hex'),
      updates: capture.substeps.length,
      workingUpdates: working.length,
      zeroSubstepUpdates: capture.substeps.length - working.length,
      substeps: capture.substeps.reduce((sum, value) => sum + value, 0),
      warmupReplays: input.warmup.map(entry => entry.side),
      timedReplays: timed.map(entry => entry.side),
    },
    checks: input.checks,
    step: { off: offSummary, on: onSummary },
    observer: {
      /** Median whole-replay time with the profiler over the median without, minus one. */
      overheadShare: round((onSummary.medianTotalMs ?? Number.NaN) / (offSummary.medianTotalMs ?? Number.NaN) - 1, 4),
      overheadUsPerUpdate: round(((onSummary.medianTotalMs ?? Number.NaN) - (offSummary.medianTotalMs ?? Number.NaN)) * 1000 / working.length),
      clockReadsPerUpdate: round(clockReads, 1),
      clockReadNs: round(input.clockReadNs, 1),
      clockCostUsPerUpdate: round(clockReads * input.clockReadNs / 1000),
      outsideStagesUs: distribution(outside),
    },
    stages,
    categories,
    work: {
      substepsPerUpdate: distribution(workingCounts.map(count => count.substeps)),
      colliderTestsPerUpdate: distribution(candidateTests),
      contactTestsPerUpdate: distribution(contactTests),
      activeCandidatesPerSubstep: distribution(workingCounts.map(count => count.activeCandidates)),
      contactPairsPerSubstep: distribution(workingCounts.map(count => count.contactPairs)),
      totalColliderTests: totalCandidateTests,
      totalContactTests,
    },
    groups,
    contactsByGroupPair: [...contactsByPair].sort(([a], [b]) => a.localeCompare(b)).map(([pair, tests]) => {
      const [a, b] = pair.split('|').map(Number)
      return { groups: [label(a), label(b)], tests }
    }),
    timeByGroup: {
      measured: false,
      reason: 'Each stage runs one loop over every sample, segment or pair of the rig, so a group\'s share of the time is not measured. Groups carry work counts only.',
    },
  }
}

export type ProfileReport = ReturnType<typeof buildProfileReport>

/** Raw per-update times, microseconds, for every timed replay, kept beside the report for independent checks. */
export function rawTimings(input: ProfileReportInput) {
  const working = input.capture.substeps.flatMap((taken, k) => taken > 0 ? [k] : [])
  return {
    kind: `${PROFILE_REPORT_NAME}-raw`,
    version: PROFILE_REPORT_VERSION,
    units: 'microseconds',
    workingUpdates: working,
    substeps: input.capture.substeps,
    stages: STAGES.map(stage => stage.id),
    replays: [...input.warmup.map(entry => ({ ...entry, warmup: true })), ...input.timed.map(entry => ({ ...entry, warmup: false }))].map(({ side, result, warmup }) => ({
      side,
      warmup,
      stepUs: Array.from(result.stepMs, ms => round(us(ms))),
      stageUs: result.stages ? STAGES.map((_stage, index) => result.stages!.map(update => round(us(update.ms[index])))) : null,
    })),
  }
}
