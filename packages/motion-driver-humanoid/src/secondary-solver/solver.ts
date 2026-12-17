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
 * How far one contact may move a pair of moving samples apart in one substep, as a share of the smaller sample radius.
 * A shallower overlap resolves at once; a deeper one, such as several heavy samples swept into a light one in one
 * substep, resolves over a few substeps instead of throwing the light particle, whose jump becomes its velocity.
 */
const CONTACT_STEP = 0.5
/** How far one collider may push a sheet's sample in one substep, as a share of the sample's radius. */
const SHEET_STEP = 0.5
/**
 * The most a ring push along the sheet's normal may multiply a collider's closing by. Turned into a distance along a
 * normal nearly tangent to the surface, the closing grows without bound and would kick the sample.
 */
const RING_OBLIQUE = 4
const EPSILON = 1e-9
/**
 * The share of a child's last length correction its head's velocity gives back, as in dynamic follow-the-leader. A
 * child no heavier than its head gives back this share; a lighter one gives back its mass's share of it.
 */
const LENGTH_VELOCITY_CORRECTION = 0.9

/**
 * The secondary solver: hair, cloth and ornaments as particles on the author's physics rig, stepped at a fixed rate.
 * It is a pure function of its tables, its frame inputs and the seconds it is given.
 *
 * Each update the caller writes the frame inputs (`basePosition`, `sampleBase` and the collider poses) for the skeleton of this
 * frame, then calls `step`. The outputs are `position` and `swing`.
 */
