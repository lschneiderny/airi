/** PMX physics mode 0: the body follows its bone. Modes 1 and 2 are simulated. */
const FOLLOW_BONE = 0
/** PMX shape types. */
const SPHERE = 0
const BOX = 1
const CAPSULE = 2
/** A frame is pierced when a pair is deeper than this, in model units. */
export const PIERCED_DEPTH = 0.05
/** Rest jitter is the largest turn in this many last frames of a run: a quarter second at 60 Hz. */
export const REST_JITTER_FRAMES = 15

/** One rigid body of the author's physics rig, as the PMX holds it. */
export interface SecondaryBody {
  readonly name: string
  /** The bone the body belongs to; a body without a valid bone is left out. */
  readonly bone: number
  /** 0 follows the bone; 1 and 2 are simulated. */
  readonly mode: number
  /** 0 sphere, 1 box, 2 capsule. */
  readonly shape: number
  /** Sphere: radius. Box: half extents. Capsule: radius and the height of its middle, along its Y axis. */
  readonly size: readonly [number, number, number]
  readonly group: number
  readonly mask: number
  /** The body's transform at the bind pose, column-major; its bone's skinning matrix times this places it. */
  readonly rest: ArrayLike<number>
}

/** One joint of the author's physics rig. */
export interface SecondaryJoint {
  readonly a: number
  readonly b: number
  /** Rotation limits per axis, radians; an axis whose lower limit is above its upper is free. Absent: no limit is read. */
  readonly rotationMin?: readonly [number, number, number]
  readonly rotationMax?: readonly [number, number, number]
}

/** What the measure reads of a rig, once, before the run. */
export interface SecondarySource {
  /** Every bone: its name, its parent index (-1 at a root), and its head's bind position, mesh bind matrix applied. */
  readonly bones: readonly { readonly name: string, readonly parent: number, readonly position: readonly [number, number, number] }[]
  readonly bodies: readonly SecondaryBody[]
  /** The author's joints, by the indices of the two bodies they join, with their rotation limits in radians per axis. */
  readonly joints: readonly SecondaryJoint[]
  /** The rig profile's head bone; chains hung from it or below it are head-hung. */
  readonly head: number | null
}

/** One posed frame: each bone's skinning matrix (world times inverse bind, column-major). */
export interface SecondaryPose {
  readonly skin: Float64Array
}

export interface Motion3dPiercingClass {
  /** Pairs of a simulated bone's first body and a bone-following body it may touch. */
  pairs: number
  /** Frames in which any pair is deeper than `PIERCED_DEPTH`. */
  piercedFrames: number
  /** The deepest depth of any pair in any frame, model units, past the pair's allowance: its rest or forced depth. */
  deepest: number
  /** The pair of the deepest depth, by body name; null while nothing is inside a collider. */
  deepestPair: { body: string, collider: string } | null
}

export interface Motion3dLayerCrossing {
  /** Pairs of first bodies from different joint groups that may touch. */
  pairs: number
  /** Frames in which a pair's centres are closer than half the sum of the two radii and were not that close in the rest pose. */
  crossedFrames: number
  /** The closest pair in any frame: its centres' distance as a share of the sum of its radii, and its bodies. */
  closest: { share: number, bodies: [string, string] }
}

/** A swing between two frames faster than this counts as a fast frame, degrees. */
export const FAST_SWING_DEG = 45

/** How far simulated bones turn past their author's limit, degrees. */
export interface Motion3dLimitExcess {
  /** Simulated bones whose hang joint limits rotation on every axis. */
  bones: number
  /** The largest turn past the limit of any of those bones in any frame, and the bone. */
  largest: { degrees: number, bone: string | null }
  /** The median over those bones of each bone's largest turn past its limit in the run. */
  median: number
}

/**
 * How far simulated bones swing against their parent from one frame to the next, degrees: the turn of the bone body's Y
 * axis, which authors lay along the bone, so a twist about the bone does not count.
 */
export interface Motion3dSwingStep {
  /** The largest swing of any bone with a limited hang joint between two frames, and the bone. */
  largest: { degrees: number, bone: string | null }
  /** Frames in which any of those bones swings more than `FAST_SWING_DEG` since the frame before. */
  fastFrames: number
}

