import type { GazePoint } from './gaze'
import type { RandomStream } from './random'

import { truncatedLognormal } from './random'

/**
 * The scripted whole-body idle kinds (idle variance plan, 3.1): acts written as a table of phases instead of a `case`
 * of their own. Natural owns their timing here; a body host owns what each phase does (`motion-driver-humanoid`'s
 * act scripts), phase for phase. Families C, D, F and H of the plan's catalogue that today's channels can play, and
 * family A's self-touch acts with one hand at a place on her body (the eye, the cheek, the lips, the thigh).
 */
export const IDLE_SCRIPTED_KINDS = ['side-bend', 'neck-stretch', 'shake-out', 'look-up', 'outfit-look', 'shoulder-look', 'fly-follow', 'head-shake', 'eye-rub', 'cheek-scratch', 'lip-tap', 'thigh-drum', 'nape-scratch', 'head-rub', 'hand-rub', 'hand-wring', 'thumb-twiddle', 'clap', 'push-stretch', 'wrist-glance', 'clasp-hold', 'hands-on-hips', 'hands-behind'] as const
export type IdleScriptedKind = typeof IDLE_SCRIPTED_KINDS[number]

/**
 * Where a phase looks, in Natural's eye space (x right of the viewer, which is her left; y up): `aside` is x toward the
 * act's drawn side, so a side of +1 (her right) looks at -x. `path` draws a point per phase, for something only she
 * sees.
 */
type ScriptLook = { readonly aside: number, readonly y: number } | 'path'

interface ScriptPhase {
  /** The phase's length, seconds: drawn uniformly in [min, max], or a held posture's hold (`POSTURE_HOLD`). */
  readonly seconds: readonly [min: number, max: number] | 'posture'
  readonly look?: ScriptLook
}

/**
 * A held posture's hold (idle variance plan 3.4): lognormal, median 49 s, 20 to 120 s at about two standard deviations
 * either side, redrawn outside them.
 */
const POSTURE_HOLD = { median: 49, logSd: 0.45, min: 20, max: 120 }

/** A held posture's hold, seconds, drawn from `random`. */
export function drawPostureHold(random: RandomStream): number {
  return truncatedLognormal(random, POSTURE_HOLD.median, POSTURE_HOLD.logSd, POSTURE_HOLD.min, POSTURE_HOLD.max)
}

/** Straight ahead, at the viewer. */
const AHEAD: ScriptLook = { aside: 0, y: 0 }
/** Down at her hands clasped in front. */
const DOWN: ScriptLook = { aside: 0, y: -0.5 }

/**
 * Each kind's phases, one table per variant. The body's script for the same kind and variant has as many phases.
 * Lengths are the layer's, sized so each phase completes its move at the performer's smoothness bound.
 */
