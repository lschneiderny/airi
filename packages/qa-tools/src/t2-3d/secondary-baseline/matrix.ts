import type { ClearanceModel } from '../clearance/results'

import { isDeepStrictEqual } from 'node:util'

/**
 * The #331 matrix: what the secondary motion baseline and every later comparison run on each rig. Each case is one
 * native 60 Hz `qa:motion3d run` with the secondary report, then one replay of its pre-physics recording at 30, 60 and
 * 144 Hz over the whole scored span with the deformed mesh read on every update. The walk of seed 1 also replays every
 * transition recipe.
 */
export const BASELINE_RUNTIME = 'd1483838d'

/** The gate rigs of #209, by the labels a list gives them. */
export const BASELINE_RIGS = ['vivian', 'chisa', 'ellen', 'aemeath', 'carlotta', 'elysia', 'aha'] as const

/** The #315 bones whose turn past their limit each run tracks; a rig without one lists it as missing. */
export const TRACKED_BONES = ['左袖_1_4', 'Q_0_12', '右D_17_1', '左Sleeve_10'] as const

export const WARMUP_SECONDS = 10

export interface BaselineCase {
  /** `<rig>--<scenario>--s<seed>--<seconds>s`, the case's folder name. */
  readonly id: string
  readonly rig: string
  readonly scenario: string
  readonly seed: number
  readonly seconds: number
  /** Why the case is in the matrix. */
  readonly source: 'scenario' | 'clearance' | 'coat-seeds'
  /** Whether its recording also replays every transition recipe. */
  readonly transitions: boolean
}

const id = (rig: string, scenario: string, seed: number, seconds: number) => `${rig}--${scenario}--s${seed}--${seconds}s`

/**
 * The cases of the matrix for the given rigs: the six scenarios with seed 1 for 30 scored seconds; the arm clearance
 * cases idle-drive, speak and walk with seeds 1 to 3 for 40 scored seconds; and on the coat rig of #303, idle-drive with
 * seeds 4 to 6 for 40 scored seconds. Every case has 10 s of warm-up.
 */
export function baselineCases(rigs: readonly string[], coatRig = 'chisa'): BaselineCase[] {
  return rigs.flatMap(rig => [
    ...(['idle-drive', 'speak', 'walk', 'settle', 'jump', 'gesture-under-clip'] as const).map(scenario => ({ id: id(rig, scenario, 1, 30), rig, scenario, seed: 1, seconds: 30, source: 'scenario' as const, transitions: scenario === 'walk' })),
    ...(['idle-drive', 'speak', 'walk'] as const).flatMap(scenario => [1, 2, 3].map(seed => ({ id: id(rig, scenario, seed, 40), rig, scenario, seed, seconds: 40, source: 'clearance' as const, transitions: false }))),
    ...rig === coatRig ? [4, 5, 6].map(seed => ({ id: id(rig, 'idle-drive', seed, 40), rig, scenario: 'idle-drive', seed, seconds: 40, source: 'coat-seeds' as const, transitions: false })) : [],
  ])
}

export interface MatrixInputs {
  readonly runtime: string
  readonly performers: Readonly<Record<string, string>>
}

/** Compare only the recorded performer. The solver's own motion is expected to change. */
export function referenceProblem(cases: readonly BaselineCase[], performers: MatrixInputs['performers'], reference: MatrixInputs): string | null {
  if (reference.runtime !== BASELINE_RUNTIME)
    return `--reference must use the original ${BASELINE_RUNTIME} runtime`
  if (!isDeepStrictEqual(reference.performers, performers) || cases.some(entry => !performers[entry.id]))
    return '--reference and the judged matrix must have identical pre-physics recordings for every case'
  return null
}

/** The arguments after `qa:motion3d` that run one case natively, pinned to the planned runtime. */
export function nativeArguments(entry: BaselineCase, model: ClearanceModel, out: string, runtime: string): string[] {
  return [
    'run',
    `--model=${model.path}`,
    `--scenario=${entry.scenario}`,
    `--seed=${entry.seed}`,
    `--seconds=${entry.seconds}`,
    `--warmup=${WARMUP_SECONDS}`,
    '--solver=secondary',
    '--secondary-report',
    // The settle scenario's rest jitter comes from the secondary measure, which reads only.
    ...entry.scenario === 'settle' ? ['--secondary'] : [],
    `--baseline=${runtime}`,
    '--verify-determinism',
    ...TRACKED_BONES.map(bone => `--track-bone=${bone}`),
    `--out=${out}`,
  ]
}

/** The arguments that replay a case's recording at every rate over its scored span with the mesh read. */
export function ratesArguments(model: ClearanceModel, recording: string, out: string): string[] {
  return ['secondary-replay', `--model=${model.path}`, `--label=${model.label}`, `--recording=${recording}`, '--span=scored', '--mesh', `--out=${out}`]
}

/** The arguments that replay a walk recording through every transition recipe at every rate with the mesh read. */
export function transitionArguments(model: ClearanceModel, recording: string, out: string): string[] {
  return ['secondary-replay', `--model=${model.path}`, `--label=${model.label}`, `--recording=${recording}`, '--mesh', `--out=${out}`]
}
