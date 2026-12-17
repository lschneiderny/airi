import type { ClearancePose } from '../clearance/measure'
import type { SurfaceCause, SurfaceCauseInput, SurfaceCauseJudge } from './surface-contact'
import type { PlacedCollider, Vec3 } from './surface-geometry'
import type { SurfaceParts } from './surface-parts'

import { colliderDistance, lerp3, lerpCollider } from './surface-geometry'

/**
 * The secondary solver's collision tables as the cause judge reads them, all from the rig reader the run's physics
 * builds (`readMMDSecondaryRig`), with positions in bind space (the mesh's bind matrix applied).
 */
export interface SurfaceSolverRig {
  readonly samples: {
    readonly count: number
    readonly a: Int32Array
    readonly b: Int32Array
    readonly t: Float64Array
    readonly radius: Float64Array
    readonly carrier: Int32Array
    readonly candidateStart: Int32Array
    readonly candidateCount: Int32Array
    readonly candidates: Int32Array
    readonly allowance: Float64Array
    readonly group: Int32Array
    readonly collisionGroups: Int32Array
    readonly collisionMask: Int32Array
    /** Rest centres, 3 per sample. */
    readonly rest: Float64Array
  }
  /** Per segment, the bone it swings and the particle it ends at. */
  readonly segmentBone: Int32Array
  readonly segmentTo: Int32Array
  /** Per particle, its rest position and the bone that carries it at rest (-1 for the model's root). */
  readonly particleRest: Float64Array
  readonly particleAnchor: Int32Array
  /** Per collider, its bone and shape (PMX shape type 0 sphere, 1 box, 2 capsule) and its rest transform (column-major). */
  readonly colliders: readonly { readonly bone: number, readonly shape: number, readonly size: Vec3, readonly rest: ArrayLike<number> }[]
}

/** How many times a frame is split to look for a sample inside a collider's path between two frames. */
const PATH_STEPS = 16

function transform(m: ArrayLike<number>, x: number, y: number, z: number): Vec3 {
  return [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]]
}

function multiply(a: ArrayLike<number>, b: ArrayLike<number>): Float64Array {
  const out = new Float64Array(16)
  for (let column = 0; column < 4; column++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0
      for (let k = 0; k < 4; k++)
        sum += a[k * 4 + row] * b[column * 4 + k]
      out[column * 4 + row] = sum
    }
  }
  return out
}

/**
 * Judges a crossing's cause from the solver's tables and the posed skeleton, at the crossing's first frame. The
 * solver's particles are not read: each sample is placed where the written bones put it, which is where the solver
 * left it up to the stretch of its bones.
 */
export class SolverCauseJudge implements SurfaceCauseJudge {
  /** Per particle, the bone whose skinning matrix places it. */
  private readonly particleBone: Int32Array
  /** Per bone, the samples its simulated bone carries or ends. */
  private readonly samplesOfBone = new Map<number, number[]>()
  /** Per part name, its colliders. */
  private readonly collidersOfPart = new Map<string, number[]>()

  constructor(private readonly parts: SurfaceParts, private readonly rig: SurfaceSolverRig) {
    const { samples, segmentBone, segmentTo } = rig
    this.particleBone = Int32Array.from(rig.particleAnchor, anchor => Math.max(anchor, 0))
    segmentTo.forEach((particle, segment) => this.particleBone[particle] = segmentBone[segment])
    const simulated = new Set(segmentBone)
    for (let s = 0; s < samples.count; s++) {
      const bones = samples.carrier[s] >= 0 ? [segmentBone[samples.carrier[s]]] : [this.particleBone[samples.a[s]], this.particleBone[samples.b[s]]]
      for (const bone of new Set(bones.filter(bone => simulated.has(bone))))
        this.samplesOfBone.set(bone, [...this.samplesOfBone.get(bone) ?? [], s])
    }
    rig.colliders.forEach((collider, c) => {
      const label = parts.boneLabel[collider.bone]
      if (label)
        this.collidersOfPart.set(label, [...this.collidersOfPart.get(label) ?? [], c])
    })
  }