/** The run summary's `secondary` block: how hair and cloth behave, whoever simulated them. */
export interface Motion3dSecondary {
  /** Scored frames measured, every frame of the 60 Hz run. */
  frames: number
  /** Bones with a simulated body. */
  simulatedBones: number
  /** By where the chain hangs: from the head bone or below it, or anywhere else. */
  piercing: { headHung: Motion3dPiercingClass | 'no pair', bodyHung: Motion3dPiercingClass | 'no pair' }
  layerCrossing: Motion3dLayerCrossing | 'no pair'
  /**
   * How far simulated bones turn against their parent past the widest rotation limit of their hang joint, measured
   * from the bind pose as the whole turn of the bone's rotation relative to its parent's.
   */
  limitExcess: Motion3dLimitExcess
  swingStep: Motion3dSwingStep
  /** Only with `--secondary --verify-determinism`: the SHA-256 of every frame's simulated bone rotations, equal in both runs. */
  rotationSha256?: string
  /** Only with `--solver secondary`: the largest share by which a segment's particle distance differs from its rest length, after any scored frame. Bullet has no segments and reports none. */
  boneStretch?: number
  /** Only in a `settle` run: the largest turn per frame of any simulated bone in the run's last quarter second, degrees. */
  restJitter?: { degPerFrame: number, bone: string | null }
}

/** The widest turn a joint allows on any axis, radians, or null when an axis is free or no limit is read. */
function widestLimit(joint: SecondaryJoint): number | null {
  const { rotationMin: min, rotationMax: max } = joint
  if (!min || !max)
    return null
  let widest = 0
  for (let axis = 0; axis < 3; axis++) {
    if (min[axis] > max[axis])
      return null
    widest = Math.max(widest, Math.abs(min[axis]), Math.abs(max[axis]))
  }
  return widest
}

/** Whether two bodies may touch: each one's group is in the other's mask, as Bullet tests it. */
function mayTouch(a: SecondaryBody, b: SecondaryBody): boolean {
  return (a.mask & (1 << b.group)) !== 0 && (b.mask & (1 << a.group)) !== 0
}

/** The radius a body's centre keeps from another's: a box's is its smallest half extent. */
function radiusOf(body: SecondaryBody): number {
  return body.shape === BOX ? Math.min(...body.size) : body.size[0]
}

/** Whether Bullet gives the body a volume: a shape with a zero size passes through everything. */
function hasVolume(body: SecondaryBody): boolean {
  const [x, y, z] = body.size
  return body.shape === BOX ? x > 0 && y > 0 && z > 0 : body.shape === CAPSULE ? x > 0 && y > 0 : x > 0
}

/** `out[o..o+16] = a[ao..ao+16] * b[bo..bo+16]`, column-major. */
function multiply(a: ArrayLike<number>, ao: number, b: ArrayLike<number>, bo: number, out: Float64Array, o: number): void {
  for (let column = 0; column < 4; column++) {
    for (let row = 0; row < 4; row++) {
      let sum = 0
      for (let k = 0; k < 4; k++)
        sum += a[ao + k * 4 + row] * b[bo + column * 4 + k]
      out[o + column * 4 + row] = sum
    }
  }
}

/** How far a point is inside a collider's surface, 0 outside; `m` places the collider (rigid, column-major) from offset `o`. */
function depthInside(m: Float64Array, o: number, body: SecondaryBody, x: number, y: number, z: number): number {
  const dx = x - m[o + 12]
  const dy = y - m[o + 13]
  const dz = z - m[o + 14]
  // The point in the collider's frame: the transposed rotation times the offset.
  const lx = m[o] * dx + m[o + 1] * dy + m[o + 2] * dz
  const ly = m[o + 4] * dx + m[o + 5] * dy + m[o + 6] * dz
  const lz = m[o + 8] * dx + m[o + 9] * dy + m[o + 10] * dz
  const [sx, sy, sz] = body.size
  if (body.shape === BOX)
    return Math.max(0, Math.min(sx - Math.abs(lx), sy - Math.abs(ly), sz - Math.abs(lz)))
  if (body.shape === CAPSULE) {
    const half = sy / 2
    const along = Math.max(-half, Math.min(half, ly))
    return Math.max(0, sx - Math.hypot(lx, ly - along, lz))
  }
  return body.shape === SPHERE ? Math.max(0, sx - Math.hypot(lx, ly, lz)) : 0
}

