import type { MMDSecondaryRigSource, MMDSecondaryRigTables } from '@proj-airi/stage-ui-mmd/composables/mmd/secondary'

import { readMMDSecondaryRig } from '@proj-airi/stage-ui-mmd/composables/mmd/secondary'

/** PMX physics mode 0: the body follows its bone. */
const FOLLOW_BONE = 0

/**
 * A pair of joined simulated bodies whose masses differ by more than this factor is flagged. The flag is a diagnostic
 * for a reviewer, not an acceptance limit: #337 freezes limits, and none is calibrated here.
 */
export const MASS_RATIO_FLAG = 10

export type ArmSide = 'left' | 'right'
export type ArmSegment = 'upperArm' | 'forearm' | 'hand'

/** One arm's canonical bones, PMX indices. */
export interface InspectedArmBones {
  readonly upper: number
  readonly lower: number
  readonly hand: number
}

/** What the inspector reads: the PMX as the solver reads it, after the arm collision setup changed its groups and masks. */
export interface RigInspectionSource extends MMDSecondaryRigSource {
  readonly bones: readonly (MMDSecondaryRigSource['bones'][number] & { readonly name: string })[]
  readonly rigidBodies: readonly (MMDSecondaryRigSource['rigidBodies'][number] & { readonly name: string })[]
}

/** A soft garment of the body model: the simulated bones that carry it, and whether a resting arm sits inside it. */
export interface InspectedGarmentSource {
  readonly bones: readonly number[]
  readonly pinched: boolean
}

/**
 * What a rigid body is to the secondary solver:
 *
 * - `collider`: a bone-following body the solver collides samples with.
 * - `inert`: a bone-following body with no volume or an empty mask, which the solver leaves out.
 * - `simulated`: the first simulated body of a bone the solver swings; its samples carry its collisions.
 * - `extra`: a further simulated body of such a bone; the solver adds its mass to the first and reads nothing else.
 * - `held`: a simulated body whose bone the solver keeps at its drawn rotation.
 * - `dropped`: a simulated body without a valid bone, which the reader drops with its joints.
 */
export type InspectedBodyRole = 'collider' | 'inert' | 'simulated' | 'extra' | 'held' | 'dropped'

/**
 * Who wears a simulated body, as the inspector can tell from the rig and the body model. `other` is a body neither
 * rule places, such as hair or an ornament: the inspector does not guess which.
 */
export type InspectedWear
  = | { readonly kind: 'garment', readonly garment: number, readonly pinched: boolean }
    | { readonly kind: 'sleeve', readonly side: ArmSide }
    | { readonly kind: 'other' }

export interface InspectedBody {
  readonly index: number
  readonly name: string
  readonly bone: number
  readonly boneName: string
  readonly role: InspectedBodyRole
  readonly mass: number
  readonly collisionGroup: number
  readonly collisionMask: number
  /** The joint group: the connected set of simulated bodies under the author's joints, by its root body; -1 for none. */
  readonly jointGroup: number
  /** The solver's segment for the body's bone, or -1. */
  readonly segment: number
  /** The collider index for a collider, or -1. */
  readonly collider: number
  readonly wear: InspectedWear
  /** For an arm collider, its side and segment; null for every other body. */
  readonly arm: { readonly side: ArmSide, readonly segment: ArmSegment } | null
  /** The samples that carry the body's collisions: its own, and the link samples it shares with a neighbour. */
  readonly samples: readonly number[]
  /** The other body of each link sample it shares, by sample. A shared sample meets a collider only both bodies allow. */
  readonly shared: readonly { readonly sample: number, readonly body: number }[]
  /** The colliders some sample of the body may touch, with the deepest rest allowance among them. */
  readonly allowed: readonly { readonly collider: number, readonly allowance: number }[]
}

/**
 * What the rig shows about an arm collider and a simulated body that do not collide. None of these settles whether the
 * author meant it.
 *
 * - `pinched`: the body model counts the resting arm inside the garment and keeps the pair apart.
 * - `own-sleeve`: the body hangs from the same arm, as a sleeve or an ornament does, so the overlap is likely intended.
 * - `empty-mask`: the body's mask is empty, so it meets no collider at all.
 * - `unexplained`: the author's masks keep a free-swinging garment from the arm, which may be a missed contact (#303) or
 *   intended.
 * - `unclassified`: the body is on no garment and does not hang from this arm.
 */
export type DisabledPairReason = 'empty-mask' | 'own-sleeve' | 'pinched' | 'unexplained' | 'unclassified'

