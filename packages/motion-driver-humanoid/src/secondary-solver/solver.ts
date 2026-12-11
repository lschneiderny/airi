import type { SecondaryRig, SecondarySolverOptions } from './contracts'

import { COLLIDER_BOX, COLLIDER_CAPSULE } from './contracts'

/** One substep, seconds. Every update runs whole substeps at fixed simulated times, so the motion ignores frame rate. */
export const SECONDARY_SUBSTEP = 1 / 240
/** The most substeps one update runs: 33 ms. A longer update spans its change of pose with these and drops the rest. */
export const SECONDARY_MAX_SUBSTEPS = 8
/**
 * The share of a joint limit's violation that one substep takes back. Bullet's joint limits are soft and the authors'
 * rigs are built on that: under Bullet a locked joint still bends by 3 to 5 degrees on average. One constant for every
 * model; the secondary solver ADR records how it was calibrated.
 */
export const SECONDARY_LIMIT_RELAXATION = 0.16
/** How far a sample and a collider may still close in within one update and be tested, in model units. */
const CANDIDATE_MARGIN = 2
/** How far two samples may still close in within one update and be tested as a contact pair, in model units. */
const CONTACT_MARGIN = 0.25
/**
 * The share of a bone end's length correction that its head's velocity gives back. Moving only the end adds velocity
 * the constraint did not earn; this takes it back, as "Fast Simulation of Inextensible Hair and Fur" (Müller, Kim and
 * Chentanez, 2012) does with 0.9.
 */
const LENGTH_VELOCITY_CORRECTION = 0.9
const EPSILON = 1e-9

/**
 * The secondary solver: hair, cloth and ornaments as particles on the author's physics rig, stepped at a fixed rate.
 * It is a pure function of its tables, its frame inputs and the seconds it is given.
 *
 * Each update the caller writes the frame inputs (`basePosition` and the collider poses) for the skeleton of this
 * frame, then calls `step`. The outputs are `position` and `swing`.
 */
export class SecondarySolver {
  // Frame inputs.
  /** Per particle, where it would be with hair and cloth at rest on the current skeleton. The skeleton places a particle of inverse mass 0 there. */
  readonly basePosition: Float64Array
  /** Sphere and box centre, or a capsule's first end. */
  readonly colliderA: Float64Array
  /** A capsule's second end. */
  readonly colliderB: Float64Array
  /** Box only: its rotation as a quaternion `x, y, z, w`. */
  readonly colliderQuaternion: Float64Array

  // Outputs.
  readonly position: Float64Array
  /** Per segment, the rotation `x, y, z, w` that carries the bone from its rest direction on the current skeleton to its simulated one, parents' swings included. */
  readonly swing: Float64Array

  private readonly previous: Float64Array
  private readonly velocity: Float64Array
  private readonly dampingFactor: Float64Array
  /** The frame inputs of the last update, from which this update's inputs are interpolated by time. */
  private readonly lastBase: Float64Array
  private readonly lastColliderA: Float64Array
  private readonly lastColliderB: Float64Array
  private readonly lastColliderQuaternion: Float64Array
  /** The frame inputs at the current substep's time. */
  private readonly base: Float64Array
  private readonly nowA: Float64Array
  private readonly nowB: Float64Array
  /** Box axes at the current substep's time: x, y and z axis, three components each. */
  private readonly nowAxes: Float64Array
  private readonly activeStart: Int32Array
  private readonly activeCount: Int32Array
  private readonly active: Int32Array
  /** Long range attachments: each particle may be no farther from its anchor than `tetherLength`. -1 for none. */
  private readonly tetherAnchor: Int32Array
  private readonly tetherLength: Float64Array
  /** Per particle, how far the last word on length moved it in this substep. */
  private readonly lengthCorrection: Float64Array
  /** The contact grid: samples bucketed by cell, rebuilt once per update. Its size is a power of two. */
  private readonly contactCell: number
  private readonly bucketStart: Int32Array
  private readonly bucketSamples: Int32Array
  private readonly sampleBucket: Int32Array
  private readonly sampleCentre: Float64Array
  /** Per sample, how far the skeleton moves it in this update, less the rig's mean move: three numbers each. */
  private readonly sampleMove: Float64Array
  /** Contact pairs of this update: two samples each, and the distance they keep. */
  private contactPairs: Int32Array
  private contactDistance: Float64Array
  private contactCount = 0
  /** Per bucket, the last sample (plus one) that searched it, so a search visits each bucket once. */
  private readonly bucketStamp: Int32Array
  private gravity: [number, number, number]
  /** Simulated time owed to substeps, seconds; always under one substep between updates. */
  private carry = 0
  private started = false