interface PiercingPair {
  readonly body: number
  readonly collider: number
  /** The pair's depth in the rest pose. */
  readonly restDepth: number
  /**
   * For a bone whose head the skeleton places (it has a parent, and the parent has no simulated body): the parent and
   * the distance from the head to the body's centre. Null for a bone further down a chain or without a parent.
   */
  readonly placedHead: { readonly parent: number, readonly reach: number } | null
}

class PiercingClass {
  piercedFrames = 0
  deepest = 0
  deepestPair: PiercingPair | null = null
  constructor(readonly pairs: PiercingPair[]) {}
}

/**
 * Measures how hair and cloth behave on an MMD rig from its bones alone, whoever simulated them: piercing of the
 * bone-following bodies, crossing between unjoined chains, and rest jitter. Each body sits where its bone's skinning
 * matrix puts its bind transform, as Bullet places a bone-following body; the measure reads no physics runtime.
 *
 * - A simulated bone is a bone with a simulated body, and its first body in file order stands for it.
 * - A chain hangs from its anchor: the nearest ancestor of the bone that the skeleton places; the anchor sorts its
 *   pairs into head-hung and body-hung.
 * - A pair counts only past its allowance, the larger of its depth in the rest pose and its forced depth, so a body the
 *   author drew inside a collider it may touch is not pierced while it stays there. The forced depth is for the first
 *   bone of a chain, whose head the skeleton places: the depth of that head in the collider less the head's distance
 *   from the body's centre. No solver that keeps the head where the skeleton puts it can bring the centre out further.
 * - Joint groups are the sets of simulated bodies the author's joints connect; a joint to a bone-following body
 *   connects nothing.
 */
export class SecondaryMotionMeasure {
  private readonly firstBodies: number[]
  private readonly simulatedBones: number[]
  private readonly classes: { headHung: PiercingClass, bodyHung: PiercingClass }
  private readonly crossing: { a: Int32Array, b: Int32Array, reach: Float64Array, apartAtRest: Uint8Array, count: number }
  private crossedFrames = 0
  private closest = { share: Number.POSITIVE_INFINITY, pair: -1 }
  /** Every body's placement in the current frame, 16 numbers each; only the bodies a measure reads are computed. */
  private readonly placed: Float64Array
  private readonly needed: number[]
  private frames = 0
  private previousRotations: Float64Array | null = null
  private jitter = { degPerFrame: 0, bone: -1 }
  /** Simulated bones with a limited hang joint: the bone, its parent (-1 for none), its limit in radians, and its largest turn past it so far. */
  private readonly limited: { bone: number, parent: number, limit: number, excess: number, axis: readonly [number, number, number] }[]
  /** Per limited bone, its body's Y axis turned by the bone's rotation relative to its parent, in the last frame. */
  private swungAxes = new Float64Array(0)
  private swing = { degrees: 0, bone: -1 }
  private fastFrames = 0