  judge(input: SurfaceCauseInput): SurfaceCause {
    const { a, b } = input
    if (!a.simulated && !b.simulated)
      return { cause: 'pose', reason: 'both surfaces follow bones', evidence: {} }
    if (a.simulated && b.simulated)
      return this.judgeCloths(input)
    const [cloth, clothTriangle, part] = a.simulated ? [a, input.triangleA, b] : [b, input.triangleB, a]
    const colliders = this.collidersOf(part.name)
    if (!colliders.length)
      return { cause: 'no-collider', reason: `${part.name} has no bone-following body`, evidence: { colliders: 0 } }
    const samples = this.samplesOf(clothTriangle)
    if (!samples.length)
      return { cause: 'no-sample', reason: `no collision sample carries this ${cloth.kind} triangle`, evidence: { samples: 0 } }
    const ofPart = new Set(colliders)
    const eligible = new Map<number, number[]>()
    for (const s of samples) {
      const { candidateStart, candidateCount, candidates } = this.rig.samples
      for (let k = candidateStart[s]; k < candidateStart[s] + candidateCount[s]; k++) {
        if (ofPart.has(candidates[k]))
          eligible.set(candidates[k], [...eligible.get(candidates[k]) ?? [], k])
      }
    }
    if (!eligible.size)
      return { cause: 'disabled-pair', reason: `none of the ${samples.length} samples may touch the ${colliders.length} bodies of ${part.name}`, evidence: { samples: samples.length, colliders: colliders.length } }
    const placed = new Map([...eligible.keys()].map(c => [c, this.collider(c, input.pose)]))
    const distances = [...placed].map(([c, collider]) => [c, colliderDistance(collider, input.point)] as const)
    const gap = Math.min(...distances.map(([, distance]) => distance))
    if (gap > 0)
      return { cause: 'collider-gap', reason: 'the crossing lies outside every body the cloth may touch', evidence: { gap, colliders: eligible.size, samples: samples.length } }
    // Every eligible body that holds the crossing point, with the samples that may touch it.
    const covering = distances.filter(([, distance]) => distance <= 0).flatMap(([c]) => eligible.get(c)!.map(entry => ({ c, entry, s: this.sampleOfEntry(entry) })))
    const closest = Math.min(...covering.map(({ c, entry, s }) => colliderDistance(placed.get(c)!, this.samplePosition(s, input.pose)) - this.rig.samples.radius[s] + this.rig.samples.allowance[entry]))
    if (closest < 0)
      return { cause: 'uncertain', reason: 'an eligible sample is in contact with the body while the surfaces cross', evidence: { inside: -gap, sampleClearance: closest } }
    if (input.previous) {
      for (const { c, entry, s } of covering) {
        const collider = placed.get(c)!
        const before = this.collider(c, input.previous)
        const from = this.samplePosition(s, input.previous)
        const to = this.samplePosition(s, input.pose)
        const reach = this.rig.samples.radius[s] - this.rig.samples.allowance[entry]
        // A sample already in contact at the previous frame left the body; it did not miss it.
        if (colliderDistance(before, from) < reach)
          continue
        for (let step = 1; step < PATH_STEPS; step++) {
          const share = step / PATH_STEPS
          if (colliderDistance(lerpCollider(before, collider, share), lerp3(from, to, share)) < reach) {
            const travel = collider.kind === 'round' && before.kind === 'round' ? Math.hypot(...collider.a.map((value, k) => value - before.a[k])) : 0
            return { cause: 'between-updates', reason: 'an eligible sample clear of the body at both frames lay in its interpolated path between them, so the solver may have missed the impact', evidence: { inside: -gap, travel, sampleClearance: closest } }
          }
        }
      }
    }
    return { cause: 'between-samples', reason: 'the crossing lies inside an eligible body that no eligible sample touches', evidence: { inside: -gap, sampleClearance: closest, samples: covering.length } }
  }

