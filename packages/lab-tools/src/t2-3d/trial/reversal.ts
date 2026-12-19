import type { Foot, Vec3 } from '@proj-airi/motion-library'

const FEET = ['left', 'right'] as const

/**
 * Below this speed along the discarded direction, in leg lengths per second, the root counts as checked: stopped, or
 * turned off the old line. About a twentieth of her walking speed.
 */
export const CHECKED_SPEED = 0.08

/** One frame of the final body after the format's own frame, in leg lengths. */
export interface SupportFrame {
  /** The final hips. */
  root: Vec3
  /** The final ankle of each foot. */
  ankles: Record<Foot, Vec3>
  /**
   * Each foot the performer plants this frame, the pivot that holds it, and whether the final pivot sits on its anchor
   * within the contact limit. Null while the foot swings.
   */
  support: Record<Foot, { pivot: 'heel' | 'flat' | 'ball', grounded: boolean } | null>
}

/**
 * What the body does with the first free step after a reversal cue.
 * - `brake`: the step lands and the root stops on the old line before another foot lifts, and stays stopped until
 *   that next step lands.
 * - `redirect`: as for a brake, but the root already moves toward the new goal or off the old line.
 * - `late-brake`: the first step carries her on, and only the step after it checks the root.
 * - `extra-stride`: neither of the first two steps checks the root.
 * - `lost-anchor`: a frame from the cue until the root is checked holds no foot on its anchor.
 * - `no-step`: no foot planted at the cue lifts again in the scene.
 */
export type ReversalOutcome = 'brake' | 'redirect' | 'late-brake' | 'extra-stride' | 'lost-anchor' | 'no-step'

export interface ReversalReading {
  outcome: ReversalOutcome
  /** The foot that makes the first free step, and the foot that carries her through it. */
  free: Foot | null
  support: Foot | null
  /** Frames of the first free step: lift-off and landing, null when it never lands. */
  lift: number | null
  landing: number | null
  /** The pivot the support foot rolls onto by the landing: heel, flat or ball. */
  supportPivot: 'heel' | 'flat' | 'ball' | null
  /** How far the free ankle moves along the discarded direction during the step, leg lengths. */
  freeTravel: number | null
  /** How far the free ankle lands ahead of the support ankle along the discarded direction, leg lengths. */
  landingLead: number | null
  /** Root speed along the discarded direction on the cue frame and the landing frame, leg lengths per second. */
  speedAtCue: number
  speedAtLanding: number | null
  /** The first frame at or after the landing on which the root is checked, and the next lift after the landing. */
  checked: number | null
  nextLift: number | null
  /** The first frame after the cue on which the root moves toward the new goal faster than the checked speed. */
  heading: number | null
  /** The first frame from the cue with no foot on its anchor. */
  unanchored: number | null
}

/** The free step of `foot` from frame `from`: the first lift at or after it and the landing after that. */
function stepOf(frames: readonly SupportFrame[], foot: Foot, from: number): { lift: number, landing: number | null } | null {
  let lift = -1
  for (let index = from; index < frames.length; index++) {
    if (!frames[index]!.support[foot]) {
      lift = index
      break
    }
  }
  if (lift < 0)
    return null
  for (let index = lift + 1; index < frames.length; index++) {
    if (frames[index]!.support[foot])
      return { lift, landing: index }
  }
  return { lift, landing: null }
}

/** The first frame from `from` on, `from` included, on which any foot that was planted on the frame before lifts. */
function nextLiftAfter(frames: readonly SupportFrame[], from: number): number | null {
  for (let index = Math.max(1, from); index < frames.length; index++) {
    if (FEET.some(foot => frames[index - 1]!.support[foot] && !frames[index]!.support[foot]))
      return index
  }
  return null
}

/**
 * Reads the first free step after a reversal cue from the final body: which foot lifts, which carries her, where the
 * free foot lands, and whether the root stops travelling toward the discarded goal before another foot lifts.
 *
 * `direction` is the horizontal unit direction toward the discarded goal at the cue, as [x, z]. `cue` is the frame the
 * director receives the new goal on. A brake already under way when the cue arrives passes when its step checks the
 * root; the track that was chosen does not matter.
 */
