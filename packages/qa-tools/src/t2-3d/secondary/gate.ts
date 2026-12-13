import type { ComparedResults } from '../clearance/results'
import type { Motion3dJump, Motion3dPiercingClass, Motion3dSecondary } from './measure'
import type { SecondaryRigRow, SecondaryRunRow, SecondarySweep } from './sweep'

import * as v from 'valibot'

import { JUMP_TURNS_DEG } from '../scenarios'
import { COST_SCENARIO, GATE_SCENARIOS } from './sweep'

/** Piercing, layer crossing and fast swings may add this share of a run's frames to Bullet's. */
export const FRAME_SHARE = 0.01
/** Piercing may go this much deeper than Bullet's deepest, in model units. */
export const DEPTH_ALLOWANCE = 0.05
/** Rest jitter in `settle` stays under this, and not above Bullet's. */
export const JITTER_LIMIT_DEG = 0.1
/**
 * After each one-frame jump of the `jump` run, the largest turn per frame over the last two seconds of the hold stays
 * under this, and not above Bullet's. The limit alone says the bones settled; Bullet's value only keeps the solver from
 * settling worse than Bullet where Bullet settles further.
 */
export const JUMP_SETTLED_LIMIT_DEG = 1
/** Bone stretch inside the solver stays under this share of the rest length. */
export const STRETCH_LIMIT = 0.05
/** The median turn past the author's limit may exceed Bullet's by this much, in degrees. */
export const LIMIT_EXCESS_ALLOWANCE_DEG = 1
/** The arm clearance sweep's pierced share may rise by this much on any rig and scenario. */
export const CLEARANCE_RISE = 0.01

/** One line of the cutover gate: a measure of one rig and run, the solver's value, Bullet's, and the limit it had to meet. */
export interface GateLine {
  readonly rig: string
  /** A gate scenario, `cost` for the `walk` cost runs, or `clearance <scenario>` for the arm clearance sweep. */
  readonly run: string
  readonly measure: string
  readonly solver: string
  readonly bullet: string
  readonly limit: string
  readonly pass: boolean
}

/** Reads a sweep file, or the `bullet` sweep of a baseline file. */
export const sweepFileSchema = v.pipe(
  v.looseObject({ kind: v.string(), version: v.number(), bullet: v.optional(v.unknown()) }, 'not a sweep or baseline file'),
  v.transform(file => file.kind === 'motion3d-secondary-baseline' ? file.bullet : file),
  v.custom<SecondarySweep>(value => typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'motion3d-secondary-sweep' && 'version' in value && value.version === 2, 'not a motion3d-secondary-sweep v2'),
)

const fixed = (value: number, digits = 3) => value.toFixed(digits)
const missing = (rig: string, run: string, measure: string, solver: string, bullet: string): GateLine => ({ rig, run, measure, solver, bullet, limit: 'measured', pass: false })

function piercingLines(rig: string, run: string, name: string, solver: Motion3dPiercingClass | 'no pair', bullet: Motion3dPiercingClass | 'no pair', frames: number): GateLine[] {
  if (solver === 'no pair' || bullet === 'no pair') {
    const same = solver === bullet
    return [{ rig, run, measure: `${name} piercing`, solver: solver === 'no pair' ? 'no pair' : 'pairs', bullet: bullet === 'no pair' ? 'no pair' : 'pairs', limit: 'no pair on both', pass: same }]
  }
  const frameLimit = bullet.piercedFrames + FRAME_SHARE * frames
  const depthLimit = bullet.deepest + DEPTH_ALLOWANCE
  return [
    { rig, run, measure: `${name} pierced frames`, solver: String(solver.piercedFrames), bullet: String(bullet.piercedFrames), limit: `<= ${fixed(frameLimit, 0)}`, pass: solver.piercedFrames <= frameLimit },
    { rig, run, measure: `${name} deepest`, solver: fixed(solver.deepest), bullet: fixed(bullet.deepest), limit: `<= ${fixed(depthLimit)}`, pass: solver.deepest <= depthLimit },
  ]
}

