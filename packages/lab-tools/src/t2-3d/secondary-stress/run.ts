import type { SecondaryRig } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import type { BaseMotion, Polyline, Vec3 } from '../physics-reference/model'
import type { Clock } from '../secondary-profile/instrument'
import type { BodyState, MotionRecipe } from './motion'
import type { Attach, BuiltRig, WatchedPair } from './rigs'

import { SECONDARY_MAX_SUBSTEPS, SECONDARY_SUBSTEP, SecondarySolver } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import { simulateReference } from '../physics-reference/reference'
import { outputDigest } from '../secondary-profile/replay'
import { bodyState, eventAt, GRAVITY } from './motion'
import { HIP_JOINT, referenceModel, segmentDistance } from './rigs'

/**
 * Diagnostic levels, not acceptance limits. A watched pair counts as penetrating past this share of the sample's
 * radius; a chain has settled once every tip stays within this share of its chain's length of where the skeleton
 * carries it.
 */
export const PENETRATION_SHARE = 0.01
export const SETTLE_SHARE = 0.01
/** Reference steps per solver substep. The difference between the two gives the reference's uncertainty. */
export const REFERENCE_RESOLUTIONS = [8, 16] as const
/** A solver-to-reference difference counts as resolved when it is this many times the reference's uncertainty. */
const SEPARATION = 10
const ON_GRID = 1e-9

/** The crouch geometry at full depth, from the recipe, radians and model units; zero for every other kind. */
interface Crouch { drop: number, pitch: number, lean: number }

function crouchOf(recipe: MotionRecipe): Crouch {
  const radians = (name: string): number => (recipe.drawn[name]?.value ?? 0) * Math.PI / 180
  return { drop: recipe.drawn.drop?.value ?? 0, pitch: radians('thighPitch'), lean: radians('lean') }
}

/** Turns a point about the horizontal x axis through `joint`; a positive angle carries points below it forward (+z). */
function pitchAbout(joint: ArrayLike<number>, angle: number, y: number, z: number): [number, number] {
  const dy = y - joint[1]
  const dz = z - joint[2]
  return [joint[1] + dy * Math.cos(angle) + dz * Math.sin(angle), joint[2] - dy * Math.sin(angle) + dz * Math.cos(angle)]
}

const HIPS: Vec3 = [0, 0, 0]

/**
 * Where the skeleton carries a drawn point at a body state. A crouch leans the torso forward about the hips, pitches
 * each thigh forward about its hip joint and lowers everything; then the body turns and moves.
 */
export function place(local: ArrayLike<number>, attach: Attach, state: BodyState, crouch: Crouch, out: Float64Array, offset = 0): void {
  const x = local[0]
  let [y, z] = [local[1], local[2]]
  if (attach === 'torso')
    [y, z] = pitchAbout(HIPS, -crouch.lean * state.crouch, y, z)
  else
    [y, z] = pitchAbout(HIP_JOINT[attach], crouch.pitch * state.crouch, y, z)
  y -= crouch.drop * state.crouch
  const cos = Math.cos(state.yaw)
  const sin = Math.sin(state.yaw)
  out[offset] = x * cos + z * sin + state.x
  out[offset + 1] = y + state.y
  out[offset + 2] = -x * sin + z * cos + state.z
}

/** The skeleton's inputs at one time: every particle's base position and every collider's ends. */
export interface FrameInputs {
  base: Float64Array
  colliderA: Float64Array
  colliderB: Float64Array
}

export function frameInputs(built: BuiltRig, recipe: MotionRecipe, t: number): FrameInputs {
  const state = bodyState(recipe, t)
  const crouch = crouchOf(recipe)
  const n = built.attach.length
  const base = new Float64Array(n * 3)
  for (let i = 0; i < n; i++)
    place(built.rest.subarray(i * 3, i * 3 + 3), built.attach[i], state, crouch, base, i * 3)
  const colliderA = new Float64Array(built.colliders.length * 3)
  const colliderB = new Float64Array(built.colliders.length * 3)
  built.colliders.forEach((collider, c) => {
    place(collider.a, collider.attach, state, crouch, colliderA, c * 3)
    place(collider.b ?? collider.a, collider.attach, state, crouch, colliderB, c * 3)
  })
  return { base, colliderA, colliderB }
}

