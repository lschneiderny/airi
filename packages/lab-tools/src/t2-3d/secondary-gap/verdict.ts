import type { SubstepStage, TracedSubstep } from './tracer'

/**
 * What the solver did on one frame of a crossing's window, read from the trace.
 *
 * `meshDepth`: how deep the simulated triangle's deepest corner sits inside the crossed part's nearest eligible body,
 * model units, positive inside. `substeps`: the traced entries' clearances per substep (empty when the update ran none).
 */
export interface GapFrame {
  readonly frame: number
  readonly meshDepth: number
  readonly substeps: readonly TracedSubstep[]
}

/** How the solver met a crossing that the surface report judged to lie between samples. */
export type GapVerdict
  /** The crossing lies deeper inside a body of the part that no sample of the triangle may touch than inside any it may. */
  = | 'disabled-body'
  /** An eligible sample reached the body while the update's broad phase dropped that pair. */
    | 'candidate-missed'
  /** No eligible sample reached the body in the window while the mesh entered it, and none sits within its radius of the crossing. */
    | 'support-gap'
  /** No eligible sample reached the body, and the crossing lies outside every body the triangle may touch: no sample there could push it. */
    | 'outside-bodies'
  /** As `support-gap`, but the crossing lies off the plane of the sheet cell under it by more than the nearest sample's radius: the mesh hangs outside the sheet's sample volume, which no sample inside the cell covers. */
    | 'mesh-off-sheet'
  /** No eligible sample reached the body, but one sits within its radius of the crossing: the mesh lies off the sample's volume. */
    | 'mesh-off-sample'
  /** An eligible sample reached the body and the solver left it inside after the last length pass. */
    | 'unresolved-contact'
  /** An eligible sample reached the body and the solver pushed it out, while the mesh still crossed. */
    | 'held-sample-mesh-crossed'
  /** The trace holds no traced entry: nothing of the triangle may touch the part. */
    | 'no-entry'
  /** No eligible sample reached the body, and the crossing's place was not measured (frames after the onset). */
    | 'no-contact'

export interface GapSummary {
  readonly verdict: GapVerdict
  readonly reason: string
  /** Frames on which some traced entry the solver tested started a substep inside its body (the solver had to push). */
  readonly engagedFrames: readonly number[]
  /** The smallest clearance of any traced entry at each stage over the window. */
  readonly minClearance: Record<SubstepStage, number | null>
  /** Substeps in which an entry inside its body was not among the pairs the update's broad phase kept. */
  readonly missedTests: number
  /** Substeps traced in the window. */
  readonly substeps: number
  /** Frames on which the mesh sat inside the body. */
  readonly meshInsideFrames: readonly number[]
}

/** Clearance below this is a contact the solver must push, model units; above it rounding. */
const CONTACT_TOLERANCE = 1e-6
/** A sample left deeper than this after the last length pass is unresolved, model units. */
const UNRESOLVED = 1e-3

/** Where the onset's crossing point lies: its depth inside the deepest body the triangle may touch and the deepest it may not. */
export interface GapOnset {
  /** Distance from the crossing point to the nearest eligible sample's centre, over that sample's radius. */
  readonly nearestShare: number | null
  readonly eligibleDepth: number | null
  readonly disabledDepth: number | null
  /** The nearest eligible sample's radius. */
  readonly nearestRadius: number | null
  /** How far the crossing lies off the plane of the sheet cell whose footprint holds it, or null when no cell holds it. */
  readonly sheetOffset: number | null
}

/** Sums up a crossing's window, from its first frame up to the onset. */
export function summarizeGap(frames: readonly GapFrame[], entries: number, onset: GapOnset): GapSummary {
  const { nearestShare, eligibleDepth, disabledDepth, nearestRadius, sheetOffset } = onset
  const stages: SubstepStage[] = ['integrated', 'collided', 'contacted', 'final']
  const minClearance = Object.fromEntries(stages.map(stage => [stage, null])) as Record<SubstepStage, number | null>
  const engaged = new Set<number>()
  let missedTests = 0
  let substeps = 0
  let unresolved = false
  for (const { frame, substeps: list } of frames) {
    for (const substep of list) {
      substeps++
      for (const stage of stages) {
        for (const value of substep.clearance[stage])
          minClearance[stage] = Math.min(minClearance[stage] ?? Infinity, value)
      }
      substep.clearance.integrated.forEach((value, k) => {
        // A sample no push can move, pinned with its particles, is skipped by the solver, neither missed nor engaged.
        if (value < -CONTACT_TOLERANCE && substep.mobile[k]) {
          if (substep.active[k])
            engaged.add(frame)
          else
            missedTests++
        }
      })
      if (substep.clearance.final.some((value, k) => substep.active[k] && substep.mobile[k] && value < -UNRESOLVED))
        unresolved = true
    }
  }
  const meshInsideFrames = frames.filter(frame => frame.meshDepth > 0).map(frame => frame.frame)
  const base = { engagedFrames: [...engaged].sort((a, b) => a - b), minClearance, missedTests, substeps, meshInsideFrames }
  if (entries === 0)
    return { ...base, verdict: 'no-entry', reason: 'no sample of the triangle may touch a body of the crossed part' }
  if (missedTests > 0)
    return { ...base, verdict: 'candidate-missed', reason: `${missedTests} substep tests found an eligible sample inside a body the solver did not test in that update` }
  if (unresolved)
    return { ...base, verdict: 'unresolved-contact', reason: 'an eligible sample stayed inside its body after the last length pass' }
  // The solver's own failures on eligible pairs come first; a deeper body the triangle may not touch explains the rest.
  if (disabledDepth !== null && disabledDepth > 0 && disabledDepth > (eligibleDepth ?? -Infinity))
    return { ...base, verdict: 'disabled-body', reason: `the crossing lies ${disabledDepth.toPrecision(3)} inside a body no sample of the triangle may touch, deeper than inside any it may (${eligibleDepth?.toPrecision(3) ?? 'none'})` }
  if (engaged.size)
    return { ...base, verdict: 'held-sample-mesh-crossed', reason: `eligible samples reached the body on ${engaged.size} frames and the solver pushed them out; the mesh crossed anyway` }
  if (nearestShare === null)
    return { ...base, verdict: 'no-contact', reason: 'no eligible sample reached the body' }
  if (eligibleDepth === null || eligibleDepth <= 0)
    return { ...base, verdict: 'outside-bodies', reason: `no eligible sample reached the body, and the crossing lies outside every body the triangle may touch (${eligibleDepth?.toPrecision(3) ?? 'none'})` }
  if (nearestShare <= 1)
    return { ...base, verdict: 'mesh-off-sample', reason: 'no eligible sample reached the body, yet one covers the crossing point: the mesh lies outside that sample\'s volume' }
  if (sheetOffset !== null && nearestRadius !== null && sheetOffset > nearestRadius)
    return { ...base, verdict: 'mesh-off-sheet', reason: `no eligible sample reached the body; the crossing lies ${sheetOffset.toPrecision(3)} off the plane of the sheet cell under it, beyond the nearest sample's radius ${nearestRadius.toPrecision(3)}` }
  return { ...base, verdict: 'support-gap', reason: `no eligible sample reached the body in the window and none covers the crossing point${sheetOffset === null ? '; no sheet cell holds it' : ''}` }
}
