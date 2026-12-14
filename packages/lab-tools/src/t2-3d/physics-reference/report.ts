import type { ChainFixture, ContactFixture, Fixture, PendulumFixture } from './fixtures'
import type { ReferenceRun } from './reference'
import type { SolverRun, SweepReading } from './sweep'

import { createHash } from 'node:crypto'

import { SECONDARY_MAX_SUBSTEPS, SECONDARY_SUBSTEP } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import { fixtures as allFixtures, DAMPING, GRAVITY } from './fixtures'
import { evaluateBase, segmentLength } from './model'
import { simulateReference } from './reference'
import { detectBetweenStepMisses, particleTrack, runSolver } from './sweep'

export const REPORT_NAME = 'motion3d-physics-reference'
export const REPORT_VERSION = 1
/** Updates per second the comparison drives the solver at, as the app at 60 Hz. */
export const SOLVER_HZ = 60
/** One substep per update: every substep's state is recorded, for the sweep and for the rate check. */
export const SOLVER_SUBSTEP_HZ = 1 / SECONDARY_SUBSTEP
/** Reference steps per solver substep, coarse to fine. The last two refinements give the uncertainty. */
export const DEFAULT_RESOLUTIONS = [8, 16, 32] as const
/** A chain has settled once its tip stays within this share of the chain's length of where the anchor carries it. */
const SETTLE_SHARE = 0.01
/** A solver-to-reference difference counts as resolved when it is this many times the reference's own uncertainty. */
const SEPARATION = 10
/** The solver responded to a crossing when the sample moved more than this share of its bone's length. */
const RESPONSE_SHARE = 1e-3

type Point = [number, number, number]

const MODELING_DIFFERENCES = [
  { id: 'position-based-scheme', fixtures: ['pendulum-small-angle', 'hair-abrupt-turn', 'garment-*'], text: 'The solver moves positions at fixed 1/240 s substeps and takes velocity from the change of position; the reference integrates forces with RK4 at finer steps. The pendulum fixture measures this part alone.' },
  { id: 'length-velocity-give-back', fixtures: ['hair-abrupt-turn'], text: 'The solver returns 0.9 of a child\'s length correction to its head\'s velocity (dynamic follow-the-leader). An ideal chain conserves momentum through its constraint forces instead.' },
  { id: 'one-sweep-lengths', fixtures: ['hair-abrupt-turn'], text: 'The solver solves lengths in one root-to-tip sweep that moves only each child last; the reference solves all bones together.' },
  { id: 'damped-gravity-increment', fixtures: ['pendulum-small-angle', 'hair-abrupt-turn', 'garment-*'], text: 'The solver damps the substep\'s gravity increment with the velocity, v = u + (v + g h - u) f; the reference applies drag and gravity as separate continuous forces. The difference is of order k h.' },
  { id: 'contact-response', fixtures: ['garment-slow-crossing'], text: 'The solver pushes a penetrating sample to the surface at each substep and its velocity follows the move; the reference removes only the approaching normal velocity of a hard contact. Displacement after a push can differ in size and direction.' },
  { id: 'discrete-contact-test', fixtures: ['garment-fast-crossing', 'garment-near-miss'], text: 'The solver tests overlap at substep states only; the reference tests every step along the straight path between states. Both see the same collider polyline.' },
] as const

const LIMITATIONS = [
  'Synthetic fixtures only: a free chain with no joint limit, spring, sheet, link, self contact, allowance or carried sample. They say nothing about imported rigs, which need the seven-rig matrix, textured review and app cost.',
  'The reference is a numerical reference for these idealised models, not physical truth for hair or cloth and not an alternative backend. Its contact is a hard kinematic sphere, so its response to a 600 units/s collider is an idealised kick.',
  'Inputs are polylines with knots on update times, so both sides see identical prescribed motion. A turn reaches both sides as frame poses joined by straight chords, as the solver interpolates them; motion that curves within a frame is not covered.',
  'The solver\'s substep is a constant, so only the reference is refined. The solver\'s own discretization is measured once, against the closed-form pendulum.',
  'Nothing here is a gate or an acceptance limit. Flags mark uncertainty to read, not failures.',
] as const

