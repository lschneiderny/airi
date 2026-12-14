import type { Level, MotionKind } from './motion'

import { createHash } from 'node:crypto'
import { performance } from 'node:perf_hooks'

import { SECONDARY_MAX_SUBSTEPS, SECONDARY_SUBSTEP } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import { GRAVITY, LEVELS, MOTION_KINDS, motionRecipe } from './motion'
import { buildRig, RIGS, withoutColliderPairs } from './rigs'
import { compareRates, compareReference, driveSolver, PENETRATION_SHARE, readRun, SETTLE_SHARE } from './run'

export const REPORT_NAME = 'motion3d-secondary-stress'
export const REPORT_VERSION = 1
export const DEFAULT_RATES = [30, 60, 144] as const
/** The rate every other rate is compared with at common times. */
const BASELINE_HZ = 60

/** The deliberate fault: the solver's rig loses every sample-to-collider pair while the readings still watch them. */
export const FAULTS = ['drop-collider-pairs'] as const
export type Fault = typeof FAULTS[number]

export interface StressCase {
  id: string
  rig: string
  kind: MotionKind
  level: Level | null
}

/** Every rig with a still control and each movement at each level. */
export function allCases(): StressCase[] {
  return RIGS.flatMap(rig => [
    { id: `${rig.id}/control`, rig: rig.id, kind: 'control' as const, level: null },
    ...MOTION_KINDS.flatMap(kind => LEVELS.map(level => ({ id: `${rig.id}/${kind}/${level}`, rig: rig.id, kind, level }))),
  ])
}

export interface StressOptions {
  seed: number
  rates: readonly number[]
  /** Case ids or rig ids; empty runs every case. */
  only?: readonly string[]
  fault?: Fault
}

const LIMITATIONS = [
  'Synthetic rigs only. They isolate one physical arrangement each; they say nothing about the seven imported MMD rigs, mesh skinning, surface morphs, frame cost or how the textured character looks, which the secondary motion quality milestone measures separately.',
  'Chains have no joint limit, spring, allowance, bend limit or carried sample, so those solver paths are not exercised.',
  'The body is rigid apart from a crouch, which leans the torso about the hips and pitches the thighs: arms and head never move relative to the torso.',
  'The solver\'s state after an update sits at its last substep, up to one substep (4.2 ms) before the update time when the rate does not divide 240 Hz. Readings compare that state with the inputs the solver interpolated for the same time. The app applies the solver\'s swing to the skeleton of the update time, which this does not model.',
  'Movements are continuous. Cuts, seeks, teleports, pauses and stalls belong to the rate and transition replay, not here.',
  'Penetration is read at update times only. Contact that a sample enters and leaves between updates is the physics-reference tool\'s between-step sweep.',
  'Readings are diagnostics. The episode and settle levels mark moments to inspect and are not acceptance limits.',
] as const