  private judgeCloths(input: SurfaceCauseInput): SurfaceCause {
    const { samples } = this.rig
    const first = this.samplesOf(input.triangleA)
    const second = this.samplesOf(input.triangleB)
    if (!first.length || !second.length)
      return { cause: 'no-sample', reason: 'no collision sample carries one of the two triangles', evidence: { samplesA: first.length, samplesB: second.length } }
    // As the solver pairs samples: a carried sample meets no other sample.
    const touch = (s: number, t: number) => samples.carrier[s] < 0 && samples.carrier[t] < 0 && samples.group[s] !== samples.group[t]
      && (samples.collisionGroups[s] & samples.collisionMask[t]) === samples.collisionGroups[s]
      && (samples.collisionGroups[t] & samples.collisionMask[s]) === samples.collisionGroups[t]
    const pairs = first.flatMap(s => second.filter(t => touch(s, t)).map(t => [s, t] as const))
    if (!pairs.length)
      return { cause: 'disabled-pair', reason: 'no sample of one cloth may touch a sample of the other', evidence: { samplesA: first.length, samplesB: second.length } }
    const clearance = Math.min(...pairs.map(([s, t]) => {
      const p = this.samplePosition(s, input.pose)
      const q = this.samplePosition(t, input.pose)
      return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) - samples.radius[s] - samples.radius[t]
    }))
    if (clearance < 0)
      return { cause: 'uncertain', reason: 'two eligible samples are in contact while the surfaces cross', evidence: { sampleClearance: clearance, pairs: pairs.length } }
    if (input.previous) {
      for (const [s, t] of pairs) {
        const reach = samples.radius[s] + samples.radius[t]
        const [p0, q0] = [this.samplePosition(s, input.previous), this.samplePosition(t, input.previous)]
        const [p1, q1] = [this.samplePosition(s, input.pose), this.samplePosition(t, input.pose)]
        const apart = (share: number) => {
          const p = lerp3(p0, p1, share)
          const q = lerp3(q0, q1, share)
          return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])
        }
        // A pair in contact at the previous frame separated; it did not miss.
        if (apart(0) < reach)
          continue
        for (let step = 1; step < PATH_STEPS; step++) {
          if (apart(step / PATH_STEPS) < reach)
            return { cause: 'between-updates', reason: 'an eligible pair of samples clear at both frames met on its interpolated path between them, so the solver may have missed the impact', evidence: { sampleClearance: clearance, pairs: pairs.length } }
        }
      }
    }
    return { cause: 'between-samples', reason: 'the cloths cross where no eligible pair of samples meets', evidence: { sampleClearance: clearance, pairs: pairs.length } }
  }

  /** The colliders of a part: the bone-following bodies on the bones that give the part its name. */
  collidersOf(part: string): readonly number[] {
    return this.collidersOfPart.get(part) ?? []
  }

  /** The samples carried or ended by the simulated bones that skin a tested triangle. */
  samplesOf(triangle: number): number[] {
    const { parts } = this
    const found = new Set<number>()
    for (let corner = 0; corner < 3; corner++) {
      const vertex = parts.triangles[triangle * 3 + corner]
      for (let k = 0; k < 4; k++) {
        if (parts.skinWeight[vertex * 4 + k] > 0)
          this.samplesOfBone.get(parts.skinIndex[vertex * 4 + k])?.forEach(s => found.add(s))
      }
    }
    return [...found].sort((x, y) => x - y)
  }

  private sampleOfEntry(entry: number): number {
    const { candidateStart, candidateCount, count } = this.rig.samples
    let low = 0
    let high = count - 1
    while (low < high) {
      const middle = (low + high + 1) >> 1
      if (candidateStart[middle] <= entry)
        low = middle
      else
        high = middle - 1
    }
    // Samples without candidates share a start with the next one; step to the sample whose range holds the entry.
    while (candidateStart[low] + candidateCount[low] <= entry)
      low++
    return low
  }

  private particle(p: number, pose: ClearancePose): Vec3 {
    const m = pose.skin.subarray(this.particleBone[p] * 16, this.particleBone[p] * 16 + 16)
    return transform(m, this.rig.particleRest[p * 3], this.rig.particleRest[p * 3 + 1], this.rig.particleRest[p * 3 + 2])
  }

  private samplePosition(s: number, pose: ClearancePose): Vec3 {
    const { samples, segmentBone } = this.rig
    if (samples.carrier[s] >= 0) {
      const bone = segmentBone[samples.carrier[s]]
      return transform(pose.skin.subarray(bone * 16, bone * 16 + 16), samples.rest[s * 3], samples.rest[s * 3 + 1], samples.rest[s * 3 + 2])
    }
    return lerp3(this.particle(samples.a[s], pose), this.particle(samples.b[s], pose), samples.t[s])
  }

  private collider(c: number, pose: ClearancePose): PlacedCollider {
    const { bone, shape, size, rest } = this.rig.colliders[c]
    const m = multiply(pose.skin.subarray(bone * 16, bone * 16 + 16), rest)
    if (shape === 1) {
      const axis = (k: number): Vec3 => {
        const length = Math.hypot(m[k * 4], m[k * 4 + 1], m[k * 4 + 2]) || 1
        return [m[k * 4] / length, m[k * 4 + 1] / length, m[k * 4 + 2] / length]
      }
      return { kind: 'box', centre: [m[12], m[13], m[14]], axes: [axis(0), axis(1), axis(2)], half: size }
    }
    const half = shape === 2 ? size[1] / 2 : 0
    return { kind: 'round', a: transform(m, 0, half, 0), b: transform(m, 0, -half, 0), radius: size[0] }
  }
}