export interface ReportOptions {
  resolutions?: readonly number[]
  only?: readonly string[]
}

/**
 * Runs each fixture on the public secondary solver and on the independent reference at each resolution, and reads
 * both the same way. Every number is a diagnostic for these synthetic cases: it neither passes nor fails anything.
 */
export function buildPhysicsReferenceReport(options: ReportOptions = {}) {
  const resolutions = [...new Set(options.resolutions ?? DEFAULT_RESOLUTIONS)].sort((a, b) => a - b)
  if (resolutions.length < 2 || resolutions.some(r => !Number.isInteger(r) || r < 1))
    throw new Error('resolutions must be at least two distinct whole numbers of reference steps per solver substep')
  const chosen = allFixtures().filter(fixture => !options.only?.length || options.only.includes(fixture.id))
  const body = {
    report: REPORT_NAME,
    version: REPORT_VERSION,
    units: {
      length: 'model units (MMD; the solver\'s default gravity of 98 units/s^2 is MMD\'s standard)',
      time: 'seconds',
      angle: 'radians',
      speed: 'model units per second',
    },
    settings: {
      gravity: GRAVITY,
      damping: { share: DAMPING, rate: -Math.log(1 - DAMPING), meaning: 'share of velocity relative to the skeleton lost per second; the reference applies the equivalent continuous rate' },
      solver: {
        api: '@proj-airi/motion-driver-humanoid/secondary-solver SecondarySolver: reset, then step(1 / hz) after writing basePosition, sampleBase and collider poses',
        substep: SECONDARY_SUBSTEP,
        maxSubsteps: SECONDARY_MAX_SUBSTEPS,
        updateHz: SOLVER_HZ,
        rateCheckHz: SOLVER_SUBSTEP_HZ,
        rig: 'no joint limit, no spring, no allowance, no sheet, one sample at a bone end',
      },
      reference: {
        method: 'maximal-coordinate point masses, exact Lagrange multipliers per evaluation, classic RK4, mass-weighted projection of positions (Gauss-Newton to 1e-12 of length) and velocities each step',
        contact: 'hard kinematic sphere; every eligible pair tested every step along the straight path between states, no broad phase; push onto the surface and remove approaching normal velocity',
        stepsPerSolverSubstep: resolutions,
        dt: resolutions.map(r => SECONDARY_SUBSTEP / r),
      },
      settleShare: SETTLE_SHARE,
      responseShare: RESPONSE_SHARE,
      separation: SEPARATION,
    },
    fixtures: chosen.map(fixture => readFixture(fixture, resolutions)),
    modelingDifferences: MODELING_DIFFERENCES,
    limitations: LIMITATIONS,
  }
  return { ...body, digest: digestOf(body) }
}

export type PhysicsReferenceReport = ReturnType<typeof buildPhysicsReferenceReport>
export type FixtureReading = PhysicsReferenceReport['fixtures'][number]