  constructor(readonly rig: SecondaryRig, options: SecondarySolverOptions = {}) {
    const n = rig.particleCount
    const c = rig.colliders.count
    this.gravity = [...(options.gravity ?? [0, -98, 0])]
    this.basePosition = new Float64Array(n * 3)
    this.position = new Float64Array(n * 3)
    this.previous = new Float64Array(n * 3)
    this.velocity = new Float64Array(n * 3)
    this.lastBase = new Float64Array(n * 3)
    this.base = new Float64Array(n * 3)
    this.dampingFactor = new Float64Array(n)
    for (let i = 0; i < n; i++)
      this.dampingFactor[i] = (1 - Math.min(Math.max(rig.damping[i], 0), 1)) ** SECONDARY_SUBSTEP
    this.swing = new Float64Array(rig.segments.count * 4)
    this.colliderA = new Float64Array(c * 3)
    this.colliderB = new Float64Array(c * 3)
    this.colliderQuaternion = new Float64Array(c * 4)
    this.lastColliderA = new Float64Array(c * 3)
    this.lastColliderB = new Float64Array(c * 3)
    this.lastColliderQuaternion = new Float64Array(c * 4)
    this.nowA = new Float64Array(c * 3)
    this.nowB = new Float64Array(c * 3)
    this.nowAxes = new Float64Array(c * 9)
    for (let k = 0; k < c; k++) {
      this.colliderQuaternion[k * 4 + 3] = 1
      this.lastColliderQuaternion[k * 4 + 3] = 1
    }
    this.activeStart = new Int32Array(rig.samples.count)
    this.activeCount = new Int32Array(rig.samples.count)
    this.active = new Int32Array(rig.samples.candidates.length)
    const tethers = longRangeAttachments(rig)
    this.tetherAnchor = tethers.anchor
    this.tetherLength = tethers.length
    this.lengthCorrection = new Float64Array(n * 3)

    const { samples } = rig
    const radii = Float64Array.from(samples.radius).sort()
    this.contactCell = 2 * (radii.length ? radii[radii.length >> 1] : 0) + CONTACT_MARGIN
    let buckets = 1
    while (buckets < samples.count * 2)
      buckets *= 2
    this.bucketStart = new Int32Array(buckets + 1)
    this.bucketStamp = new Int32Array(buckets)
    this.bucketSamples = new Int32Array(samples.count)
    this.sampleBucket = new Int32Array(samples.count)
    this.sampleCentre = new Float64Array(samples.count * 3)
    this.sampleMove = new Float64Array(samples.count * 3)
    this.contactPairs = new Int32Array(Math.max(samples.count, 16) * 2)
    this.contactDistance = new Float64Array(Math.max(samples.count, 16))
  }

  setGravity(x: number, y: number, z: number): void {
    this.gravity = [x, y, z]
  }

  /**
   * Puts every particle at its base position and every swing at identity, and clears the velocities, the carry and the
   * last frame inputs. Write the frame inputs first. The first `step` resets by itself.
   */
  reset(): void {
    this.position.set(this.basePosition)
    this.previous.set(this.basePosition)
    this.velocity.fill(0)
    this.rememberInputs()
    this.carry = 0
    this.started = true
    this.swing.fill(0)
    for (let s = 0; s < this.rig.segments.count; s++)
      this.swing[s * 4 + 3] = 1
  }

  /**
   * Advances by `seconds` and answers how many substeps it took. Substeps run at fixed simulated times; the time left
   * over carries to the next update. An update with more than `SECONDARY_MAX_SUBSTEPS` substeps in it runs that many
   * across its whole change of pose, drops the rest of the time and empties the carry.
   */
  step(seconds: number): number {
    if (!this.started)
      this.reset()
    const elapsed = Number.isFinite(seconds) && seconds > 0 ? seconds : 0
    const carried = this.carry
    const owed = carried + elapsed
    let substeps = Math.floor(owed / SECONDARY_SUBSTEP + EPSILON)
    const capped = substeps > SECONDARY_MAX_SUBSTEPS
    if (capped) {
      substeps = SECONDARY_MAX_SUBSTEPS
      this.carry = 0
    }
    else {
      this.carry = Math.max(owed - substeps * SECONDARY_SUBSTEP, 0)
    }
    if (substeps > 0) {
      this.findCandidates()
      this.findContacts()
      for (let k = 1; k <= substeps; k++) {
        // Where substep k falls between the last update's inputs (0) and this update's (1).
        const at = capped ? k / substeps : (k * SECONDARY_SUBSTEP - carried) / elapsed
        this.substep(Math.min(Math.max(at, 0), 1))
      }
      this.solveSegments(false)
    }
    this.rememberInputs()
    return substeps
  }

