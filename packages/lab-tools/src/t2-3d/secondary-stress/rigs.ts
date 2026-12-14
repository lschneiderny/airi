import type { SecondaryRig } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import type { PhysicsModel, Vec3 } from '../physics-reference/model'

import { COLLIDER_CAPSULE, COLLIDER_SPHERE } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import { GRAVITY } from './motion'

/**
 * The seven synthetic rigs. Lengths are model units on a body about 20 units tall: hips at the origin, +y up, +z
 * forward, +x the body's left. Every chain is drawn hanging straight down, so gravity holds the drawn shape and a still
 * body leaves it at rest. Nothing here comes from an imported model.
 */

/** What carries a point: the torso moves with the hips and leans in a crouch; a thigh pitches forward about its hip joint instead. */
export type Attach = 'torso' | 'thigh-left' | 'thigh-right'

/** The hip joints the thighs pitch about in a crouch. */
export const HIP_JOINT: Record<Exclude<Attach, 'torso'>, Vec3> = { 'thigh-left': [1, -0.5, 0], 'thigh-right': [-1, -0.5, 0] }

export interface ColliderSpec {
  id: string
  kind: 'sphere' | 'capsule'
  radius: number
  /** Sphere centre, or a capsule's first end, in the drawn pose. */
  a: Vec3
  /** A capsule's second end. */
  b?: Vec3
  attach: Attach
}

/** A chain hanging straight down from a particle the skeleton places. */
export interface ChainSpec {
  id: string
  root: Vec3
  bones: number
  boneLength: number
  sampleRadius: number
  /** Ids of the colliders each of the chain's samples may touch. */
  colliders: string[]
  /** The chain's joint group: samples of different groups keep apart, samples of one group never touch. */
  group: number
  /** Per moving particle, root first; 1 when omitted. */
  inverseMass?: number[]
}

/** Chains joined row by row with sideways links: a sheet. A ring also joins the last chain to the first. */
export interface SheetSpec {
  id: string
  chains: string[]
  closed: boolean
}

export interface RigSpec {
  id: string
  part: 'hair' | 'cloth' | 'ornament'
  /** What the rig is built to isolate, and the failure it would show first. */
  intent: string
  damping: number
  colliders: ColliderSpec[]
  chains: ChainSpec[]
  sheets: SheetSpec[]
}

const head: ColliderSpec = { id: 'head', kind: 'sphere', radius: 1, a: [0, 7, 0], attach: 'torso' }
const neck: ColliderSpec = { id: 'neck', kind: 'sphere', radius: 0.6, a: [0, 5.5, 0], attach: 'torso' }
const hips: ColliderSpec = { id: 'hips', kind: 'sphere', radius: 1.6, a: [0, 0, 0], attach: 'torso' }
const thighs: ColliderSpec[] = (['left', 'right'] as const).map(side => ({
  id: `thigh-${side}`,
  kind: 'capsule' as const,
  radius: 0.9,
  a: HIP_JOINT[`thigh-${side}`],
  b: [side === 'left' ? 1.1 : -1.1, -5.5, 0] as Vec3,
  attach: `thigh-${side}` as const,
}))

/** Chains spaced round a vertical axis through `centre`, at `radius`, from `from` to `to` degrees (0 is forward). */
function round(prefix: string, count: number, centre: Vec3, radius: number, from: number, to: number, closed: boolean, chain: Omit<ChainSpec, 'id' | 'root'>): ChainSpec[] {
  const span = to - from
  return Array.from({ length: count }, (_value, k) => {
    const angle = (from + span * k / (closed ? count : count - 1)) * Math.PI / 180
    return { ...chain, id: `${prefix}${k}`, root: [centre[0] + radius * Math.sin(angle), centre[1], centre[2] + radius * Math.cos(angle)] as Vec3 }
  })
}

