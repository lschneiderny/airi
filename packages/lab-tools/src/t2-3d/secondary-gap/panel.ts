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

/**
 * The rig with a panel sample on each given cell: two samples at the middles of the cell's diagonals, which both sit at
 * the cell's centre when it is flat and share any push with all four corners. Each takes the smallest radius and the
 * colliders that every sample on the cell's two bones may touch, with the deepest rest allowance and the ring side and
 * hang flag those samples give the collider. Samples stay in their order, so every existing index keeps its meaning;
 * the new ones follow them.
 */
export function withPanelSamples(rig: SecondaryRig, cells: readonly SheetCell[]): { rig: SecondaryRig, added: number[] } {
  const { samples } = rig
  const onCell = (cell: SheetCell) => {
    const ends = new Set(cell.corners)
    return Array.from({ length: samples.count }, (_, s) => s).filter(s => samples.carrier[s] < 0 && ends.has(samples.a[s]) && ends.has(samples.b[s]))
  }
  const entriesOf = (s: number) => Array.from({ length: samples.candidateCount[s] }, (_, k) => samples.candidateStart[s] + k)
  const extra: { a: number, b: number, t: number, radius: number, entries: { collider: number, allowance: number, ringSide: number, hangsFrom: number }[], group: number, groups: number, mask: number, rest: number[] }[] = []
  for (const cell of cells) {
    const own = onCell(cell)
    if (!own.length)
      continue
    const shared = own.map(s => new Set(entriesOf(s).map(entry => samples.candidates[entry])))
    const colliders = [...shared[0]].filter(c => shared.every(set => set.has(c))).sort((x, y) => x - y)
    const entries = colliders.map((collider) => {
      const found = own.flatMap(s => entriesOf(s).filter(entry => samples.candidates[entry] === collider))
      return {
        collider,
        allowance: Math.max(...found.map(entry => samples.allowance[entry])),
        ringSide: samples.ringSide[found[0]],
        hangsFrom: samples.hangsFrom[found[0]],
      }
    })
    const radius = Math.min(...own.map(s => samples.radius[s]))
    const groups = own.reduce((bits, s) => bits | samples.collisionGroups[s], 0)
    const mask = own.reduce((bits, s) => bits & samples.collisionMask[s], -1)
    const [h1, h2, e2, e1] = cell.corners
    const restOf = (p: number, q: number) => {
      // Rest centres of the end samples stand for the corners' rest places.
      const at = (particle: number) => {
        const s = own.find(sample => samples.a[sample] === particle && samples.b[sample] === particle)
        return s === undefined ? null : [samples.rest[s * 3], samples.rest[s * 3 + 1], samples.rest[s * 3 + 2]]
      }
      const [x, y] = [at(p), at(q)]
      return x && y ? x.map((value, k) => (value + y[k]) / 2) : [0, 0, 0]
    }
    extra.push({ a: h1, b: e2, t: 0.5, radius, entries, group: samples.group[own[0]], groups, mask, rest: restOf(h1, e2) })
    extra.push({ a: h2, b: e1, t: 0.5, radius, entries, group: samples.group[own[0]], groups, mask, rest: restOf(h2, e1) })
  }
  const count = samples.count + extra.length
  const candidateCount = Int32Array.from([...samples.candidateCount, ...extra.map(sample => sample.entries.length)])
  const candidateStart = new Int32Array(count)
  for (let s = 1; s < count; s++)
    candidateStart[s] = candidateStart[s - 1] + candidateCount[s - 1]
  const appended = <T extends Float64Array | Int32Array | Int8Array | Uint8Array>(base: T, values: number[]): T => {
    const out = new (base.constructor as new (length: number) => T)(base.length + values.length)
    out.set(base)
    out.set(values, base.length)
    return out
  }
  const entries = extra.flatMap(sample => sample.entries)
  return {
    added: extra.map((_, k) => samples.count + k),
    rig: {
      ...rig,
      samples: {
        ...samples,
        count,
        a: appended(samples.a, extra.map(sample => sample.a)),
        b: appended(samples.b, extra.map(sample => sample.b)),
        t: appended(samples.t, extra.map(sample => sample.t)),
        radius: appended(samples.radius, extra.map(sample => sample.radius)),
        carrier: appended(samples.carrier, extra.map(() => -1)),
        candidateStart,
        candidateCount,
        candidates: appended(samples.candidates, entries.map(entry => entry.collider)),
        allowance: appended(samples.allowance, entries.map(entry => entry.allowance)),
        hangsFrom: appended(samples.hangsFrom, entries.map(entry => entry.hangsFrom)),
        ringSide: appended(samples.ringSide, entries.map(entry => entry.ringSide)),
        group: appended(samples.group, extra.map(sample => sample.group)),
        collisionGroups: appended(samples.collisionGroups, extra.map(sample => sample.groups)),
        collisionMask: appended(samples.collisionMask, extra.map(sample => sample.mask)),
        rest: appended(samples.rest, extra.flatMap(sample => sample.rest)),
      },
    },
  }
}

type Vec3 = readonly [number, number, number]

/**
 * Where a point lies against a cell whose corners stand at `places` (head 1, head 2, end 2, end 1): its share across from
 * head 1 to head 2, its share down from head 1 to end 1, and its signed distance off the plane the cell's diagonals span.
 */
export function cellCoordinates(places: readonly Vec3[], point: Vec3): { across: number, down: number, offset: number } | null {
  const [h1, h2, e2, e1] = places
  const sub = (p: Vec3, q: Vec3): Vec3 => [p[0] - q[0], p[1] - q[1], p[2] - q[2]]
  const cross = (p: Vec3, q: Vec3): Vec3 => [p[1] * q[2] - p[2] * q[1], p[2] * q[0] - p[0] * q[2], p[0] * q[1] - p[1] * q[0]]
  const dot = (p: Vec3, q: Vec3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2]
  const raw = cross(sub(e2, h1), sub(e1, h2))
  const length = Math.hypot(...raw)
  if (length < 1e-12)
    return null
  const n: Vec3 = [raw[0] / length, raw[1] / length, raw[2] / length]
  const u = sub(h2, h1)
  const v = sub(e1, h1)
  const r = sub(point, h1)
  // Solve r = across u + down v + offset n by Cramer's rule.
  const det = dot(u, cross(v, n))
  if (Math.abs(det) < 1e-12)
    return null
  return { across: dot(r, cross(v, n)) / det, down: dot(u, cross(r, n)) / det, offset: dot(u, cross(v, r)) / det }
}