export class SecondarySolver {
  // Frame inputs.
  /** Per particle, where it would be with hair and cloth at rest on the current skeleton. The skeleton places a particle of inverse mass 0 there. */
  readonly basePosition: Float64Array
  /** Per sample, where it would be with hair and cloth at rest on the current skeleton; read for carried samples only. */
  readonly sampleBase: Float64Array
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
  private readonly lastSampleBase: Float64Array
  private readonly lastColliderA: Float64Array
  private readonly lastColliderB: Float64Array
  private readonly lastColliderQuaternion: Float64Array
  /** The frame inputs at the current substep's time. */
  private readonly base: Float64Array
  private readonly nowA: Float64Array
  private readonly nowB: Float64Array
  /** Collider ends and box axes at the last substep's time, so a push can follow how far a collider moved in one substep. */
  private readonly wasA: Float64Array
  private readonly wasB: Float64Array
  private readonly wasAxes: Float64Array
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
  /** Per segment, where its parent's swing points it in this sweep, from which its own swing is measured; zero when it has no swing of its own. */
  private readonly target: Float64Array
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
  /**
   * Where the contact grid's cells start and its x, y and z axes, moved and turned by `relocate`: the grid sets the order
   * in which contact pairs are found and solved, so a relocated body keeps its cells and solves its contacts in the same
   * order. A reset puts the grid back square to the world at its origin, and ordinary playback never moves it.
   */
  private readonly gridOrigin = new Float64Array(3)
  private readonly gridAxes = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1])
  /** Each sample's centre in the grid's frame, for this update's search. */
  private readonly gridCentre: Float64Array
  /** Per bucket, the last sample (plus one) that searched it, so a search visits each bucket once. */
  private readonly bucketStamp: Int32Array
  private gravity: [number, number, number]
  /** Simulated time owed to substeps, seconds; always under one substep between updates. */
  private carry = 0
  private started = false
  /** Where the current substep falls between the last update's inputs (0) and this update's (1). */
  private at = 0
  /** Per sample, how far a carried sample may turn from where the last update left it, added to its candidate reach; set by `reset`. */
  private readonly carriedReach: Float64Array
  /** A carried sample's place, from `placeCarried`. */
  private readonly carried = new Float64Array(3)
  /**
   * Per sample, the bend whose row gives the sheet's normal at it, or -1 for a sample off every sheet: the bend at its
   * end particle, else at its head, else one its end or head is a neighbour in.
   */
  private readonly sampleBend: Int32Array
  /** A sheet's normal, from `sheetNormal`. */
  private readonly normal = new Float64Array(3)
  /**
   * Per contact pair, the side it keeps: 1 or -1 for the side of the second sample on the first's sheet, 2 or -2 for
   * the side of the first on the second's, 0 when neither is on a sheet.
   */
  private contactSide: Int8Array
  /** The last update's contact pairs and their sides, in an open hash on the pair `i * samples + j`; -1 is empty. Its size is a power of two. */
  private sideKeys: Int32Array
  private sideValues: Int8Array

  constructor(readonly rig: SecondaryRig, options: SecondarySolverOptions = {}) {
    const n = rig.particleCount
    const c = rig.colliders.count
    this.gravity = [...(options.gravity ?? [0, -98, 0])]
    this.basePosition = new Float64Array(n * 3)
    this.position = new Float64Array(n * 3)
    this.previous = new Float64Array(n * 3)
    this.velocity = new Float64Array(n * 3)
    this.lastBase = new Float64Array(n * 3)
    this.sampleBase = new Float64Array(rig.samples.count * 3)
    this.lastSampleBase = new Float64Array(rig.samples.count * 3)
    this.base = new Float64Array(n * 3)
    this.lengthCorrection = new Float64Array(n * 3)
    this.dampingFactor = new Float64Array(n)
    for (let i = 0; i < n; i++)
      this.dampingFactor[i] = (1 - Math.min(Math.max(rig.damping[i], 0), 1)) ** SECONDARY_SUBSTEP
    this.swing = new Float64Array(rig.segments.count * 4)
    this.target = new Float64Array(rig.segments.count * 3)
    this.colliderA = new Float64Array(c * 3)
    this.colliderB = new Float64Array(c * 3)
    this.colliderQuaternion = new Float64Array(c * 4)
    this.lastColliderA = new Float64Array(c * 3)
    this.lastColliderB = new Float64Array(c * 3)
    this.lastColliderQuaternion = new Float64Array(c * 4)
    this.nowA = new Float64Array(c * 3)
    this.nowB = new Float64Array(c * 3)
    this.wasA = new Float64Array(c * 3)
    this.wasB = new Float64Array(c * 3)
    this.wasAxes = new Float64Array(c * 9)
    this.nowAxes = new Float64Array(c * 9)
    for (let k = 0; k < c; k++) {
      this.colliderQuaternion[k * 4 + 3] = 1
      this.lastColliderQuaternion[k * 4 + 3] = 1
    }
    this.activeStart = new Int32Array(rig.samples.count)
    this.carriedReach = new Float64Array(rig.samples.count)
    this.activeCount = new Int32Array(rig.samples.count)
    this.active = new Int32Array(rig.samples.candidates.length)
    const tethers = longRangeAttachments(rig)
    this.tetherAnchor = tethers.anchor
    this.tetherLength = tethers.length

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
    this.gridCentre = new Float64Array(samples.count * 3)
    this.sampleMove = new Float64Array(samples.count * 3)
    this.contactPairs = new Int32Array(Math.max(samples.count, 16) * 2)
    this.contactDistance = new Float64Array(Math.max(samples.count, 16))
    this.contactSide = new Int8Array(this.contactDistance.length)
    let sides = 1
    while (sides < this.contactDistance.length * 2)
      sides *= 2
    this.sideKeys = new Int32Array(sides).fill(-1)
    this.sideValues = new Int8Array(this.sideKeys.length)
    this.sampleBend = sheetBends(rig)
  }

  setGravity(x: number, y: number, z: number): void {
    this.gravity = [x, y, z]
  }

  /**
   * Puts every particle at its base position and every swing at identity, and clears the velocities, the carry and the
   * last frame inputs. Write the frame inputs first. The first `step` resets by itself.
   */
  reset(): void {
    // A carried sample may turn about its segment's head by up to twice its offset from it within an update.
    const { samples, segments } = this.rig
    for (let k = 0; k < samples.count; k++) {
      const segment = samples.carrier[k]
      const h = segment < 0 ? 0 : segments.from[segment] * 3
      const k3 = k * 3
      const b = this.basePosition
      const sb = this.sampleBase
      this.carriedReach[k] = segment < 0 ? 0 : 2 * Math.hypot(sb[k3] - b[h], sb[k3 + 1] - b[h + 1], sb[k3 + 2] - b[h + 2])
    }
    this.position.set(this.basePosition)
    this.previous.set(this.basePosition)
    this.base.set(this.basePosition)
    this.velocity.fill(0)
    this.sideKeys.fill(-1)
    this.rememberInputs()
    this.interpolateColliders(1)
    this.carry = 0
    this.gridOrigin.fill(0)
    this.gridAxes.set([1, 0, 0, 0, 1, 0, 0, 0, 1])
    this.started = true
    this.swing.fill(0)
    for (let s = 0; s < this.rig.segments.count; s++)
      this.swing[s * 4 + 3] = 1
  }

  /**
   * Moves the whole simulation by one rigid transform: the unit quaternion `rotation` (`x, y, z, w`) about the origin,
   * then `translation`. Particles, the frame inputs of the last update and of this one, and the collider ends and box
   * frames move with it; velocities, swings and the other directions it keeps turn with it. The carry, the contact pairs
   * and the sides they keep stay as they are, and the contact grid moves and turns along, so the contacts are solved in
   * the same order. So the next update, whose inputs the caller writes at the destination, steps as if the body had
   * stood there all along, and nothing sweeps the distance between. Gravity stays the world's.
   */
  relocate(rotation: readonly [number, number, number, number], translation: readonly [number, number, number]): void {
    if (!this.started)
      return
    const [qx, qy, qz, qw] = rotation
    const [tx, ty, tz] = translation
    // v + 2w (q x v) + 2 q x (q x v), the rotation of `v` by the unit quaternion `q`, then the translation for a point.
    const turn = (list: Float64Array, move: boolean): void => {
      for (let i = 0; i < list.length; i += 3) {
        const x = list[i]
        const y = list[i + 1]
        const z = list[i + 2]
        const ux = 2 * (qy * z - qz * y)
        const uy = 2 * (qz * x - qx * z)
        const uz = 2 * (qx * y - qy * x)
        list[i] = x + qw * ux + (qy * uz - qz * uy) + (move ? tx : 0)
        list[i + 1] = y + qw * uy + (qz * ux - qx * uz) + (move ? ty : 0)
        list[i + 2] = z + qw * uz + (qx * uy - qy * ux) + (move ? tz : 0)
      }
    }
    // `q * r` for each rotation `r` of the list; with `conjugate`, `q * r * q⁻¹`, for a turn measured in world space.
    const compose = (list: Float64Array, conjugate: boolean): void => {
      for (let i = 0; i < list.length; i += 4) {
        const x = list[i]
        const y = list[i + 1]
        const z = list[i + 2]
        const w = list[i + 3]
        let rx = qw * x + qx * w + qy * z - qz * y
        let ry = qw * y - qx * z + qy * w + qz * x
        let rz = qw * z + qx * y - qy * x + qz * w
        let rw = qw * w - qx * x - qy * y - qz * z
        if (conjugate) {
          const cx = rx * qw - rw * qx - ry * qz + rz * qy
          const cy = ry * qw - rw * qy - rz * qx + rx * qz
          const cz = rz * qw - rw * qz - rx * qy + ry * qx
          rw = rw * qw + rx * qx + ry * qy + rz * qz
          rx = cx
          ry = cy
          rz = cz
        }
        list[i] = rx
        list[i + 1] = ry
        list[i + 2] = rz
        list[i + 3] = rw
      }
    }
    for (const points of [this.gridOrigin, this.position, this.previous, this.base, this.basePosition, this.lastBase, this.sampleBase, this.lastSampleBase, this.colliderA, this.colliderB, this.lastColliderA, this.lastColliderB, this.nowA, this.nowB, this.wasA, this.wasB, this.sampleCentre])
      turn(points, true)
    for (const directions of [this.gridAxes, this.velocity, this.lengthCorrection, this.target, this.sampleMove, this.nowAxes, this.wasAxes])
      turn(directions, false)
    compose(this.colliderQuaternion, false)
    compose(this.lastColliderQuaternion, false)
    compose(this.swing, true)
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
      this.keepContactSides()
      for (let k = 1; k <= substeps; k++) {
        // Where substep k falls between the last update's inputs (0) and this update's (1).
        const at = capped ? k / substeps : (k * SECONDARY_SUBSTEP - carried) / elapsed
        this.substep(Math.min(Math.max(at, 0), 1))
      }
      this.solveSegments('record')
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
    this.lastSampleBase.set(this.sampleBase)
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
      let x = p[a] + (p[b] - p[a]) * t
      let y = p[a + 1] + (p[b + 1] - p[a + 1]) * t
      let z = p[a + 2] + (p[b + 2] - p[a + 2]) * t
      if (samples.carrier[s] >= 0) {
        // Where the last update left it: its bone as the particles stand, on the last update's skeleton (`at` 0).
        this.placeCarried(s, 0)
        x = this.carried[0]
        y = this.carried[1]
        z = this.carried[2]
      }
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
        const reach = colliders.boundRadius[c] + samples.radius[s] + CANDIDATE_MARGIN + this.carriedReach[s]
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
    const [ox, oy, oz] = this.gridOrigin
    const g = this.gridAxes
    const local = this.gridCentre
    start.fill(0)
    for (let s = 0; s < count; s++) {
      const a = samples.a[s] * 3
      const b = samples.b[s] * 3
      const t = samples.t[s]
      const s3 = s * 3
      centre[s3] = p[a] + (p[b] - p[a]) * t
      centre[s3 + 1] = p[a + 1] + (p[b + 1] - p[a + 1]) * t
      centre[s3 + 2] = p[a + 2] + (p[b + 2] - p[a + 2]) * t
      // Square to the world the axes are exact, so ordinary playback buckets as it always has.
      const dx = centre[s3] - ox
      const dy = centre[s3 + 1] - oy
      const dz = centre[s3 + 2] - oz
      local[s3] = dx * g[0] + dy * g[1] + dz * g[2]
      local[s3 + 1] = dx * g[3] + dy * g[4] + dz * g[5]
      local[s3 + 2] = dx * g[6] + dy * g[7] + dz * g[8]
      const bucket = cellHash(Math.floor(local[s3] / cell), Math.floor(local[s3 + 1] / cell), Math.floor(local[s3 + 2] / cell)) & mask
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
      const xi = local[i3]
      const yi = local[i3 + 1]
      const zi = local[i3 + 2]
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
    if (rj > ri || (rj === ri && j <= i) || group[j] === group[i] || this.rig.samples.carrier[i] >= 0 || this.rig.samples.carrier[j] >= 0)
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
      const side = new Int8Array(distance.length)
      side.set(this.contactSide)
      this.contactSide = side
    }
    this.contactPairs[this.contactCount * 2] = i
    this.contactPairs[this.contactCount * 2 + 1] = j
    this.contactDistance[this.contactCount] = keep
    this.contactCount++
  }

  /**
   * Gives each contact pair the side it keeps: the side it kept in the last update, or for a new pair the side one
   * sample is on now across the other's sheet. Then remembers this update's pairs for the next.
   */
  private keepContactSides(): void {
    const count = this.rig.samples.count
    const centre = this.sampleCentre
    const pairs = this.contactPairs
    let keys = this.sideKeys
    let mask = keys.length - 1
    for (let k = 0; k < this.contactCount; k++) {
      const i = pairs[k * 2]
      const j = pairs[k * 2 + 1]
      const key = i * count + j
      let slot = (Math.imul(key, 0x9E3779B1) >>> 0) & mask
      while (keys[slot] !== -1 && keys[slot] !== key)
        slot = (slot + 1) & mask
      if (keys[slot] === key) {
        this.contactSide[k] = this.sideValues[slot]
        continue
      }
      // Only a sheet against something that is not a sheet: two layers of cloth may lie through each other where the
      // author drew them so, and each one's samples would then keep the other's on both its sides.
      const onSheetI = this.sampleBend[i] >= 0
      const onSheetJ = this.sampleBend[j] >= 0
      const own = onSheetI === onSheetJ ? -1 : onSheetI ? i : j
      this.contactSide[k] = 0
      if (own < 0 || !this.sheetNormal(this.sampleBend[own]))
        continue
      const other = own === i ? j : i
      const n = this.normal
      const o3 = own * 3
      const t3 = other * 3
      const side = (centre[t3] - centre[o3]) * n[0] + (centre[t3 + 1] - centre[o3 + 1]) * n[1] + (centre[t3 + 2] - centre[o3 + 2]) * n[2] < 0 ? -1 : 1
      this.contactSide[k] = own === i ? side : 2 * side
    }
    if (keys.length < this.contactCount * 2) {
      let size = keys.length
      while (size < this.contactCount * 2)
        size *= 2
      this.sideKeys = keys = new Int32Array(size)
      this.sideValues = new Int8Array(size)
      mask = size - 1
    }
    keys.fill(-1)
    for (let k = 0; k < this.contactCount; k++) {
      const key = pairs[k * 2] * count + pairs[k * 2 + 1]
      let slot = (Math.imul(key, 0x9E3779B1) >>> 0) & mask
      while (keys[slot] !== -1)
        slot = (slot + 1) & mask
      keys[slot] = key
      this.sideValues[slot] = this.contactSide[k]
    }
  }

  /** Writes the unit normal of a bend's row at its middle particle into `normal`, as `solveBends` measures it; false when it has none. */
  private sheetNormal(bend: number): boolean {
    const { bends, segments } = this.rig
    const p = this.position
    const a = bends.a[bend] * 3
    const c = bends.c[bend] * 3
    const s = bends.segment[bend]
    const h = segments.from[s] * 3
    const t = segments.to[s] * 3
    const ux = p[c] - p[a]
    const uy = p[c + 1] - p[a + 1]
    const uz = p[c + 2] - p[a + 2]
    const dx = p[t] - p[h]
    const dy = p[t + 1] - p[h + 1]
    const dz = p[t + 2] - p[h + 2]
    const nx = uy * dz - uz * dy
    const ny = uz * dx - ux * dz
    const nz = ux * dy - uy * dx
    const n = Math.hypot(nx, ny, nz)
    if (n < EPSILON)
      return false
    this.normal[0] = nx / n
    this.normal[1] = ny / n
    this.normal[2] = nz / n
    return true
  }

  /**
   * Pushes each contact pair apart to the distance it keeps, along the line between them, shared by inverse mass. No
   * friction. A pair of a sheet's sample and a sample off every sheet keeps the side it met on: pushed along the line
   * alone, a sheet's samples part to both sides of a sample that has come between them, and hold it there.
   */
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
      if (d < EPSILON)
        continue
      // Pushed apart along the line between them, to where the second sample would stand on the side the pair keeps: a
      // sample that has come to the other side across a sheet goes back the way it came, to the mirror of where it is.
      let ux = dx
      let uy = dy
      let uz = dz
      let crossed = false
      const side = this.contactSide[k]
      const own = side === 1 || side === -1 ? i : j
      if (side !== 0 && this.sheetNormal(this.sampleBend[own])) {
        // w: the direction the first sample keeps from the second.
        const sign = own === i ? -side : side / 2
        const along = (dx * this.normal[0] + dy * this.normal[1] + dz * this.normal[2]) * sign
        // The side counts in full where the other sample stands right across the sheet's sample and fades out to one
        // radius beside it: on a curved sheet a sample resting beside another stands behind its plane, not through it.
        const beside = Math.sqrt(Math.max(d * d - along * along, 0))
        const weight = 1 - beside / samples.radius[own]
        if (along < 0 && weight > 0) {
          crossed = true
          ux -= 2 * along * weight * this.normal[0] * sign
          uy -= 2 * along * weight * this.normal[1] * sign
          uz -= 2 * along * weight * this.normal[2] * sign
        }
      }
      // A sample that came through further than the pair keeps apart goes back as far as it came.
      if (d >= keep && !crossed)
        continue
      const wia = inverseMass[samples.a[i]] * (1 - ti)
      const wib = inverseMass[samples.b[i]] * ti
      const wja = inverseMass[samples.a[j]] * (1 - tj)
      const wjb = inverseMass[samples.b[j]] * tj
      const share = wia * (1 - ti) + wib * ti + wja * (1 - tj) + wjb * tj
      if (share === 0)
        continue
      // The pair moves from `d` apart to `u` scaled to the distance it keeps, or to `d` when that is further, shared by
      // inverse mass.
      const scale = Math.max(keep, d) / d
      ux = ux * scale - dx
      uy = uy * scale - dy
      uz = uz * scale - dz
      // Against a sample the skeleton places, which cannot give way, the other leaves at once, as from a collider.
      const move = Math.hypot(ux, uy, uz)
      const most = CONTACT_STEP * Math.min(samples.radius[i], samples.radius[j])
      if (move > most && wia + wib > 0 && wja + wjb > 0) {
        ux *= most / move
        uy *= most / move
        uz *= most / move
      }
      const push = 1 / share
      const nx = ux * push
      const ny = uy * push
      const nz = uz * push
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
    this.at = at
    const { rig } = this
    const h = SECONDARY_SUBSTEP
    const p = this.position
    const q = this.previous
    const v = this.velocity
    const base = this.base
    const [gx, gy, gz] = this.gravity
    this.interpolateColliders(at)

    const inverseH = 1 / h
    for (let i = 0; i < rig.particleCount; i++) {
      const i3 = i * 3
      // Where the skeleton carries the particle's rest position at this substep's time, and how fast it carries it.
      const bx = this.lastBase[i3] + (this.basePosition[i3] - this.lastBase[i3]) * at
      const by = this.lastBase[i3 + 1] + (this.basePosition[i3 + 1] - this.lastBase[i3 + 1]) * at
      const bz = this.lastBase[i3 + 2] + (this.basePosition[i3 + 2] - this.lastBase[i3 + 2]) * at
      const ux = (bx - base[i3]) * inverseH
      const uy = (by - base[i3 + 1]) * inverseH
      const uz = (bz - base[i3 + 2]) * inverseH
      base[i3] = bx
      base[i3 + 1] = by
      base[i3 + 2] = bz
      q[i3] = p[i3]
      q[i3 + 1] = p[i3 + 1]
      q[i3 + 2] = p[i3 + 2]
      if (rig.inverseMass[i] === 0) {
        p[i3] = bx
        p[i3 + 1] = by
        p[i3 + 2] = bz
        continue
      }
      // Damping takes away velocity relative to the skeleton that carries the particle, not to the world. Bullet damps
      // world velocity and then solves its joints on velocities, so a fully damped body still follows its parent
      // rigidly; here the joint limits are soft and act on positions, and world damping left a fully damped bone
      // behind the skeleton, dragged only by the limit's share of the excess each substep.
      const f = this.dampingFactor[i]
      v[i3] = ux + (v[i3] + gx * h - ux) * f
      v[i3 + 1] = uy + (v[i3 + 1] + gy * h - uy) * f
      v[i3 + 2] = uz + (v[i3 + 2] + gz * h - uz) * f
      p[i3] += v[i3] * h
      p[i3 + 1] += v[i3 + 1] * h
      p[i3 + 2] += v[i3 + 2] * h
    }

    this.solveSegments('joints')
    this.solveLinks()
    this.solveBends()
    this.solveTethers()
    this.solveCollisions()
    this.solveContacts()
    // The drawn bones cannot stretch or twist, so lengths and the fork heads they carry get the last word.
    this.solveSegments('lengths')

    for (let i = 0; i < p.length; i++)
      v[i] = (p[i] - q[i]) * inverseH
    // Moving only the child leaves the head without the push back the child gave it, and that missing momentum runs
    // down a chain into its tips until they whip about. The head's velocity takes it back, by the child's mass share.
    const { segments, inverseMass } = rig
    const correction = this.lengthCorrection
    for (let s = 0; s < segments.count; s++) {
      const head = segments.from[s]
      const end = segments.to[s]
      if (inverseMass[head] === 0 || inverseMass[end] === 0)
        continue
      const giveBack = LENGTH_VELOCITY_CORRECTION * Math.min(1, inverseMass[head] / inverseMass[end]) * inverseH
      const h3 = head * 3
      v[h3] -= correction[end * 3] * giveBack
      v[h3 + 1] -= correction[end * 3 + 1] * giveBack
      v[h3 + 2] -= correction[end * 3 + 2] * giveBack
    }
  }

  private interpolateColliders(at: number): void {
    const { colliders } = this.rig
    this.wasA.set(this.nowA)
    this.wasB.set(this.nowB)
    this.wasAxes.set(this.nowAxes)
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
   * One sweep from the roots to the tips that records each bone's swing, which its children measure against.
   *
   * - `joints` keeps each bone's length, pulls it toward its spring and holds it inside its limit. An `endOnly` bone
   *   moves only its end for its length, its spring and its limit: its head is its parent's end, and pushing that end
   *   turns the parent and with it the target the push aims at. On a made-up end that is longer than its parent or
   *   bends back over it, that loop grows every substep until the pair spins.
   * - `lengths` is the last word of a substep. A further child's head goes where its parent's swing carries it, because
   *   the drawn bones cannot twist; then each bone's end moves onto its rest length from its head, which the sweep has
   *   already placed, so no stretch is left for a later bone to share out. A placed end stays where the skeleton put
   *   it, and its head moves instead.
   * - `record` only records the swings, against the frame's own base positions.
   */
  /**
   * A joint spring as Bullet's is: a torque that turns the bone toward `e` and its parent the other way, so the pair
   * keeps its angular momentum. A spring that turned only the bone toward a direction its parent carries would be a
   * follower load: it feeds the parent's turns back into the bone and flutters, worst on chains that taper to light
   * tips. A further child's head is set from its parent after the solve and the head is off the parent's end, so its
   * parent takes no part; an `endOnly` bone turns only its end. `softness` is the angular compliance over the substep
   * squared.
   */
  private bend(s: number, ex: number, ey: number, ez: number, softness: number): void {
    const { segments, inverseMass } = this.rig
    const p = this.position
    const head = segments.from[s]
    const end = segments.to[s]
    const a = head * 3
    const b = end * 3
    let dx = p[b] - p[a]
    let dy = p[b + 1] - p[a + 1]
    let dz = p[b + 2] - p[a + 2]
    const length = Math.hypot(dx, dy, dz)
    if (length < EPSILON)
      return
    dx /= length
    dy /= length
    dz /= length
    // The axis that turns the bone toward e, and the angle between them.
    let kx = dy * ez - dz * ey
    let ky = dz * ex - dx * ez
    let kz = dx * ey - dy * ex
    const sin = Math.hypot(kx, ky, kz)
    if (sin < 1e-12)
      return
    const angle = Math.atan2(sin, dx * ex + dy * ey + dz * ez)
    kx /= sin
    ky /= sin
    kz /= sin
    // How the angle changes as each particle moves: the end along k x d closes it, the head the other way opens it.
    const nx = (ky * dz - kz * dy) / length
    const ny = (kz * dx - kx * dz) / length
    const nz = (kx * dy - ky * dx) / length
    const wEnd = inverseMass[end]
    const moveHead = !segments.endOnly[s]
    const wHead = moveHead ? inverseMass[head] : 0
    let hx = nx
    let hy = ny
    let hz = nz
    let root = -1
    let wRoot = 0
    let rx = 0
    let ry = 0
    let rz = 0
    const parent = segments.parent[s]
    if (moveHead && parent >= 0 && segments.to[parent] === head) {
      // The parent's swing is the shortest turn from f, where its own parent points it, to its direction u; e turns
      // with it. Moving the parent's end by m turns that swing by w = (-(f.m) f x u + (1 + f.u) f x m - (f.(m x u)) f)
      // / (1 + f.u) over its length, which holds a twist about u besides u x m, and e's angle to the bone grows by k.w.
      const t = parent * 3
      const fx = this.target[t]
      const fy = this.target[t + 1]
      const fz = this.target[t + 2]
      root = segments.from[parent]
      const r = root * 3
      let ux = p[a] - p[r]
      let uy = p[a + 1] - p[r + 1]
      let uz = p[a + 2] - p[r + 2]
      const parentLength = Math.hypot(ux, uy, uz)
      ux /= parentLength
      uy /= parentLength
      uz /= parentLength
      const opposite = 1 + fx * ux + fy * uy + fz * uz
      if (parentLength > EPSILON && opposite > EPSILON) {
        // The gradient of k.w over m: (-(k.(f x u)) f + (1 + f.u) k x f - (k.f) u x f) / (1 + f.u), without its part along u.
        const kfu = kx * (fy * uz - fz * uy) + ky * (fz * ux - fx * uz) + kz * (fx * uy - fy * ux)
        const kf = kx * fx + ky * fy + kz * fz
        let gx = (-kfu * fx + opposite * (ky * fz - kz * fy) - kf * (uy * fz - uz * fy)) / opposite
        let gy = (-kfu * fy + opposite * (kz * fx - kx * fz) - kf * (uz * fx - ux * fz)) / opposite
        let gz = (-kfu * fz + opposite * (kx * fy - ky * fx) - kf * (ux * fy - uy * fx)) / opposite
        const along = gx * ux + gy * uy + gz * uz
        gx -= along * ux
        gy -= along * uy
        gz -= along * uz
        rx = gx / parentLength
        ry = gy / parentLength
        rz = gz / parentLength
        hx += rx
        hy += ry
        hz += rz
        wRoot = inverseMass[root]
      }
    }
    const denominator = softness + wEnd * (nx * nx + ny * ny + nz * nz) + wHead * (hx * hx + hy * hy + hz * hz) + wRoot * (rx * rx + ry * ry + rz * rz)
    if (denominator <= 0)
      return
    const lambda = angle / denominator
    p[b] += wEnd * lambda * nx
    p[b + 1] += wEnd * lambda * ny
    p[b + 2] += wEnd * lambda * nz
    p[a] -= wHead * lambda * hx
    p[a + 1] -= wHead * lambda * hy
    p[a + 2] -= wHead * lambda * hz
    if (wRoot > 0) {
      p[root * 3] += wRoot * lambda * rx
      p[root * 3 + 1] += wRoot * lambda * ry
      p[root * 3 + 2] += wRoot * lambda * rz
    }
  }

  private solveSegments(pass: 'joints' | 'lengths' | 'record'): void {
    const { segments, inverseMass } = this.rig
    const p = this.position
    const base = pass === 'record' ? this.basePosition : this.base
    const correction = this.lengthCorrection
    if (pass === 'lengths')
      correction.fill(0)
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
      if (pass === 'lengths' && parent >= 0 && segments.to[parent] !== from && inverseMass[from] > 0) {
        // A further child's head: its rest offset from the parent's head, turned by the parent's swing.
        const h = segments.from[parent] * 3
        const ox = base[a] - base[h]
        const oy = base[a + 1] - base[h + 1]
        const oz = base[a + 2] - base[h + 2]
        const ux = 2 * (py * oz - pz * oy)
        const uy = 2 * (pz * ox - px * oz)
        const uz = 2 * (px * oy - py * ox)
        p[a] = p[h] + ox + pw * ux + (py * uz - pz * uy)
        p[a + 1] = p[h + 1] + oy + pw * uy + (pz * ux - px * uz)
        p[a + 2] = p[h + 2] + oz + pw * uz + (px * uy - py * ux)
      }
      let bx = base[b] - base[a]
      let by = base[b + 1] - base[a + 1]
      let bz = base[b + 2] - base[a + 2]
      const baseLength = Math.hypot(bx, by, bz)
      const length = segments.restLength[s]
      if (length < 1e-5 || baseLength < EPSILON) {
        this.target[s * 3] = 0
        this.target[s * 3 + 1] = 0
        this.target[s * 3 + 2] = 0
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
      this.target[s * 3] = ex
      this.target[s * 3 + 1] = ey
      this.target[s * 3 + 2] = ez

      const wa = inverseMass[from]
      const wb = inverseMass[to]
      const w = wa + wb
      // The head's inverse mass in the joints pass, for length, spring and limit: none on an `endOnly` bone.
      const ha = segments.endOnly[s] ? 0 : wa
      const wj = wb + ha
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

      if (pass === 'lengths' && w > 0) {
        const head = wb > 0 ? a : b
        const end = wb > 0 ? b : a
        const sign = wb > 0 ? 1 : -1
        const scale = length / d
        const x = p[head] + sign * dx * scale
        const y = p[head + 1] + sign * dy * scale
        const z = p[head + 2] + sign * dz * scale
        correction[end] = x - p[end]
        correction[end + 1] = y - p[end + 1]
        correction[end + 2] = z - p[end + 2]
        p[end] = x
        p[end + 1] = y
        p[end + 2] = z
      }

      if (pass === 'joints' && w > 0) {
        // The spring toward where the parent's swing points the bone, before the length moves the parent's end away
        // from where that swing was measured. Its compliance is against a move of the end, so against a turn it is
        // that over the length squared.
        const compliance = segments.restoreCompliance[s]
        if (Number.isFinite(compliance) && wj > 0) {
          this.bend(s, ex, ey, ez, compliance * compliancePerStep / (length * length))
          dx = p[b] - p[a]
          dy = p[b + 1] - p[a + 1]
          dz = p[b + 2] - p[a + 2]
          d = Math.hypot(dx, dy, dz)
          if (d < EPSILON) {
            dx = ex
            dy = ey
            dz = ez
            d = 1
          }
        }

        // Length. An `endOnly` bone moves only its end here too: its head is its parent's end, and pulling that end
        // turns the parent, whose turn moves the direction this bone's spring and limit aim at.
        if (wj > 0) {
          const stretch = (d - length) / d / wj
          p[a] += dx * stretch * ha
          p[a + 1] += dy * stretch * ha
          p[a + 2] += dz * stretch * ha
          p[b] -= dx * stretch * wb
          p[b + 1] -= dy * stretch * wb
          p[b + 2] -= dz * stretch * wb
        }
        dx = p[b] - p[a]
        dy = p[b + 1] - p[a + 1]
        dz = p[b + 2] - p[a + 2]
        d = Math.hypot(dx, dy, dz) || 1
      }
      dx /= d
      dy /= d
      dz /= d

      if (pass === 'joints' && wj > 0) {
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
            const share = SECONDARY_LIMIT_RELAXATION / wj
            p[b] += cx * wb * share
            p[b + 1] += cy * wb * share
            p[b + 2] += cz * wb * share
            p[a] -= cx * ha * share
            p[a + 1] -= cy * ha * share
            p[a + 2] -= cz * ha * share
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
      let error: number
      let softness = 0
      if (d > rest + links.lengthen[l]) {
        error = d - (rest + links.lengthen[l])
      }
      else if (d < rest - links.shorten[l]) {
        error = d - (rest - links.shorten[l])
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

  /** Keeps each bend's middle particle between its lowest and highest height over the line between its neighbours. */
  private solveBends(): void {
    const { bends, segments, inverseMass } = this.rig
    const p = this.position
    for (let k = 0; k < bends.count; k++) {
      const a = bends.a[k] * 3
      const b = bends.b[k] * 3
      const c = bends.c[k] * 3
      const s = bends.segment[k]
      const h = segments.from[s] * 3
      const t = segments.to[s] * 3
      const ux = p[c] - p[a]
      const uy = p[c + 1] - p[a + 1]
      const uz = p[c + 2] - p[a + 2]
      const dx = p[t] - p[h]
      const dy = p[t + 1] - p[h + 1]
      const dz = p[t + 2] - p[h + 2]
      // (c - a) x d: across the line and across the bone.
      let nx = uy * dz - uz * dy
      let ny = uz * dx - ux * dz
      let nz = ux * dy - uy * dx
      const n = Math.hypot(nx, ny, nz)
      if (n < EPSILON)
        continue
      nx /= n
      ny /= n
      nz /= n
      const height = (p[b] - (p[a] + p[c]) / 2) * nx + (p[b + 1] - (p[a + 1] + p[c + 1]) / 2) * ny + (p[b + 2] - (p[a + 2] + p[c + 2]) / 2) * nz
      const error = height < bends.low[k] ? height - bends.low[k] : height > bends.high[k] ? height - bends.high[k] : 0
      if (error === 0)
        continue
      // Moving b by n raises the height by 1, and a or c by n lowers it by a half.
      const wa = inverseMass[bends.a[k]]
      const wb = inverseMass[bends.b[k]]
      const wc = inverseMass[bends.c[k]]
      const w = wb + (wa + wc) / 4
      if (w === 0)
        continue
      // Soft, as the joint limits are: the joints the bend stands for are Bullet's soft ones.
      const lambda = -error * SECONDARY_LIMIT_RELAXATION / w
      p[b] += wb * lambda * nx
      p[b + 1] += wb * lambda * ny
      p[b + 2] += wb * lambda * nz
      p[a] -= wa * lambda * nx / 2
      p[a + 1] -= wa * lambda * ny / 2
      p[a + 2] -= wa * lambda * nz / 2
      p[c] -= wc * lambda * nx / 2
      p[c + 1] -= wc * lambda * ny / 2
      p[c + 2] -= wc * lambda * nz / 2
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

  /**
   * A carried sample's place at `at` of the way through this update, into `carried`: its offset from its segment's head
   * on the skeleton, turned by the shortest turn from where the skeleton points the bone to where the bone points now,
   * from where the head is. Both directions are read as they stand, so links, tethers and earlier pushes in this
   * substep carry the sample with them, and the skeleton supplies the twist about the bone.
   */
  private placeCarried(s: number, at: number): void {
    const segment = this.rig.samples.carrier[s]
    const head = this.rig.segments.from[segment] * 3
    const end = this.rig.segments.to[segment] * 3
    const s3 = s * 3
    const p = this.position
    const lastSample = this.lastSampleBase
    const nowSample = this.sampleBase
    const lastBase = this.lastBase
    const nowBase = this.basePosition
    const hx = lastBase[head] + (nowBase[head] - lastBase[head]) * at
    const hy = lastBase[head + 1] + (nowBase[head + 1] - lastBase[head + 1]) * at
    const hz = lastBase[head + 2] + (nowBase[head + 2] - lastBase[head + 2]) * at
    let ox = lastSample[s3] + (nowSample[s3] - lastSample[s3]) * at - hx
    let oy = lastSample[s3 + 1] + (nowSample[s3 + 1] - lastSample[s3 + 1]) * at - hy
    let oz = lastSample[s3 + 2] + (nowSample[s3 + 2] - lastSample[s3 + 2]) * at - hz
    let ex = lastBase[end] + (nowBase[end] - lastBase[end]) * at - hx
    let ey = lastBase[end + 1] + (nowBase[end + 1] - lastBase[end + 1]) * at - hy
    let ez = lastBase[end + 2] + (nowBase[end + 2] - lastBase[end + 2]) * at - hz
    let dx = p[end] - p[head]
    let dy = p[end + 1] - p[head + 1]
    let dz = p[end + 2] - p[head + 2]
    const e = Math.hypot(ex, ey, ez)
    const d = Math.hypot(dx, dy, dz)
    if (e > EPSILON && d > EPSILON) {
      ex /= e
      ey /= e
      ez /= e
      dx /= d
      dy /= d
      dz /= d
      // The shortest turn taking e onto d, as in `solveSegments`, with the same axis across a reversed bone.
      let qx = ey * dz - ez * dy
      let qy = ez * dx - ex * dz
      let qz = ex * dy - ey * dx
      let qw = 1 + ex * dx + ey * dy + ez * dz
      if (qw < 1e-8) {
        qw = 0
        if (Math.abs(ex) > Math.abs(ez)) {
          qx = -ey
          qy = ex
          qz = 0
        }
        else {
          qx = 0
          qy = -ez
          qz = ey
        }
      }
      const n = 1 / Math.hypot(qx, qy, qz, qw)
      qx *= n
      qy *= n
      qz *= n
      qw *= n
      const tx = 2 * (qy * oz - qz * oy)
      const ty = 2 * (qz * ox - qx * oz)
      const tz = 2 * (qx * oy - qy * ox)
      const rx = ox + qw * tx + (qy * tz - qz * ty)
      const ry = oy + qw * ty + (qz * tx - qx * tz)
      const rz = oz + qw * tz + (qx * ty - qy * tx)
      ox = rx
      oy = ry
      oz = rz
    }
    this.carried[0] = p[head] + ox
    this.carried[1] = p[head + 1] + oy
    this.carried[2] = p[head + 2] + oz
  }

  /** How far a box's surface point at a sample moved along `n` since the last substep, the box's turn included. */
  private boxClosing(c: number, x: number, y: number, z: number, nx: number, ny: number, nz: number): number {
    const c3 = c * 3
    const c9 = c * 9
    const was = this.wasAxes
    const now = this.nowAxes
    const rx = x - this.wasA[c3]
    const ry = y - this.wasA[c3 + 1]
    const rz = z - this.wasA[c3 + 2]
    let px = this.nowA[c3] - x
    let py = this.nowA[c3 + 1] - y
    let pz = this.nowA[c3 + 2] - z
    for (let axis = 0; axis < 3; axis++) {
      const o = c9 + axis * 3
      const local = rx * was[o] + ry * was[o + 1] + rz * was[o + 2]
      px += now[o] * local
      py += now[o + 1] * local
      pz += now[o + 2] * local
    }
    return px * nx + py * ny + pz * nz
  }

  /**
   * Whether a sheet's sample is in reach of round colliders whose ring pushes would send it opposite ways along its
   * sheet's normal: classed on both of its sides, and found on the side each keeps. Reach counts the step one push may
   * take, so a push into the other collider is seen before it is made.
   */
  private ringPinched(s: number, start: number, count: number): boolean {
    const { samples, colliders } = this.rig
    if (!this.sheetNormal(this.sampleBend[s]))
      return false
    const p = this.position
    const A = this.nowA
    const B = this.nowB
    const a = samples.a[s] * 3
    const b = samples.b[s] * 3
    const t = samples.t[s]
    let x = p[a] + (p[b] - p[a]) * t
    let y = p[a + 1] + (p[b + 1] - p[a + 1]) * t
    let z = p[a + 2] + (p[b + 2] - p[a + 2]) * t
    if (samples.carrier[s] >= 0) {
      this.placeCarried(s, this.at)
      x = this.carried[0]
      y = this.carried[1]
      z = this.carried[2]
    }
    const [mx, my, mz] = this.normal
    let sides = 0
    for (let k = start; k < start + count; k++) {
      const entry = this.active[k]
      const side = samples.ringSide[entry]
      const c = samples.candidates[entry]
      if (side === 0 || colliders.kind[c] === COLLIDER_BOX)
        continue
      const c3 = c * 3
      let cx = A[c3]
      let cy = A[c3 + 1]
      let cz = A[c3 + 2]
      if (colliders.kind[c] === COLLIDER_CAPSULE) {
        const sx = B[c3] - cx
        const sy = B[c3 + 1] - cy
        const sz = B[c3 + 2] - cz
        const ss = sx * sx + sy * sy + sz * sz
        const u = ss > 0 ? Math.min(Math.max(((x - cx) * sx + (y - cy) * sy + (z - cz) * sz) / ss, 0), 1) : 0
        cx += sx * u
        cy += sy * u
        cz += sz * u
      }
      const ox = x - cx
      const oy = y - cy
      const oz = z - cz
      const reach = colliders.radius[c] + samples.radius[s] * (1 + SHEET_STEP) - samples.allowance[entry]
      if (reach > 0 && ox * ox + oy * oy + oz * oz < reach * reach && (ox * mx + oy * my + oz * mz) * side >= 0)
        sides |= side > 0 ? 1 : 2
    }
    return sides === 3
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
      // A sheet's sample in reach of colliders its ring keeps on both sides, a hand pressing a skirt onto a thigh, can
      // leave on neither: their pushes along the one normal cancel every substep. It leaves along the nearest surfaces.
      const pinched = this.sampleBend[s] >= 0 && this.ringPinched(s, start, count)
      for (let k = start; k < start + count; k++) {
        const entry = this.active[k]
        const c = samples.candidates[entry]
        const allowance = samples.allowance[entry]
        const c3 = c * 3
        let x = p[a] + (p[b] - p[a]) * t
        let y = p[a + 1] + (p[b + 1] - p[a + 1]) * t
        let z = p[a + 2] + (p[b + 2] - p[a + 2]) * t
        if (samples.carrier[s] >= 0) {
          this.placeCarried(s, this.at)
          x = this.carried[0]
          y = this.carried[1]
          z = this.carried[2]
        }
        let nx: number
        let ny: number
        let nz: number
        let depth: number
        // How far the collider closed on the sample since the last substep, along the push.
        let closing = 0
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
          // The capsule's unit axis while the nearest point lies inside its length, where its surface is a cylinder, and
          // the nearest point's place along the axis and how far a unit level move shifts it.
          let ax = 0
          let ay = 0
          let az = 0
          let place = 0
          let shift = 0
          let cylinder = false
          // A capsule's span, and where along it the sample lies before clamping, which says on which cap it starts.
          let sx = 0
          let sy = 0
          let sz = 0
          let ss = 0
          let start = 0
          if (colliders.kind[c] === COLLIDER_CAPSULE) {
            sx = B[c3] - cx
            sy = B[c3 + 1] - cy
            sz = B[c3 + 2] - cz
            ss = sx * sx + sy * sy + sz * sz
            start = ss > 0 ? ((x - cx) * sx + (y - cy) * sy + (z - cz) * sz) / ss : 0
            const u = start < 0 ? 0 : start > 1 ? 1 : start
            if (u > 0 && u < 1) {
              const length = Math.sqrt(ss)
              ax = sx / length
              ay = sy / length
              az = sz / length
              place = u
              shift = 1 / length
              cylinder = true
            }
            cx += sx * u
            cy += sy * u
            cz += sz * u
          }
          nx = x - cx
          ny = y - cy
          nz = z - cz
          const d = Math.hypot(nx, ny, nz)
          const reach = colliders.radius[c] + radius - allowance
          depth = reach - d
          if (depth <= 0 || d < EPSILON)
            continue
          if (this.sampleBend[s] >= 0) {
            const was = this.wasA
            const wasB = colliders.kind[c] === COLLIDER_CAPSULE ? this.wasB : was
            closing = Math.sqrt(pointSegmentDistanceSquared(x, y, z, was[c3], was[c3 + 1], was[c3 + 2], wasB[c3], wasB[c3 + 1], wasB[c3 + 2])) - d
          }
          const level = Math.hypot(nx, nz)
          const side = pinched ? 0 : samples.ringSide[entry]
          const along = side !== 0 && this.sampleBend[s] >= 0 && this.sheetNormal(this.sampleBend[s])
            ? (nx * this.normal[0] + ny * this.normal[1] + nz * this.normal[2]) * side
            : -1
          // Out along the sheet's normal on its ring's side, solved as the level push below with the normal for h. A
          // sample on the other side keeps the nearest-surface push: sent through, it stuck in an arm across the skirt.
          const axial = along >= 0 ? (this.normal[0] * ax + this.normal[1] * ay + this.normal[2] * az) * side : 0
          const room = (reach - d) * (reach + d)
          const root = along >= 0 ? Math.sqrt(along * along + Math.max(1 - axial * axial, 0) * room) + along : 0
          const reachAt = root > EPSILON ? room / root : 0
          // The move must end on the part of a capsule it starts on, its cylinder or one cap, whose surface it solved.
          const end = ss > 0 ? start + reachAt * (this.normal[0] * sx + this.normal[1] * sy + this.normal[2] * sz) * side / ss : 0
          const stays = ss <= 0 || (start <= 0 ? end <= 0 : start >= 1 ? end >= 1 : end >= 0 && end <= 1)
          if (root > EPSILON && stays) {
            // Closing measured along the surface normal, as a distance along the sheet's normal. Sent along the nearest
            // surface instead where the normal grazes it, a sample left too little room to the axis and went through.
            closing *= Math.min(reachAt / depth, RING_OBLIQUE)
            depth = reachAt
            nx = this.normal[0] * side
            ny = this.normal[1] * side
            nz = this.normal[2] * side
          }
          else if (samples.hangsFrom[entry] === 1 && this.sampleBend[s] >= 0 && ny > 0 && level > EPSILON) {
            // Out level, as far as the surface is along that line: t where |o + t h|² - ((o + t h) · axis)² = reach²,
            // with o the offset from the axis, square to it, and h its level part made unit.
            const hx = nx / level
            const hz = nz / level
            const along = hx * ax + hz * az
            const k = Math.max(1 - along * along, 0)
            const room = (reach - d) * (reach + d)
            // The root of k t² + 2 level t = room, in a form that stays finite where k nears 0.
            const t = room / (Math.sqrt(level * level + k * room) + level)
            // A move that leaves the cylinder for a cap would overshoot the cap's smaller surface: such a sample keeps the
            // nearest-surface push. One that starts on a cap and crosses into the cylinder falls short; the rest is
            // left for later substeps.
            const end = place + t * along * shift
            if (!cylinder || (end >= 0 && end <= 1)) {
              // Closing measured along the surface normal, as a level distance.
              closing *= t / depth
              depth = t
              nx = hx
              ny = 0
              nz = hz
            }
            else {
              nx /= d
              ny /= d
              nz /= d
            }
          }
          else {
            nx /= d
            ny /= d
            nz /= d
          }
        }
        // A sheet sample leaves a collider over a few substeps: a full push between a forearm and a hip threw it half a
        // bone length a substep. The collider's own move is not capped, or a fast forearm would pass through the sheet.
        if (this.sampleBend[s] >= 0) {
          if (colliders.kind[c] === COLLIDER_BOX)
            closing = this.boxClosing(c, x, y, z, nx, ny, nz)
          const step = SHEET_STEP * radius + Math.max(closing, 0)
          if (depth > step)
            depth = step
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
 * path to it through bones (their rest length) and links (their rest length plus how far they may lengthen). Bones and links can never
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
    edge(links.a[l], links.b[l], links.rest[l] + links.lengthen[l])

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

/**
 * Per sample, the bend that gives the sheet's normal at it, or -1: the bend at the sample's end particle, else at its
 * head, else one its end or head is a neighbour in. Carried samples meet no other sample, so theirs goes unread.
 */
function sheetBends(rig: SecondaryRig): Int32Array {
  const { bends, samples } = rig
  const middle = new Int32Array(rig.particleCount).fill(-1)
  const neighbour = new Int32Array(rig.particleCount).fill(-1)
  for (let k = 0; k < bends.count; k++) {
    middle[bends.b[k]] = k
    if (neighbour[bends.a[k]] < 0)
      neighbour[bends.a[k]] = k
    if (neighbour[bends.c[k]] < 0)
      neighbour[bends.c[k]] = k
  }
  const bendAt = (particle: number): number => middle[particle] >= 0 ? middle[particle] : neighbour[particle]
  const result = new Int32Array(samples.count).fill(-1)
  for (let k = 0; k < samples.count; k++) {
    const end = samples.b[k]
    const head = samples.a[k]
    result[k] = middle[end] >= 0 ? middle[end] : middle[head] >= 0 ? middle[head] : bendAt(end) >= 0 ? bendAt(end) : bendAt(head)
  }
  return result
}
