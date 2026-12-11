import type { SecondaryRig } from './contracts'

/**
 * MMD's standard gravity, model units per second squared. The rest-sag rule is sized against it and not against the
 * gravity setting, so lower gravity lifts hair and cloth toward their drawn shape and zero gravity holds them in it.
 */
export const REST_SAG_GRAVITY = 98

/** The hang setting's default, degrees: how far gravity may bend a joint at rest. */
export const DEFAULT_HANG_DEGREES = 8

/**
 * The rest-sag rule: gives every segment a spring toward its rest direction, stiff enough to carry the mass that hangs
 * below it at `hangDegrees` of bend, and writes it into `rig.segments.restoreCompliance`. Where the author's spring
 * (`authorCompliance`, Infinity for none) is stiffer, the author's spring wins. At 0 degrees only the author's springs
 * stay. The solver reads the table every substep, so a new setting applies in place without a reset.
 */
export function applyHang(rig: SecondaryRig, authorCompliance: Float64Array, hangDegrees: number): void {
  const { segments } = rig
  const angle = Math.max(hangDegrees, 0) * Math.PI / 180
  const below = massBelow(rig)
  for (let s = 0; s < segments.count; s++) {
    const sag = angle > 0 && below[s] > 0 ? segments.restLength[s] * angle / (below[s] * REST_SAG_GRAVITY) : Infinity
    segments.restoreCompliance[s] = Math.min(authorCompliance[s], sag)
  }
}

/**
 * Per segment, the mass of the moving particles it carries: its end, every particle of the segments below it, and the
 * heads of forked children it holds through links. Each particle counts once.
 */
export function massBelow(rig: SecondaryRig): Float64Array {
  const { segments, inverseMass } = rig
  const mass = (particle: number): number => inverseMass[particle] > 0 ? 1 / inverseMass[particle] : 0
  const below = new Float64Array(segments.count)
  // A segment without length ends on its own head, which the segment above already carries.
  for (let s = 0; s < segments.count; s++)
    below[s] = segments.from[s] === segments.to[s] ? 0 : mass(segments.to[s])
  // Children come after their parents, so a backward sweep adds every subtree before its parent reads it.
  for (let s = segments.count - 1; s >= 0; s--) {
    const parent = segments.parent[s]
    if (parent < 0)
      continue
    below[parent] += below[s]
    if (segments.from[s] !== segments.to[parent])
      below[parent] += mass(segments.from[s])
  }
  return below
}