  /** The largest share by which a segment's particle distance differs from its rest length. */
  boneStretch(): number {
    const { segments } = this.rig
    const p = this.position
    let largest = 0
    for (let s = 0; s < segments.count; s++) {
      const length = segments.restLength[s]
      if (length < 1e-5)
        continue
      const a = segments.from[s] * 3
      const b = segments.to[s] * 3
      const d = Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2])
      largest = Math.max(largest, Math.abs(d - length) / length)
    }
    return largest
  }

  private rememberInputs(): void {
    this.lastBase.set(this.basePosition)
    this.lastColliderA.set(this.colliderA)
    this.lastColliderB.set(this.colliderB)
    this.lastColliderQuaternion.set(this.colliderQuaternion)
  }

  /**
   * Per sample, the candidates it could touch in this update: those whose centre passes within reach of the sample on
   * its way from the last update's pose to this one.
   */
  private findCandidates(): void {
    const { samples, colliders } = this.rig
    const p = this.position
    let cursor = 0
    for (let s = 0; s < samples.count; s++) {
      const a = samples.a[s] * 3
      const b = samples.b[s] * 3
      const t = samples.t[s]
      const x = p[a] + (p[b] - p[a]) * t
      const y = p[a + 1] + (p[b + 1] - p[a + 1]) * t
      const z = p[a + 2] + (p[b + 2] - p[a + 2]) * t
      this.activeStart[s] = cursor
      const end = samples.candidateStart[s] + samples.candidateCount[s]
      for (let k = samples.candidateStart[s]; k < end; k++) {
        const c = samples.candidates[k]
        const c3 = c * 3
        const half = colliders.kind[c] === COLLIDER_CAPSULE ? 0.5 : 0
        const fromX = this.lastColliderA[c3] + (this.lastColliderB[c3] - this.lastColliderA[c3]) * half
        const fromY = this.lastColliderA[c3 + 1] + (this.lastColliderB[c3 + 1] - this.lastColliderA[c3 + 1]) * half
        const fromZ = this.lastColliderA[c3 + 2] + (this.lastColliderB[c3 + 2] - this.lastColliderA[c3 + 2]) * half
        const toX = this.colliderA[c3] + (this.colliderB[c3] - this.colliderA[c3]) * half
        const toY = this.colliderA[c3 + 1] + (this.colliderB[c3 + 1] - this.colliderA[c3 + 1]) * half
        const toZ = this.colliderA[c3 + 2] + (this.colliderB[c3 + 2] - this.colliderA[c3 + 2]) * half
        const reach = colliders.boundRadius[c] + samples.radius[s] + CANDIDATE_MARGIN
        if (pointSegmentDistanceSquared(x, y, z, fromX, fromY, fromZ, toX, toY, toZ) < reach * reach)
          this.active[cursor++] = k
      }
      this.activeCount[s] = cursor - this.activeStart[s]
    }
  }

  /**
   * The pairs of samples from different joint groups that may touch and come within reach of each other in this
   * update, found on a grid of the samples where the last update left them. A sample is taken to move as the skeleton
   * moves its particles' base positions in this update. Each pair keeps the smaller of its rest distance and the sum of
   * its radii.
   */
  private findContacts(): void {
    const { samples } = this.rig
    const count = samples.count
    const p = this.position
    const centre = this.sampleCentre
    const cell = this.contactCell
    const start = this.bucketStart
    const mask = start.length - 2
    start.fill(0)
    for (let s = 0; s < count; s++) {
      const a = samples.a[s] * 3
      const b = samples.b[s] * 3
      const t = samples.t[s]
      const s3 = s * 3
      centre[s3] = p[a] + (p[b] - p[a]) * t
      centre[s3 + 1] = p[a + 1] + (p[b + 1] - p[a + 1]) * t
      centre[s3 + 2] = p[a + 2] + (p[b + 2] - p[a + 2]) * t
      const bucket = cellHash(Math.floor(centre[s3] / cell), Math.floor(centre[s3 + 1] / cell), Math.floor(centre[s3 + 2] / cell)) & mask
      this.sampleBucket[s] = bucket
      start[bucket + 1]++
    }
    // How the skeleton moves each sample in this update, against the rig's mean move: what one sample can gain on another.
    const move = this.sampleMove
    const base = this.basePosition
    const last = this.lastBase
    let meanX = 0
    let meanY = 0
    let meanZ = 0
    for (let s = 0; s < count; s++) {
      const a = samples.a[s] * 3
      const b = samples.b[s] * 3
      const t = samples.t[s]
      const s3 = s * 3
      for (let axis = 0; axis < 3; axis++)
        move[s3 + axis] = (base[a + axis] - last[a + axis]) * (1 - t) + (base[b + axis] - last[b + axis]) * t
      meanX += move[s3]
      meanY += move[s3 + 1]
      meanZ += move[s3 + 2]
    }
    meanX /= count || 1
    meanY /= count || 1
    meanZ /= count || 1
    let largestMove = 0
    for (let s = 0; s < count; s++) {
      const s3 = s * 3
      move[s3] -= meanX
      move[s3 + 1] -= meanY
      move[s3 + 2] -= meanZ
      largestMove = Math.max(largestMove, Math.hypot(move[s3], move[s3 + 1], move[s3 + 2]))
    }
    for (let k = 1; k < start.length; k++)
      start[k] += start[k - 1]
    // Fill each bucket in sample order, so the pairs follow the tables only.
    for (let s = 0; s < count; s++)
      this.bucketSamples[start[this.sampleBucket[s]]++] = s
    for (let k = start.length - 1; k > 0; k--)
      start[k] = start[k - 1]
    start[0] = 0

    // Each pair is found once, by its sample of the larger radius (the lower index on a tie), which searches as far as
    // its own radius reaches. Cells are sized for the median sample, so a few large ones search more cells.
    const stamp = this.bucketStamp
    stamp.fill(0)
    const { radius } = samples
    const bucketSamples = this.bucketSamples
    this.contactCount = 0
    for (let i = 0; i < count; i++) {
      const i3 = i * 3
      const xi = centre[i3]
      const yi = centre[i3 + 1]
      const zi = centre[i3 + 2]
      const far = 2 * radius[i] + CONTACT_MARGIN + Math.hypot(move[i3], move[i3 + 1], move[i3 + 2]) + largestMove
      const x0 = Math.floor((xi - far) / cell)
      const x1 = Math.floor((xi + far) / cell)
      const y0 = Math.floor((yi - far) / cell)
      const y1 = Math.floor((yi + far) / cell)
      const z0 = Math.floor((zi - far) / cell)
      const z1 = Math.floor((zi + far) / cell)
      // A cube with more cells than the rig has samples is cheaper to replace with one pass over the samples.
      if ((x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) > count) {
        for (let j = 0; j < count; j++)
          this.considerContact(i, j)
        continue
      }
      const mark = i + 1
      for (let cx = x0; cx <= x1; cx++) {
        for (let cy = y0; cy <= y1; cy++) {
          for (let cz = z0; cz <= z1; cz++) {
            const bucket = cellHash(cx, cy, cz) & mask
            if (stamp[bucket] === mark)
              continue
            stamp[bucket] = mark
            for (let k = start[bucket]; k < start[bucket + 1]; k++)
              this.considerContact(i, bucketSamples[k])
          }
        }
      }
    }
  }

  /**
   * Adds the pair when sample `i` is the one that finds it (the larger radius, the lower index on a tie), the two may
   * touch, and they come within reach while the skeleton moves them through this update.
   */
  private considerContact(i: number, j: number): void {
    const { radius, group, collisionGroups, collisionMask, rest } = this.rig.samples
    const ri = radius[i]
    const rj = radius[j]
    if (rj > ri || (rj === ri && j <= i) || group[j] === group[i])
      return
    const bitsI = collisionGroups[i]
    const bitsJ = collisionGroups[j]
    if ((bitsI & collisionMask[j]) !== bitsI || (bitsJ & collisionMask[i]) !== bitsJ)
      return
    const centre = this.sampleCentre
    const move = this.sampleMove
    const i3 = i * 3
    const j3 = j * 3
    const reach = ri + rj
    const near = reach + CONTACT_MARGIN
    let dx = centre[i3] - centre[j3]
    let dy = centre[i3 + 1] - centre[j3 + 1]
    let dz = centre[i3 + 2] - centre[j3 + 2]
    const ux = move[i3] - move[j3]
    const uy = move[i3 + 1] - move[j3 + 1]
    const uz = move[i3 + 2] - move[j3 + 2]
    const uu = ux * ux + uy * uy + uz * uz
    if (uu > 0) {
      const along = Math.min(Math.max(-(dx * ux + dy * uy + dz * uz) / uu, 0), 1)
      dx += ux * along
      dy += uy * along
      dz += uz * along
    }
    if (dx * dx + dy * dy + dz * dz >= near * near)
      return
    const drawn = Math.hypot(rest[i3] - rest[j3], rest[i3 + 1] - rest[j3 + 1], rest[i3 + 2] - rest[j3 + 2])
    this.addContact(i, j, Math.min(drawn, reach))
  }

  private addContact(i: number, j: number, keep: number): void {
    if (this.contactCount === this.contactDistance.length) {
      const pairs = new Int32Array(this.contactPairs.length * 2)
      pairs.set(this.contactPairs)
      this.contactPairs = pairs
      const distance = new Float64Array(this.contactDistance.length * 2)
      distance.set(this.contactDistance)
      this.contactDistance = distance
    }
    this.contactPairs[this.contactCount * 2] = i
    this.contactPairs[this.contactCount * 2 + 1] = j
    this.contactDistance[this.contactCount] = keep
    this.contactCount++
  }

  /** Pushes each contact pair apart to the distance it keeps, shared by inverse mass. No friction. */
  private solveContacts(): void {
    const { samples, inverseMass } = this.rig
    const p = this.position
    const pairs = this.contactPairs
    for (let k = 0; k < this.contactCount; k++) {
      const i = pairs[k * 2]
      const j = pairs[k * 2 + 1]
      const ia = samples.a[i] * 3
      const ib = samples.b[i] * 3
      const ja = samples.a[j] * 3
      const jb = samples.b[j] * 3
      const ti = samples.t[i]
      const tj = samples.t[j]
      const dx = p[ia] + (p[ib] - p[ia]) * ti - p[ja] - (p[jb] - p[ja]) * tj
      const dy = p[ia + 1] + (p[ib + 1] - p[ia + 1]) * ti - p[ja + 1] - (p[jb + 1] - p[ja + 1]) * tj
      const dz = p[ia + 2] + (p[ib + 2] - p[ia + 2]) * ti - p[ja + 2] - (p[jb + 2] - p[ja + 2]) * tj
      const d = Math.hypot(dx, dy, dz)
      const keep = this.contactDistance[k]
      if (d >= keep || d < EPSILON)
        continue
      const wia = inverseMass[samples.a[i]] * (1 - ti)
      const wib = inverseMass[samples.b[i]] * ti
      const wja = inverseMass[samples.a[j]] * (1 - tj)
      const wjb = inverseMass[samples.b[j]] * tj
      const share = wia * (1 - ti) + wib * ti + wja * (1 - tj) + wjb * tj
      if (share === 0)
        continue
      const push = (keep - d) / d / share
      const nx = dx * push
      const ny = dy * push
      const nz = dz * push
      p[ia] += nx * wia
      p[ia + 1] += ny * wia
      p[ia + 2] += nz * wia
      p[ib] += nx * wib
      p[ib + 1] += ny * wib
      p[ib + 2] += nz * wib
      p[ja] -= nx * wja
      p[ja + 1] -= ny * wja
      p[ja + 2] -= nz * wja
      p[jb] -= nx * wjb
      p[jb + 1] -= ny * wjb
      p[jb + 2] -= nz * wjb
    }
  }

  /** One substep at `at` of the way from the last update's inputs to this update's. */
  private substep(at: number): void {
    const { rig } = this
    const h = SECONDARY_SUBSTEP
    const p = this.position
    const q = this.previous
    const v = this.velocity
    const base = this.base
    const [gx, gy, gz] = this.gravity
    for (let i = 0; i < base.length; i++)
      base[i] = this.lastBase[i] + (this.basePosition[i] - this.lastBase[i]) * at
    this.interpolateColliders(at)

    for (let i = 0; i < rig.particleCount; i++) {
      const i3 = i * 3
      q[i3] = p[i3]
      q[i3 + 1] = p[i3 + 1]
      q[i3 + 2] = p[i3 + 2]
      if (rig.inverseMass[i] === 0) {
        p[i3] = base[i3]
        p[i3 + 1] = base[i3 + 1]
        p[i3 + 2] = base[i3 + 2]
        continue
      }
      const f = this.dampingFactor[i]
      v[i3] = (v[i3] + gx * h) * f
      v[i3 + 1] = (v[i3 + 1] + gy * h) * f
      v[i3 + 2] = (v[i3 + 2] + gz * h) * f
      p[i3] += v[i3] * h
      p[i3 + 1] += v[i3 + 1] * h
      p[i3 + 2] += v[i3 + 2] * h
    }

    this.solveSegments(true)
    this.solveLinks()
    this.solveTethers()
    this.solveCollisions()
    this.solveContacts()
    // The drawn bones cannot stretch, so lengths get the last word.
    this.solveLengths()

    const inverseH = 1 / h
    for (let i = 0; i < p.length; i++)
      v[i] = (p[i] - q[i]) * inverseH
    const { segments } = rig
    const correction = this.lengthCorrection
    const giveBack = LENGTH_VELOCITY_CORRECTION * inverseH
    for (let s = 0; s < segments.count; s++) {
      if (rig.inverseMass[segments.from[s]] === 0)
        continue
      const head = segments.from[s] * 3
      const end = segments.to[s] * 3
      v[head] -= correction[end] * giveBack
      v[head + 1] -= correction[end + 1] * giveBack
      v[head + 2] -= correction[end + 2] * giveBack
    }
  }

  private interpolateColliders(at: number): void {
    const { colliders } = this.rig
    for (let i = 0; i < this.nowA.length; i++) {
      this.nowA[i] = this.lastColliderA[i] + (this.colliderA[i] - this.lastColliderA[i]) * at
      this.nowB[i] = this.lastColliderB[i] + (this.colliderB[i] - this.lastColliderB[i]) * at
    }
    for (let c = 0; c < colliders.count; c++) {
      if (colliders.kind[c] !== COLLIDER_BOX)
        continue
      const c4 = c * 4
      const from = this.lastColliderQuaternion
      const to = this.colliderQuaternion
      // Shortest-arc spherical interpolation.
      let ax = from[c4]
      let ay = from[c4 + 1]
      let az = from[c4 + 2]
      let aw = from[c4 + 3]
      const bx = to[c4]
      const by = to[c4 + 1]
      const bz = to[c4 + 2]
      const bw = to[c4 + 3]
      let cos = ax * bx + ay * by + az * bz + aw * bw
      if (cos < 0) {
        ax = -ax
        ay = -ay
        az = -az
        aw = -aw
        cos = -cos
      }
      let wa = 1 - at
      let wb = at
      if (cos < 1 - 1e-6) {
        const angle = Math.acos(cos)
        const sin = Math.sin(angle)
        wa = Math.sin((1 - at) * angle) / sin
        wb = Math.sin(at * angle) / sin
      }
      let qx = ax * wa + bx * wb
      let qy = ay * wa + by * wb
      let qz = az * wa + bz * wb
      let qw = aw * wa + bw * wb
      const norm = 1 / (Math.hypot(qx, qy, qz, qw) || 1)
      qx *= norm
      qy *= norm
      qz *= norm
      qw *= norm
      const c9 = c * 9
      const axes = this.nowAxes
      axes[c9] = 1 - 2 * (qy * qy + qz * qz)
      axes[c9 + 1] = 2 * (qx * qy + qz * qw)
      axes[c9 + 2] = 2 * (qx * qz - qy * qw)
      axes[c9 + 3] = 2 * (qx * qy - qz * qw)
      axes[c9 + 4] = 1 - 2 * (qx * qx + qz * qz)
      axes[c9 + 5] = 2 * (qy * qz + qx * qw)
      axes[c9 + 6] = 2 * (qx * qz + qy * qw)
      axes[c9 + 7] = 2 * (qy * qz - qx * qw)
      axes[c9 + 8] = 1 - 2 * (qx * qx + qy * qy)
    }
  }

  /**
   * One sweep from the roots to the tips. With `correct` it keeps each bone's length, pulls it toward its spring and
   * holds it inside its limit; either way it records each bone's swing, which its children measure against.
   */
  private solveSegments(correct: boolean): void {
    const { segments, inverseMass } = this.rig
    const p = this.position
    const base = correct ? this.base : this.basePosition
    const swing = this.swing
    const compliancePerStep = 1 / (SECONDARY_SUBSTEP * SECONDARY_SUBSTEP)
    for (let s = 0; s < segments.count; s++) {
      const s4 = s * 4
      const parent = segments.parent[s]
      let px = 0
      let py = 0
      let pz = 0
      let pw = 1
      if (parent >= 0) {
        px = swing[parent * 4]
        py = swing[parent * 4 + 1]
        pz = swing[parent * 4 + 2]
        pw = swing[parent * 4 + 3]
      }
      const from = segments.from[s]
      const to = segments.to[s]
      const a = from * 3
      const b = to * 3
      let bx = base[b] - base[a]
      let by = base[b + 1] - base[a + 1]
      let bz = base[b + 2] - base[a + 2]
      const baseLength = Math.hypot(bx, by, bz)
      const length = segments.restLength[s]
      if (length < 1e-5 || baseLength < EPSILON) {
        swing[s4] = px
        swing[s4 + 1] = py
        swing[s4 + 2] = pz
        swing[s4 + 3] = pw
        continue
      }
      bx /= baseLength
      by /= baseLength
      bz /= baseLength
      // Where the bone points if it only follows its parent: its base direction turned by the parent's swing.
      const tx = 2 * (py * bz - pz * by)
      const ty = 2 * (pz * bx - px * bz)
      const tz = 2 * (px * by - py * bx)
      const ex = bx + pw * tx + (py * tz - pz * ty)
      const ey = by + pw * ty + (pz * tx - px * tz)
      const ez = bz + pw * tz + (px * ty - py * tx)

      const wa = inverseMass[from]
      const wb = inverseMass[to]
      const w = wa + wb
      let dx = p[b] - p[a]
      let dy = p[b + 1] - p[a + 1]
      let dz = p[b + 2] - p[a + 2]
      let d = Math.hypot(dx, dy, dz)
      if (d < EPSILON) {
        dx = ex
        dy = ey
        dz = ez
        d = 1
      }

      if (correct && w > 0) {
        // Length.
        const stretch = (d - length) / d / w
        p[a] += dx * stretch * wa
        p[a + 1] += dy * stretch * wa
        p[a + 2] += dz * stretch * wa
        p[b] -= dx * stretch * wb
        p[b + 1] -= dy * stretch * wb
        p[b + 2] -= dz * stretch * wb

        // The spring at the bone's end toward where the parent's swing points it.
        const compliance = segments.restoreCompliance[s]
        if (Number.isFinite(compliance)) {
          const scale = 1 / (w + compliance * compliancePerStep)
          const cx = p[a] + ex * length - p[b]
          const cy = p[a + 1] + ey * length - p[b + 1]
          const cz = p[a + 2] + ez * length - p[b + 2]
          p[b] += cx * scale * wb
          p[b + 1] += cy * scale * wb
          p[b + 2] += cz * scale * wb
          p[a] -= cx * scale * wa
          p[a + 1] -= cy * scale * wa
          p[a + 2] -= cz * scale * wa
        }
        dx = p[b] - p[a]
        dy = p[b + 1] - p[a + 1]
        dz = p[b + 2] - p[a + 2]
        d = Math.hypot(dx, dy, dz) || 1
      }
      dx /= d
      dy /= d
      dz /= d

      if (correct && w > 0) {
        // The soft limit: a cone about where the parent's swing points the bone.
        const cos = dx * ex + dy * ey + dz * ez
        const limit = segments.limit[s]
        if (limit < Math.PI && cos < Math.cos(limit) - 1e-12) {
          let nx = dx - ex * cos
          let ny = dy - ey * cos
          let nz = dz - ez * cos
          const n = Math.hypot(nx, ny, nz)
          if (n > EPSILON) {
            nx /= n
            ny /= n
            nz /= n
            const lc = Math.cos(limit)
            const ls = Math.sin(limit)
            const cx = p[a] + (ex * lc + nx * ls) * length - p[b]
            const cy = p[a + 1] + (ey * lc + ny * ls) * length - p[b + 1]
            const cz = p[a + 2] + (ez * lc + nz * ls) * length - p[b + 2]
            const share = SECONDARY_LIMIT_RELAXATION / w
            p[b] += cx * wb * share
            p[b + 1] += cy * wb * share
            p[b + 2] += cz * wb * share
            p[a] -= cx * wa * share
            p[a + 1] -= cy * wa * share
            p[a + 2] -= cz * wa * share
            dx = p[b] - p[a]
            dy = p[b + 1] - p[a + 1]
            dz = p[b + 2] - p[a + 2]
            const nd = Math.hypot(dx, dy, dz) || 1
            dx /= nd
            dy /= nd
            dz /= nd
          }
        }
      }

      // swing = (the shortest turn from where the parent points the bone to where it points) * the parent's swing
      let rx = ey * dz - ez * dy
      let ry = ez * dx - ex * dz
      let rz = ex * dy - ey * dx
      let rw = 1 + ex * dx + ey * dy + ez * dz
      if (rw < 1e-8) {
        // Opposite directions: any axis across the bone will do.
        rw = 0
        if (Math.abs(ex) > Math.abs(ez)) {
          rx = -ey
          ry = ex
          rz = 0
        }
        else {
          rx = 0
          ry = -ez
          rz = ey
        }
      }
      const rn = 1 / Math.hypot(rx, ry, rz, rw)
      rx *= rn
      ry *= rn
      rz *= rn
      rw *= rn
      swing[s4] = rw * px + rx * pw + ry * pz - rz * py
      swing[s4 + 1] = rw * py - rx * pz + ry * pw + rz * px
      swing[s4 + 2] = rw * pz + rx * py - ry * px + rz * pw
      swing[s4 + 3] = rw * pw - rx * px - ry * py - rz * pz
    }
  }

  /**
   * The last word on length, from the roots to the tips: each bone's end moves onto its rest length from its head,
   * which the sweep has already placed. Moving only the end leaves no stretch behind for a later bone to share out.
   */
  private solveLengths(): void {
    const { segments, inverseMass } = this.rig
    const p = this.position
    const correction = this.lengthCorrection
    correction.fill(0)
    for (let s = 0; s < segments.count; s++) {
      const length = segments.restLength[s]
      if (length < 1e-5)
        continue
      // A placed end stays where the skeleton put it, and its head moves instead.
      const moveEnd = inverseMass[segments.to[s]] > 0
      if (!moveEnd && inverseMass[segments.from[s]] === 0)
        continue
      const head = (moveEnd ? segments.from[s] : segments.to[s]) * 3
      const end = (moveEnd ? segments.to[s] : segments.from[s]) * 3
      const dx = p[end] - p[head]
      const dy = p[end + 1] - p[head + 1]
      const dz = p[end + 2] - p[head + 2]
      const d = Math.hypot(dx, dy, dz)
      if (d < EPSILON)
        continue
      const scale = length / d - 1
      correction[end] += dx * scale
      correction[end + 1] += dy * scale
      correction[end + 2] += dz * scale
      p[end] += dx * scale
      p[end + 1] += dy * scale
      p[end + 2] += dz * scale
    }
  }

  private solveLinks(): void {
    const { links, inverseMass } = this.rig
    const p = this.position
    const compliancePerStep = 1 / (SECONDARY_SUBSTEP * SECONDARY_SUBSTEP)
    for (let l = 0; l < links.count; l++) {
      const wa = inverseMass[links.a[l]]
      const wb = inverseMass[links.b[l]]
      const w = wa + wb
      if (w === 0)
        continue
      const a = links.a[l] * 3
      const b = links.b[l] * 3
      const dx = p[b] - p[a]
      const dy = p[b + 1] - p[a + 1]
      const dz = p[b + 2] - p[a + 2]
      const d = Math.hypot(dx, dy, dz)
      if (d < EPSILON)
        continue
      const rest = links.rest[l]
      const slack = links.slack[l]
      let error: number
      let softness = 0
      if (d > rest + slack) {
        error = d - (rest + slack)
      }
      else if (d < rest - slack) {
        error = d - (rest - slack)
      }
      else {
        if (!Number.isFinite(links.compliance[l]))
          continue
        error = d - rest
        softness = links.compliance[l] * compliancePerStep
      }
      const scale = error / d / (w + softness)
      p[a] += dx * scale * wa
      p[a + 1] += dy * scale * wa
      p[a + 2] += dz * scale * wa
      p[b] -= dx * scale * wb
      p[b + 1] -= dy * scale * wb
      p[b + 2] -= dz * scale * wb
    }
  }

  /** Long range attachments: a particle never gets farther from its anchor than the rig's bones and links allow. */
  private solveTethers(): void {
    const p = this.position
    for (let i = 0; i < this.rig.particleCount; i++) {
      const anchor = this.tetherAnchor[i]
      if (anchor < 0)
        continue
      const i3 = i * 3
      const a3 = anchor * 3
      const dx = p[i3] - p[a3]
      const dy = p[i3 + 1] - p[a3 + 1]
      const dz = p[i3 + 2] - p[a3 + 2]
      const d = Math.hypot(dx, dy, dz)
      const length = this.tetherLength[i]
      if (d <= length)
        continue
      const scale = length / d
      p[i3] = p[a3] + dx * scale
      p[i3 + 1] = p[a3 + 1] + dy * scale
      p[i3 + 2] = p[a3 + 2] + dz * scale
    }
  }

  private solveCollisions(): void {
    const { samples, colliders, inverseMass } = this.rig
    const p = this.position
    const A = this.nowA
    const B = this.nowB
    const axes = this.nowAxes
    for (let s = 0; s < samples.count; s++) {
      const count = this.activeCount[s]
      if (count === 0)
        continue
      const ia = samples.a[s]
      const ib = samples.b[s]
      const a = ia * 3
      const b = ib * 3
      const t = samples.t[s]
      // The sample moves its two particles by their share of it and their inverse mass.
      const wa = inverseMass[ia] * (1 - t)
      const wb = inverseMass[ib] * t
      const share = wa * (1 - t) + wb * t
      if (share === 0)
        continue
      const radius = samples.radius[s]
      const start = this.activeStart[s]
      for (let k = start; k < start + count; k++) {
        const entry = this.active[k]
        const c = samples.candidates[entry]
        const allowance = samples.allowance[entry]
        const c3 = c * 3
        const x = p[a] + (p[b] - p[a]) * t
        const y = p[a + 1] + (p[b + 1] - p[a + 1]) * t
        const z = p[a + 2] + (p[b + 2] - p[a + 2]) * t
        let nx: number
        let ny: number
        let nz: number
        let depth: number
        if (colliders.kind[c] === COLLIDER_BOX) {
          // Into the box's frame. Outside, away from the nearest point of the box; inside, out through the nearest face.
          const rx = x - A[c3]
          const ry = y - A[c3 + 1]
          const rz = z - A[c3 + 2]
          const c9 = c * 9
          let ox = 0
          let oy = 0
          let oz = 0
          let outside = 0
          let room = Infinity
          let roomAxis = 0
          let roomSign = 1
          for (let axis = 0; axis < 3; axis++) {
            const o = c9 + axis * 3
            const local = rx * axes[o] + ry * axes[o + 1] + rz * axes[o + 2]
            const half = colliders.halfExtents[c3 + axis]
            const sign = local < 0 ? -1 : 1
            const past = Math.abs(local) - half
            if (past > 0) {
              // The sample's offset from the box's nearest point, in the simulation's frame.
              ox += axes[o] * past * sign
              oy += axes[o + 1] * past * sign
              oz += axes[o + 2] * past * sign
              outside++
            }
            else if (-past < room) {
              room = -past
              roomAxis = axis
              roomSign = sign
            }
          }
          if (outside > 0) {
            const d = Math.hypot(ox, oy, oz)
            depth = radius - allowance - d
            if (depth <= 0)
              continue
            nx = ox / d
            ny = oy / d
            nz = oz / d
          }
          else {
            depth = room + radius - allowance
            if (depth <= 0)
              continue
            const o = c9 + roomAxis * 3
            nx = axes[o] * roomSign
            ny = axes[o + 1] * roomSign
            nz = axes[o + 2] * roomSign
          }
        }
        else {
          let cx = A[c3]
          let cy = A[c3 + 1]
          let cz = A[c3 + 2]
          if (colliders.kind[c] === COLLIDER_CAPSULE) {
            const sx = B[c3] - cx
            const sy = B[c3 + 1] - cy
            const sz = B[c3 + 2] - cz
            const ss = sx * sx + sy * sy + sz * sz
            let u = ss > 0 ? ((x - cx) * sx + (y - cy) * sy + (z - cz) * sz) / ss : 0
            u = u < 0 ? 0 : u > 1 ? 1 : u
            cx += sx * u
            cy += sy * u
            cz += sz * u
          }
          nx = x - cx
          ny = y - cy
          nz = z - cz
          const d = Math.hypot(nx, ny, nz)
          depth = colliders.radius[c] + radius - allowance - d
          if (depth <= 0 || d < EPSILON)
            continue
          nx /= d
          ny /= d
          nz /= d
        }
        const push = depth / share
        p[a] += nx * push * wa
        p[a + 1] += ny * push * wa
        p[a + 2] += nz * push * wa
        p[b] += nx * push * wb
        p[b + 1] += ny * push * wb
        p[b + 2] += nz * push * wb
      }
    }
  }
}