export type RigFinding
  = | {
    readonly kind: 'disabled-pair'
    /** The simulated body, and the arm collider it never meets. */
    readonly body: number
    readonly collider: number
    readonly reason: DisabledPairReason
    /** The groups and masks that decide it: Ammo and the solver collide a pair when each mask holds the other's group. */
    readonly values: { readonly bodyGroup: number, readonly bodyMask: number, readonly colliderGroup: number, readonly colliderMask: number }
  }
  | {
    /** A stretch of a body's line, or of a link, that no sample sphere covers: a surface there meets no collider. */
    readonly kind: 'gap'
    readonly body: number
    /** The link's other body, or -1 along the body's own bone. */
    readonly other: number
    readonly spacing: number
    readonly radius: number
    /** `spacing - 2 * radius`: the uncovered length between two neighbouring samples. */
    readonly gap: number
  }
  | {
    /** A simulated body the solver does not move as part of a chain. */
    readonly kind: 'disconnected'
    readonly body: number
    readonly reason: 'no-joint' | 'held' | 'dropped'
  }
  | {
    readonly kind: 'mass-ratio'
    readonly body: number
    readonly other: number
    readonly ratio: number
    /** The masses the solver uses: a bone's simulated bodies added up, 1 for a bone whose bodies weigh nothing. */
    readonly mass: number
    readonly otherMass: number
    readonly joint: 'hang' | 'link'
  }

export interface InspectedRig {
  readonly tables: MMDSecondaryRigTables
  readonly bodies: readonly InspectedBody[]
  /** Per collider, its rigid body. */
  readonly colliderBody: readonly number[]
  /** Per sample, the bodies whose collisions it carries: one, or two for a link's sample. */
  readonly sampleBodies: readonly (readonly number[])[]
  readonly findings: readonly RigFinding[]
}

/** Whether `ancestor` is `bone` or above it. */
function under(bones: RigInspectionSource['bones'], bone: number, ancestor: number): boolean {
  const seen = new Set<number>()
  for (let at = bone; at >= 0 && at < bones.length && !seen.has(at); at = bones[at].parentBoneIndex) {
    if (at === ancestor)
      return true
    seen.add(at)
  }
  return false
}

/**
 * Reads a rig the way the secondary solver does and says, for every rigid body, what the solver makes of it: its role,
 * joint group, mass, the colliders its samples may touch with their rest allowances, and the samples it shares. It
 * then lists what a reviewer tracing a missed contact needs: arm colliders a body never meets and why, sample gaps,
 * bodies outside any chain and joined bodies of very different mass.
 *
 * `source` must hold the groups and masks the solver reads, after `prepareMMDSecondaryMotion`. It is not changed.
 */