/** The lines every measured gate run gets first: the same model and the same performer on both backends. */
function sameRunLines(rig: string, scenario: string, solver: SecondaryRunRow, bullet: SecondaryRunRow): GateLine[] {
  return [
    { rig, run: scenario, measure: 'model', solver: solver.assetSha256?.slice(0, 12) ?? '-', bullet: bullet.assetSha256?.slice(0, 12) ?? '-', limit: 'equal', pass: solver.assetSha256 !== null && solver.assetSha256 === bullet.assetSha256 },
    { rig, run: scenario, measure: 'performer digest', solver: solver.performerSha256?.slice(0, 12) ?? '-', bullet: bullet.performerSha256?.slice(0, 12) ?? '-', limit: 'equal', pass: solver.performerSha256 !== null && solver.performerSha256 === bullet.performerSha256 },
  ]
}

const turnSchema = v.object({ degPerFrame: v.pipe(v.number(), v.finite(), v.minValue(0)), bone: v.nullable(v.string()) })
const jumpsSchema = v.array(v.object({ degrees: v.number(), frame: v.pipe(v.number(), v.integer(), v.minValue(1)), spike: turnSchema, settled: turnSchema }))

/**
 * The `jump` run's lines: per jump, the largest turn per frame over the last two seconds of the hold after it. The spike
 * right after a jump is a reading only.
 */
function jumpLines(rig: string, scenario: string, solver: SecondaryRunRow, bullet: SecondaryRunRow): GateLine[] {
  const lines = sameRunLines(rig, scenario, solver, bullet)
  // The sweep file is read unchecked; a jump list the measure could not have written is not judged.
  const sp = v.safeParse(jumpsSchema, solver.secondary?.jumps)
  const bp = v.safeParse(jumpsSchema, bullet.secondary?.jumps)
  const sj = sp.success ? sp.output : []
  const bj = bp.success ? bp.output : []
  // Both sweeps must hold every turn of the scenario at the same frames, so no turn goes unjudged.
  const allTurns = (jumps: readonly Motion3dJump[]) => jumps.length === JUMP_TURNS_DEG.length && jumps.every((jump, i) => jump.degrees === JUMP_TURNS_DEG[i])
  if (!allTurns(sj) || !allTurns(bj) || sj.some((jump, i) => jump.frame !== bj[i].frame))
    return [...lines, missing(rig, scenario, 'jumps', sj.map(jump => `${jump.degrees}`).join(',') || 'none', bj.map(jump => `${jump.degrees}`).join(',') || 'none')]
  return [...lines, ...sj.map((jump, i) => {
    const s = jump.settled.degPerFrame
    const b = bj[i].settled.degPerFrame
    return { rig, run: scenario, measure: `jump ${jump.degrees} deg settled deg/frame`, solver: fixed(s), bullet: fixed(b), limit: `< ${JUMP_SETTLED_LIMIT_DEG}, <= ${fixed(b)}`, pass: s < JUMP_SETTLED_LIMIT_DEG && s <= b }
  })]
}