export function readReversal(frames: readonly SupportFrame[], cue: number, direction: readonly [number, number], dt: number): ReversalReading {
  const along = (index: number): number => {
    if (index <= 0)
      return 0
    const a = frames[index - 1]!.root
    const b = frames[index]!.root
    return ((b[0] - a[0]) * direction[0] + (b[2] - a[2]) * direction[1]) / dt
  }
  const lateral = (index: number): number => {
    if (index <= 0)
      return 0
    const a = frames[index - 1]!.root
    const b = frames[index]!.root
    return Math.abs((b[0] - a[0]) * -direction[1] + (b[2] - a[2]) * direction[0]) / dt
  }
  const ankleAlong = (point: Vec3) => point[0] * direction[0] + point[2] * direction[1]
  const anchored = (frame: SupportFrame) => FEET.some(foot => frame.support[foot]?.grounded)
  // The step after a landing: the next lift from it on, and where the window of that step ends, at its landing.
  const stepAfter = (landing: number) => {
    const lift = nextLiftAfter(frames, landing)
    const step = lift === null ? null : FEET.map(foot => stepOf(frames, foot, lift)).find(candidate => candidate?.lift === lift)
    return { lift, landing: step?.landing ?? null }
  }
  // The first frame after `landing` and before the next lift from which the root stays checked through the landing of
  // that next step: a pause that gives way to more travel toward the old goal does not count.
  const checkedAfter = (landing: number): number | null => {
    const next = stepAfter(landing)
    // The landing frame itself counts: the hips' speed on it is how she leaves the step.
    const end = next.landing === null ? frames.length : next.landing + 1
    let checked: number | null = null
    for (let index = landing; index < end; index++) {
      if (along(index) > CHECKED_SPEED)
        checked = null
      else if (index < (next.lift ?? frames.length))
        checked ??= index
    }
    return checked
  }
  let heading: number | null = null
  for (let index = cue + 1; index < frames.length; index++) {
    if (along(index) < -CHECKED_SPEED) {
      heading = index
      break
    }
  }
  const reading: ReversalReading = { outcome: 'no-step', free: null, support: null, lift: null, landing: null, supportPivot: null, freeTravel: null, landingLead: null, speedAtCue: along(cue), speedAtLanding: null, checked: null, nextLift: null, heading, unanchored: null }

  // The first free step: the first foot planted before the cue update to lift from it on. A foot that lifts on the cue
  // update counts; a swing already under way finishes first.
  const planted = FEET.filter(foot => frames[cue - 1]?.support[foot])
  const steps = planted.flatMap((foot) => {
    const step = stepOf(frames, foot, cue)
    return step ? [{ foot, ...step }] : []
  }).sort((a, b) => a.lift - b.lift)
  const first = steps[0]
  if (!first)
    return reading
  reading.free = first.foot
  reading.support = first.foot === 'left' ? 'right' : 'left'
  reading.lift = first.lift
  reading.landing = first.landing

  const unanchoredFrom = (until: number) => {
    for (let index = cue; index < Math.min(until, frames.length); index++) {
      if (!anchored(frames[index]!))
        return index
    }
    return null
  }

  if (first.landing === null) {
    reading.unanchored = unanchoredFrom(frames.length)
    reading.outcome = reading.unanchored === null ? 'extra-stride' : 'lost-anchor'
    return reading
  }
  const landingFrame = frames[first.landing]!
  reading.supportPivot = landingFrame.support[reading.support]?.pivot ?? null
  reading.freeTravel = ankleAlong(landingFrame.ankles[first.foot]) - ankleAlong(frames[first.lift - 1]!.ankles[first.foot])
  reading.landingLead = ankleAlong(landingFrame.ankles[first.foot]) - ankleAlong(landingFrame.ankles[reading.support])
  reading.speedAtLanding = along(first.landing)
  const next = stepAfter(first.landing)
  reading.nextLift = next.lift
  reading.checked = checkedAfter(first.landing)

  let outcome: ReversalOutcome
  let settled: number
  if (reading.checked !== null) {
    const index = reading.checked
    outcome = along(index) < -CHECKED_SPEED || lateral(index) > CHECKED_SPEED ? 'redirect' : 'brake'
    settled = index
  }
  else {
    // The step after: does its landing check the root before a third lift?
    const late = next.landing === null ? null : checkedAfter(next.landing)
    outcome = late === null ? 'extra-stride' : 'late-brake'
    settled = late ?? frames.length
  }
  reading.unanchored = unanchoredFrom(settled + 1)
  reading.outcome = reading.unanchored === null ? outcome : 'lost-anchor'
  return reading
}

/** Whether the first free step after the cue carried her on toward the discarded goal or lost her footing. */
export function strideTowardOldGoal(reading: ReversalReading): boolean {
  return reading.outcome !== 'brake' && reading.outcome !== 'redirect'
}
