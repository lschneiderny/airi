import type { ReplayPlan, ReplayRecipe } from './plan'
import type { ReplayInputs, ReplayResult, ReplayUpdates } from './replay'

import { SECONDARY_MAX_SUBSTEPS, SECONDARY_SUBSTEP } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import { carryStep, LEAD_SECONDS, RECOVERY_SECONDS, REFERENCE_RATE, SAMPLES_PER_SECOND } from './plan'

export const SECONDARY_REPLAY_KIND = 'motion3d-secondary-replay'
export const SECONDARY_REPLAY_VERSION = 2

/** How far two sets of service inputs lie apart: positions in model units, rotations in degrees. */
export interface InputGap {
  readonly root: number
  readonly position: number
  readonly degrees: number
}

/**
 * The angle between two rotations stored at `at` in two arrays, degrees, from the rotation between them. Unlike
 * `acos` of their dot product it stays accurate for small angles and ignores a float32 rotation's length error.
 */
export function turnDegrees(a: ArrayLike<number>, b: ArrayLike<number>, at = 0): number {
  const [ax, ay, az, aw] = [a[at], a[at + 1], a[at + 2], a[at + 3]]
  const [bx, by, bz, bw] = [b[at], b[at + 1], b[at + 2], b[at + 3]]
  // The conjugate of a times b.
  const x = aw * bx - ax * bw - ay * bz + az * by
  const y = aw * by + ax * bz - ay * bw - az * bx
  const z = aw * bz - ax * by + ay * bx - az * bw
  const w = aw * bw + ax * bx + ay * by + az * bz
  return 2 * Math.atan2(Math.hypot(x, y, z), Math.abs(w)) * 180 / Math.PI
}

export function inputGap(actual: ReplayInputs, expected: ReplayInputs): InputGap {
  const position = (a: readonly number[], b: readonly number[], at: number) => Math.hypot(a[at] - b[at], a[at + 1] - b[at + 1], a[at + 2] - b[at + 2])
  let largest = 0
  let degrees = 0
  for (const [a, b] of [[actual.colliders, expected.colliders], [actual.anchors, expected.anchors]] as const) {
    if (a.length !== b.length)
      return { root: Number.POSITIVE_INFINITY, position: Number.POSITIVE_INFINITY, degrees: Number.POSITIVE_INFINITY }
    for (let i = 0; i < a.length; i += 7) {
      largest = Math.max(largest, position(a, b, i))
      degrees = Math.max(degrees, turnDegrees(a, b, i + 3))
    }
  }
  return { root: position(actual.root, expected.root, 0), position: largest, degrees }
}

/** One finding against the behaviour #331 asks for: what it asks, what the replay saw, and whether they agree. */
export interface BehaviourCheck {
  readonly id: string
  readonly wants: string
  readonly saw: string
  readonly ok: boolean
}

const ms = (seconds: number | null) => seconds === null ? 'no call' : `${(seconds * 1000).toFixed(3)} ms`

/**
 * After `from`, every update takes the delta the pipeline gives it and the substeps its own carry allows, and the carry
 * stays under one substep: nothing a stall or a pause dropped is simulated later.
 */
export function catchUp(updates: ReplayUpdates, from: number): BehaviourCheck {
  let worst = 0
  let mismatch = -1
  for (let k = from + 1; k < updates.wall.length; k++) {
    const expected = carryStep(updates.reset[k] ? 0 : updates.carry[k - 1], updates.delta[k] ?? 0)
    worst = Math.max(worst, updates.carry[k])
    if (mismatch < 0 && (expected.substeps !== updates.substeps[k] || (updates.delta[k] ?? 0) > updates.interval[k] + 1e-12))
      mismatch = k
  }
  return {
    id: 'no-catch-up',
    wants: 'no later update simulates time an earlier one dropped',
    saw: mismatch < 0 ? `every later update delivered at most its own interval; largest carry ${ms(worst)}` : `update ${mismatch} took more than its own delta allows`,
    ok: mismatch < 0 && worst < SECONDARY_SUBSTEP,
  }
}

/** What a replay observed beyond its update sequence, for the checks that need it. */
export interface BehaviourObservations {
  /** The first update whose observed substeps left the carry rule's expectation, or null. */
  readonly carryBreak: number | null
  /** Per update from the event on, the largest difference from the replay without the teleport, bind heights; null without one. */
  readonly relocation: readonly number[] | null
}

