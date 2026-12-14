/** The unit normal of the triangle `a`, `b`, `c` of `v` into `out`; false for a degenerate triangle. */
function unitNormal(v: Float64Array, a: number, b: number, c: number, out: Float64Array): boolean {
  const e1x = v[b] - v[a]
  const e1y = v[b + 1] - v[a + 1]
  const e1z = v[b + 2] - v[a + 2]
  const e2x = v[c] - v[a]
  const e2y = v[c + 1] - v[a + 1]
  const e2z = v[c + 2] - v[a + 2]
  const nx = e1y * e2z - e1z * e2y
  const ny = e1z * e2x - e1x * e2z
  const nz = e1x * e2y - e1y * e2x
  const length = Math.hypot(nx, ny, nz)
  if (length === 0)
    return false
  out[0] = nx / length
  out[1] = ny / length
  out[2] = nz / length
  return true
}

/**
 * The slice of the triangle `p`, `q`, `r` of `v` through the plane at signed distances `dp`, `dq`, `dr`: its two ends
 * into `ends` (six numbers) and their positions along `line` into `along` from `slot`. The triangle must reach to both
 * sides of the plane.
 */
function slice(v: Float64Array, p: number, q: number, r: number, dp: number, dq: number, dr: number, line: Float64Array, ends: Float64Array, along: Float64Array, slot: number): void {
  let found = 0
  const corners = [p, q, r]
  const distances = [dp, dq, dr]
  for (let i = 0; i < 3 && found < 2; i++) {
    const j = (i + 1) % 3
    const di = distances[i]
    const dj = distances[j]
    let share = -1
    if (di === 0)
      share = 0
    else if (di * dj < 0)
      share = di / (di - dj)
    if (share < 0)
      continue
    const at = (slot + found) * 3
    for (let k = 0; k < 3; k++)
      ends[at + k] = v[corners[i] + k] + share * (v[corners[j] + k] - v[corners[i] + k])
    along[slot + found] = ends[at] * line[0] + ends[at + 1] * line[1] + ends[at + 2] * line[2]
    found++
  }
}

const normalA = new Float64Array(3)
const normalB = new Float64Array(3)
const line = new Float64Array(3)
const ends = new Float64Array(12)
const along = new Float64Array(4)

/** How long, in model units, the overlap of two slices must be before the triangles cross. */
const MIN_OVERLAP = 1e-9

/**
 * Whether two triangles of `v` (corner offsets `a0..a2` and `b0..b2`) cross: each reaches to both sides of the other's
 * plane, and their slices along the planes' common line overlap by more than a point. Triangles that only touch, a
 * corner on a face or two edges meeting in one point, and triangles in one plane do not cross.
 * Returns how deep they cross, or -1 without a crossing: the shortest move along either triangle's normal that takes the
 * other triangle to one side of its plane, so the depth does not grow with the size of the triangles. Writes the middle
 * of the overlap into `point`.
 */
export function triangleCrossing(v: Float64Array, a0: number, a1: number, a2: number, b0: number, b1: number, b2: number, point: Float64Array): number {
  if (!unitNormal(v, a0, a1, a2, normalA) || !unitNormal(v, b0, b1, b2, normalB))
    return -1
  const distance = (corner: number, n: Float64Array, origin: number) => (v[corner] - v[origin]) * n[0] + (v[corner + 1] - v[origin + 1]) * n[1] + (v[corner + 2] - v[origin + 2]) * n[2]
  const db0 = distance(b0, normalA, a0)
  const db1 = distance(b1, normalA, a0)
  const db2 = distance(b2, normalA, a0)
  const da0 = distance(a0, normalB, b0)
  const da1 = distance(a1, normalB, b0)
  const da2 = distance(a2, normalB, b0)
  // The depth: how far the triangle reaches to its shorter side of the other's plane, the smaller of the two.
  const depth = Math.min(
    Math.min(Math.max(db0, db1, db2, 0), Math.max(-db0, -db1, -db2, 0)),
    Math.min(Math.max(da0, da1, da2, 0), Math.max(-da0, -da1, -da2, 0)),
  )
  if (!(depth > 0))
    return -1
  line[0] = normalA[1] * normalB[2] - normalA[2] * normalB[1]
  line[1] = normalA[2] * normalB[0] - normalA[0] * normalB[2]
  line[2] = normalA[0] * normalB[1] - normalA[1] * normalB[0]
  const length = Math.hypot(line[0], line[1], line[2])
  if (length === 0)
    return -1
  for (let k = 0; k < 3; k++)
    line[k] /= length
  slice(v, a0, a1, a2, da0, da1, da2, line, ends, along, 0)
  slice(v, b0, b1, b2, db0, db1, db2, line, ends, along, 2)
  const loA = along[0] < along[1] ? 0 : 1
  const loB = along[2] < along[3] ? 2 : 3
  const lo = along[loA] > along[loB] ? loA : loB
  const hi = along[1 - loA] < along[5 - loB] ? 1 - loA : 5 - loB
  if (!(along[hi] - along[lo] > MIN_OVERLAP))
    return -1
  for (let k = 0; k < 3; k++)
    point[k] = (ends[lo * 3 + k] + ends[hi * 3 + k]) / 2
  return depth
}

export type Vec3 = readonly [number, number, number]

/** A collider placed in the world: a sphere (`a` = `b`), a capsule from `a` to `b`, or a box with its rotation's columns as axes. */
export type PlacedCollider
  = | { readonly kind: 'round', readonly a: Vec3, readonly b: Vec3, readonly radius: number }
    | { readonly kind: 'box', readonly centre: Vec3, readonly axes: readonly [Vec3, Vec3, Vec3], readonly half: Vec3 }

/** The signed distance from `p` to a collider's surface: negative inside. */
export function colliderDistance(collider: PlacedCollider, p: Vec3): number {
  if (collider.kind === 'round') {
    const { a, b, radius } = collider
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
    const ss = d[0] * d[0] + d[1] * d[1] + d[2] * d[2]
    const t = ss > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / ss)) : 0
    return Math.hypot(p[0] - a[0] - t * d[0], p[1] - a[1] - t * d[1], p[2] - a[2] - t * d[2]) - radius
  }
  const offset = [p[0] - collider.centre[0], p[1] - collider.centre[1], p[2] - collider.centre[2]]
  const q = collider.axes.map((axis, k) => Math.abs(offset[0] * axis[0] + offset[1] * axis[1] + offset[2] * axis[2]) - collider.half[k])
  const outside = Math.hypot(Math.max(q[0], 0), Math.max(q[1], 0), Math.max(q[2], 0))
  return outside + Math.min(Math.max(q[0], q[1], q[2]), 0)
}

export function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])]
}

/** A collider between two placements, at share `t`: ends, centre and axes interpolated linearly (axes renormalized). */
export function lerpCollider(from: PlacedCollider, to: PlacedCollider, t: number): PlacedCollider {
  if (from.kind === 'round' && to.kind === 'round')
    return { kind: 'round', a: lerp3(from.a, to.a, t), b: lerp3(from.b, to.b, t), radius: from.radius }
  if (from.kind === 'box' && to.kind === 'box') {
    const axes = from.axes.map((axis, k) => {
      const mixed = lerp3(axis, to.axes[k], t)
      const length = Math.hypot(...mixed) || 1
      return [mixed[0] / length, mixed[1] / length, mixed[2] / length] as const
    })
    return { kind: 'box', centre: lerp3(from.centre, to.centre, t), axes: [axes[0], axes[1], axes[2]], half: from.half }
  }
  throw new TypeError('a collider cannot change its shape')
}