export const RIGS: RigSpec[] = [
  {
    id: 'ponytail',
    part: 'hair',
    intent: 'One free five-bone chain behind the head, with sphere colliders only. It isolates whip and follow-through of a single chain and contact with the head, neck and upper back. The offline reference supports it.',
    damping: 0.9,
    colliders: [head, neck, { id: 'upper-back', kind: 'sphere', radius: 0.8, a: [0, 3.5, 0], attach: 'torso' }],
    chains: [{ id: 'tail', root: [0, 7.2, -1.1], bones: 5, boneLength: 1, sampleRadius: 0.25, colliders: ['head', 'neck', 'upper-back'], group: 0 }],
    sheets: [],
  },
  {
    id: 'twin-braids',
    part: 'hair',
    intent: 'Two mirrored six-bone chains with less damping, behind capsule shoulders, in separate joint groups. It isolates left and right symmetry on turns and chain-to-chain contact on reversals.',
    damping: 0.7,
    colliders: [head, neck, ...(['left', 'right'] as const).map(side => ({
      id: `shoulder-${side}`,
      kind: 'capsule' as const,
      radius: 0.5,
      a: [side === 'left' ? 0.5 : -0.5, 4.8, 0] as Vec3,
      b: [side === 'left' ? 2.2 : -2.2, 4.5, 0] as Vec3,
      attach: 'torso' as const,
    }))],
    chains: (['left', 'right'] as const).map((side, group) => ({
      id: `braid-${side}`,
      root: [side === 'left' ? 1 : -1, 6.8, -0.9] as Vec3,
      bones: 6,
      boneLength: 0.8,
      sampleRadius: 0.22,
      colliders: ['head', 'neck', 'shoulder-left', 'shoulder-right'],
      group,
    })),
    sheets: [],
  },
  {
    id: 'wide-skirt',
    part: 'cloth',
    intent: 'A closed ring of twelve three-bone chains well outside capsule thighs, joined by sideways links. It isolates hem width on turns and stops and the thighs lifting into the front panel in a crouch.',
    damping: 0.8,
    colliders: [hips, ...thighs],
    chains: round('skirt', 12, [0, 0.5, 0], 2.6, 0, 360, true, { bones: 3, boneLength: 1.2, sampleRadius: 0.3, colliders: ['hips', 'thigh-left', 'thigh-right'], group: 0 }),
    sheets: [{ id: 'skirt', chains: Array.from({ length: 12 }, (_value, k) => `skirt${k}`), closed: true }],
  },
  {
    id: 'long-coat',
    part: 'cloth',
    intent: 'An open sheet of nine six-bone chains from the chest round the back, with free side edges and forearms in front. It isolates length lag on stops and jumps, free edges, and contact with thighs and forearms.',
    damping: 0.85,
    colliders: [hips, ...thighs, ...(['left', 'right'] as const).map(side => ({
      id: `forearm-${side}`,
      kind: 'capsule' as const,
      radius: 0.45,
      a: [side === 'left' ? 2.3 : -2.3, 1.5, 0.6] as Vec3,
      b: [side === 'left' ? 2 : -2, -1, 1.4] as Vec3,
      attach: 'torso' as const,
    }))],
    chains: round('coat', 9, [0, 3, 0], 2.5, 110, 250, false, { bones: 6, boneLength: 1.3, sampleRadius: 0.3, colliders: ['hips', 'thigh-left', 'thigh-right', 'forearm-left', 'forearm-right'], group: 0 }),
    sheets: [{ id: 'coat', chains: Array.from({ length: 9 }, (_value, k) => `coat${k}`), closed: false }],
  },
  {
    id: 'layered-garment',
    part: 'cloth',
    intent: 'An inner skirt and a longer overskirt as two rings in separate joint groups, the outer one 0.6 units wider, its chains staggered half a spacing and its rows lower; the closest samples of the two rest about 0.78 units apart beyond their radii. It isolates layer-on-layer contact and the inner layer showing through the outer one.',
    damping: 0.8,
    colliders: [hips, ...thighs],
    chains: [
      ...round('inner', 8, [0, 0.5, 0], 2.6, 0, 360, true, { bones: 2, boneLength: 1, sampleRadius: 0.25, colliders: ['hips', 'thigh-left', 'thigh-right'], group: 0 }),
      ...round('outer', 8, [0, 0.7, 0], 3.2, 22.5, 382.5, true, { bones: 3, boneLength: 1.1, sampleRadius: 0.25, colliders: ['hips', 'thigh-left', 'thigh-right'], group: 1 }),
    ],
    sheets: [
      { id: 'inner', chains: Array.from({ length: 8 }, (_value, k) => `inner${k}`), closed: true },
      { id: 'outer', chains: Array.from({ length: 8 }, (_value, k) => `outer${k}`), closed: true },
    ],
  },
  {
    id: 'loose-sleeve',
    part: 'cloth',
    intent: 'A short ring of eight two-bone chains round the left forearm, which stays inside it. It isolates contact from a collider the garment encloses: the arm inside its own sleeve is the clean case.',
    damping: 0.8,
    colliders: [
      { id: 'upper-arm-left', kind: 'capsule', radius: 0.5, a: [2.2, 4.5, 0], b: [2.4, 1.5, 0], attach: 'torso' },
      { id: 'forearm-left', kind: 'capsule', radius: 0.45, a: [2.4, 1.5, 0], b: [2.5, -1.5, 0], attach: 'torso' },
    ],
    chains: round('sleeve', 8, [2.4, 2, 0], 1, 0, 360, true, { bones: 2, boneLength: 1, sampleRadius: 0.25, colliders: ['upper-arm-left', 'forearm-left'], group: 0 }),
    sheets: [{ id: 'sleeve', chains: Array.from({ length: 8 }, (_value, k) => `sleeve${k}`), closed: true }],
  },
  {
    id: 'hanging-ornament',
    part: 'ornament',
    intent: 'A light cord and a pendant five times heavier hanging from the belt, lightly damped, beside sphere hips and a sphere on the thigh. It isolates a heavy end swinging long after the body stops and the thigh striking it in a crouch. The offline reference supports it.',
    damping: 0.3,
    colliders: [hips, { id: 'thigh-left', kind: 'sphere', radius: 0.95, a: [1.3, -2.5, 0], attach: 'thigh-left' }],
    chains: [{ id: 'charm', root: [1.7, 0, 0.8], bones: 2, boneLength: 0.6, sampleRadius: 0.2, colliders: ['hips', 'thigh-left'], group: 0, inverseMass: [1, 0.2] }],
    sheets: [],
  },
]