function runLines(rig: string, scenario: string, solver: SecondaryRunRow | undefined, bullet: SecondaryRunRow | undefined): GateLine[] {
  const s = solver?.secondary
  const b = bullet?.secondary
  if (!s || !b)
    return [missing(rig, scenario, 'measures', s ? 'measured' : solver?.error ?? 'no run', b ? 'measured' : bullet?.error ?? 'no run')]
  if (scenario === 'jump')
    return jumpLines(rig, scenario, solver, bullet)
  const lines: GateLine[] = [
    ...sameRunLines(rig, scenario, solver, bullet),
    ...piercingLines(rig, scenario, 'head-hung', s.piercing.headHung, b.piercing.headHung, s.frames),
    ...piercingLines(rig, scenario, 'body-hung', s.piercing.bodyHung, b.piercing.bodyHung, s.frames),
  ]
  const sc = s.layerCrossing
  const bc = b.layerCrossing
  if (sc === 'no pair' || bc === 'no pair') {
    lines.push({ rig, run: scenario, measure: 'layer crossing', solver: sc === 'no pair' ? 'no pair' : 'pairs', bullet: bc === 'no pair' ? 'no pair' : 'pairs', limit: 'no pair on both', pass: sc === bc })
  }
  else {
    const limit = bc.crossedFrames + FRAME_SHARE * s.frames
    lines.push({ rig, run: scenario, measure: 'layer crossing frames', solver: String(sc.crossedFrames), bullet: String(bc.crossedFrames), limit: `<= ${fixed(limit, 0)}`, pass: sc.crossedFrames <= limit })
  }
  // A Bullet baseline written before the reading has none; like every missing measure, its line fails.
  const sl = s.limitExcess as Motion3dSecondary['limitExcess'] | undefined
  const bl = b.limitExcess as Motion3dSecondary['limitExcess'] | undefined
  lines.push(sl === undefined || bl === undefined
    ? missing(rig, scenario, 'median limit excess', sl === undefined ? 'none' : fixed(sl.median, 2), bl === undefined ? 'none' : fixed(bl.median, 2))
    : { rig, run: scenario, measure: 'median limit excess deg', solver: fixed(sl.median, 2), bullet: fixed(bl.median, 2), limit: `<= ${fixed(bl.median + LIMIT_EXCESS_ALLOWANCE_DEG, 2)}`, pass: sl.median <= bl.median + LIMIT_EXCESS_ALLOWANCE_DEG })
  // Fast swings: frames in which a limited bone swings past FAST_SWING_DEG against its parent since the frame before.
  const ss = s.swingStep as Motion3dSecondary['swingStep'] | undefined
  const bs = b.swingStep as Motion3dSecondary['swingStep'] | undefined
  const swingLimit = (bs?.fastFrames ?? 0) + FRAME_SHARE * s.frames
  lines.push(ss === undefined || bs === undefined
    ? missing(rig, scenario, 'fast swing frames', ss === undefined ? 'none' : String(ss.fastFrames), bs === undefined ? 'none' : String(bs.fastFrames))
    : { rig, run: scenario, measure: 'fast swing frames', solver: String(ss.fastFrames), bullet: String(bs.fastFrames), limit: `<= ${fixed(swingLimit, 0)}`, pass: ss.fastFrames <= swingLimit })
  if (scenario === 'settle') {
    const sj = s.restJitter?.degPerFrame
    const bj = b.restJitter?.degPerFrame
    lines.push(sj === undefined || bj === undefined
      ? missing(rig, scenario, 'rest jitter', sj === undefined ? 'none' : fixed(sj), bj === undefined ? 'none' : fixed(bj))
      : { rig, run: scenario, measure: 'rest jitter deg/frame', solver: fixed(sj), bullet: fixed(bj), limit: `<= ${fixed(bj)}, < ${JITTER_LIMIT_DEG}`, pass: sj <= bj && sj < JITTER_LIMIT_DEG })
  }
  lines.push(s.boneStretch === undefined
    ? missing(rig, scenario, 'bone stretch', 'none', '-')
    : { rig, run: scenario, measure: 'bone stretch', solver: s.boneStretch.toExponential(1), bullet: '-', limit: `< ${STRETCH_LIMIT}`, pass: s.boneStretch < STRETCH_LIMIT })
  return lines
}

function costLines(rig: string, solver: SecondaryRigRow, bullet: SecondaryRigRow): GateLine[] {
  const pairs = [['mean', solver.cost.meanMs, bullet.cost.meanMs], ['p95', solver.cost.p95Ms, bullet.cost.p95Ms]] as const
  return pairs.map(([name, s, b]) => s === null || b === null
    ? missing(rig, 'cost', `physics.update ${name} ms`, s === null ? 'none' : fixed(s, 2), b === null ? 'none' : fixed(b, 2))
    : { rig, run: 'cost', measure: `physics.update ${name} ms`, solver: fixed(s, 2), bullet: fixed(b, 2), limit: `< ${fixed(b, 2)}`, pass: s < b })
}

/**
 * The cutover gate of the secondary solver, per rig, run and measure: the solver sweep against a Bullet sweep of the
 * same rigs, made on the same clean commit with the same run settings. Both sweeps must hold the same rigs, and every
 * gate run of both must be measured.
 */