export function digestOf(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function readFixture(fixture: Fixture, resolutions: number[]) {
  const solver = runSolver(fixture.model, fixture.inputs, SOLVER_HZ, fixture.duration)
  const perSubstep = runSolver(fixture.model, fixture.inputs, SOLVER_SUBSTEP_HZ, fixture.duration)
  // Record the reference at the solver's update times.
  const references = resolutions.map(r => simulateReference(fixture.model, fixture.inputs, {
    dt: SECONDARY_SUBSTEP / r,
    duration: fixture.duration,
    recordEvery: r * Math.round(SOLVER_SUBSTEP_HZ / SOLVER_HZ),
  }))
  const finest = references[references.length - 1]
  const rateDelta = maxDelta(solver.positions, perSubstep.positions.filter((_state, k) => k % Math.round(SOLVER_SUBSTEP_HZ / SOLVER_HZ) === 0))
  const common = {
    id: fixture.id,
    description: fixture.description,
    duration: fixture.duration,
    replay: `pnpm lab:motion3d physics-reference --fixture ${fixture.id} --resolutions ${resolutions.join(',')}`,
    inputs: fixture.inputs,
    numerical: {
      solverUpdateRateDelta: { value: rateDelta, meaning: `largest particle difference between ${SOLVER_HZ} Hz updates and one update per substep, at common times` },
      referenceWorstConstraintError: Math.max(...references.map(r => r.worstConstraintError)),
    },
  }
  switch (fixture.kind) {
    case 'pendulum': return { ...common, ...readPendulum(fixture, solver, references, resolutions) }
    case 'chain': {
      const reading = readChain(fixture, solver, references, resolutions, finest)
      return { ...common, ...reading, numerical: { ...common.numerical, ...reading.numerical } }
    }
    case 'contact': {
      const reading = readContact(fixture, solver, perSubstep, references, resolutions)
      return { ...common, ...reading, numerical: { ...common.numerical, ...reading.numerical } }
    }
  }
}

function readPendulum(fixture: PendulumFixture, solver: SolverRun, references: ReferenceRun[], resolutions: number[]) {
  const rate = -Math.log(1 - DAMPING)
  const omega0 = Math.sqrt(-GRAVITY[1] / fixture.length)
  const omegaD = Math.sqrt(omega0 * omega0 - rate * rate / 4)
  const analytic = (t: number): number => fixture.startAngle * Math.exp(-rate * t / 2) * (Math.cos(omegaD * t) + rate / (2 * omegaD) * Math.sin(omegaD * t))
  const angle = (state: Float64Array): number => Math.atan2(state[3] - state[0], -(state[4] - state[1]))
  const errorAgainst = (times: number[], states: Float64Array[]): number => Math.max(...times.map((t, k) => Math.abs(angle(states[k]) - analytic(t))))
  const referenceErrors = references.map(r => errorAgainst(r.times, r.positions))
  const solverError = errorAgainst(solver.times, solver.positions)
  return {
    kind: 'pendulum' as const,
    question: 'Do both sides reproduce a closed-form damped small-angle pendulum? With one moving particle and a fixed head, no solver modeling difference listed here is active, so the solver\'s error is its time discretization.',
    analytic: {
      formula: 'theta(t) = theta0 exp(-k t / 2) (cos(wd t) + k / (2 wd) sin(wd t)), wd = sqrt(g / L - k^2 / 4)',
      startAngle: fixture.startAngle,
      length: fixture.length,
      dampingRate: rate,
      period: 2 * Math.PI / omegaD,
      linearizationError: { bound: fixture.startAngle ** 3 / 16 * omega0 * fixture.duration, meaning: 'rough bound on the closed form\'s own error from sin(theta) ~ theta over the run, radians' },
    },
    reference: { maxAngleError: referenceErrors[referenceErrors.length - 1], byResolution: resolutions.map((r, k) => ({ stepsPerSubstep: r, maxAngleError: referenceErrors[k] })) },
    solver: {
      maxAngleError: solverError,
      relativeError: solverError / fixture.startAngle,
      period: measuredPeriod(solver.times, solver.positions.map(angle)),
      decayPerPeriod: { solver: decayPerPeriod(solver.times, solver.positions.map(angle)), analytic: Math.exp(-rate * Math.PI / omegaD) },
    },
    series: { times: solver.times, solverAngle: solver.positions.map(angle), referenceAngle: references[references.length - 1].positions.map(angle), analyticAngle: solver.times.map(analytic) },
  }
}

function readChain(fixture: ChainFixture, solver: SolverRun, references: ReferenceRun[], resolutions: number[], finest: ReferenceRun) {
  const chainLength = fixture.model.segments.reduce((sum, _segment, s) => sum + segmentLength(fixture.model, s), 0)
  const n = fixture.model.inverseMass.length
  // Where the skeleton carries the tip's rest position at each update: the drawn shape the chain swings about.
  const baseTip = solver.times.map((t) => {
    const pose = new Float64Array(n * 3)
    evaluateBase(fixture.inputs.base, t, pose)
    return pose.subarray(fixture.tip * 3, fixture.tip * 3 + 3)
  })
  const solverTip = particleTrack(solver.positions, fixture.tip)
  const tipOf = (run: ReferenceRun): Float64Array[] => particleTrack(run.positions, fixture.tip)
  const read = (tip: Float64Array[]): ChainReadings => chainReadings(solver.times, baseTip, tip, chainLength, fixture.motionEnd)
  const byResolution = references.map((run, k) => ({ stepsPerSubstep: resolutions[k], ...read(tipOf(run)) }))
  const convergence = resolutions.slice(0, -1).map((r, k) => ({
    stepsPerSubstep: r,
    finer: resolutions[k + 1],
    maxTipDifference: maxDelta(tipOf(references[k]), tipOf(references[k + 1])),
  }))
  // The larger of the last two refinements: one pair can agree by coincidence while the next does not.
  const uncertainty = Math.max(...convergence.slice(-2).map(step => step.maxTipDifference))
  const tipDelta = maxDelta(solverTip, tipOf(finest))
  // The observed order needs two refinements by the same ratio.
  const latest = convergence[convergence.length - 1]
  const previous = convergence.at(-2)
  const ratio = latest.finer / latest.stepsPerSubstep
  const order = previous && previous.maxTipDifference > 0 && latest.maxTipDifference > 0 && previous.finer / previous.stepsPerSubstep === ratio
    ? Math.log(previous.maxTipDifference / latest.maxTipDifference) / Math.log(ratio)
    : null
  const flags: string[] = []
  if (tipDelta < SEPARATION * uncertainty)
    flags.push('solver-reference difference is within ten times the reference uncertainty: not resolved')
  if (order !== null && order < 0.5)
    flags.push('reference is not converging between its two finest resolutions')
  const [coarser, finer] = byResolution.slice(-2)
  if ((coarser.settleTimeAfterMotion === null) !== (finer.settleTimeAfterMotion === null)
    || Math.abs((coarser.settleTimeAfterMotion ?? 0) - (finer.settleTimeAfterMotion ?? 0)) > 1.5 / SOLVER_HZ) {
    flags.push('reference settle time changes by more than one update between its two finest resolutions')
  }
  return {
    kind: 'chain' as const,
    question: 'How far does the solver\'s chain depart from an ideal inextensible damped chain under the same abrupt turn, and how far does it swing, pop and settle?',
    setup: { bones: fixture.model.segments.length, boneLength: chainLength / fixture.model.segments.length, chainLength, massPerParticle: 1, motionEnd: fixture.motionEnd },
    solver: read(solverTip),
    reference: { ...read(tipOf(finest)), byResolution },
    comparison: {
      maxTipDelta: tipDelta,
      maxTipDeltaShare: tipDelta / chainLength,
      rmsTipDelta: rmsDelta(solverTip, tipOf(finest)),
      maxParticleDelta: maxDelta(solver.positions, finest.positions),
      timeOfMaxTipDelta: solver.times[argMaxDelta(solverTip, tipOf(finest))],
      attribution: 'scheme and modeling combined: the solver\'s position-based fixed-step scheme plus the modeling differences marked for chains. The pendulum fixture isolates the scheme on one bone.',
    },
    numerical: { convergence, observedOrder: order, uncertainty, flags },
    series: { times: solver.times, solverTip: solverTip.map(point), referenceTip: tipOf(finest).map(point), baseTip: baseTip.map(point) },
  }
}

interface ChainReadings {
  /** The tip's largest distance from where the skeleton carries its rest position, and when. */
  peakSwing: number
  peakSwingAt: number
  /** The same after the turn has stopped: the follow-through. */
  peakSwingAfterMotion: number
  peakSwingAfterMotionAt: number
  /** The tip's largest travel between two updates relative to its base, the size of a pop. */
  largestUpdateJump: number
  largestUpdateJumpAt: number
  /** Seconds after the motion ends until the tip stays within the settle share of the chain's length of its base. */
  settleTimeAfterMotion: number | null
}

function chainReadings(times: number[], baseTip: Float64Array[], tip: Float64Array[], chainLength: number, motionEnd: number): ChainReadings {
  const readings: ChainReadings = { peakSwing: 0, peakSwingAt: 0, peakSwingAfterMotion: 0, peakSwingAfterMotionAt: motionEnd, largestUpdateJump: 0, largestUpdateJumpAt: 0, settleTimeAfterMotion: null }
  let settled: number | null = null
  const offset = (k: number): number[] => [0, 1, 2].map(axis => tip[k][axis] - baseTip[k][axis])
  for (let k = 0; k < times.length; k++) {
    const away = Math.hypot(...offset(k))
    if (away > readings.peakSwing) {
      readings.peakSwing = away
      readings.peakSwingAt = times[k]
    }
    if (k > 0) {
      const was = offset(k - 1)
      const now = offset(k)
      const jump = Math.hypot(now[0] - was[0], now[1] - was[1], now[2] - was[2])
      if (jump > readings.largestUpdateJump) {
        readings.largestUpdateJump = jump
        readings.largestUpdateJumpAt = times[k]
      }
    }
    if (times[k] < motionEnd)
      continue
    if (away > readings.peakSwingAfterMotion) {
      readings.peakSwingAfterMotion = away
      readings.peakSwingAfterMotionAt = times[k]
    }
    if (away > SETTLE_SHARE * chainLength)
      settled = null
    else if (settled === null)
      settled = times[k]
  }
  readings.settleTimeAfterMotion = settled === null ? null : settled - motionEnd
  return readings
}

function readContact(fixture: ContactFixture, solver: SolverRun, perSubstep: SolverRun, references: ReferenceRun[], resolutions: number[]) {
  const { model } = fixture
  const particle = model.samples[fixture.sample].particle
  const reach = model.samples[fixture.sample].radius + model.colliders[fixture.collider].radius
  const rest = [0, 1, 2].map(axis => model.rest[particle * 3 + axis])
  const colliderTrack = perSubstep.colliders.map(state => state.subarray(fixture.collider * 3, fixture.collider * 3 + 3))
  const sweep: SweepReading = detectBetweenStepMisses(perSubstep.times, particleTrack(perSubstep.positions, particle), colliderTrack, reach)
  const intervalsOf = (run: ReferenceRun): [number, number][] =>
    run.contacts.find(contact => contact.sample === fixture.sample && contact.collider === fixture.collider)?.intervals ?? []
  const displacement = (track: Float64Array[]): number => Math.max(...track.map(p => Math.hypot(p[0] - rest[0], p[1] - rest[1], p[2] - rest[2])))
  const solverTrack = particleTrack(solver.positions, particle)
  const finest = references[references.length - 1]
  const referenceTrack = particleTrack(finest.positions, particle)
  const chord = fixture.offset < reach ? 2 * Math.sqrt(reach * reach - fixture.offset * fixture.offset) : 0
  const analyticEnter = chord > 0 ? fixture.crossing - chord / 2 / fixture.speed : null
  const contactOf = (run: ReferenceRun) => run.contacts.find(contact => contact.sample === fixture.sample && contact.collider === fixture.collider)
  const convergence = references.map((run, k) => ({
    stepsPerSubstep: resolutions[k],
    dt: SECONDARY_SUBSTEP / resolutions[k],
    intervals: intervalsOf(run),
    unanswered: contactOf(run)?.unanswered ?? [],
    peakDisplacement: displacement(particleTrack(run.positions, particle)),
    maxSampleDifferenceToFiner: k + 1 < references.length ? maxDelta(particleTrack(run.positions, particle), particleTrack(references[k + 1].positions, particle)) : null,
  }))
  // The sample's whole path, not only its peak: two kicks of equal size in different directions agree on the peak.
  const trajectoryUncertainty = Math.max(...convergence.slice(-3, -1).map(reading => reading.maxSampleDifferenceToFiner ?? 0))
  const last = convergence[convergence.length - 1]
  // The larger of the last two refinements: one pair can agree by coincidence while the next does not.
  const tail = convergence.slice(-3)
  const uncertainty = Math.max(...tail.slice(1).map((reading, k) => Math.abs(reading.peakDisplacement - tail[k].peakDisplacement)))
  const solverDisplacement = displacement(solverTrack)
  const referenceContact = intervalsOf(finest).length > 0
  const classification = !fixture.eligible
    ? 'excluded'
    : sweep.betweenStepMisses.length > 0 && sweep.overlappingStates === 0
      ? 'between-step-miss'
      : sweep.overlappingStates > 0
        ? 'caught'
        : referenceContact ? 'unexplained-reference-contact' : 'clear'
  const flags: string[] = []
  if (classification !== fixture.expect)
    flags.push(`classified ${classification}, fixture built as ${fixture.expect}`)
  if (fixture.eligible && referenceContact !== (classification !== 'clear'))
    flags.push('reference contact and the solver-state sweep disagree on whether the pair met')
  if (uncertainty > 0.01 * Math.max(last.peakDisplacement, 1e-12) && uncertainty > 1e-9)
    flags.push('reference peak displacement moves by more than 1% across its finest resolutions')
  if (trajectoryUncertainty > 0.01 * segmentLength(model, 0))
    flags.push('reference trajectory does not converge across its finest resolutions: its path, settling and the solver-to-reference trajectory delta are unresolved')
  for (const reading of convergence) {
    if (reading.unanswered.length > 0)
      flags.push(`reference at ${reading.stepsPerSubstep} steps per substep found a swept hit between clear states and never pushed the sample or gave it a contact impulse`)
  }
  if (new Set(convergence.map(reading => reading.intervals.length)).size > 1)
    flags.push('refinement changes the conclusion: the reference finds a different number of contact intervals at different resolutions')
  // What the geometry did, apart from what the solver did about it.
  const geometricCrossing = fixture.eligible && (sweep.overlappingStates > 0 || sweep.betweenStepMisses.length > 0)
  const solverResponse = solverDisplacement > RESPONSE_SHARE * segmentLength(model, 0)
  // The geometry an excluded pair would have met, so the control shows the exclusion was deliberate.
  const excludedOverlap = fixture.eligible ? null : detectBetweenStepMisses(perSubstep.times, particleTrack(perSubstep.positions, particle), colliderTrack, reach)
  return {
    kind: 'contact' as const,
    question: 'Does the solver see this crossing at its substep states, does its straight path between states pass inside the collider, and how does the high-resolution reference respond?',
    setup: { eligible: fixture.eligible, speed: fixture.speed, offset: fixture.offset, sampleRadius: model.samples[fixture.sample].radius, colliderRadius: model.colliders[fixture.collider].radius, reach, crossing: fixture.crossing, travelPerSubstep: fixture.speed * SECONDARY_SUBSTEP, chord, expect: fixture.expect },
    classification,
    geometricCrossing,
    solverResponse,
    analytic: {
      enter: analyticEnter,
      exit: analyticEnter === null ? null : fixture.crossing + chord / 2 / fixture.speed,
      meaning: 'closed-form contact interval against the sample at rest',
      // The reference's first contact step must hold the closed-form entry: the sample is at rest until then.
      referenceEnterInFirstStep: analyticEnter === null || !fixture.eligible ? null : intervalsOf(finest).length > 0 && intervalsOf(finest)[0][0] <= analyticEnter && analyticEnter <= intervalsOf(finest)[0][0] + SECONDARY_SUBSTEP / resolutions[resolutions.length - 1] + 1e-12,
      solverSweepEnterError: analyticEnter === null || sweep.betweenStepMisses.length === 0 ? null : Math.abs(sweep.betweenStepMisses[0].enter - analyticEnter),
    },
    solver: {
      overlappingSubstepStates: fixture.eligible ? sweep.overlappingStates : 0,
      betweenStepMisses: fixture.eligible ? sweep.betweenStepMisses : [],
      excludedPairGeometry: excludedOverlap,
      peakDisplacement: solverDisplacement,
      settleTime: settleTime(solver.times, solverTrack, rest, model, fixture.crossing),
    },
    reference: {
      contactIntervals: intervalsOf(finest),
      unansweredContactIntervals: contactOf(finest)?.unanswered ?? [],
      peakDisplacement: last.peakDisplacement,
      settleTime: settleTime(finest.times, referenceTrack, rest, model, fixture.crossing),
    },
    comparison: { maxSampleDelta: maxDelta(solverTrack, referenceTrack), peakDisplacementDifference: last.peakDisplacement - solverDisplacement },
    numerical: { convergence, peakDisplacementUncertainty: uncertainty, trajectoryUncertainty, flags },
    series: { times: solver.times, solverSample: solverTrack.map(point), referenceSample: referenceTrack.map(point) },
  }
}

/** Seconds from the first recorded time at or after `after` until the sample stays within the settle share of its rest. */
function settleTime(times: number[], track: Float64Array[], rest: number[], model: ContactFixture['model'], after: number): number | null {
  const length = segmentLength(model, 0)
  const first = times.find(t => t >= after) ?? after
  let settled: number | null = null
  for (let k = 0; k < times.length; k++) {
    if (times[k] < after)
      continue
    const away = Math.hypot(track[k][0] - rest[0], track[k][1] - rest[1], track[k][2] - rest[2])
    if (away > SETTLE_SHARE * length)
      settled = null
    else if (settled === null)
      settled = times[k]
  }
  return settled === null ? null : settled - first
}

function point(value: Float64Array): Point {
  return [value[0], value[1], value[2]]
}

function maxDelta(a: readonly Float64Array[], b: readonly Float64Array[]): number {
  if (a.length !== b.length)
    throw new Error(`cannot compare ${a.length} states with ${b.length}`)
  let largest = 0
  for (let k = 0; k < a.length; k++) {
    for (let i = 0; i < a[k].length; i += 3)
      largest = Math.max(largest, Math.hypot(a[k][i] - b[k][i], a[k][i + 1] - b[k][i + 1], a[k][i + 2] - b[k][i + 2]))
  }
  return largest
}

function argMaxDelta(a: readonly Float64Array[], b: readonly Float64Array[]): number {
  let best = 0
  let largest = -1
  a.forEach((state, k) => {
    const d = Math.hypot(state[0] - b[k][0], state[1] - b[k][1], state[2] - b[k][2])
    if (d > largest) {
      largest = d
      best = k
    }
  })
  return best
}

function rmsDelta(a: readonly Float64Array[], b: readonly Float64Array[]): number {
  const sum = a.reduce((total, state, k) => total + (state[0] - b[k][0]) ** 2 + (state[1] - b[k][1]) ** 2 + (state[2] - b[k][2]) ** 2, 0)
  return Math.sqrt(sum / a.length)
}

/** Mean time between upward zero crossings, linearly interpolated. */
function measuredPeriod(times: number[], values: number[]): number | null {
  const crossings: number[] = []
  for (let k = 1; k < values.length; k++) {
    if (values[k - 1] < 0 && values[k] >= 0)
      crossings.push(times[k - 1] + (times[k] - times[k - 1]) * (-values[k - 1]) / (values[k] - values[k - 1]))
  }
  return crossings.length >= 2 ? (crossings[crossings.length - 1] - crossings[0]) / (crossings.length - 1) : null
}

/** The mean ratio of each positive peak to the one before it. */
function decayPerPeriod(times: number[], values: number[]): number | null {
  const peaks: number[] = []
  for (let k = 1; k + 1 < values.length; k++) {
    if (values[k] > 0 && values[k] >= values[k - 1] && values[k] > values[k + 1])
      peaks.push(values[k])
  }
  if (peaks.length < 2 || times.length < 2)
    return null
  return (peaks[peaks.length - 1] / peaks[0]) ** (1 / (peaks.length - 1))
}