export interface RateRun {
  hz: number
  /** Update times, seconds; the first is the reset. */
  times: number[]
  /** The exact prescribed inputs written at each update. */
  inputs: FrameInputs[]
  /**
   * The time of the solver's state after each update: its last substep, up to one substep before the update time,
   * and the inputs there as the solver interpolated them. Readings compare the state with these.
   */
  stateTimes: number[]
  stateInputs: FrameInputs[]
  positions: Float64Array[]
  substeps: number[]
  stretch: number[]
  /** With a clock only: per update after the reset, the `step` call's milliseconds and a digest of the solver's outputs after it. */
  stepMs: number[]
  outputs: string[]
}

/** The lowest rate whose updates never exceed the solver's substep cap, so no simulated time is dropped. */
export const MIN_HZ = 1 / (SECONDARY_SUBSTEP * SECONDARY_MAX_SUBSTEPS)

function lerpInputs(a: FrameInputs, b: FrameInputs, u: number): FrameInputs {
  const mix = (x: Float64Array, y: Float64Array): Float64Array => x.map((value, i) => value + (y[i] - value) * u)
  return { base: mix(a.base, b.base), colliderA: mix(a.colliderA, b.colliderA), colliderB: mix(a.colliderB, b.colliderB) }
}

/**
 * Drives the public `SecondarySolver` at `hz`. Each update writes the exact prescribed inputs for its own time, then
 * steps by 1 / hz, as the scene does; the solver interpolates them straight between updates at its substeps. The
 * first update resets. With `clock`, each `step` is timed from outside and the outputs are digested after the timer
 * stops.
 */
export function driveSolver(built: BuiltRig, recipe: MotionRecipe, hz: number, rig: SecondaryRig = built.rig, clock?: Clock): RateRun {
  if (hz < MIN_HZ - 1e-9)
    throw new Error(`${hz} Hz updates exceed the solver's ${SECONDARY_MAX_SUBSTEPS}-substep cap; use at least ${MIN_HZ} Hz`)
  const solver = new SecondarySolver(rig, { gravity: [0, -GRAVITY, 0] })
  // At custom rates the reference can end between updates. Include only updates through its final state.
  const updates = Math.floor(recipe.duration * hz + ON_GRID)
  const run: RateRun = { hz, times: [], inputs: [], stateTimes: [], stateInputs: [], positions: [], substeps: [], stretch: [], stepMs: [], outputs: [] }
  let simulated = 0
  for (let k = 0; k <= updates; k++) {
    const t = k / hz
    const inputs = frameInputs(built, recipe, t)
    solver.basePosition.set(inputs.base)
    built.samples.forEach((sample, s) => {
      for (let axis = 0; axis < 3; axis++)
        solver.sampleBase[s * 3 + axis] = inputs.base[sample.particle * 3 + axis]
    })
    solver.colliderA.set(inputs.colliderA)
    solver.colliderB.set(inputs.colliderB)
    let substeps = 0
    if (k === 0) {
      solver.reset()
    }
    else if (clock) {
      const started = clock()
      substeps = solver.step(1 / hz)
      run.stepMs.push(clock() - started)
      run.outputs.push(outputDigest(solver))
    }
    else {
      substeps = solver.step(1 / hz)
    }
    run.times.push(t)
    run.inputs.push(inputs)
    if (k === 0) {
      run.stateTimes.push(0)
      run.stateInputs.push(inputs)
    }
    else if (substeps === 0) {
      run.stateTimes.push(simulated)
      run.stateInputs.push(run.stateInputs[k - 1])
    }
    else {
      simulated += substeps * SECONDARY_SUBSTEP
      run.stateTimes.push(simulated)
      run.stateInputs.push(lerpInputs(run.inputs[k - 1], inputs, (simulated - run.times[k - 1]) * hz))
    }
    run.positions.push(Float64Array.from(solver.position))
    run.substeps.push(substeps)
    run.stretch.push(solver.boneStretch())
  }
  return run
}