/**
 * The largest anchor-relative difference, bind heights, that still counts as equal output. The solver computes in
 * float64 and the window stores float32 positions of points a fraction of a bind height from their anchors, so two
 * replays that differ only by a rigid relocation agree far below it. It is an equality tolerance, not a quality limit.
 */
export const RELOCATION_TOLERANCE = 1e-6

/**
 * A rigid relocation leaves every anchor-relative position as it would be without the teleport, since the solver's
 * forces do not depend on where the body stands: on the event's update and the one after it, the replay must match
 * the same plan replayed without the teleport.
 */
function rigidRelocation(updates: ReplayUpdates, e: number, relocation: readonly number[] | null): BehaviourCheck {
  const largest = relocation ? Math.max(relocation[0], relocation[1] ?? 0) : null
  return {
    id: 'rigid-relocation',
    wants: 'relocate rigidly, without a reset: shape and motion as if the body had not moved (#342)',
    saw: `${updates.reset[e] ? 'reset; ' : updates.relocated[e] ? 'relocated; ' : 'not relocated; '}${largest === null ? 'no replay without the teleport' : `${largest.toExponential(3)} bind heights from the replay without the teleport on the event's update and the next`}`,
    ok: !updates.reset[e] && updates.relocated[e] && largest !== null && largest <= RELOCATION_TOLERANCE,
  }
}

/**
 * The solver does not expose its carry, so keeping it is seen in its substeps. From the event on, it runs the carry
 * rule twice over the observed deltas, once keeping the carry through the teleport and once clearing it, finds the
 * first update where the two take different counts, and reads which one the service's observed count follows there.
 */
function carryKept(updates: ReplayUpdates, e: number, carryBreak: number | null): BehaviourCheck {
  const before = updates.carry[e - 1]
  let kept = before
  let cleared = 0
  let tells: { update: number, kept: number, cleared: number } | null = null
  for (let k = e; k < updates.wall.length && tells === null; k++) {
    const delta = updates.delta[k]
    if (delta === null)
      continue
    // A later reset clears both.
    if (k > e && updates.reset[k])
      kept = cleared = 0
    const a = carryStep(kept, delta)
    const b = carryStep(cleared, delta)
    if (a.substeps !== b.substeps)
      tells = { update: k, kept: a.substeps, cleared: b.substeps }
    kept = a.carry
    cleared = b.carry
  }
  // With no carry before the teleport, keeping and clearing it are the same.
  const nothing = before < 1e-9
  const observed = tells && updates.substeps[tells.update]
  const follows = tells === null ? 'neither' : observed === tells.kept ? 'kept' : observed === tells.cleared ? 'cleared' : 'neither'
  return {
    id: 'carry-kept',
    wants: 'keep the fractional carry through the teleport',
    saw: `${updates.reset[e] ? 'reset; ' : ''}carry ${ms(before)} before; ${nothing ? 'no carry to keep' : tells === null ? 'no update tells a kept carry from a cleared one' : `at update ${tells.update} a kept carry takes ${tells.kept} substeps, a cleared one ${tells.cleared}, and the service took ${observed}: the carry was ${follows === 'neither' ? 'neither' : follows}`}`,
    ok: !updates.reset[e] && (carryBreak === null || carryBreak < e) && (nothing || follows === 'kept'),
  }
}

/**
 * Compares what one replay did at its event with what #331 asks of that event. The checks describe the shipped
 * behaviour; a failing one is a finding for #342, not a fault of the replay.
 */
