import type { NaturalChannel } from '@proj-airi/stage-ui-live2d/composables/live2d/natural-motion/rig-profile'

import type { T2Runtime } from './runner'
import type { HeadExcursions, RigScreenProfile } from './screen-motion'

import { readLive2DRigProfile } from '@proj-airi/stage-ui-live2d/composables/live2d/natural-motion/rig-profile'

import { T2SetupError } from './errors'
import { startCubismFramework } from './runner'
import { headExcursions, measureRigScreenProfile } from './screen-motion'

/** Seconds of physics at rest before a control records. */
const settleSeconds = 3
/** Each control drives two one-second out-and-back cycles, then holds still for a second. */
const cycles = 2
const holdSeconds = 1
/** The head turn goes this share of the way from neutral to the end of its range. */
const turnShare = 0.5
/** A control whose drive moves no drawn part this far, in % of model height, gave no signal to check. */
const signalFloor = 0.05

/** The end of a range furthest from its default, so a drive always moves the parameter. */
const furthestEnd = (range: { min: number, max: number, neutral: number }) => range.max - range.neutral >= range.neutral - range.min ? range.max : range.min

export type HeadControlId = 'mouth' | 'eyes' | 'blink' | 'headTurn'

interface ControlRecipe {
  id: HeadControlId
  /** The channels the control drives, all at once; the others hold their defaults. */
  channels: readonly NaturalChannel[]
  /** The value a channel reaches at the peak of a cycle. */
  peak: (range: { min: number, max: number, neutral: number }) => number
  /** The control passes when the head anchor makes movements (`headTurn`) or makes none (the face). */
  expect: 'movement' | 'stillness'
}

const recipes: readonly ControlRecipe[] = [
  { id: 'mouth', channels: ['mouthOpen', 'mouthForm'], peak: furthestEnd, expect: 'stillness' },
  { id: 'eyes', channels: ['eyeX', 'eyeY'], peak: furthestEnd, expect: 'stillness' },
  // An open eye rests at its maximum, so its furthest end closes it.
  { id: 'blink', channels: ['eyeLOpen', 'eyeROpen'], peak: furthestEnd, expect: 'stillness' },
  { id: 'headTurn', channels: ['headX', 'headY', 'headZ'], peak: range => range.neutral + (range.max - range.neutral) * turnShare, expect: 'movement' },
]

export interface HeadControlResult {
  id: HeadControlId
  /** The parameters the control drove. Empty when the rig has none of them. */
  parameters: string[]
  /**
   * `missing` when the rig has none of the control's parameters, or its physics owns them; `silent` when a face
   * control's parameters move no drawn part, so there is nothing to keep the head anchor apart from.
   */
  verdict: 'pass' | 'fail' | 'missing' | 'silent'
  /**
   * How far the drive's peak moves the drawn part it moves furthest, posed without physics, in % of model height. A
   * head turn can read 0 on a rig that turns its head only through physics.
   */
  signal?: number
  /** The head anchor's movements while the control ran; absent when it did not run. */
  excursions?: HeadExcursions
}

export interface HeadCoverage {
  /** False when the rig cannot be trusted to measure head movement: its excursions are left out of conclusions. */
  measured: boolean
  /** Why the rig is not measured, one line each. Empty when it is. */
  gaps: string[]
  controls: HeadControlResult[]
}

/** Lists the coverage gaps of a rig's controls. A rig without a head anchor has a gap and runs no control. */
function headCoverage(headAnchor: readonly number[], controls: HeadControlResult[]): HeadCoverage {
  const gaps: string[] = []
  if (headAnchor.length === 0)
    gaps.push('no drawable moves with a head turn as far as the face does without moving with the mouth, eyes or blink')
  for (const control of controls) {
    if (control.verdict === 'missing')
      gaps.push(`${control.id}: the rig has no parameter of its own for this control`)
    else if (control.verdict === 'silent')
      gaps.push(`${control.id}: driving ${control.parameters.join(', ')} moved no drawn part`)
    else if (control.verdict === 'fail' && control.id === 'headTurn')
      gaps.push('headTurn: a head turn moved the head anchor too little to detect')
    else if (control.verdict === 'fail')
      gaps.push(`${control.id}: the head anchor moved ${control.excursions?.movements} time(s) while only the ${control.id} moved`)
  }
  return { measured: gaps.length === 0, gaps, controls }
}

/**
 * Checks that the head anchor follows the head and nothing else, at `hz` steps per second with the rig's physics. One
 * control at a time drives the mouth, the eye direction, the blink, or one head turn through two one-second cycles out
 * and back, with every other parameter at its default; the face controls must make no head movement and the head turn
 * must make at least one. Each control runs on a model of its own.
 */