export function inspectRig(source: RigInspectionSource, garments: readonly InspectedGarmentSource[], arms: Readonly<Record<ArmSide, InspectedArmBones | null>>): InspectedRig {
  const tables = readMMDSecondaryRig(source)
  const { bones, rigidBodies: bodies, joints } = source
  const { rig } = tables
  const validBone = (bone: number) => bone >= 0 && bone < bones.length

  const segmentOfBone = new Map<number, number>()
  tables.segmentBone.forEach((bone, segment) => segmentOfBone.set(bone, segment))
  const held = new Set(tables.drawnBones)
  const colliderOf = new Map<number, number>()
  tables.colliderBody.forEach((body, collider) => colliderOf.set(body, collider))
  const firstBody = new Map<number, number>()
  bodies.forEach((body, index) => {
    if (body.physicsMode !== FOLLOW_BONE && validBone(body.boneIndex) && !firstBody.has(body.boneIndex))
      firstBody.set(body.boneIndex, index)
  })

  // Joint groups, as the reader builds them: simulated bodies joined to each other.
  const root = bodies.map((_, index) => index)
  const find = (body: number): number => {
    while (root[body] !== body) {
      root[body] = root[root[body]]
      body = root[body]
    }
    return body
  }
  const simulatedBody = (body: number) => bodies[body] !== undefined && bodies[body].physicsMode !== FOLLOW_BONE && validBone(bodies[body].boneIndex)
  const jointed = new Set<number>()
  for (const joint of joints) {
    const { rigidbodyIndexA: a, rigidbodyIndexB: b } = joint
    if (bodies[a] && bodies[b]) {
      jointed.add(a)
      jointed.add(b)
    }
    if (simulatedBody(a) && simulatedBody(b))
      root[find(a)] = find(b)
  }

  const garmentOfBone = new Map<number, number>()
  garments.forEach((garment, index) => garment.bones.forEach(bone => garmentOfBone.set(bone, index)))
  const armOf = (bone: number): { side: ArmSide, segment: ArmSegment } | null => {
    for (const side of ['left', 'right'] as const) {
      const arm = arms[side]
      if (!arm || !under(bones, bone, arm.upper))
        continue
      return { side, segment: under(bones, bone, arm.hand) ? 'hand' : under(bones, bone, arm.lower) ? 'forearm' : 'upperArm' }
    }
    return null
  }

  // Samples by body.
  const sampleBodies: number[][] = []
  const segmentSamples = new Map<number, number[]>()
  for (let s = 0; s < rig.samples.count; s++) {
    const a = rig.samples.a[s]
    const b = rig.samples.b[s]
    const carrier = rig.samples.carrier[s]
    // A bone's own samples: carried by it, at its end, or between its head and end.
    let segment = carrier
    if (segment < 0) {
      for (let k = 0; k < rig.segments.count; k++) {
        if ((rig.segments.to[k] === a && rig.segments.to[k] === b) || (rig.segments.from[k] === a && rig.segments.to[k] === b)) {
          segment = k
          break
        }
      }
    }
    if (segment >= 0) {
      sampleBodies.push([firstBody.get(tables.segmentBone[segment])!])
      segmentSamples.set(segment, [...segmentSamples.get(segment) ?? [], s])
      continue
    }
    // A link's sample: its two ends are the ends of two bones.
    const endsAt = (particle: number) => {
      for (let k = rig.segments.count - 1; k >= 0; k--) {
        if (rig.segments.to[k] === particle)
          return firstBody.get(tables.segmentBone[k])!
      }
      return -1
    }
    sampleBodies.push([endsAt(a), endsAt(b)].filter(body => body >= 0))
  }

  const samplesOf = new Map<number, number[]>()
  sampleBodies.forEach((owners, sample) => owners.forEach(body => samplesOf.set(body, [...samplesOf.get(body) ?? [], sample])))

  const inspected = bodies.map((body, index): InspectedBody => {
    const bone = body.boneIndex
    const follow = body.physicsMode === FOLLOW_BONE
    const segment = segmentOfBone.get(bone) ?? -1
    const role: InspectedBodyRole = follow
      ? colliderOf.has(index) ? 'collider' : 'inert'
      : !validBone(bone) ? 'dropped' : held.has(bone) ? 'held' : firstBody.get(bone) !== index ? 'extra' : segment >= 0 ? 'simulated' : 'held'
    const anchor = segment >= 0 ? tables.particleAnchor[rig.segments.from[segment]] : -1
    const garment = garmentOfBone.get(bone)
    const anchorArm = anchor >= 0 ? armOf(anchor) : null
    const wear: InspectedWear = follow
      ? { kind: 'other' }
      : garment !== undefined
        ? { kind: 'garment', garment, pinched: garments[garment].pinched }
        : anchorArm ? { kind: 'sleeve', side: anchorArm.side } : { kind: 'other' }
    const own = samplesOf.get(index) ?? []
    const allowed = new Map<number, number>()
    for (const sample of own) {
      const start = rig.samples.candidateStart[sample]
      for (let k = 0; k < rig.samples.candidateCount[sample]; k++) {
        const collider = rig.samples.candidates[start + k]
        allowed.set(collider, Math.max(allowed.get(collider) ?? 0, rig.samples.allowance[start + k]))
      }
    }
    return {
      index,
      name: body.name,
      bone,
      boneName: validBone(bone) ? bones[bone].name : '',
      role,
      mass: body.mass,
      collisionGroup: body.collisionGroup,
      collisionMask: body.collisionMask,
      jointGroup: simulatedBody(index) ? find(index) : -1,
      segment: role === 'simulated' ? segment : -1,
      collider: colliderOf.get(index) ?? -1,
      wear,
      arm: follow && validBone(bone) ? armOf(bone) : null,
      samples: own,
      shared: own.flatMap(sample => sampleBodies[sample].length === 2 ? [{ sample, body: sampleBodies[sample].find(other => other !== index) ?? index }] : []),
      allowed: [...allowed].sort((a, b) => a[0] - b[0]).map(([collider, allowance]) => ({ collider, allowance })),
    }
  })

  const findings: RigFinding[] = []
  // Arm colliders a sampled body never meets, and the rule that keeps them apart.
  const armColliders = inspected.filter(body => body.role === 'collider' && body.arm)
  for (const body of inspected) {
    if (body.role !== 'simulated' || !body.samples.length)
      continue
    const allowed = new Set(body.allowed.map(entry => entry.collider))
    for (const arm of armColliders) {
      if (allowed.has(arm.collider))
        continue
      const { wear } = body
      const reason: DisabledPairReason = body.collisionMask === 0
        ? 'empty-mask'
        : wear.kind === 'sleeve'
          ? (wear.side === arm.arm!.side ? 'own-sleeve' : 'unclassified')
          : wear.kind === 'garment' ? (wear.pinched ? 'pinched' : 'unexplained') : 'unclassified'
      findings.push({ kind: 'disabled-pair', body: body.index, collider: arm.collider, reason, values: { bodyGroup: body.collisionGroup, bodyMask: body.collisionMask, colliderGroup: arm.collisionGroup, colliderMask: arm.collisionMask } })
    }
  }
  // Gaps between neighbouring samples on a bone (head, middle, end) and on a link.
  for (const [segment, samples] of segmentSamples) {
    const ownLine = samples.filter(sample => rig.samples.carrier[sample] < 0)
    if (!ownLine.length)
      continue
    const radius = rig.samples.radius[ownLine[0]]
    const spacing = rig.segments.restLength[segment] / 2
    if (spacing > 2 * radius)
      findings.push({ kind: 'gap', body: firstBody.get(tables.segmentBone[segment])!, other: -1, spacing, radius, gap: spacing - 2 * radius })
  }
  // A link's samples sit evenly at t = k / (n + 1), so the smallest t is the spacing as a share of the link.
  const links = new Map<string, { owners: readonly number[], sample: number, t: number }>()
  for (let s = 0; s < rig.samples.count; s++) {
    const owners = sampleBodies[s]
    const key = `${owners[0]}|${owners[1]}`
    if (owners.length === 2 && rig.samples.t[s] < (links.get(key)?.t ?? Infinity))
      links.set(key, { owners, sample: s, t: rig.samples.t[s] })
  }
  for (const { owners, sample, t } of links.values()) {
    const a = rig.samples.a[sample]
    const b = rig.samples.b[sample]
    const rest = Math.hypot(...[0, 1, 2].map(k => tables.restPosition[a * 3 + k] - tables.restPosition[b * 3 + k]))
    const spacing = rest * t
    const radius = rig.samples.radius[sample]
    if (spacing > 2 * radius)
      findings.push({ kind: 'gap', body: owners[0], other: owners[1], spacing, radius, gap: spacing - 2 * radius })
  }
  for (const body of inspected) {
    if (body.role === 'dropped')
      findings.push({ kind: 'disconnected', body: body.index, reason: 'dropped' })
    else if (body.role === 'held')
      findings.push({ kind: 'disconnected', body: body.index, reason: 'held' })
    else if (body.role === 'simulated' && !jointed.has(body.index))
      findings.push({ kind: 'disconnected', body: body.index, reason: 'no-joint' })
  }
  // Mass ratios across hang joints (a bone and its simulated parent) and across sideways links.
  // The masses the solver uses: every simulated body of a bone added up, and 1 for a bone whose bodies weigh nothing.
  const boneMass = new Map<number, number>()
  bodies.forEach((body) => {
    if (body.physicsMode !== FOLLOW_BONE && validBone(body.boneIndex))
      boneMass.set(body.boneIndex, (boneMass.get(body.boneIndex) ?? 0) + Math.max(body.mass, 0))
  })
  const solverMass = (body: number) => {
    const total = boneMass.get(bodies[body].boneIndex) ?? 0
    return total > 0 ? total : 1
  }
  const ratio = (body: number, other: number, joint: 'hang' | 'link') => {
    const [mass, otherMass] = [solverMass(body), solverMass(other)]
    const value = Math.max(mass, otherMass) / Math.min(mass, otherMass)
    if (value > MASS_RATIO_FLAG)
      findings.push({ kind: 'mass-ratio', body, other, ratio: value, mass, otherMass, joint })
  }
  for (let segment = 0; segment < rig.segments.count; segment++) {
    const parent = rig.segments.parent[segment]
    if (parent >= 0)
      ratio(firstBody.get(tables.segmentBone[segment])!, firstBody.get(tables.segmentBone[parent])!, 'hang')
  }
  for (const key of new Set(sampleBodies.filter(owners => owners.length === 2).map(owners => `${owners[0]}|${owners[1]}`))) {
    const [a, b] = key.split('|').map(Number)
    ratio(a, b, 'link')
  }

  return { tables, bodies: inspected, colliderBody: [...tables.colliderBody], sampleBodies, findings }
}