const at3 = (values: ArrayLike<number>, i: number): [number, number, number] => [values[i * 3], values[i * 3 + 1], values[i * 3 + 2]]

/** How far a watched pair overlaps in one state, model units; negative is clear. */
function pairDepth(built: BuiltRig, pair: WatchedPair, position: Float64Array, inputs: FrameInputs): number {
  const sample = built.samples[pair.sample]
  const p = at3(position, sample.particle)
  if ('collider' in pair) {
    const collider = built.colliders[pair.collider]
    const a = at3(inputs.colliderA, pair.collider)
    const gap = collider.kind === 'sphere' ? Math.hypot(p[0] - a[0], p[1] - a[1], p[2] - a[2]) : segmentDistance(p, a, at3(inputs.colliderB, pair.collider))
    return sample.radius + collider.radius - gap
  }
  const other = built.samples[pair.other]
  const q = at3(position, other.particle)
  return sample.radius + other.radius - Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
}

function pairName(built: BuiltRig, pair: WatchedPair): string {
  return `${built.samples[pair.sample].id} ~ ${'collider' in pair ? built.colliders[pair.collider].id : built.samples[pair.other].id}`
}

/** The input behind a reading: the movement's event at that time and the skeleton's state. */
function inputAt(recipe: MotionRecipe, t: number) {
  const state = bodyState(recipe, t)
  return { event: eventAt(recipe, t), state: { ...state, yawDegrees: state.yaw * 180 / Math.PI } }
}

/** A run of consecutive states in which one watched pair overlaps past the penetration level. */
export interface Episode {
  pair: string
  /** States at which the episode is first and last seen, seconds. */
  start: number
  end: number
  updates: number
  peakDepth: number
  peakDepthShareOfRadius: number
  peakAt: number
  /** The movement and body state where the episode starts and where it peaks. */
  input: ReturnType<typeof inputAt>
  peakInput: ReturnType<typeof inputAt>
}

/**
 * Readings at the times of the solver's states, against the inputs it had there. Every value is a diagnostic: the
 * levels above mark episodes to look at and pass or fail nothing.
 */