/** Sideways links may shorten by this share of their rest length, as cloth bunches, and lengthen by this share. */
const LINK_SHORTEN = 0.5
const LINK_LENGTHEN = 0.05

export interface BuiltChain {
  id: string
  /** Particle indices, root first. */
  particles: number[]
  length: number
}

export interface BuiltSample {
  id: string
  particle: number
  radius: number
  group: number
}

/** A pair the measurements watch: a sample against a collider it may touch, or against a sample of another group. */
export type WatchedPair = { sample: number, collider: number } | { sample: number, other: number }

export interface BuiltRig {
  spec: RigSpec
  rig: SecondaryRig
  /** Drawn positions, three numbers each, and what carries each particle. */
  rest: Float64Array
  attach: Attach[]
  chains: BuiltChain[]
  sheets: { id: string, hem: number[] }[]
  samples: BuiltSample[]
  colliders: ColliderSpec[]
  pairs: WatchedPair[]
  /** Why the offline reference cannot model this rig; empty when it can. */
  referenceGaps: string[]
}

const distance = (a: ArrayLike<number>, b: ArrayLike<number>): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

/** Distance from a point to a capsule's axis segment. */
export function segmentDistance(p: ArrayLike<number>, a: ArrayLike<number>, b: ArrayLike<number>): number {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const length2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2]
  const u = length2 > 0 ? Math.min(Math.max(((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / length2, 0), 1) : 0
  return Math.hypot(p[0] - a[0] - d[0] * u, p[1] - a[1] - d[1] * u, p[2] - a[2] - d[2] * u)
}

/**
 * The solver's tables for a rig, through its public contract, and what the measurements need to read it. Each moving
 * particle carries one sample at the end of its bone. No joint limit, spring, allowance or carried sample: every drawn
 * sample rests clear of what it may touch, which this checks.
 */
export function buildRig(spec: RigSpec): BuiltRig {
  const rest: number[] = []
  const attach: Attach[] = []
  const inverseMass: number[] = []
  const segments: { from: number, to: number, parent: number, length: number }[] = []
  const chains: BuiltChain[] = []
  const samples: BuiltSample[] = []
  const sampleColliders: number[][] = []
  const colliderIndex = new Map(spec.colliders.map((collider, k) => [collider.id, k]))
  for (const chain of spec.chains) {
    const particles: number[] = []
    for (let k = 0; k <= chain.bones; k++) {
      const index = rest.length / 3
      particles.push(index)
      rest.push(chain.root[0], chain.root[1] - k * chain.boneLength, chain.root[2])
      // Every garment hangs from the torso; only colliders ride the thighs.
      attach.push('torso')
      inverseMass.push(k === 0 ? 0 : chain.inverseMass?.[k - 1] ?? 1)
      if (k === 0)
        continue
      segments.push({ from: index - 1, to: index, parent: k === 1 ? -1 : segments.length - 1, length: chain.boneLength })
      samples.push({ id: `${chain.id}.${k}`, particle: index, radius: chain.sampleRadius, group: chain.group })
      sampleColliders.push(chain.colliders.map((id) => {
        const c = colliderIndex.get(id)
        if (c === undefined)
          throw new Error(`${spec.id}: chain ${chain.id} names unknown collider ${id}`)
        return c
      }))
    }
    chains.push({ id: chain.id, particles, length: chain.bones * chain.boneLength })
  }
  const restArray = Float64Array.from(rest)
  const chainOf = new Map(chains.map(chain => [chain.id, chain]))
  const links: { a: number, b: number, rest: number }[] = []
  const sheets = spec.sheets.map((sheet) => {
    const members = sheet.chains.map((id) => {
      const chain = chainOf.get(id)
      if (!chain)
        throw new Error(`${spec.id}: sheet ${sheet.id} names unknown chain ${id}`)
      return chain
    })
    const pairs = members.length - (sheet.closed ? 0 : 1)
    for (let k = 0; k < pairs; k++) {
      const left = members[k]
      const right = members[(k + 1) % members.length]
      for (let row = 1; row < Math.min(left.particles.length, right.particles.length); row++) {
        const a = left.particles[row]
        const b = right.particles[row]
        links.push({ a, b, rest: distance(restArray.subarray(a * 3), restArray.subarray(b * 3)) })
      }
    }
    return { id: sheet.id, hem: members.map(chain => chain.particles[chain.particles.length - 1]) }
  })

  // Watched pairs: every eligible sample and collider, and every pair of samples in different joint groups.
  const pairs: WatchedPair[] = []
  samples.forEach((sample, s) => {
    for (const collider of sampleColliders[s])
      pairs.push({ sample: s, collider })
    for (let o = s + 1; o < samples.length; o++) {
      if (samples[o].group !== sample.group)
        pairs.push({ sample: s, other: o })
    }
  })
  const built: Omit<BuiltRig, 'rig' | 'referenceGaps'> = { spec, rest: restArray, attach, chains, sheets, samples, colliders: spec.colliders, pairs }
  for (const pair of pairs) {
    const depth = restDepth(built, pair)
    if (depth > -1e-9)
      throw new Error(`${spec.id}: sample ${samples[pair.sample].id} is drawn touching ${'collider' in pair ? spec.colliders[pair.collider].id : samples[pair.other].id} (depth ${depth})`)
  }

  const candidates = sampleColliders.flat()
  let cursor = 0
  const candidateStart = sampleColliders.map((list) => {
    const start = cursor
    cursor += list.length
    return start
  })
  const rig: SecondaryRig = {
    particleCount: attach.length,
    inverseMass: Float64Array.from(inverseMass),
    damping: new Float64Array(attach.length).fill(spec.damping),
    segments: {
      count: segments.length,
      from: Int32Array.from(segments, segment => segment.from),
      to: Int32Array.from(segments, segment => segment.to),
      parent: Int32Array.from(segments, segment => segment.parent),
      restLength: Float64Array.from(segments, segment => segment.length),
      limit: new Float64Array(segments.length).fill(Math.PI),
      restoreCompliance: new Float64Array(segments.length).fill(Infinity),
      endOnly: new Uint8Array(segments.length),
    },
    links: {
      count: links.length,
      a: Int32Array.from(links, link => link.a),
      b: Int32Array.from(links, link => link.b),
      rest: Float64Array.from(links, link => link.rest),
      shorten: Float64Array.from(links, link => link.rest * LINK_SHORTEN),
      lengthen: Float64Array.from(links, link => link.rest * LINK_LENGTHEN),
      compliance: new Float64Array(links.length).fill(Infinity),
    },
    bends: { count: 0, a: new Int32Array(0), b: new Int32Array(0), c: new Int32Array(0), segment: new Int32Array(0), low: new Float64Array(0), high: new Float64Array(0) },
    samples: {
      count: samples.length,
      a: Int32Array.from(samples, sample => sample.particle - 1),
      b: Int32Array.from(samples, sample => sample.particle),
      t: new Float64Array(samples.length).fill(1),
      radius: Float64Array.from(samples, sample => sample.radius),
      carrier: new Int32Array(samples.length).fill(-1),
      candidateStart: Int32Array.from(candidateStart),
      candidateCount: Int32Array.from(sampleColliders, list => list.length),
      candidates: Int32Array.from(candidates),
      allowance: new Float64Array(candidates.length),
      hangsFrom: new Uint8Array(candidates.length),
      ringSide: new Int8Array(candidates.length),
      group: Int32Array.from(samples, sample => sample.group),
      collisionGroups: new Int32Array(samples.length).fill(1),
      collisionMask: new Int32Array(samples.length).fill(-1),
      rest: Float64Array.from(samples.flatMap(sample => [0, 1, 2].map(axis => restArray[sample.particle * 3 + axis]))),
    },
    colliders: {
      count: spec.colliders.length,
      kind: Uint8Array.from(spec.colliders, collider => collider.kind === 'sphere' ? COLLIDER_SPHERE : COLLIDER_CAPSULE),
      radius: Float64Array.from(spec.colliders, collider => collider.radius),
      halfExtents: new Float64Array(spec.colliders.length * 3),
      boundRadius: Float64Array.from(spec.colliders, collider => collider.radius + (collider.b ? distance(collider.a, collider.b) / 2 : 0)),
    },
  }
  return { ...built, rig, referenceGaps: referenceGaps(built, links.length) }
}

/** How far a watched pair overlaps in the drawn pose; negative is clear. */
function restDepth(built: Omit<BuiltRig, 'rig' | 'referenceGaps'>, pair: WatchedPair): number {
  const sample = built.samples[pair.sample]
  const p = built.rest.subarray(sample.particle * 3, sample.particle * 3 + 3)
  if ('collider' in pair) {
    const collider = built.colliders[pair.collider]
    const gap = collider.b ? segmentDistance(p, collider.a, collider.b) : distance(p, collider.a)
    return sample.radius + collider.radius - gap
  }
  const other = built.samples[pair.other]
  return sample.radius + other.radius - distance(p, built.rest.subarray(other.particle * 3, other.particle * 3 + 3))
}

/**
 * Why the offline reference of the physics-reference tool cannot stand in for the solver on this rig. It models a free
 * chain of point masses with hard sphere colliders that move as polylines and nothing else.
 */
function referenceGaps(built: Omit<BuiltRig, 'rig' | 'referenceGaps'>, links: number): string[] {
  const gaps: string[] = []
  if (links > 0)
    gaps.push(`${links} sideways links join chains into a sheet; the reference models free chains only`)
  const capsules = built.colliders.filter(collider => collider.kind !== 'sphere').map(collider => collider.id)
  if (capsules.length > 0)
    gaps.push(`capsule colliders (${capsules.join(', ')}); the reference's contact is a sphere`)
  if (built.pairs.some(pair => 'other' in pair))
    gaps.push('samples of different joint groups may touch each other; the reference models no sample-to-sample contact')
  return gaps
}

/** The reference's model of a rig it supports. */
export function referenceModel(built: BuiltRig): PhysicsModel {
  if (built.referenceGaps.length > 0)
    throw new Error(`${built.spec.id}: the reference does not support this rig: ${built.referenceGaps.join('; ')}`)
  const { rig } = built
  return {
    rest: Float64Array.from(built.rest),
    inverseMass: Float64Array.from(rig.inverseMass),
    damping: Float64Array.from(rig.damping),
    segments: Array.from({ length: rig.segments.count }, (_value, s) => ({ from: rig.segments.from[s], to: rig.segments.to[s], parent: rig.segments.parent[s] })),
    samples: built.samples.map((sample, s) => ({
      particle: sample.particle,
      radius: sample.radius,
      colliders: Array.from(rig.samples.candidates.subarray(rig.samples.candidateStart[s], rig.samples.candidateStart[s] + rig.samples.candidateCount[s])),
    })),
    colliders: built.colliders.map(collider => ({ radius: collider.radius })),
    gravity: [0, -GRAVITY, 0],
  }
}

/** The same tables with every sample-to-collider pair removed: the deliberate fault of a dropped eligibility. */
export function withoutColliderPairs(rig: SecondaryRig): SecondaryRig {
  return {
    ...rig,
    samples: {
      ...rig.samples,
      candidateStart: new Int32Array(rig.samples.count),
      candidateCount: new Int32Array(rig.samples.count),
      candidates: new Int32Array(0),
      allowance: new Float64Array(0),
      hangsFrom: new Uint8Array(0),
      ringSide: new Int8Array(0),
    },
  }
}