export function secondaryGate(solver: SecondarySweep, bullet: SecondarySweep): GateLine[] {
  const solverRigs = new Map(solver.rigs.map(rig => [rig.label, rig]))
  const bulletRigs = new Set(bullet.rigs.map(rig => rig.label))
  const commit = (sweep: SecondarySweep) => `${sweep.gitSha?.slice(0, 9) ?? 'unknown'}${sweep.dirty ? ' dirty' : ''}`
  const settings = (sweep: SecondarySweep) => `seed ${sweep.seed}, ${sweep.seconds} s, warm-up ${sweep.warmup} s`
  const sweepLines: GateLine[] = [
    { rig: '-', run: '-', measure: 'solver', solver: `${solver.solver} as ${solver.backend}`, bullet: `${bullet.solver} as ${bullet.backend}`, limit: 'secondary against bullet', pass: solver.solver === 'secondary' && bullet.solver === 'bullet' && bullet.backend === 'bullet' },
    { rig: '-', run: '-', measure: 'commit', solver: commit(solver), bullet: commit(bullet), limit: 'equal, clean', pass: solver.gitSha !== null && solver.gitSha === bullet.gitSha && !solver.dirty && !bullet.dirty },
    { rig: '-', run: '-', measure: 'run settings', solver: settings(solver), bullet: settings(bullet), limit: 'equal', pass: settings(solver) === settings(bullet) },
    ...bullet.rigs.length ? [] : [missing('-', '-', 'rigs', String(solver.rigs.length), 'none')],
    ...solver.rigs.filter(rig => !bulletRigs.has(rig.label)).map(rig => missing(rig.label, '-', 'rig', 'swept', 'no rig')),
  ]
  return [...sweepLines, ...bullet.rigs.flatMap((b) => {
    const s = solverRigs.get(b.label)
    if (!s)
      return [missing(b.label, '-', 'rig', 'no rig', 'swept')]
    const run = (rig: SecondaryRigRow, scenario: string) => rig.runs.find(row => row.scenario === scenario)
    return [
      ...GATE_SCENARIOS.flatMap(scenario => runLines(b.label, scenario, run(s, scenario), run(b, scenario))),
      ...costLines(b.label, s, b),
      ...s.error || b.error ? [missing(b.label, COST_SCENARIO, 'walk digests agree', s.error ?? 'yes', b.error ?? 'yes')] : [],
    ]
  })]
}

type ClearanceSweep = Readonly<{ solver?: string, rows: readonly ComparedResults['rows'][number][] }>

/** The arm clearance line of the gate: per rig and scenario, the solver's pierced share against Bullet's. */
export function clearanceGate(solver: ClearanceSweep, bullet: ClearanceSweep): GateLine[] {
  const key = (row: { label: string, scenario: string }) => `${row.label}\t${row.scenario}`
  const solverRows = new Map(solver.rows.map(row => [key(row), row]))
  const bulletRows = new Set(bullet.rows.map(key))
  const extra = solver.rows.filter(row => !bulletRows.has(key(row))).map(row => missing(row.label, `clearance ${row.scenario}`, 'pierced share', 'measured', 'no run'))
  const sweeps = missing('-', 'clearance', 'solver', solver.solver ?? 'unknown', bullet.solver ?? 'unknown')
  return [{ ...sweeps, limit: 'secondary against bullet', pass: solver.solver === 'secondary' && bullet.solver === 'bullet' }, ...extra, ...bullet.rows.map((b) => {
    const s = solverRows.get(key(b))?.clearance
    const run = `clearance ${b.scenario}`
    if (!s || !b.clearance)
      return missing(b.label, run, 'pierced share', s ? 'measured' : 'none', b.clearance ? 'measured' : 'none')
    const limit = b.clearance.piercedShare + CLEARANCE_RISE
    return { rig: b.label, run, measure: 'pierced share', solver: fixed(s.piercedShare, 4), bullet: fixed(b.clearance.piercedShare, 4), limit: `<= ${fixed(limit, 4)}`, pass: s.piercedShare <= limit }
  })]
}

/** The rig reader's report of each solver rig: the bones it simulates, ignored joints by kind, dropped bodies, drawn bones. */
export function formatReports(solver: SecondarySweep): string {
  return solver.rigs.map((rig) => {
    const r = rig.report
    if (!r)
      return `${rig.label}: no rig reader report`
    const ignored = Object.entries(r.ignoredJoints).filter(([, count]) => count > 0).map(([kind, count]) => `${kind} ${count}`)
    return `${rig.label}: ${r.simulatedBones} simulated bones, ${r.drawnBones} drawn bones, ${r.droppedBodies} dropped bodies, ignored joints: ${ignored.length ? ignored.join(', ') : 'none'}`
  }).join('\n')
}

/** One line per rig, run and measure, with its verdict. */
export function formatGate(lines: readonly GateLine[]): string {
  const header = ['rig', 'run', 'measure', 'solver', 'bullet', 'limit', 'verdict']
  const cells = lines.map(line => [line.rig, line.run, line.measure, line.solver, line.bullet, line.limit, line.pass ? 'pass' : 'FAIL'])
  const widths = header.map((title, i) => Math.max(title.length, ...cells.map(cell => cell[i].length)))
  return [header, ...cells].map(cell => cell.map((text, i) => i === cell.length - 1 ? text : text.padEnd(widths[i])).join('  ')).join('\n')
}
