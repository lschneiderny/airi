import type { MMDSecondaryRigSource } from './rig-reader'

import { describe, expect, it } from 'vitest'

import { readMMDSecondaryRig } from './rig-reader'

type Vec3 = [number, number, number]
type Body = MMDSecondaryRigSource['rigidBodies'][number]
type Joint = MMDSecondaryRigSource['joints'][number]

/** A hand-built rig in the shape the loader gives: a root bone at the origin and the bones and bodies a test adds. */
class RigBuilder {
  readonly bones: { position: Vec3, parentBoneIndex: number, tailPosition: number | Vec3 }[] = [{ position: [0, 10, 0], parentBoneIndex: -1, tailPosition: -1 }]
  readonly rigidBodies: Body[] = []
  readonly joints: Joint[] = []

  bone(parent: number, position: Vec3, tailPosition: number | Vec3 = -1): number {
    this.bones.push({ position, parentBoneIndex: parent, tailPosition })
    return this.bones.length - 1
  }

  body(bone: number, position: Vec3, options: Partial<Body> = {}): number {
    this.rigidBodies.push({ boneIndex: bone, physicsMode: 1, shapeType: 0, shapeSize: [0.2, 0, 0], shapePosition: position, shapeRotation: [0, 0, 0], mass: 1, linearDamping: 0.5, collisionGroup: 1, collisionMask: 0, ...options })
    return this.rigidBodies.length - 1
  }

  joint(a: number, b: number, options: Partial<Joint> = {}): void {
    this.joints.push({ rigidbodyIndexA: a, rigidbodyIndexB: b, rotation: [0, 0, 0], positionMin: [0, 0, 0], positionMax: [0, 0, 0], rotationMin: [-0.5, -0.5, -0.5], rotationMax: [0.5, 0.5, 0.5], springPosition: [0, 0, 0], springRotation: [0, 0, 0], ...options })
  }

  /** A chain of `length` simulated bones hanging down from `parent`'s follow body, starting at `top`. */
  chain(parent: number, anchorBody: number, top: Vec3, length: number): { bones: number[], bodies: number[] } {
    const bones: number[] = []
    const bodies: number[] = []
    let previousBone = parent
    let previousBody = anchorBody
    for (let k = 0; k < length; k++) {
      const bone = this.bone(previousBone, [top[0], top[1] - k, top[2]])
      const body = this.body(bone, [top[0], top[1] - k - 0.5, top[2]])
      this.joint(previousBody, body)
      bones.push(bone)
      bodies.push(body)
      previousBone = bone
      previousBody = body
    }
    return { bones, bodies }
  }

  read() {
    return readMMDSecondaryRig(this)
  }
}

function withRoot(): { rig: RigBuilder, root: number } {
  const rig = new RigBuilder()
  return { rig, root: rig.body(0, [0, 10, 0], { physicsMode: 0, collisionMask: 0 }) }
}