export function behaviourChecks(recipe: ReplayRecipe, plan: ReplayPlan, updates: ReplayUpdates, observed: BehaviourObservations = { carryBreak: null, relocation: null }): BehaviourCheck[] {
  const e = plan.eventUpdate
  const z = plan.zeroUpdate
  const checks: BehaviourCheck[] = []
  const substeps = (k: number) => `${updates.substeps[k]} substeps, delta ${ms(updates.delta[k])}, carry ${ms(updates.carry[k])}${updates.capped[k] ? ', capped' : ''}${updates.reset[k] ? ', reset' : ''}`
  switch (recipe) {
    case 'stall-live':
    case 'stall-direct': {
      const advance = recipe === 'stall-live' ? 0.05 : 0.1
      checks.push({ id: 'playback-advance', wants: `the pose advances ${advance * 1000} ms`, saw: `${(updates.advance[z] * 1000).toFixed(3)} ms`, ok: Math.abs(updates.advance[z] - advance) < 1e-12 })
      checks.push({ id: 'service-delta', wants: `the service receives the ${advance * 1000} ms the pose advanced`, saw: ms(updates.delta[z]), ok: updates.delta[z] !== null && Math.abs(updates.delta[z] - advance) < 1e-12 })
      checks.push({ id: 'eight-substeps', wants: `the service spans the displayed change in ${SECONDARY_MAX_SUBSTEPS} substeps, drops the rest and clears the carry`, saw: substeps(z), ok: updates.substeps[z] === SECONDARY_MAX_SUBSTEPS && updates.carry[z] === 0 })
      checks.push({ id: 'no-reset', wants: 'a stall does not reset', saw: updates.reset[z] ? 'reset' : 'no reset', ok: !updates.reset[z] })
      checks.push(catchUp(updates, z))
      break
    }
    case 'pause': {
      const gap = updates.wall[z] - updates.wall[e]
      checks.push({ id: 'frozen', wants: 'no update while paused', saw: `${gap.toFixed(6)} s between the last update and the resume`, ok: z === e + 1 })
      checks.push({ id: 'resume-delta', wants: 'the resume plays on by one ordinary frame and keeps the carry', saw: substeps(z), ok: !updates.reset[z] && updates.advance[z] === updates.interval[z] })
      checks.push(catchUp(updates, z))
      break
    }
    case 'seek-forward':
    case 'seek-backward':
    case 'cut':
    case 'wrap':
      checks.push({ id: 'reset-at-destination', wants: 'reset on the destination pose and clear velocity, carry and contacts', saw: substeps(e), ok: updates.reset[e] })
      break
    case 'teleport':
    case 'carry-teleport': {
      const carried = updates.carry[e - 1]
      checks.push(rigidRelocation(updates, e, observed.relocation))
      checks.push(carryKept(updates, e, observed.carryBreak))
      if (recipe === 'carry-teleport')
        checks.push({ id: 'nonzero-carry', wants: 'the solver carries time into the teleport', saw: `carry ${ms(carried)}`, ok: carried > 1e-9 })
      break
    }
    case 'teleport-no-reset': {
      // The injected fault must fail the relocation check: this shows the check can see a sweep.
      // The output itself must differ: an unannounced teleport alone already fails rigid-relocation.
      const relocation = rigidRelocation(updates, e, observed.relocation)
      const largest = observed.relocation ? Math.max(observed.relocation[0], observed.relocation[1] ?? 0) : null
      checks.push({ id: 'sweep-detected', wants: 'rigid-relocation sees the injected sweep', saw: relocation.saw, ok: !relocation.ok && !updates.reset[e] && !updates.relocated[e] && largest !== null && largest > RELOCATION_TOLERANCE })
      break
    }
    case 'none':
      break
  }
  return checks
}

/** The largest value of a per-update reading from `from` on, with the update and its time after the recovery clock started. */
export interface NativePeak {
  readonly value: number
  readonly update: number
  readonly seconds: number
}

export function nativePeak(values: readonly number[], walls: readonly number[], from: number, zeroWall: number): NativePeak {
  let update = from
  for (let k = from; k < values.length; k++) {
    if (values[k] > values[update])
      update = k
  }
  return { value: values[update], update, seconds: walls[update] - zeroWall }
}

/**
 * The update at each common sample, or null in a gap: from the recovery clock's start, every `1 / SAMPLES_PER_SECOND`
 * seconds for `RECOVERY_SECONDS`, and for `LEAD_SECONDS` before the plan's lead update, counted back from it.
 */
export function commonSamples(walls: readonly number[], plan: Pick<ReplayPlan, 'zeroUpdate' | 'leadWall'>): { readonly seconds: number, readonly update: number | null }[] {
  const at = (wall: number) => {
    const k = walls.findIndex(time => time > wall - 1e-9)
    return k >= 0 && Math.abs(walls[k] - wall) < 1e-9 ? k : null
  }
  const samples: { seconds: number, update: number | null }[] = []
  for (let i = -LEAD_SECONDS * SAMPLES_PER_SECOND; i <= RECOVERY_SECONDS * SAMPLES_PER_SECOND; i++) {
    const seconds = i / SAMPLES_PER_SECOND
    samples.push({ seconds, update: at((i < 0 ? plan.leadWall : walls[plan.zeroUpdate]) + seconds) })
  }
  return samples
}

