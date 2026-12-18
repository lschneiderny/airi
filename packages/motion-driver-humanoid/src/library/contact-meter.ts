import type { Foot, Pivot, Vec3 } from '@proj-airi/motion-library'

/** The point a planted foot holds still: its heel, also while it stands flat, or its ball. */
export type ContactPivot = 'heel' | 'ball'

/**
 * How her planted feet held over one frame, in the renderer's model units, measured at the point each planted foot
 * pivots on as the library's solver holds it.
 */
export interface PlantedContacts {
  /** The largest horizontal movement this frame of a planted point that kept the same landing and pivot; 0 when planted feet stay put. */
  skate: number
  /** Each planted point's distance from where it first stood on that landing and pivot; 0 for a foot in the air. */
  errorL: number
  errorR: number
  /** The share of measured feet that are planted. */
  contact: number
  /** The point each foot stands on, or null for a foot in the air. */
  pivots: Record<Foot, ContactPivot | null>
}

/**
 * Measures the library's planted feet on a renderer's final skeleton, the same way for every renderer: once a frame,
 * after the pose and physics, at each planted foot's heel or ball. A foot that lands anew or changes pivot starts a new
 * landing. Keep one meter per travel, and `clear` it when the travel places her somewhere new.
 */
export function createContactMeter() {
  const planted: Partial<Record<Foot, { id: number, pivot: ContactPivot, at: Vec3, landing: Vec3 }>> = {}

  /**
   * `contacts` are the performer's planted feet this frame, undefined when the library does not hold her; `feet` the
   * feet the rig has; `pointOf` reads a foot's heel or ball on the final bones.
   */
  function measure(contacts: Record<Foot, { pivot: Pivot['kind'], id: number } | null> | undefined, feet: readonly Foot[], pointOf: (foot: Foot, pivot: ContactPivot) => Vec3): PlantedContacts {
    const result: PlantedContacts = { skate: 0, errorL: 0, errorR: 0, contact: 0, pivots: { left: null, right: null } }
    for (const foot of feet) {
      const contact = contacts?.[foot]
      if (!contact) {
        delete planted[foot]
        continue
      }
      // The solver holds a flat foot by its heel.
      const pivot = contact.pivot === 'flat' ? 'heel' : contact.pivot
      const at = pointOf(foot, pivot)
      const before = planted[foot]
      const same = before !== undefined && before.id === contact.id && before.pivot === pivot
      if (same)
        result.skate = Math.max(result.skate, Math.hypot(at[0] - before.at[0], at[2] - before.at[2]))
      const landing = same ? before.landing : at
      result[foot === 'left' ? 'errorL' : 'errorR'] = Math.hypot(at[0] - landing[0], at[1] - landing[1], at[2] - landing[2])
      result.contact += 1 / feet.length
      result.pivots[foot] = pivot
      planted[foot] = { id: contact.id, pivot, at, landing }
    }
    return result
  }

  function clear(): void {
    delete planted.left
    delete planted.right
  }

  return { measure, clear }
}

export type ContactMeter = ReturnType<typeof createContactMeter>