const SCRIPTS: Record<IdleScriptedKind, readonly (readonly ScriptPhase[])[]> = {
  // Catalogue C: one arm over the head, the trunk bending away from it, held, then back.
  'side-bend': [[{ seconds: [1, 1.4] }, { seconds: [1, 1.8] }, { seconds: [1, 1.4] }]],
  // Catalogue C: 0 tilts an ear toward one shoulder and holds; 1 rolls the head from one shoulder, down, to the other.
  'neck-stretch': [
    [{ seconds: [0.8, 1.1] }, { seconds: [1.2, 2] }, { seconds: [0.8, 1] }],
    [{ seconds: [0.7, 0.9] }, { seconds: [0.7, 0.9] }, { seconds: [0.7, 0.9] }, { seconds: [0.3, 0.6] }, { seconds: [0.8, 1] }],
  ],
  // Catalogue C: 0 shakes the hands out, 1 rolls the wrists.
  'shake-out': [
    [{ seconds: [0.3, 0.4] }, { seconds: [1.2, 1.6] }, { seconds: [0.4, 0.5] }],
    [{ seconds: [0.4, 0.5] }, { seconds: [1.4, 2] }, { seconds: [0.4, 0.5] }],
  ],
  // Catalogue F: up at the ceiling, a little to one side.
  'look-up': [[{ seconds: [0.6, 0.8], look: { aside: 0.15, y: 0.35 } }, { seconds: [1.2, 2.2], look: { aside: 0.15, y: 0.35 } }, { seconds: [0.7, 0.9] }]],
  // Catalogue F: down at her own front, turning to one side and back as she looks herself over.
  'outfit-look': [[{ seconds: [0.6, 0.8], look: { aside: 0, y: -0.45 } }, { seconds: [1.2, 1.8], look: { aside: 0, y: -0.45 } }, { seconds: [1, 1.4], look: { aside: 0, y: -0.45 } }, { seconds: [0.6, 0.8] }]],
  // Catalogue F: over one shoulder, the trunk turning with the head.
  'shoulder-look': [[{ seconds: [0.7, 0.9], look: { aside: 1, y: 0.05 } }, { seconds: [1, 1.8], look: { aside: 1, y: 0.05 } }, { seconds: [0.8, 1] }]],
  // Catalogue F: the eyes follow something only she sees, from point to point, then come back.
  'fly-follow': [[{ seconds: [0.35, 0.6], look: 'path' }, { seconds: [0.35, 0.6], look: 'path' }, { seconds: [0.35, 0.6], look: 'path' }, { seconds: [0.35, 0.6], look: 'path' }, { seconds: [0.5, 0.7] }]],
  // Catalogue H: a quick shake of the head, then she lifts it, awake.
  'head-shake': [[{ seconds: [0.9, 1.2] }, { seconds: [0.5, 0.7] }, { seconds: [0.5, 0.7] }]],
  // Catalogue A: the hand goes to the place, rubs, scratches, taps or drums there, and goes home. The face acts' hands
  // travel about an arm length each way; the hanging hand only moves in to the thigh. The face acts look ahead until the
  // hand leaves the face: the glance holds her `idle-act` claim, so no free glance turns the head and carries the face
  // away from a fingertip held on it.
  'eye-rub': [[{ seconds: [0.8, 1], look: AHEAD }, { seconds: [1.2, 1.8], look: AHEAD }, { seconds: [0.9, 1.1] }]],
  'cheek-scratch': [[{ seconds: [0.8, 1], look: AHEAD }, { seconds: [1, 1.6], look: AHEAD }, { seconds: [0.9, 1.1] }]],
  'lip-tap': [[{ seconds: [0.8, 1], look: AHEAD }, { seconds: [1.2, 2], look: AHEAD }, { seconds: [0.9, 1.1] }]],
  'thigh-drum': [[{ seconds: [0.5, 0.7] }, { seconds: [1.4, 2.4] }, { seconds: [0.5, 0.7] }]],
  // Behind the head the hand rises up over the shoulder and back, farther than to the face, and the head holds still
  // under it as it does under a hand on the face.
  'nape-scratch': [[{ seconds: [1, 1.2], look: AHEAD }, { seconds: [1.2, 2], look: AHEAD }, { seconds: [0.4, 0.5], look: AHEAD }, { seconds: [0.9, 1.1] }]],
  'head-rub': [[{ seconds: [1, 1.2], look: AHEAD }, { seconds: [1.4, 2.2], look: AHEAD }, { seconds: [0.4, 0.5], look: AHEAD }, { seconds: [0.9, 1.1] }]],
  // Catalogue A's hands together: both hands meet low in front at the clasp, rub, wring or twiddle the thumbs, and part.
  // The twiddle looks down at the thumbs.
  'hand-rub': [[{ seconds: [0.8, 1] }, { seconds: [2, 3] }, { seconds: [0.8, 1] }]],
  'hand-wring': [[{ seconds: [0.8, 1] }, { seconds: [2, 3] }, { seconds: [0.8, 1] }]],
  'thumb-twiddle': [[{ seconds: [0.8, 1], look: DOWN }, { seconds: [2, 3], look: DOWN }, { seconds: [0.8, 1] }]],
  // S4b: the clap's hands rise apart, meet at the end of the short second phase (the beat), rest together and part. The
  // push stretch reaches far, so it rises and goes home slower than the hands together. The wrist glance looks down at
  // the wrist while the forearm is up.
  'clap': [[{ seconds: [0.6, 0.8] }, { seconds: [0.15, 0.18] }, { seconds: [0.3, 0.5] }, { seconds: [0.7, 0.9] }]],
  'push-stretch': [[{ seconds: [1.3, 1.5] }, { seconds: [1.5, 2.5] }, { seconds: [1.4, 1.6] }]],
  'wrist-glance': [[{ seconds: [0.8, 1], look: DOWN }, { seconds: [1, 1.6], look: DOWN }, { seconds: [0.8, 1] }]],
  // S5a, catalogue E: the hands clasped in front held as a posture, polite and listening, then parted.
  'clasp-hold': [[{ seconds: [0.8, 1] }, { seconds: 'posture' }, { seconds: [0.8, 1] }]],
  // S5c, catalogue E: both hands on the hips, or one (variant 1), held as a posture.
  'hands-on-hips': [
    [{ seconds: [0.9, 1.1] }, { seconds: 'posture' }, { seconds: [0.9, 1.1] }],
    [{ seconds: [0.9, 1.1] }, { seconds: 'posture' }, { seconds: [0.9, 1.1] }],
  ],
  // S5d, catalogue E: both hands behind the back, held as a posture, in and out through the elbows swung back.
  'hands-behind': [[{ seconds: [0.8, 1] }, { seconds: [0.6, 0.8] }, { seconds: 'posture' }, { seconds: [0.6, 0.8] }, { seconds: [0.8, 1] }]],
}

