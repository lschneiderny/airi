import type { MovementFault } from './faults'
import type { Motion3dMovement } from './measure'

/** Why the movement reading is missing; a reading with any reason passes nothing. */
export type SecondaryReportMovementMissing = 'no-simulated-vertex' | `no-vertex:${'hair' | 'cloth'}` | 'frames-short' | 'non-finite-pose'

/**
 * The secondary report's `movement` block (#334): how hair and cloth move, per part, from the deformed mesh and the
 * simulated bones. `faults` lists faults written into the measure's own copy of the pose; a report with any is a
 * detector check and says nothing about the run's motion.
 */
export interface SecondaryReportMovement {
  readonly status: 'measured' | 'missing'
  readonly missing: readonly SecondaryReportMovementMissing[]
  readonly faults: readonly MovementFault[]
  readonly reading: Motion3dMovement | null
}

/**
 * The movement block of a run: missing when no vertex is simulated, a part has swung bones but no measured vertex (its
 * travel reads null), a scored frame went unmeasured, or a pose was not finite.
 */
export function movementBlock(reading: Motion3dMovement, scored: number, nonFinite: boolean, faults: readonly MovementFault[]): SecondaryReportMovement {
  const missing: SecondaryReportMovementMissing[] = [
    ...reading.vertices.hair + reading.vertices.cloth > 0 ? [] : ['no-simulated-vertex' as const],
    ...(['hair', 'cloth'] as const).flatMap(part => reading.bones[part] > 0 && reading.vertices[part] === 0 ? [`no-vertex:${part}` as const] : []),
    ...reading.frames === scored ? [] : ['frames-short' as const],
    ...nonFinite ? ['non-finite-pose' as const] : [],
  ]
  return { status: missing.length ? 'missing' : 'measured', missing, faults, reading }
}