  /** `jitterFrom`: the first scored frame of the rest jitter window, or null when the run reports no rest jitter. */
  constructor(private readonly source: SecondarySource, private readonly jitterFrom: number | null) {
    const { bones, bodies, joints } = source
    const validBone = (body: SecondaryBody) => body.bone >= 0 && body.bone < bones.length
    const simulated = bodies.map((body, i) => body.mode !== FOLLOW_BONE && validBone(body) ? i : -1).filter(i => i >= 0)
    const firstOf = new Map<number, number>()
    for (const i of simulated) {
      if (!firstOf.has(bodies[i].bone))
        firstOf.set(bodies[i].bone, i)
    }
    this.firstBodies = [...firstOf.values()]
    this.simulatedBones = [...firstOf.keys()]
    const anchorOf = (bone: number) => {
      let parent = bones[bone].parent
      while (parent >= 0 && firstOf.has(parent))
        parent = bones[parent].parent
      return parent
    }
    const underHead = (bone: number) => {
      for (let at = bone; at >= 0; at = bones[at].parent) {
        if (at === source.head)
          return true
      }
      return false
    }
    const colliders = bodies.map((body, i) => body.mode === FOLLOW_BONE && validBone(body) && body.mask !== 0 && hasVolume(body) ? i : -1).filter(i => i >= 0)
    this.placed = new Float64Array(bodies.length * 16)
    this.needed = [...new Set([...this.firstBodies, ...colliders])].sort((a, b) => a - b)

    const head: PiercingPair[] = []
    const body: PiercingPair[] = []
    for (const s of this.firstBodies) {
      const anchor = anchorOf(bodies[s].bone)
      const rest = bodies[s].rest
      for (const c of colliders) {
        if (!mayTouch(bodies[s], bodies[c]))
          continue
        const restDepth = depthInside(Float64Array.from(bodies[c].rest), 0, bodies[c], rest[12], rest[13], rest[14])
        const bone = bones[bodies[s].bone]
        // A bone without a parent has no head the skeleton places; physics moves all of it.
        const placedHead = bone.parent < 0 || firstOf.has(bone.parent)
          ? null
          : { parent: bone.parent, reach: Math.hypot(rest[12] - bone.position[0], rest[13] - bone.position[1], rest[14] - bone.position[2]) }
        ;(anchor >= 0 && underHead(anchor) ? head : body).push({ body: s, collider: c, restDepth, placedHead })
      }
    }
    this.classes = { headHung: new PiercingClass(head), bodyHung: new PiercingClass(body) }

    // The hang joint, as the rig reader finds it: the first joint in file order between a bone's first body and a body
    // on its skeleton parent, or any bone-following body when the parent has no simulated body. The reader swings a
    // bone only when its parent is swung too or nothing above it is moved by physics; it holds the others drawn.
    const isMoved = (bone: number): boolean => bone >= 0 && (firstOf.has(bone) || isMoved(bones[bone].parent))
    const swung = new Map<number, boolean>()
    const isSwung = (bone: number): boolean => {
      let value = swung.get(bone)
      if (value === undefined) {
        const parent = bones[bone].parent
        value = firstOf.has(bone) && ((parent >= 0 && isSwung(parent)) || !isMoved(parent))
        swung.set(bone, value)
      }
      return value
    }
    this.limited = []
    const hung = new Set<number>()
    for (const joint of joints) {
      const hangs = (child: number, other: number) => {
        if (!firstOf.has(bodies[child]?.bone) || firstOf.get(bodies[child].bone) !== child || !isSwung(bodies[child].bone) || !bodies[other] || !validBone(bodies[other]))
          return false
        const parent = bones[bodies[child].bone].parent
        return bodies[other].bone === parent || (!firstOf.has(parent) && bodies[other].mode === FOLLOW_BONE)
      }
      const child = hangs(joint.b, joint.a) ? joint.b : hangs(joint.a, joint.b) ? joint.a : -1
      if (child < 0 || bodies[joint.a].bone === bodies[joint.b].bone || hung.has(bodies[child].bone))
        continue
      const bone = bodies[child].bone
      hung.add(bone)
      const limit = widestLimit(joint)
      if (limit !== null && limit < Math.PI)
        this.limited.push({ bone, parent: bones[bone].parent, limit, excess: 0, axis: [bodies[child].rest[4], bodies[child].rest[5], bodies[child].rest[6]] })
    }
    this.swungAxes = new Float64Array(this.limited.length * 3)

    // Joint groups by union-find over the simulated bodies.
    const root = bodies.map((_, i) => i)
    const find = (i: number): number => {
      while (root[i] !== i) {
        root[i] = root[root[i]]
        i = root[i]
      }
      return i
    }
    const isSimulated = new Set(simulated)
    for (const { a, b } of joints) {
      if (isSimulated.has(a) && isSimulated.has(b))
        root[find(a)] = find(b)
    }
    const pairs: [number, number, number, boolean][] = []
    for (let i = 0; i < this.firstBodies.length; i++) {
      for (let j = i + 1; j < this.firstBodies.length; j++) {
        const a = this.firstBodies[i]
        const b = this.firstBodies[j]
        if (find(a) === find(b) || !mayTouch(bodies[a], bodies[b]))
          continue
        const reach = (radiusOf(bodies[a]) + radiusOf(bodies[b])) / 2
        const ra = bodies[a].rest
        const rb = bodies[b].rest
        // A pair already that close in the rest pose never counts as crossing, and still counts for the closest pair.
        pairs.push([a, b, reach, Math.hypot(ra[12] - rb[12], ra[13] - rb[13], ra[14] - rb[14]) >= reach])
      }
    }
    this.crossing = {
      a: Int32Array.from(pairs, pair => pair[0]),
      b: Int32Array.from(pairs, pair => pair[1]),
      reach: Float64Array.from(pairs, pair => pair[2]),
      apartAtRest: Uint8Array.from(pairs, pair => pair[3] ? 1 : 0),
      count: pairs.length,
    }
  }