export function digestOf(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

/**
 * Runs the chosen cases through the public secondary solver at each rate and reads them. The report body is a pure
 * function of the options and the build; `timings` are wall-clock and stay outside the digest.
 */
export function buildStressReport(options: StressOptions) {
  const rates = [...new Set(options.rates)].sort((a, b) => a - b)
  if (rates.length === 0 || rates.some(hz => !Number.isFinite(hz) || hz <= 0))
    throw new Error('rates must be positive numbers of updates per second')
  if (!Number.isInteger(options.seed) || options.seed < 0)
    throw new Error('seed must be a whole number of at least 0')
  const known = allCases()
  const only = options.only ?? []
  const unknown = only.filter(id => !known.some(c => c.id === id || c.rig === id))
  if (unknown.length > 0)
    throw new Error(`unknown case or rig ${unknown.join(', ')}; list them with --list`)
  const chosen = known.filter(c => only.length === 0 || only.includes(c.id) || only.includes(c.rig))
  const timings: Record<string, Record<string, number>> = {}
  const built = new Map(RIGS.map(spec => [spec.id, buildRig(spec)]))
  const cases = chosen.map((stressCase) => {
    const rig = built.get(stressCase.rig)!
    const recipe = motionRecipe(stressCase.kind, stressCase.level, options.seed)
    const solverRig = options.fault === 'drop-collider-pairs' ? withoutColliderPairs(rig.rig) : rig.rig
    const caseTimings: Record<string, number> = {}
    const runs = rates.map((hz) => {
      const started = performance.now()
      const run = driveSolver(rig, recipe, hz, solverRig)
      const reading = readRun(rig, recipe, run)
      caseTimings[`${hz}Hz`] = performance.now() - started
      return { run, reading }
    })
    const baseline = runs.find(({ run }) => run.hz === BASELINE_HZ)
    let reference: ReturnType<typeof compareReference> | { supported: false, gaps: string[] }
    if (options.fault) {
      reference = { supported: false, gaps: ['not run with a fault: the reference would model the intended pairs, not the faulted rig'] }
    }
    else {
      const started = performance.now()
      reference = compareReference(rig, recipe, runs)
      if (reference.supported)
        caseTimings.reference = performance.now() - started
    }
    timings[stressCase.id] = caseTimings
    return {
      id: stressCase.id,
      rig: stressCase.rig,
      kind: stressCase.kind,
      level: stressCase.level,
      replay: `pnpm lab:motion3d secondary-stress --case ${stressCase.id} --seed ${options.seed} --rates ${rates.join(',')}${options.fault ? ` --fault ${options.fault}` : ''}`,
      recipe,
      byRate: runs.map(({ run, reading }) => {
        const { tipOffsets: _tipOffsets, ...rest } = reading
        return {
          hz: run.hz,
          ...rest,
          againstBaseline: baseline && run !== baseline.run ? compareRates(rig, run, reading, baseline.run, baseline.reading) : null,
        }
      }),
      reference,
    }
  })
  const body = {
    report: REPORT_NAME,
    version: REPORT_VERSION,
    seed: options.seed,
    fault: options.fault ?? null,
    units: {
      length: 'model units (MMD); the body stands about 20 units tall with its hips at the origin',
      time: 'seconds',
      angle: 'radians in states; degrees where a field says so',
      speed: 'model units per second',
      share: 'a fraction of the named length or radius',
    },
    settings: {
      solver: {
        api: '@proj-airi/motion-driver-humanoid/secondary-solver SecondarySolver: write basePosition, sampleBase and collider ends for the update\'s time, then reset (first update) or step(1 / hz)',
        substep: SECONDARY_SUBSTEP,
        maxSubsteps: SECONDARY_MAX_SUBSTEPS,
        gravity: [0, -GRAVITY, 0],
      },
      rates,
      baselineHz: BASELINE_HZ,
      rateComparison: 'each rate against the baseline at every update time both share, where their inputs are identical',
      readingTimes: 'the time of the solver\'s state, its last substep; at 30 and 60 Hz this is the update time',
      input: 'each rate receives the prescribed motion evaluated exactly at its own update times; the solver interpolates straight between updates, and inputChordError reports how far that strays from the prescribed motion at the substep times',
      penetrationShare: PENETRATION_SHARE,
      settleShare: SETTLE_SHARE,
      levelsMeaning: 'diagnostic: an episode is a run of consecutive states in which one watched pair overlaps by more than penetrationShare of the sample radius; settling is every tip within settleShare of its chain length of its carried rest',
    },
    rigs: RIGS.filter(spec => cases.some(c => c.rig === spec.id)).map((spec) => {
      const rig = built.get(spec.id)!
      return {
        id: spec.id,
        part: spec.part,
        intent: spec.intent,
        damping: spec.damping,
        particles: rig.rig.particleCount,
        bones: rig.rig.segments.count,
        links: rig.rig.links.count,
        samples: rig.samples.length,
        colliders: spec.colliders.map(({ id, kind, radius, attach }) => ({ id, kind, radius, attach })),
        watchedPairs: rig.pairs.length,
        reference: rig.referenceGaps.length === 0 ? { supported: true } : { supported: false, gaps: rig.referenceGaps },
      }
    }),
    cases,
    limitations: LIMITATIONS,
  }
  return { report: { ...body, digest: digestOf(body) }, timings }
}

export type StressReport = ReturnType<typeof buildStressReport>['report']