export function readRun(built: BuiltRig, recipe: MotionRecipe, run: RateRun) {
  const { positions } = run
  const times = run.stateTimes
  const inputs = run.stateInputs

  // Penetration of each watched pair, grouped into that pair's episodes of consecutive states.
  const episodes: Episode[] = []
  const open: (Episode | null)[] = built.pairs.map(() => null)
  let touchingUpdates = 0
  for (let k = 0; k < times.length; k++) {
    let touching = false
    built.pairs.forEach((pair, p) => {
      const depth = pairDepth(built, pair, positions[k], inputs[k])
      const radius = built.samples[pair.sample].radius
      if (depth > -PENETRATION_SHARE * radius)
        touching = true
      // A non-finite state is reported by firstNonFinite, not as a penetration.
      if (!Number.isFinite(depth) || !(depth > PENETRATION_SHARE * radius)) {
        open[p] = null
        return
      }
      let episode = open[p]
      if (!episode) {
        episode = { pair: pairName(built, pair), start: times[k], end: times[k], updates: 0, peakDepth: -Infinity, peakDepthShareOfRadius: 0, peakAt: times[k], input: inputAt(recipe, times[k]), peakInput: inputAt(recipe, times[k]) }
        open[p] = episode
        episodes.push(episode)
      }
      episode.end = times[k]
      episode.updates++
      if (depth > episode.peakDepth) {
        episode.peakDepth = depth
        episode.peakDepthShareOfRadius = depth / radius
        episode.peakAt = times[k]
        episode.peakInput = inputAt(recipe, times[k])
      }
    })
    if (touching)
      touchingUpdates++
  }
  // Episodes were pushed in the order they started, so the first is the earliest.
  const worstEpisode = episodes.reduce<Episode | null>((best, episode) => !best || episode.peakDepth > best.peakDepth ? episode : best, null)

  // Each chain's tip against where the skeleton carries it: swing, the fastest change between two updates, settling.
  const chains = built.chains.map((chain) => {
    const tip = chain.particles[chain.particles.length - 1]
    const offsets = times.map((_t, k) => {
      const p = at3(positions[k], tip)
      const b = at3(inputs[k].base, tip)
      return [p[0] - b[0], p[1] - b[1], p[2] - b[2]]
    })
    let peakSwing = 0
    let peakSwingAt = 0
    let peakSpeed = 0
    let peakSpeedFrom = 0
    let peakSpeedAt = 0
    let settled: number | null = null
    for (let k = 0; k < times.length; k++) {
      const away = Math.hypot(...offsets[k])
      if (away > peakSwing) {
        peakSwing = away
        peakSwingAt = times[k]
      }
      if (k > 0 && times[k] > times[k - 1]) {
        const speed = Math.hypot(offsets[k][0] - offsets[k - 1][0], offsets[k][1] - offsets[k - 1][1], offsets[k][2] - offsets[k - 1][2]) / (times[k] - times[k - 1])
        if (speed > peakSpeed) {
          peakSpeed = speed
          peakSpeedFrom = times[k - 1]
          peakSpeedAt = times[k]
        }
      }
      if (times[k] < recipe.motionEnd - ON_GRID)
        continue
      if (away > SETTLE_SHARE * chain.length)
        settled = null
      else if (settled === null)
        settled = times[k]
    }
    return {
      chain: chain.id,
      length: chain.length,
      peakSwing,
      peakSwingShare: peakSwing / chain.length,
      peakSwingAt,
      peakSwingInput: inputAt(recipe, peakSwingAt),
      peakTipSpeed: peakSpeed,
      peakTipSpeedInterval: [peakSpeedFrom, peakSpeedAt] as [number, number],
      peakTipSpeedInput: inputAt(recipe, peakSpeedAt),
      settleAfterMotion: settled === null ? null : Math.max(settled - recipe.motionEnd, 0),
      offsets,
    }
  })

  // Each sheet's hem: its mean horizontal distance from its own centre, against the drawn one. It ignores where the
  // body has turned or moved, so it reads how far the garment opens or closes.
  const sheets = built.sheets.map((sheet) => {
    const spread = (position: Float64Array): number => {
      const [cx, cz] = [0, 2].map(axis => sheet.hem.reduce((sum, i) => sum + position[i * 3 + axis], 0) / sheet.hem.length)
      return sheet.hem.reduce((sum, i) => sum + Math.hypot(position[i * 3] - cx, position[i * 3 + 2] - cz), 0) / sheet.hem.length
    }
    const drawn = spread(built.rest)
    let narrowest = { ratio: Infinity, at: 0 }
    let widest = { ratio: -Infinity, at: 0 }
    times.forEach((t, k) => {
      const ratio = spread(positions[k]) / drawn
      if (ratio < narrowest.ratio)
        narrowest = { ratio, at: t }
      if (ratio > widest.ratio)
        widest = { ratio, at: t }
    })
    return { sheet: sheet.id, drawnHemSpread: drawn, narrowest: { ...narrowest, input: inputAt(recipe, narrowest.at) }, widest: { ...widest, input: inputAt(recipe, widest.at) } }
  })

  const stretchAt = run.stretch.indexOf(Math.max(...run.stretch))
  const nonFinite = positions.findIndex(state => state.some(value => !Number.isFinite(value)))
  const substepCounts: Record<string, number> = {}
  for (const count of run.substeps.slice(1))
    substepCounts[count] = (substepCounts[count] ?? 0) + 1
  return {
    updates: times.length - 1,
    substepsPerUpdate: substepCounts,
    inputChordError: chordError(built, recipe, run.hz),
    penetration: {
      episodes: episodes.length,
      penetratingPairStates: episodes.reduce((sum, episode) => sum + episode.updates, 0),
      touchingShare: touchingUpdates / times.length,
      first: episodes[0] ?? null,
      worst: worstEpisode,
    },
    chains: chains.map(({ offsets: _offsets, ...reading }) => reading),
    sheets,
    worstBoneStretch: { share: run.stretch[stretchAt], at: times[stretchAt] },
    firstNonFinite: nonFinite < 0 ? null : times[nonFinite],
    tipOffsets: chains.map(chain => chain.offsets),
  }
}