/** A grid cell's bucket before the mask: a spatial hash of its three integer coordinates. */
function cellHash(x: number, y: number, z: number): number {
  return (Math.imul(x, 73856093) ^ Math.imul(y, 19349663) ^ Math.imul(z, 83492791)) >>> 0
}

function pointSegmentDistanceSquared(x: number, y: number, z: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  const sx = bx - ax
  const sy = by - ay
  const sz = bz - az
  const ss = sx * sx + sy * sy + sz * sz
  let u = ss > 0 ? ((x - ax) * sx + (y - ay) * sy + (z - az) * sz) / ss : 0
  u = u < 0 ? 0 : u > 1 ? 1 : u
  const dx = x - (ax + sx * u)
  const dy = y - (ay + sy * u)
  const dz = z - (az + sz * u)
  return dx * dx + dy * dy + dz * dz
}

/**
 * Each moving particle's nearest particle that the skeleton places, and the longest it can be from it: the shortest
 * path to it through bones (their rest length) and links (their rest length plus slack). Bones and links can never
 * let a particle farther than that, so the attachment only removes stretch the solver has not yet worked out.
 */
function longRangeAttachments(rig: SecondaryRig): { anchor: Int32Array, length: Float64Array } {
  const n = rig.particleCount
  const neighbours: { to: number, length: number }[][] = Array.from({ length: n }, () => [])
  const edge = (a: number, b: number, length: number): void => {
    neighbours[a].push({ to: b, length })
    neighbours[b].push({ to: a, length })
  }
  const { segments, links } = rig
  for (let s = 0; s < segments.count; s++)
    edge(segments.from[s], segments.to[s], segments.restLength[s])
  for (let l = 0; l < links.count; l++)
    edge(links.a[l], links.b[l], links.rest[l] + links.slack[l])

  const anchor = new Int32Array(n).fill(-1)
  const length = new Float64Array(n).fill(Infinity)
  const done = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    if (rig.inverseMass[i] === 0) {
      anchor[i] = i
      length[i] = 0
    }
  }
  // Dijkstra from every placed particle at once. Ties go to the lower index, so the result follows the tables only.
  for (;;) {
    let next = -1
    for (let i = 0; i < n; i++) {
      if (!done[i] && Number.isFinite(length[i]) && (next < 0 || length[i] < length[next]))
        next = i
    }
    if (next < 0)
      break
    done[next] = 1
    for (const { to, length: step } of neighbours[next]) {
      if (length[next] + step < length[to]) {
        length[to] = length[next] + step
        anchor[to] = anchor[next]
      }
    }
  }
  for (let i = 0; i < n; i++) {
    if (rig.inverseMass[i] === 0)
      anchor[i] = -1
  }
  return { anchor, length }
}