export function isIdleScriptedKind(kind: string): kind is IdleScriptedKind {
  return (IDLE_SCRIPTED_KINDS as readonly string[]).includes(kind)
}

/** A script's phases at one variant, for a host that checks its own table against this one. */
export function idleScriptPhaseCounts(kind: IdleScriptedKind): readonly number[] {
  return SCRIPTS[kind].map(phases => phases.length)
}

/** The timing record of one scripted act: its variant, each phase's seconds, and its glances relative to its start. */
export interface IdleScriptTiming {
  readonly variant: 0 | 1
  readonly phases: readonly number[]
  readonly glances: readonly { readonly at: number, readonly point: GazePoint, readonly hold: number }[]
}

/**
 * Resolves a scripted act once, when it starts: the variant, every phase's length, and where it looks. Consecutive
 * phases with the same look share one glance; a `path` phase looks at a new point inside the space a fly would cross
 * in front of her.
 */
export function resolveIdleScript(kind: IdleScriptedKind, side: -1 | 1, random: RandomStream): IdleScriptTiming {
  const variants = SCRIPTS[kind]
  const variant: 0 | 1 = variants.length > 1 && random() >= 0.5 ? 1 : 0
  const table = variants[variant]
  const phases = table.map(({ seconds }) => seconds === 'posture' ? drawPostureHold(random) : seconds[0] + (seconds[1] - seconds[0]) * random())
  const glances: { at: number, point: GazePoint, hold: number }[] = []
  let at = 0
  table.forEach((phase, index) => {
    const look = phase.look
    if (look !== undefined) {
      const point = look === 'path'
        ? { x: -0.6 + 1.2 * random(), y: -0.1 + 0.6 * random() }
        : { x: -side * look.aside, y: look.y }
      const last = glances.at(-1)
      const before = table[index - 1]?.look
      if (look !== 'path' && last && before !== undefined && before !== 'path' && before.aside === look.aside && before.y === look.y)
        last.hold += phases[index]
      else
        glances.push({ at, point, hold: phases[index] })
    }
    at += phases[index]
  })
  return { variant, phases, glances }
}