export type RunReading = ReturnType<typeof readRun>

/**
 * How far the straight line the solver draws between two updates' inputs strays from the prescribed motion at the
 * substep times inside them. It is exactly what the rate changes about the input: at update times both agree.
 */
function chordError(built: BuiltRig, recipe: MotionRecipe, hz: number) {
  const substeps = Math.round(recipe.duration / SECONDARY_SUBSTEP)
  let largest = 0
  let at = 0
  const cache = new Map<number, FrameInputs>()
  const inputsAt = (k: number): FrameInputs => {
    let inputs = cache.get(k)
    if (!inputs) {
      inputs = frameInputs(built, recipe, k / hz)
      cache.set(k, inputs)
    }
    return inputs
  }
  for (let j = 1; j <= substeps; j++) {
    const t = j * SECONDARY_SUBSTEP
    const k = Math.floor(t * hz + ON_GRID)
    const u = t * hz - k
    if (u < ON_GRID)
      continue
    const a = inputsAt(k)
    const b = inputsAt(k + 1)
    const exact = frameInputs(built, recipe, t)
    for (const key of ['base', 'colliderA', 'colliderB'] as const) {
      for (let i = 0; i < exact[key].length; i += 3) {
        const d = Math.hypot(...[0, 1, 2].map(axis => a[key][i + axis] + (b[key][i + axis] - a[key][i + axis]) * u - exact[key][i + axis]))
        if (d > largest) {
          largest = d
          at = t
        }
      }
    }
  }
  return { largest, at, meaning: 'largest distance, model units, between the solver\'s straight-line input at a substep time and the prescribed motion there' }
}

/**
 * Compares a rate with the 60 Hz run at every update time the two share: identical inputs there, and how far each
 * chain's tip offset differs, as a share of its chain's length. A shared update time is also a shared state time,
 * because both solvers have run every substep up to it.
 */
export function compareRates(built: BuiltRig, run: RateRun, reading: RunReading, against: RateRun, againstReading: RunReading) {
  const shared: [number, number][] = []
  run.times.forEach((t, k) => {
    const o = Math.round(t * against.hz)
    if (o < against.times.length && Math.abs(t * against.hz - o) < 1e-6)
      shared.push([k, o])
  })
  let inputDelta = 0
  let tipDelta = 0
  let tipDeltaAt = 0
  let tipDeltaChain = ''
  shared.forEach(([k, o]) => {
    for (const key of ['base', 'colliderA', 'colliderB'] as const) {
      run.inputs[k][key].forEach((value, i) => {
        inputDelta = Math.max(inputDelta, Math.abs(value - against.inputs[o][key][i]))
      })
    }
    built.chains.forEach((chain, c) => {
      const a = reading.tipOffsets[c][k]
      const b = againstReading.tipOffsets[c][o]
      const share = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / chain.length
      if (share > tipDelta) {
        tipDelta = share
        tipDeltaAt = run.times[k]
        tipDeltaChain = chain.id
      }
    })
  })
  return { sharedUpdates: shared.length, largestInputDifference: inputDelta, largestTipOffsetDifferenceShare: tipDelta, at: tipDeltaAt, chain: tipDeltaChain }
}