  /** Measures one posed frame; `frame` is the scored frame index. */
  sample(frame: number, pose: SecondaryPose): void {
    const { bodies } = this.source
    this.frames++
    for (const i of this.needed)
      multiply(pose.skin, bodies[i].bone * 16, bodies[i].rest, 0, this.placed, i * 16)
    for (const cls of [this.classes.headHung, this.classes.bodyHung])
      this.samplePiercing(cls, pose)
    this.sampleCrossing()
    this.sampleLimitExcess(pose)
    if (this.jitterFrom !== null && frame >= this.jitterFrom - 1)
      this.sampleJitter(frame, pose)
  }

  private samplePiercing(cls: PiercingClass, pose: SecondaryPose): void {
    const { placed } = this
    const { bodies, bones } = this.source
    let pierced = false
    for (const pair of cls.pairs) {
      const s = pair.body * 16
      const collider = bodies[pair.collider]
      let allowance = pair.restDepth
      if (pair.placedHead) {
        // The head where the parent's skinning matrix carries its bind position. Depth falls no faster than a point
        // moves, so the centre, a fixed reach from the head, is at least this deep whatever the solver does.
        const [x, y, z] = bones[bodies[pair.body].bone].position
        const k = pair.placedHead.parent * 16
        const skin = pose.skin
        const hx = skin[k] * x + skin[k + 4] * y + skin[k + 8] * z + skin[k + 12]
        const hy = skin[k + 1] * x + skin[k + 5] * y + skin[k + 9] * z + skin[k + 13]
        const hz = skin[k + 2] * x + skin[k + 6] * y + skin[k + 10] * z + skin[k + 14]
        const forced = depthInside(placed, pair.collider * 16, collider, hx, hy, hz) - pair.placedHead.reach
        allowance = Math.max(allowance, forced)
      }
      const depth = depthInside(placed, pair.collider * 16, collider, placed[s + 12], placed[s + 13], placed[s + 14]) - allowance
      if (depth > PIERCED_DEPTH)
        pierced = true
      if (depth > cls.deepest) {
        cls.deepest = depth
        cls.deepestPair = pair
      }
    }
    if (pierced)
      cls.piercedFrames++
  }

  private sampleCrossing(): void {
    const { placed } = this
    const { a, b, reach, apartAtRest, count } = this.crossing
    let crossed = false
    for (let k = 0; k < count; k++) {
      const i = a[k] * 16
      const j = b[k] * 16
      const distance = Math.hypot(placed[i + 12] - placed[j + 12], placed[i + 13] - placed[j + 13], placed[i + 14] - placed[j + 14])
      if (distance < reach[k] && apartAtRest[k])
        crossed = true
      // `reach` is half the radii sum, so the share of the sum is half the share of the reach.
      const share = distance / (2 * reach[k])
      if (share < this.closest.share)
        this.closest = { share, pair: k }
    }
    if (crossed)
      this.crossedFrames++
  }

