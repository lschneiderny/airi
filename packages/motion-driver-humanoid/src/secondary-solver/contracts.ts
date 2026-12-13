/**
 * One simulated bone: it swings about the particle `from` and points at the particle `to`. Segments are stored parents
 * first, so one sweep from the first to the last visits every parent before its children.
 */
export interface SegmentTable {
  count: number
  from: Int32Array
  to: Int32Array
  /** The segment of the parent bone, or -1 when the skeleton places `from`. */
  parent: Int32Array
  restLength: Float64Array
  /** The author's joint limit as one cone, radians, measured against where the parent's swing points the bone. */
  limit: Float64Array
  /**
   * The compliance of a spring at the bone's end toward where the parent's swing points it; Infinity for none. The
   * reader fills it from the author's spring and the rest-sag rule (`applyHang`), and may rewrite it at any time.
   */
  restoreCompliance: Float64Array
  /**
   * 1 when the bone's spring and limit move only its end and never its head, which is the parent's end. The reader sets
   * it where it made the end up, from the file's tail or the body's axis, because the body sits on the bone's head.
   */
  endOnly: Uint8Array
}

/**
 * A distance between two particles that are not a bone's two ends: a sideways joint of a lattice, or a diagonal of the
 * quad two sideways bones span.
 */
export interface LinkTable {
  count: number
  a: Int32Array
  b: Int32Array
  rest: Float64Array
  /** The distance may fall short of `rest` by this much before the link turns hard. */
  shorten: Float64Array
  /** The distance may pass `rest` by this much before the link turns hard. */
  lengthen: Float64Array
  /** The spring toward `rest` inside that range; Infinity for none. 0 with no range is a hard link. */
  compliance: Float64Array
}

/**
 * How far a row of sideways links may bend where two of them meet. The middle particle `b` keeps its signed height over
 * the line from `a` to `c` between `low` and `high`. The height is measured across the bone `segment`, which ends at
 * `b`: along `normalize((c - a) x d)`, where `d` points along that bone. Its sign tells which side of the line `b` is
 * on, so the row cannot settle folded over onto its other side, where a distance would hold it as well.
 */
export interface BendTable {
  count: number
  a: Int32Array
  b: Int32Array
  c: Int32Array
  segment: Int32Array
  low: Float64Array
  high: Float64Array
}

/**
 * A collision sphere on the line between two particles, at `t` from `a` to `b`, or one a segment carries rigidly off its
 * line. A push on either moves `a` and `b` by their share at `t`.
 */
export interface SampleTable {
  count: number
  a: Int32Array
  b: Int32Array
  t: Float64Array
  radius: Float64Array
  /**
   * Per sample, the segment that carries it rigidly, or -1. A carried sample sits where the solver's `sampleBase` puts
   * it on the current skeleton, turned about the segment's head from where the skeleton points the segment to where it
   * points now; `a` and `b` are that segment's head and end. It meets colliders only, never other samples.
   */
  carrier: Int32Array
  /** The colliders this sample may touch are `candidates[candidateStart[s] .. candidateStart[s] + candidateCount[s])`. */
  candidateStart: Int32Array
  candidateCount: Int32Array
  candidates: Int32Array
  /**
   * Per candidate entry, how deep the sample may sit inside that collider before it is pushed: its depth there in the
   * rest pose, 0 when it rests outside.
   */
  allowance: Float64Array
  /**
   * Per candidate entry, 1 when the collider is on the bone the sample's chain hangs from; for a link's sample, on the
   * bone both its chains hang from. A round collider there pushes a sheet's sample out level instead of up, so an arm
   * that pins a skirt against the hips rarely lifts it over them. A sample whose level move would pass a capsule's end,
   * or that sits right above the axis, keeps the push along the nearest surface.
   */
  hangsFrom: Uint8Array
  /**
   * Per candidate entry, for a sample on a row that closes round the body (a skirt): the side of the sheet the collider
   * stays on, read once from the drawn pose. 1 pushes a sample on that side along its sheet's normal out of the
   * collider, -1 against it; 0, or a sample on the other side, keeps the push along the nearest surface. So does a sample
   * in reach of colliders on both of its sides, whose pushes along the one normal would cancel.
   */
  ringSide: Int8Array
  /**
   * Per sample, its joint group: the connected set of simulated bodies under the author's joints. Samples of different
   * groups keep apart; samples of one group never touch.
   */
  group: Int32Array
  /**
   * Per sample, the collision groups of its bodies as bits (one body for a bone's sample, two for a link's) and the
   * mask they share. Two samples may touch when each one's groups are all in the other's mask.
   */
  collisionGroups: Int32Array
  collisionMask: Int32Array
  /** Per sample, its centre in the rest pose, three numbers each. Two samples drawn closer than their radii keep that distance. */
  rest: Float64Array
}

export const COLLIDER_SPHERE = 0
export const COLLIDER_CAPSULE = 1
export const COLLIDER_BOX = 2

export type ColliderKind = typeof COLLIDER_SPHERE | typeof COLLIDER_CAPSULE | typeof COLLIDER_BOX

export interface ColliderTable {
  count: number
  kind: Uint8Array
  /** Sphere and capsule radius. */
  radius: Float64Array
  /** Box only: three half extents per collider, along the box's own axes. */
  halfExtents: Float64Array
  /** The radius of a sphere about the collider's centre that holds all of it. */
  boundRadius: Float64Array
}

/** The tables of one author's physics rig, built once when a model loads. Positions are in model units. */
export interface SecondaryRig {
  particleCount: number
  /** 0 marks a particle the skeleton places. */
  inverseMass: Float64Array
  /**
   * The author's linear damping, read as Bullet reads it: the share of velocity lost in one second. The solver takes it
   * from the particle's velocity relative to where the skeleton carries its rest position.
   */
  damping: Float64Array
  segments: SegmentTable
  links: LinkTable
  bends: BendTable
  samples: SampleTable
  colliders: ColliderTable
}

export interface SecondarySolverOptions {
  /** Gravity in model units per second squared. Default `[0, -98, 0]`, MMD's standard gravity. */
  gravity?: readonly [number, number, number]
}