/** The prescribed inputs as polylines with a knot at every substep, for the reference. */
function referenceInputs(built: BuiltRig, recipe: MotionRecipe): { base: BaseMotion, colliders: Polyline[] } {
  const knots = Math.round(recipe.duration / SECONDARY_SUBSTEP)
  const base: BaseMotion = { times: [], poses: [] }
  const colliders: Polyline[] = built.colliders.map(() => ({ times: [], points: [] }))
  for (let j = 0; j <= knots; j++) {
    const t = j * SECONDARY_SUBSTEP
    const inputs = frameInputs(built, recipe, t)
    base.times.push(t)
    base.poses.push(inputs.base)
    colliders.forEach((line, c) => {
      line.times.push(t)
      line.points.push(at3(inputs.colliderA, c) as Vec3)
    })
  }
  return { base, colliders }
}

/**
 * Runs the offline reference of the physics-reference tool on a rig it supports, with the prescribed motion as knots
 * at every substep, and compares each rate's chain tips with it at the times of the solver's states.
 */
export function compareReference(built: BuiltRig, recipe: MotionRecipe, runs: { run: RateRun }[]) {
  if (built.referenceGaps.length > 0)
    return { supported: false as const, gaps: built.referenceGaps }
  const model = referenceModel(built)
  const inputs = referenceInputs(built, recipe)
  const references = REFERENCE_RESOLUTIONS.map(r => simulateReference(model, inputs, { dt: SECONDARY_SUBSTEP / r, duration: recipe.duration, recordEvery: r }))
  const [coarse, fine] = references
  const tipGap = (a: Float64Array, b: Float64Array, tip: number): number => Math.hypot(...[0, 1, 2].map(axis => a[tip * 3 + axis] - b[tip * 3 + axis]))
  let uncertainty = 0
  fine.times.forEach((_t, j) => {
    for (const chain of built.chains)
      uncertainty = Math.max(uncertainty, tipGap(fine.positions[j], coarse.positions[j], chain.particles[chain.particles.length - 1]) / chain.length)
  })
  // Every solver state falls on a substep, so each one has a reference state at the same time.
  const byRate = runs.map(({ run }) => {
    let largest = 0
    let at = 0
    run.stateTimes.forEach((t, k) => {
      const j = Math.round(t / SECONDARY_SUBSTEP)
      for (const chain of built.chains) {
        const share = tipGap(run.positions[k], fine.positions[j], chain.particles[chain.particles.length - 1]) / chain.length
        if (share > largest) {
          largest = share
          at = t
        }
      }
    })
    return { hz: run.hz, comparedStates: run.stateTimes.length, largestTipDifferenceShare: largest, at, resolved: largest > 0 && largest >= SEPARATION * uncertainty }
  })
  const contacts = fine.contacts.filter(contact => contact.intervals.length > 0).map(contact => ({
    pair: `${built.samples[contact.sample].id} ~ ${built.colliders[contact.collider].id}`,
    intervals: contact.intervals,
    unanswered: contact.unanswered,
  }))
  return {
    supported: true as const,
    inputs: 'the prescribed motion with a knot at every 1/240 s substep; the solver at each rate sees it exactly at its own update times and as straight lines between them (see inputChordError)',
    resolutions: REFERENCE_RESOLUTIONS,
    tipUncertaintyShare: uncertainty,
    worstConstraintError: Math.max(...references.map(r => r.worstConstraintError)),
    byRate,
    contacts,
    modelingDifferences: 'as listed in the physics-reference report: position-based fixed substeps, length velocity give-back, one-sweep lengths, damped gravity increment and push-out contact response',
  }
}