  /**
   * The turn of each limited bone against its parent since the bind pose: the angle of `Rp^T Rb`, where `Rp` and `Rb`
   * are the rotations of the two skinning matrices, which equals the angle by which the bone's rotation relative to its
   * parent left its bind value.
   */
  private sampleLimitExcess(pose: SecondaryPose): void {
    const { skin } = pose
    const swung = this.swungAxes
    const parentAt = (entry: { parent: number }, row: number, column: number) => entry.parent < 0 ? (row === column ? 1 : 0) : skin[entry.parent * 16 + column * 4 + row]
    let fastest = 0
    this.limited.forEach((entry, index) => {
      const b = entry.bone * 16
      let trace = 0
      for (let column = 0; column < 3; column++) {
        for (let row = 0; row < 3; row++)
          trace += parentAt(entry, column, row) * skin[b + row * 4 + column]
      }
      const turn = Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2)))
      entry.excess = Math.max(entry.excess, turn - entry.limit)
      // The body's Y axis turned by Rp^T Rb: first by the bone's rotation, then back by the parent's.
      const turned = [0, 1, 2].map(row => entry.axis[0] * skin[b + row] + entry.axis[1] * skin[b + 4 + row] + entry.axis[2] * skin[b + 8 + row])
      const o = index * 3
      let dot = 0
      let before = 0
      let now = 0
      for (let row = 0; row < 3; row++) {
        const value = parentAt(entry, 0, row) * turned[0] + parentAt(entry, 1, row) * turned[1] + parentAt(entry, 2, row) * turned[2]
        dot += swung[o + row] * value
        before += swung[o + row] ** 2
        now += value * value
        swung[o + row] = value
      }
      if (before === 0)
        return
      const degrees = Math.acos(Math.max(-1, Math.min(1, dot / Math.sqrt(before * now)))) * 180 / Math.PI
      fastest = Math.max(fastest, degrees)
      if (degrees > this.swing.degrees)
        this.swing = { degrees, bone: entry.bone }
    })
    if (fastest > FAST_SWING_DEG)
      this.fastFrames++
  }

  /** Keeps each simulated bone's rotation and, inside the window, the largest turn since the frame before. */
  private sampleJitter(frame: number, pose: SecondaryPose): void {
    const bones = this.simulatedBones
    const rotations = new Float64Array(bones.length * 9)
    bones.forEach((bone, i) => {
      for (let column = 0; column < 3; column++) {
        for (let row = 0; row < 3; row++)
          rotations[i * 9 + column * 3 + row] = pose.skin[bone * 16 + column * 4 + row]
      }
    })
    const previous = this.previousRotations
    if (previous && frame >= this.jitterFrom!) {
      for (let i = 0; i < bones.length; i++) {
        // The turn between two rotations: trace(Ra^T Rb) = 1 + 2 cos(angle).
        let trace = 0
        for (let k = 0; k < 9; k++)
          trace += previous[i * 9 + k] * rotations[i * 9 + k]
        const degrees = Math.acos(Math.max(-1, Math.min(1, (trace - 1) / 2))) * 180 / Math.PI
        if (degrees > this.jitter.degPerFrame)
          this.jitter = { degPerFrame: degrees, bone: bones[i] }
      }
    }
    this.previousRotations = rotations
  }

  finish(): Motion3dSecondary {
    const { bodies, bones } = this.source
    const piercing = (cls: PiercingClass): Motion3dPiercingClass | 'no pair' => cls.pairs.length === 0
      ? 'no pair'
      : {
          pairs: cls.pairs.length,
          piercedFrames: cls.piercedFrames,
          deepest: cls.deepest,
          deepestPair: cls.deepestPair && { body: bodies[cls.deepestPair.body].name, collider: bodies[cls.deepestPair.collider].name },
        }
    const { crossing, closest } = this
    const degrees = (radians: number) => radians * 180 / Math.PI
    let largest = { degrees: 0, bone: null as string | null }
    for (const entry of this.limited) {
      if (degrees(entry.excess) > largest.degrees)
        largest = { degrees: degrees(entry.excess), bone: bones[entry.bone].name }
    }
    const sorted = this.limited.map(entry => degrees(entry.excess)).sort((a, b) => a - b)
    const middle = sorted.length >> 1
    const median = sorted.length === 0 ? 0 : sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
    return {
      frames: this.frames,
      simulatedBones: this.simulatedBones.length,
      piercing: { headHung: piercing(this.classes.headHung), bodyHung: piercing(this.classes.bodyHung) },
      layerCrossing: crossing.count === 0 || closest.pair < 0
        ? 'no pair'
        : { pairs: crossing.count, crossedFrames: this.crossedFrames, closest: { share: closest.share, bodies: [bodies[crossing.a[closest.pair]].name, bodies[crossing.b[closest.pair]].name] } },
      limitExcess: { bones: this.limited.length, largest, median },
      swingStep: { largest: { degrees: this.swing.degrees, bone: this.swing.bone < 0 ? null : bones[this.swing.bone].name }, fastFrames: this.fastFrames },
      ...this.jitterFrom === null ? {} : { restJitter: { degPerFrame: this.jitter.degPerFrame, bone: this.jitter.bone < 0 ? null : bones[this.jitter.bone].name } },
    }
  }
}
