import type { SecondaryRig } from '@proj-airi/motion-driver-humanoid/secondary-solver'

/**
 * A sheet cell: two neighbouring bones of a sheet whose heads and whose ends the author joined with sideways links.
 * `corners` are the particles head 1, head 2, end 2, end 1, in that order around the cell.
 */
export interface SheetCell {
  readonly segments: readonly [number, number]
  readonly corners: readonly [number, number, number, number]
}

function key(a: number, b: number): number {
  return a < b ? a * 1_000_003 + b : b * 1_000_003 + a
}

/** The sheet cells of a rig that have a corner among `particles`. */
export function sheetCells(rig: SecondaryRig, particles: ReadonlySet<number>): SheetCell[] {
  const { segments, links } = rig
  const linked = new Set<number>()
  for (let l = 0; l < links.count; l++)
    linked.add(key(links.a[l], links.b[l]))
  const cells: SheetCell[] = []
  for (let s = 0; s < segments.count; s++) {
    for (let u = s + 1; u < segments.count; u++) {
      const [h1, e1, h2, e2] = [segments.from[s], segments.to[s], segments.from[u], segments.to[u]]
      if (h1 === h2 || e1 === e2 || !linked.has(key(h1, h2)) || !linked.has(key(e1, e2)))
        continue
      const corners = [h1, h2, e2, e1] as const
      if (corners.some(p => particles.has(p)))
        cells.push({ segments: [s, u], corners })
    }
  }
  return cells
}

type Vec3 = readonly [number, number, number]

/** Below this a barycentric weight still counts as inside, so a point on the shared diagonal falls in a triangle. */
const EDGE = 1e-9

/**
 * How far a point lies off a cell whose corners stand at `places` (head 1, head 2, end 2, end 1): the signed distance
 * from the plane of the cell triangle (head 1, head 2, end 2 or head 1, end 2, end 1) whose footprint holds the point's
 * projection, the smaller when both do. Null when neither holds it.
 */
export function cellOffset(places: readonly Vec3[], point: Vec3): number | null {
  const [h1, h2, e2, e1] = places
  const sub = (p: Vec3, q: Vec3): Vec3 => [p[0] - q[0], p[1] - q[1], p[2] - q[2]]
  const cross = (p: Vec3, q: Vec3): Vec3 => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]]
  const dot = (p: Vec3, q: Vec3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2]
  const offsets = [[h1, h2, e2], [h1, e2, e1]].flatMap(([a, b, c]) => {
    const n = cross(sub(b, a), sub(c, a))
    const area = dot(n, n)
    if (area < 1e-24)
      return []
    const r = sub(point, a)
    // Barycentric weights of the point's projection on the triangle's plane.
    const wb = dot(cross(r, sub(c, a)), n) / area
    const wc = dot(cross(sub(b, a), r), n) / area
    if (wb < -EDGE || wc < -EDGE || wb + wc > 1 + EDGE)
      return []
    return [dot(r, n) / Math.sqrt(area)]
  })
  return offsets.length ? offsets.reduce((x, y) => Math.abs(y) < Math.abs(x) ? y : x) : null
}