describe('readMMDSecondaryRig', () => {
  it('hangs one chain from the skeleton, one segment per bone, with its mass at each bone\'s end', () => {
    const { rig, root } = withRoot()
    rig.chain(0, root, [0, 9, 0], 3)
    const { rig: tables, report } = rig.read()

    expect(report).toMatchObject({ simulatedBones: 3, droppedBodies: 0, drawnBones: 0 })
    expect(Object.values(report.ignoredJoints).every(count => count === 0)).toBe(true)
    // The chain's head is placed by the skeleton, every other particle moves.
    expect(Array.from(tables.segments.from, particle => tables.inverseMass[particle])).toEqual([0, 1, 1])
    expect(Array.from(tables.segments.parent)).toEqual([-1, 0, 1])
    // The last bone points at twice its body's centre: one unit down.
    expect(Array.from(tables.segments.restLength)).toEqual([1, 1, 1])
    expect(Array.from(tables.segments.limit)).toEqual([0.5, 0.5, 0.5])
  })

  it('ties two chains of a lattice with the sideways joint between them, and its diagonals', () => {
    const { rig, root } = withRoot()
    const left = rig.chain(0, root, [-1, 9, 0], 2)
    const right = rig.chain(0, root, [1, 9, 0], 2)
    rig.joint(left.bodies[1], right.bodies[1], { positionMin: [-0.1, 0, 0], positionMax: [0.1, 0, 0], rotationMin: [-0.2, 0, 0], rotationMax: [0.2, 0, 0], springPosition: [50, 0, 0] })
    const { rig: tables, report } = rig.read()

    expect(report.simulatedBones).toBe(4)
    // The sideways link with its slack and spring, then the two diagonals of the quad.
    expect(tables.links.count).toBe(3)
    expect(tables.links.rest[0]).toBeCloseTo(2, 9)
    expect(tables.links.shorten[0]).toBeCloseTo(0.1, 9)
    expect(tables.links.lengthen[0]).toBeCloseTo(0.1, 9)
    expect(tables.links.compliance[0]).toBeCloseTo(1 / 50, 9)
    expect(tables.links.shorten[1]).toBeCloseTo(0.1 + Math.sin(0.2), 9)
    expect(tables.links.lengthen[1]).toBeCloseTo(0.1 + Math.sin(0.2), 9)
    expect(tables.links.compliance[1]).toBe(Infinity)
  })

  it('reads a sideways joint that lets its bodies part but not close in, along its own frame', () => {
    const { rig, root } = withRoot()
    const left = rig.chain(0, root, [-1, 9, 0], 1)
    const right = rig.chain(0, root, [1, 9, 0], 1)
    // The joint's X axis is turned to point from B back to A, as skirt rows are built: B may move off A by 0.3 along it.
    rig.joint(left.bodies[0], right.bodies[0], { rotation: [0, Math.PI, 0], positionMin: [-0.3, -0.3, -0.3], positionMax: [0, 0.3, 0.3], rotationMin: [0, 0, 0], rotationMax: [Math.PI, 0, 0] })
    const { rig: tables } = rig.read()

    expect(tables.links.count).toBe(1)
    expect(tables.links.rest[0]).toBeCloseTo(2, 9)
    expect(tables.links.shorten[0]).toBeCloseTo(0, 9)
    // The farthest corner: 0.3 further along the line, and 0.3 off it on both other axes.
    expect(tables.links.lengthen[0]).toBeCloseTo(Math.hypot(2.3, 0.3, 0.3) - 2, 9)
  })

  /**
   * A sheet of chains two bones long, hanging from `tops`, with the same sideways joint between chains `i` and `j` at
   * both rows, listed in the order given.
   */
  function sheet(tops: readonly Vec3[], joints: readonly (readonly [number, number, Partial<Joint>])[]) {
    const { rig, root } = withRoot()
    const chains = tops.map(top => rig.chain(0, root, top, 2))
    for (let row = 0; row < 2; row++) {
      for (const [i, j, options] of joints)
        rig.joint(chains[i].bodies[row], chains[j].bodies[row], options)
    }
    const read = rig.read()
    const tables = read.rig
    const end = (chain: number, row: number) => tables.segments.to[[...read.segmentBone].indexOf(chains[chain].bones[row])]
    return { tables, end }
  }
  const turning = (limit: number): Partial<Joint> => ({ rotationMin: [-limit, -limit, 0], rotationMax: [limit, limit, 0] })

  it('bends a sheet\'s rows of sideways joints that limit turning only as far as they allow, on their own side', () => {
    // Three chains on an arc, so the middle one's ends sit outside the line between their neighbours' ends.
    const { tables, end } = sheet([[-1, 9, 0.5], [0, 9, 1], [1, 9, 0.5]], [[0, 1, turning(0.2)], [1, 2, turning(0.1)]])

    expect(tables.bends.count).toBe(2)
    for (let row = 0; row < 2; row++) {
      const k = [...tables.bends.b].indexOf(end(1, row))
      expect([tables.bends.a[k], tables.bends.c[k]].sort()).toEqual([end(0, row), end(2, row)].sort())
      // The middle end rests 0.5 off the line between the others; the range opens and closes the corner by 0.3, both
      // limits together, and keeps the side it rests on.
      const [low, high] = [tables.bends.low[k], tables.bends.high[k]].map(Math.abs).sort((x, y) => x - y)
      expect(Math.sign(tables.bends.low[k])).toBe(Math.sign(tables.bends.high[k]))
      expect(low).toBeLessThan(0.5)
      expect(high).toBeGreaterThan(0.5)
    }
  })

  it('bends neither a joint free to turn nor a row that does not repeat down a sheet', () => {
    const { rig, root } = withRoot()
    // A lone row of three chains one bone long, such as a braid's strands tied at one depth.
    const lone = [[-1, 9, 0.5], [0, 9, 1], [1, 9, 0.5]].map(top => rig.chain(0, root, top as Vec3, 1))
    rig.joint(lone[0].bodies[0], lone[1].bodies[0], turning(0.2))
    rig.joint(lone[1].bodies[0], lone[2].bodies[0], turning(0.2))
    expect(rig.read().rig.bends.count).toBe(0)

    const free = sheet([[-1, 9, 0.5], [0, 9, 1], [1, 9, 0.5]], [[0, 1, turning(0.2)], [1, 2, { rotationMin: [-2, -2, -2], rotationMax: [2, 2, 2] }]])
    expect(free.tables.bends.count).toBe(0)
  })

  it('turns a row\'s corner by both of its joints\' limits together', () => {
    const range = (limits: readonly [number, number]) => {
      const { bends } = sheet([[-1, 9, 0.5], [0, 9, 1], [1, 9, 0.5]], [[0, 1, turning(limits[0])], [1, 2, turning(limits[1])]]).tables
      return [bends.low[0], bends.high[0]]
    }

    // Each joint turns its neighbour by its own limit, so the corner between them turns by the sum.
    const [low, high] = range([0.4, 0])
    const [evenLow, evenHigh] = range([0.2, 0.2])
    expect(evenLow).toBeCloseTo(low, 9)
    expect(evenHigh).toBeCloseTo(high, 9)
  })

  it('lets a nearly straight row bend only as far as straight, not through to the other side', () => {
    // A corner of about 170 degrees that its joints may open by 0.5 rad, well past straight.
    const { tables } = sheet([[-1, 9, 0], [0, 9, 0.09], [1, 9, 0]], [[0, 1, turning(0.5)], [1, 2, turning(0.5)]])

    expect(tables.bends.count).toBe(2)
    const [low, high] = [tables.bends.low[0], tables.bends.high[0]].map(Math.abs).sort((x, y) => x - y)
    expect(tables.bends.low[0] * tables.bends.high[0]).toBeGreaterThanOrEqual(0)
    expect(low).toBeCloseTo(0, 9)
    expect(high).toBeGreaterThan(0.09)
  })

  it('lets a row drawn straight bend to either side, whatever order its joints are listed in', () => {
    // Exactly straight, and off the line by less than the reader tells apart from straight.
    for (const [reversed, offset] of [[false, 0], [true, 0], [false, 5e-7], [true, 5e-7]] as const) {
      const pairs = [[0, 1, turning(0.5)], [1, 2, turning(0.5)]] as const
      const { tables } = sheet([[-1, 9, 0], [0, 9, offset], [1, 9, 0]], reversed ? pairs.toReversed() : pairs)

      expect(tables.bends.count).toBe(2)
      expect(tables.bends.high[0]).toBeGreaterThan(0)
      expect(tables.bends.low[0]).toBeCloseTo(-tables.bends.high[0], 9)
    }
  })

  it('samples every bone and link for contact, by joint group, with the collision groups and mask of their bodies', () => {
    const { rig, root } = withRoot()
    const left = rig.chain(0, root, [-1, 9, 0], 2)
    const right = rig.chain(0, root, [1, 9, 0], 2)
    rig.chain(0, root, [3, 9, 0], 1)
    rig.rigidBodies[right.bodies[1]] = { ...rig.rigidBodies[right.bodies[1]], collisionGroup: 2, collisionMask: 0b0110 }
    rig.rigidBodies[left.bodies[1]] = { ...rig.rigidBodies[left.bodies[1]], collisionMask: 0b1100 }
    rig.joint(left.bodies[1], right.bodies[1])
    const { rig: tables } = rig.read()
    const { samples } = tables
    const at = (s: number) => Array.from(samples.rest.slice(s * 3, s * 3 + 3))
    const bySample = Array.from({ length: samples.count }, (_, s) => ({ x: at(s)[0], group: samples.group[s], bits: samples.collisionGroups[s], mask: samples.collisionMask[s] }))

    // No body touches a collider, yet every bone has its two samples, and the link three between its ends.
    expect(samples.count).toBe(5 * 2 + 3)
    // The joints of the lattice make one group of both chains; the lone chain is a group of its own.
    const lattice = bySample.filter(sample => sample.x < 2)
    expect(new Set(lattice.map(sample => sample.group)).size).toBe(1)
    expect(bySample.filter(sample => sample.x === 3).every(sample => sample.group !== lattice[0].group)).toBe(true)
    // A link sample carries both bodies' groups and only what both masks allow.
    const link = bySample.filter(sample => sample.x > -1 && sample.x < 1)
    expect(link).toHaveLength(3)
    expect(link.every(sample => sample.bits === 0b0110 && sample.mask === 0b0100)).toBe(true)
  })

  it('reads a locked joint as a limit of zero and a free axis as no limit', () => {
    const { rig, root } = withRoot()
    const locked = rig.chain(0, root, [-1, 9, 0], 1)
    const free = rig.chain(0, root, [1, 9, 0], 1)
    rig.joints[0] = { ...rig.joints[0], rotationMin: [0, 0, 0], rotationMax: [0, 0, 0] }
    rig.joints[1] = { ...rig.joints[1], rotationMin: [1, 0, 0], rotationMax: [-1, 0, 0] }
    const { rig: tables, segmentBone } = rig.read()

    expect(tables.segments.limit[Array.from(segmentBone).indexOf(locked.bones[0])]).toBe(0)
    expect(tables.segments.limit[Array.from(segmentBone).indexOf(free.bones[0])]).toBe(Math.PI)
  })

  it('links no further child of a fork, which the solver sets from its parent, and shares the parent\'s mass between the children', () => {
    const { rig, root } = withRoot()
    const stem = rig.chain(0, root, [0, 9, 0], 1)
    for (const x of [-0.5, 0.5]) {
      const bone = rig.bone(stem.bones[0], [x, 8, 0])
      rig.joint(stem.bodies[0], rig.body(bone, [x, 7.5, 0]))
    }
    const { rig: tables, report } = rig.read()

    expect(report.simulatedBones).toBe(3)
    expect(tables.links.count).toBe(0)
    const heads = [tables.segments.from[1], tables.segments.from[2]]
    expect(heads.map(particle => 1 / tables.inverseMass[particle])).toEqual([0.5, 0.5])
  })

  it('samples a body whose centre lies off its bone\'s line at its centre, carried by the bone, and one on the line not', () => {
    const { rig, root } = withRoot()
    // Two bones from (0, 9, 0) down to (0, 7, 0): the first body 0.5 to the side of the bone's middle, the second on it.
    const off = rig.bone(0, [0, 9, 0])
    rig.joint(root, rig.body(off, [0.5, 8.5, 0]))
    const on = rig.bone(off, [0, 8, 0])
    rig.joint(1, rig.body(on, [0, 7.5, 0]))
    const { rig: tables, segmentBone } = rig.read()
    const { samples } = tables

    const carried = Array.from(samples.carrier.keys()).filter(s => samples.carrier[s] >= 0)
    expect(carried).toHaveLength(1)
    const [s] = carried
    expect(segmentBone[samples.carrier[s]]).toBe(off)
    expect(Array.from(samples.rest.slice(s * 3, s * 3 + 3))).toEqual([0.5, 8.5, 0])
    expect(samples.radius[s]).toBe(0.2)
    // A push on it moves the bone's head and end by their share at the centre's place along the bone.
    expect(samples.t[s]).toBeCloseTo(0.5, 12)
  })

  it('samples a plate on a single chain across the outer half of its face, and no plate tied to another chain', () => {
    const plate: Partial<Body> = { shapeType: 1, shapeSize: [0.1, 0.5, 0.25] }
    const { rig, root } = withRoot()
    // A bone from (0, 9, 0) down to (0, 8, 0), its plate centred on the bone's middle: 0.1 thick, 0.5 wide along z and
    // 1 long along y. Beside it, two plates tied to each other by a sideways joint.
    const single = rig.bone(0, [0, 9, 0])
    rig.joint(root, rig.body(single, [0, 8.5, 0], plate))
    const tied = [3, 5].map((x) => {
      const bone = rig.bone(0, [x, 9, 0])
      const body = rig.body(bone, [x, 8.5, 0], plate)
      rig.joint(root, body)
      return body
    })
    rig.joint(tied[0], tied[1], { positionMin: [-0.1, -0.1, -0.1], positionMax: [0.1, 0.1, 0.1] })
    const { rig: tables, segmentBone } = rig.read()
    const { samples } = tables

    const carried = Array.from(samples.carrier.keys()).filter(s => samples.carrier[s] >= 0)
    expect(carried.map(s => segmentBone[samples.carrier[s]])).toEqual(carried.map(() => single))
    // Inset by the 0.1 radius: across z at -0.15 and 0.15, along y at 8.1, 8.5 and 8.9 at most 0.6 apart. The row at
    // 8.9 sits in the half of the bone nearest its head, where a push would turn the bone by more than twice as much.
    const rest = carried.map(s => Array.from(samples.rest.slice(s * 3, s * 3 + 3), value => Math.round(value * 100) / 100))
    expect(rest.sort()).toEqual([[0, 8.1, -0.15], [0, 8.1, 0.15], [0, 8.5, -0.15], [0, 8.5, 0.15]].sort())
    expect(carried.map(s => samples.radius[s])).toEqual(carried.map(() => 0.1))
    expect(carried.map(s => samples.t[s]).sort()).toEqual([0.5, 0.5, 0.9, 0.9].map(t => expect.closeTo(t, 9)))
  })

  it('samples the narrowest plate, whose columns lie exactly one radius off the bone', () => {
    const { rig, root } = withRoot()
    const bone = rig.bone(0, [0, 9, 0])
    rig.joint(root, rig.body(bone, [0, 8.5, 0], { shapeType: 1, shapeSize: [0.1, 0.5, 0.2] }))
    const { samples } = rig.read().rig

    const carried = Array.from(samples.carrier.keys()).filter(s => samples.carrier[s] >= 0)
    const rest = carried.map(s => Array.from(samples.rest.slice(s * 3, s * 3 + 3), value => Math.round(value * 100) / 100))
    expect(rest.sort()).toEqual([[0, 8.1, -0.1], [0, 8.1, 0.1], [0, 8.5, -0.1], [0, 8.5, 0.1]].sort())
  })

  it('samples a box too large for a plate grid at its centre only', () => {
    const { rig, root } = withRoot()
    // A bone from (0, 9, 0) to its child at (0, 8, 0), its box's centre 2 to the side.
    const bone = rig.bone(0, [0, 9, 0])
    const box = rig.body(bone, [2, 8.5, 0], { shapeType: 1, shapeSize: [0.1, 1000, 1000] })
    rig.joint(root, box)
    rig.joint(box, rig.body(rig.bone(bone, [0, 8, 0]), [0, 7.5, 0]))
    const { samples } = rig.read().rig

    const carried = Array.from(samples.carrier.keys()).filter(s => samples.carrier[s] >= 0)
    expect(carried.map(s => Array.from(samples.rest.slice(s * 3, s * 3 + 3)))).toEqual([[2, 8.5, 0]])
  })

  it('marks the colliders on the bone a chain hangs from, and no other collider its samples may meet', () => {
    const { rig } = withRoot()
    const hips = rig.body(0, [0, 9, 0], { physicsMode: 0, shapeSize: [1, 0, 0], collisionGroup: 0, collisionMask: 0xFFFF })
    const arm = rig.bone(0, [3, 9, 0])
    const forearm = rig.body(arm, [3, 8.5, 0], { physicsMode: 0, shapeSize: [0.5, 0, 0], collisionGroup: 0, collisionMask: 0xFFFF })
    const bone = rig.bone(0, [1.5, 9.5, 0])
    rig.joint(hips, rig.body(bone, [1.5, 9, 0], { collisionMask: 0xFFFF }))
    const { rig: tables, colliderBody } = rig.read()
    const { samples } = tables

    for (let s = 0; s < samples.count; s++) {
      const entries = Array.from({ length: samples.candidateCount[s] }, (_, k) => samples.candidateStart[s] + k)
      expect(entries.map(entry => [colliderBody[samples.candidates[entry]], samples.hangsFrom[entry]])).toEqual([[hips, 1], [forearm, 0]])
    }
  })

  it('classes a round collider inside or outside a skirt\'s ring, and leaves one by an edge between its corners unclassed', () => {
    // A square skirt of four chains: corners √2 from its axis, edges 1. The small sphere at 1.15 is outside the square
    // but inside the corners' radius.
    const { rig, root } = withRoot()
    const chains = ([[1, 9, 1], [1, 9, -1], [-1, 9, -1], [-1, 9, 1]] as const).map(top => rig.chain(0, root, [...top], 2))
    for (let row = 0; row < 2; row++) {
      for (let i = 0; i < 4; i++)
        rig.joint(chains[i].bodies[row], chains[(i + 1) % 4].bodies[row], turning(0.3))
    }
    const collider = (x: number, radius: number) => rig.body(rig.bone(0, [x, 9, 0]), [x, 8.5, 0], { physicsMode: 0, shapeSize: [radius, 0, 0], collisionGroup: 0, collisionMask: 0xFFFF })
    const inside = collider(0, 0.3)
    const outside = collider(3, 0.3)
    const byEdge = collider(1.15, 0.05)
    for (const body of chains.flatMap(chain => chain.bodies))
      rig.rigidBodies[body] = { ...rig.rigidBodies[body], collisionMask: 0xFFFF }
    const { rig: tables, colliderBody } = rig.read()
    const { samples } = tables

    let classed = 0
    for (let s = 0; s < samples.count; s++) {
      const side = new Map(Array.from({ length: samples.candidateCount[s] }, (_, k) => samples.candidateStart[s] + k)
        .map(entry => [colliderBody[samples.candidates[entry]], samples.ringSide[entry]]))
      expect(side.get(byEdge)).toBe(0)
      expect(side.get(inside)).toBe(-side.get(outside)!)
      if (side.get(inside) !== 0)
        classed++
    }
    expect(classed).toBeGreaterThan(0)
  })

  it('classes nothing inside a ring whose centre falls outside it, in the notch of a U', () => {
    // A U open toward +Z; its corners' centre, (0, 0.25), lies in the notch, outside the row.
    const { rig, root } = withRoot()
    const tops = [[-2, 2], [-1, 2], [-1, -1], [1, -1], [1, 2], [2, 2], [2, -2], [-2, -2]] as const
    const chains = tops.map(([x, z]) => rig.chain(0, root, [x, 9, z], 2))
    for (let row = 0; row < 2; row++) {
      for (let i = 0; i < chains.length; i++)
        rig.joint(chains[i].bodies[row], chains[(i + 1) % chains.length].bodies[row], turning(0.3))
    }
    const notch = rig.body(rig.bone(0, [0, 9, 0.25]), [0, 8.5, 0.25], { physicsMode: 0, shapeSize: [0.1, 0, 0], collisionGroup: 0, collisionMask: 0xFFFF })
    const outside = rig.body(rig.bone(0, [5, 9, 0]), [5, 8.5, 0], { physicsMode: 0, shapeSize: [0.1, 0, 0], collisionGroup: 0, collisionMask: 0xFFFF })
    for (const body of chains.flatMap(chain => chain.bodies))
      rig.rigidBodies[body] = { ...rig.rigidBodies[body], collisionMask: 0xFFFF }
    const { rig: tables, colliderBody } = rig.read()
    const { samples } = tables

    let classed = 0
    for (let entry = 0; entry < samples.candidates.length; entry++) {
      const body = colliderBody[samples.candidates[entry]]
      if (body === notch)
        expect(samples.ringSide[entry]).toBe(0)
      if (body === outside && samples.ringSide[entry] !== 0)
        classed++
    }
    expect(classed).toBeGreaterThan(0)
  })

  it('lets a body that starts inside a collider it may touch stay as deep as it rests, its anchor\'s or another', () => {
    const { rig } = withRoot()
    const torso = rig.body(0, [0, 9, 0], { physicsMode: 0, shapeSize: [1, 0, 0], collisionGroup: 0, collisionMask: 0xFFFF })
    const arm = rig.bone(0, [3, 9, 0])
    rig.body(arm, [0, 8.5, 0], { physicsMode: 0, shapeSize: [1, 0, 0], collisionGroup: 0, collisionMask: 0xFFFF })
    const bone = rig.bone(0, [0, 9.5, 0])
    rig.joint(torso, rig.body(bone, [0, 9, 0], { collisionMask: 0xFFFF }))
    const { rig: tables } = rig.read()
    const { samples, colliders } = tables

    expect(colliders.count).toBe(2)
    // The end sample rests 0.5 below the torso's centre: 0.7 inside it, and 1.2 inside the other collider.
    const end = 0
    const entries = Array.from({ length: samples.candidateCount[end] }, (_, k) => samples.candidateStart[end] + k)
    const allowance = new Map(entries.map(entry => [samples.candidates[entry], samples.allowance[entry]]))
    expect(allowance.get(0)).toBeCloseTo(0.7, 9)
    expect(allowance.get(1)).toBeCloseTo(1.2, 9)
  })

  it('points an end body centred on its bone\'s head at the bone\'s tail, or along the body\'s Y axis without one, and lets that end push nothing', () => {
    const { rig, root } = withRoot()
    const withTail = rig.bone(0, [-1, 9, 0], [0, -2, 0])
    rig.joint(root, rig.body(withTail, [-1, 9, 0]))
    const withoutTail = rig.bone(0, [1, 9, 0])
    rig.joint(root, rig.body(withoutTail, [1, 9, 0], { shapeType: 2, shapeSize: [0.2, 1, 0] }))
    const bodyBelow = rig.chain(0, root, [3, 9, 0], 1)
    const { rig: tables, report, segmentBone } = rig.read()
    const segment = (bone: number) => Array.from(segmentBone).indexOf(bone)
    const length = (bone: number) => tables.segments.restLength[segment(bone)]

    expect(report.drawnBones).toBe(0)
    expect(length(withTail)).toBeCloseTo(2, 9)
    // A capsule's lever: half its height plus its radius.
    expect(length(withoutTail)).toBeCloseTo(0.7, 9)
    expect([withTail, withoutTail, bodyBelow.bones[0]].map(bone => tables.segments.endOnly[segment(bone)])).toEqual([1, 1, 0])
  })

  it('counts one joint of each ignored kind, and drops a body without a bone', () => {
    const { rig, root } = withRoot()
    const chain = rig.chain(0, root, [0, 9, 0], 3)
    const other = rig.chain(0, root, [2, 9, 0], 1)
    const further = rig.body(chain.bones[1], [0, 7.5, 0.2])
    // In order: second-hang, ancestor, simulated-parent-to-follow, further-child, sideways-further, same-bone.
    rig.joint(root, chain.bodies[0])
    rig.joint(chain.bodies[0], chain.bodies[2])
    rig.joint(root, chain.bodies[1])
    rig.joint(chain.bodies[0], further)
    rig.joint(other.bodies[0], further)
    rig.joint(chain.bodies[1], further)
    // A loose sideways joint, and a body without a bone with its joint.
    rig.joint(other.bodies[0], chain.bodies[0], { positionMin: [-6, 0, 0], positionMax: [6, 0, 0] })
    rig.joint(chain.bodies[2], rig.body(99, [0, 0, 0]))
    const { report } = rig.read()

    expect(report.droppedBodies).toBe(1)
    expect(report.ignoredJoints).toEqual({
      'second-hang': 1,
      'ancestor': 1,
      'simulated-parent-to-follow': 1,
      'further-child': 1,
      'sideways-further': 1,
      'same-bone': 1,
      'loose-sideways': 1,
    })
  })

  it('counts a joint with a further body by its child end', () => {
    const { rig, root } = withRoot()
    const chain = rig.chain(0, root, [0, 9, 0], 3)
    const elsewhere = rig.body(rig.bone(0, [5, 10, 0]), [5, 10, 0], { physicsMode: 0 })
    const further = rig.body(chain.bones[0], [0, 8.5, 0.2])
    // From an unrelated bone-following body to the further body, and from the third bone to the further body above it.
    rig.joint(elsewhere, further)
    rig.joint(further, chain.bodies[2])
    const { report } = rig.read()

    expect(report.ignoredJoints).toMatchObject({ 'further-child': 1, 'ancestor': 1, 'sideways-further': 0 })
  })

  it('counts a bone without length as drawn, and hangs the bone below it from its head', () => {
    const { rig, root } = withRoot()
    const chain = rig.chain(0, root, [0, 9, 0], 1)
    const zero = rig.bone(chain.bones[0], [0, 8, 0])
    const zeroBody = rig.body(zero, [0, 8, 0])
    rig.joint(chain.bodies[0], zeroBody)
    const below = rig.bone(zero, [0, 8, 0])
    rig.joint(zeroBody, rig.body(below, [0, 7.5, 0]))
    const { rig: tables, report, segmentBone } = rig.read()
    const segment = (bone: number) => Array.from(segmentBone).indexOf(bone)

    expect(report).toMatchObject({ simulatedBones: 2, drawnBones: 1 })
    expect(tables.segments.restLength[segment(zero)]).toBe(0)
    expect(tables.segments.from[segment(below)]).toBe(tables.segments.to[segment(chain.bones[0])])
  })
})