/** How one rate's replay differs from the 60 Hz replay of the same recipe at one common sample. */
export interface SampleDifference {
  readonly seconds: number
  /** The pose and root clocks of the two replays at the sample, seconds apart: the input at the sample. */
  readonly clock: number | null
  /** Largest and mean distance of a simulated point's anchor-relative position, bind heights. */
  readonly largest: number | null
  readonly mean: number | null
}

/** Window positions of one update, or null outside the window. */
function positionsAt(result: Pick<ReplayResult, 'window' | 'points'>, update: number): Float32Array | null {
  const width = result.points.length * 3
  const i = update - result.window.first
  return i < 0 ? null : result.window.positions.subarray(i * width, (i + 1) * width)
}

export function sampleDifferences(result: ReplayResult, reference: ReplayResult): SampleDifference[] {
  const own = commonSamples(result.updates.wall, result.plan)
  const theirs = commonSamples(reference.updates.wall, reference.plan)
  return own.map(({ seconds, update }, i) => {
    const other = theirs[i].update
    if (update === null || other === null)
      return { seconds, clock: null, largest: null, mean: null }
    const a = positionsAt(result, update)
    const b = positionsAt(reference, other)
    const clock = Math.max(Math.abs(result.updates.pose[update] - reference.updates.pose[other]), Math.abs(result.updates.root[update] - reference.updates.root[other]))
    if (!a || !b)
      return { seconds, clock, largest: null, mean: null }
    let largest = 0
    let sum = 0
    for (let p = 0; p < a.length; p += 3) {
      const d = Math.hypot(a[p] - b[p], a[p + 1] - b[p + 1], a[p + 2] - b[p + 2])
      largest = Math.max(largest, d)
      sum += d
    }
    return { seconds, clock, largest: largest / result.bindHeight, mean: sum / (a.length / 3) / result.bindHeight }
  })
}

/** What one replay of one recipe at one rate reports. */
export interface ReplayCaseReport {
  readonly recipe: ReplayRecipe
  readonly rate: number
  readonly deterministic: boolean
  readonly digest: string
  /** Where the event happened and the recovery clock started, at native update times. */
  readonly event: { readonly update: number, readonly wall: number }
  readonly zero: { readonly update: number, readonly wall: number }
  readonly destination: ReplayPlan['destination']
  /** The service's inputs against the destination worked out independently, and the stall's first endpoint against its time. */
  readonly inputs: { readonly zero: InputGap, readonly before: InputGap | null, readonly reset: InputGap | null }
  /** The first update whose observed substeps left the carry rule's expectation, or null. */
  readonly carryBreak: number | null
  /** Against the same plan replayed without the teleport, bind heights; null for other recipes. */
  readonly relocation: { readonly atEvent: number, readonly next: number, readonly recovery: number } | null
  readonly behaviour: readonly BehaviourCheck[]
  /** The largest reading in the recovery window, at native update times. */
  readonly peaks: { readonly speed: NativePeak, readonly deflection: NativePeak }
  /** What the service did where the recovery clock starts. */
  readonly atZero: { readonly delta: number | null, readonly substeps: number, readonly carry: number, readonly reset: boolean, readonly relocated: boolean }
  /**
   * Readings on the event's update and the one after it. `jump` is the largest distance a simulated point moved
   * relative to its anchor on the event's update, bind heights: a solver that sweeps across a relocation leaves its
   * points behind by a share of the distance, while a reset only returns them to their drawn place.
   */
  readonly atEvent: { readonly speed: readonly number[], readonly deflection: readonly number[], readonly jump: number }
  /** Against the 60 Hz replay of the same recipe; null for the 60 Hz replay itself. */
  readonly against60: readonly SampleDifference[] | null
  /** The pipeline's ordinary delta at this rate against the frame interval. */
  readonly regular: { readonly interval: number, readonly delta: number | null, readonly substeps: number }
}

/** Per update from the event on, the largest anchor-relative difference between two replays of one plan's timing, bind heights. */
export function relocationDifference(result: ReplayResult, control: ReplayResult): number[] {
  const e = result.plan.eventUpdate
  const points = result.points.length * 3
  if (control.window.first !== result.window.first || control.updates.wall.length !== result.updates.wall.length)
    throw new Error('the replay without the teleport has another update sequence')
  const differences: number[] = []
  for (let k = e; k < result.updates.wall.length; k++) {
    const offset = (k - result.window.first) * points
    let largest = 0
    for (let p = offset; p < offset + points; p += 3)
      largest = Math.max(largest, Math.hypot(result.window.positions[p] - control.window.positions[p], result.window.positions[p + 1] - control.window.positions[p + 1], result.window.positions[p + 2] - control.window.positions[p + 2]))
    differences.push(largest / result.bindHeight)
  }
  return differences
}