export function runHeadControls(runtime: T2Runtime, profile: RigScreenProfile, hz: number): HeadCoverage {
  if (profile.headAnchor.length === 0)
    return headCoverage(profile.headAnchor, [])
  const { cubism4, rig } = runtime
  startCubismFramework(cubism4)
  const controls = recipes.map((recipe): HeadControlResult => {
    const moc = cubism4.CubismMoc.create(rig.moc)
    const core = moc.createModel()
    try {
      const physics = rig.physicsJson ? cubism4.CubismPhysics.create(rig.physicsJson) : undefined
      const raw = core.getModel()
      const parameters = raw.parameters
      const rigProfile = readLive2DRigProfile(parameters, physics?._physicsRig, rig.displayInfoJson)
      const ranges = recipe.channels.flatMap((channel) => {
        const range = rigProfile.channels.get(channel)
        return range && !rigProfile.physicsOutputs.has(range.id) ? [range] : []
      })
      if (ranges.length === 0)
        return { id: recipe.id, parameters: [], verdict: 'missing' }

      const anchor = profile.headAnchor
      const scale = 100 / profile.modelHeight
      const settleFrames = Math.round(settleSeconds * hz)
      const cycleFrames = Math.round(cycles * hz)
      const frames = cycleFrames + Math.round(holdSeconds * hz) + 1
      const x = new Float64Array(frames)
      const y = new Float64Array(frames)
      // The signal is read on a pose without physics, so a part still swinging from the settle cannot stand in for it.
      const pose = (amount: number) => {
        parameters.values.set(parameters.defaultValues)
        for (const range of ranges)
          parameters.values[range.index] = range.neutral + (recipe.peak(range) - range.neutral) * amount
        core.update()
        return profile.visible.map(index => centre(raw.drawables.vertexPositions[index]))
      }
      const rest = pose(0)
      const signal = Math.max(0, ...pose(1).map(([centreX, centreY], at) => Math.hypot(centreX - rest[at][0], centreY - rest[at][1]) * scale))
      const parametersDriven = ranges.map(range => range.id)
      // A head turn moves some rigs only through physics; its own pass needs a response, so it needs no signal check.
      if (recipe.expect === 'stillness' && signal < signalFloor)
        return { id: recipe.id, parameters: parametersDriven, verdict: 'silent', signal }
      for (let frame = -settleFrames; frame < frames; frame++) {
        // The raised cosine starts and ends each cycle at rest, so the drive has no step.
        const amount = frame > 0 && frame < cycleFrames ? (1 - Math.cos(2 * Math.PI * frame / hz)) / 2 : 0
        parameters.values.set(parameters.defaultValues)
        for (const range of ranges)
          parameters.values[range.index] = range.neutral + (recipe.peak(range) - range.neutral) * amount
        physics?.evaluate(core, 1 / hz)
        if (frame < 0)
          continue
        core.update()
        for (const index of anchor) {
          const [centreX, centreY] = centre(raw.drawables.vertexPositions[index])
          x[frame] += centreX * scale / anchor.length
          y[frame] += centreY * scale / anchor.length
        }
      }
      const excursions = headExcursions(x, y, hz)
      const pass = recipe.expect === 'movement' ? excursions.movements > 0 : excursions.movements === 0
      return { id: recipe.id, parameters: parametersDriven, verdict: pass ? 'pass' : 'fail', signal, excursions }
    }
    finally {
      core.release()
      moc.release()
    }
  })
  return headCoverage(profile.headAnchor, controls)
}

/** A rig's screen profile and its head coverage; without a profile, the setup error that refused the rig. */
export type HeadMeasure
  = | { profile: RigScreenProfile, coverage: HeadCoverage }
    | { profile: undefined, coverage: HeadCoverage, setupError: T2SetupError }

/**
 * Measures the rig's screen profile and runs the head controls on it. A profile that throws `T2SetupError` becomes a
 * coverage gap with no controls, and the error comes back with it: each caller decides whether the run goes on without
 * head measures. Any other error is thrown.
 */
export function measureHeadCoverage(runtime: T2Runtime, hz: number): HeadMeasure {
  let profile: RigScreenProfile
  try {
    profile = measureRigScreenProfile(runtime)
  }
  catch (error) {
    if (!(error instanceof T2SetupError))
      throw error
    return { profile: undefined, coverage: { measured: false, gaps: [`the rig has no head marker: ${error.message}`], controls: [] }, setupError: error }
  }
  return { profile, coverage: runHeadControls(runtime, profile, hz) }
}

/** The mean of a drawable's vertex positions, in canvas units. */
function centre(positions: ArrayLike<number>): [number, number] {
  let x = 0
  let y = 0
  for (let v = 0; v < positions.length; v += 2) {
    x += positions[v]
    y += positions[v + 1]
  }
  return [x / (positions.length / 2), y / (positions.length / 2)]
}