const TELEPORTS: ReadonlySet<ReplayRecipe> = new Set(['teleport', 'carry-teleport', 'teleport-no-reset'])

export function caseReport(result: ReplayResult, rerunDigest: string, expected: { zero: ReplayInputs, before: ReplayInputs | null }, reference: ReplayResult | null, control: ReplayResult | null = null): ReplayCaseReport {
  const { plan, updates } = result
  const relocation = control ? relocationDifference(result, control) : null
  const z = plan.zeroUpdate
  const e = plan.eventUpdate
  const zeroWall = updates.wall[z]
  // The first regular update of the recording's scored part stands for the rate's ordinary frame.
  const regular = Math.max(1, e - 2)
  return {
    recipe: plan.recipe,
    rate: plan.rate,
    deterministic: result.digest === rerunDigest,
    digest: result.digest,
    event: { update: e, wall: updates.wall[e] },
    zero: { update: z, wall: zeroWall },
    destination: plan.destination,
    inputs: {
      zero: inputGap(result.inputs.zero, expected.zero),
      before: result.inputs.before && expected.before ? inputGap(result.inputs.before, expected.before) : null,
      reset: result.inputs.reset ? inputGap(result.inputs.reset, expected.zero) : null,
    },
    carryBreak: result.carryBreak,
    relocation: relocation && { atEvent: relocation[0], next: relocation[1], recovery: Math.max(...relocation) },
    behaviour: behaviourChecks(plan.recipe, plan, updates, { carryBreak: result.carryBreak, relocation }),
    peaks: { speed: nativePeak(updates.speed, updates.wall, z, zeroWall), deflection: nativePeak(updates.deflection, updates.wall, z, zeroWall) },
    atZero: { delta: updates.delta[z], substeps: updates.substeps[z], carry: updates.carry[z], reset: updates.reset[z], relocated: updates.relocated[z] },
    atEvent: { speed: updates.speed.slice(e, e + 2), deflection: updates.deflection.slice(e, e + 2), jump: updates.speed[e] * (updates.wall[e] - updates.wall[e - 1]) },
    against60: reference && plan.rate !== REFERENCE_RATE ? sampleDifferences(result, reference) : null,
    regular: { interval: updates.interval[regular], delta: updates.delta[regular], substeps: updates.substeps[regular] },
  }
}

/** A replay is trustworthy when it repeats itself and reads the destination it was given: integrity, not motion quality. */
export function integrityFailures(report: ReplayCaseReport, rigLabel: string): string[] {
  const name = `${rigLabel} ${report.recipe} ${report.rate} Hz`
  const failures: string[] = []
  if (!report.deterministic)
    failures.push(`${name}: a rerun gave another update sequence or other bone rotations`)
  const far = (gap: InputGap | null) => gap !== null && (gap.root > 1e-6 || gap.position > 1e-6 || gap.degrees > 1e-4)
  if (far(report.inputs.zero))
    failures.push(`${name}: the service read ${JSON.stringify(report.inputs.zero)} away from the destination`)
  if (far(report.inputs.before))
    failures.push(`${name}: the stall's first endpoint is ${JSON.stringify(report.inputs.before)} away from its time`)
  if (far(report.inputs.reset))
    failures.push(`${name}: the reset read ${JSON.stringify(report.inputs.reset)} away from the destination`)
  if (report.against60?.some(sample => sample.clock !== null && sample.clock > 1e-9))
    failures.push(`${name}: the input at a common sample differs from the 60 Hz replay's`)
  // A teleport that clears the carry is a finding its `carry-kept` check reports; anywhere else the carry rule must hold.
  if (report.carryBreak !== null && (!TELEPORTS.has(report.recipe) || !(report.carryBreak >= report.event.update)))
    failures.push(`${name}: the solver's substeps left the carry rule at update ${report.carryBreak}`)
  if (report.recipe === 'teleport-no-reset' && !report.behaviour.find(check => check.id === 'sweep-detected')?.ok)
    failures.push(`${name}: the relocation check did not see the injected sweep`)
  return failures
}
