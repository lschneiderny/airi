import type { RigInspectionSource } from './rig-inspection'

import { Matrix4 } from 'three'
import { describe, expect, it } from 'vitest'

import { FrameInspector } from './frame-inspection'
import { inspectRig, MASS_RATIO_FLAG } from './rig-inspection'

type Vec3 = [number, number, number]
type Body = RigInspectionSource['rigidBodies'][number]
type Joint = RigInspectionSource['joints'][number]

/** A hand-built rig in the loader's shape: a trunk, a left arm, and chains the tests hang from them. */
class Rig implements RigInspectionSource {
  readonly bones: { name: string, position: Vec3, parentBoneIndex: number, tailPosition: number | Vec3 }[] = []
  readonly rigidBodies: (Body & { name: string })[] = []
  readonly joints: Joint[] = []

  bone(name: string, parent: number, position: Vec3): number {
    this.bones.push({ name, position, parentBoneIndex: parent, tailPosition: -1 })
    return this.bones.length - 1
  }

  body(name: string, bone: number, position: Vec3, options: Partial<Body> = {}): number {
    this.rigidBodies.push({ name, boneIndex: bone, physicsMode: 1, shapeType: 0, shapeSize: [0.3, 0, 0], shapePosition: position, shapeRotation: [0, 0, 0], mass: 1, linearDamping: 0.5, collisionGroup: 1, collisionMask: 0xFFFF, ...options })
    return this.rigidBodies.length - 1
  }

  joint(a: number, b: number): void {
    this.joints.push({ rigidbodyIndexA: a, rigidbodyIndexB: b, rotation: [0, 0, 0], positionMin: [0, 0, 0], positionMax: [0, 0, 0], rotationMin: [-0.5, -0.5, -0.5], rotationMax: [0.5, 0.5, 0.5], springPosition: [0, 0, 0], springRotation: [0, 0, 0] })
  }

  /** A chain of simulated bones hanging straight down from `parent`, each body jointed to the one above. */
  chain(prefix: string, parent: number, anchor: number, top: Vec3, length: number, options: Partial<Body> = {}): { bones: number[], bodies: number[] } {
    const bones: number[] = []
    const bodies: number[] = []
    for (let k = 0; k < length; k++) {
      const bone = this.bone(`${prefix}${k}`, bones.at(-1) ?? parent, [top[0], top[1] - k, top[2]])
      const body = this.body(`${prefix}${k}`, bone, [top[0], top[1] - k - 0.5, top[2]], options)
      this.joint(bodies.at(-1) ?? anchor, body)
      bones.push(bone)
      bodies.push(body)
    }
    return { bones, bodies }
  }
}

/** A trunk, a left arm with a forearm collider in its own group 2, a coat that masks group 2 out, and a sleeve on the forearm. */
function coatAndSleeve(options: { pinched?: boolean, coatMask?: number } = {}) {
  const rig = new Rig()
  const root = rig.bone('root', -1, [0, 0, 0])
  const spine = rig.bone('spine', root, [0, 10, 0])
  const trunk = rig.body('trunk', spine, [0, 12, 0], { physicsMode: 0, shapeType: 2, shapeSize: [1, 2, 0.6], collisionGroup: 0 })
  const upper = rig.bone('upper', spine, [2, 14, 0])
  const lower = rig.bone('lower', upper, [5, 14, 0])
  const hand = rig.bone('hand', lower, [8, 14, 0])
  const forearm = rig.body('forearm', lower, [6.5, 14, 0], { physicsMode: 0, shapeType: 2, shapeSize: [0.4, 1.5, 0.4], shapeRotation: [0, 0, Math.PI / 2], collisionGroup: 2 })
  const coat = rig.chain('coat', spine, trunk, [3, 12, 1.5], 3, { collisionGroup: 1, collisionMask: options.coatMask ?? 0xFFFF & ~(1 << 2) })
  const sleeve = rig.chain('sleeve', lower, forearm, [6, 13.5, 0], 2, { collisionGroup: 3, collisionMask: 0xFFFF & ~(1 << 2) })
  const garments = [{ bones: coat.bones, pinched: options.pinched ?? false }]
  const arms = { left: { upper, lower, hand }, right: null }
  return { rig, garments, arms, trunk, forearm, coat, sleeve, hand }
}

const skinAt = (moved: ReadonlyMap<number, Matrix4> = new Map()) => (bone: number) => moved.get(bone) ?? new Matrix4()

describe('inspectRig', () => {
  it('names each body\'s role, joint group, mass, allowed colliders with rest allowances and shared link samples', () => {
    const { rig, garments, arms, trunk, forearm, coat } = coatAndSleeve()
    const inspected = inspectRig(rig, garments, arms)
    expect(inspected.bodies[trunk].role).toBe('collider')
    expect(inspected.bodies[forearm]).toMatchObject({ role: 'collider', arm: { side: 'left', segment: 'forearm' } })
    const top = inspected.bodies[coat.bodies[0]]
    expect(top).toMatchObject({ role: 'simulated', mass: 1, wear: { kind: 'garment', garment: 0, pinched: false } })
    // One joint group for the whole chain, and the trunk is a collider it may touch; the forearm is not.
    expect(new Set(coat.bodies.map(body => inspected.bodies[body].jointGroup)).size).toBe(1)
    expect(top.allowed.map(entry => entry.collider)).toEqual([inspected.bodies[trunk].collider])
    expect(top.samples.length).toBeGreaterThan(0)
  })

  it('explains each disabled arm pair: an unexplained garment, a pinched one, an empty mask, and the arm\'s own sleeve', () => {
    const reasons = (options: Parameters<typeof coatAndSleeve>[0]) => {
      const { rig, garments, arms, coat, sleeve } = coatAndSleeve(options)
      const inspected = inspectRig(rig, garments, arms)
      const of = (body: number) => inspected.findings.flatMap(finding => finding.kind === 'disabled-pair' && finding.body === body ? [finding.reason] : [])
      return { coat: of(coat.bodies[0]), sleeve: of(sleeve.bodies[0]), values: inspected.findings.find(finding => finding.kind === 'disabled-pair' && finding.body === coat.bodies[0]) }
    }
    const authored = reasons({})
    expect(authored.coat).toEqual(['unexplained'])
    expect(authored.sleeve).toEqual(['own-sleeve'])
    expect(authored.values).toMatchObject({ values: { bodyGroup: 1, bodyMask: 0xFFFF & ~(1 << 2), colliderGroup: 2 } })
    expect(reasons({ pinched: true }).coat).toEqual(['pinched'])
    expect(reasons({ coatMask: 0 }).coat).toEqual(['empty-mask'])
    // A coat that may touch the forearm has no disabled pair.
    expect(reasons({ coatMask: 0xFFFF }).coat).toEqual([])
  })

  it('flags joined bodies of very different mass, a body outside any joint and sample gaps, with their values', () => {
    const { rig, garments, arms, coat, trunk } = coatAndSleeve()
    rig.rigidBodies[coat.bodies[2]] = { ...rig.rigidBodies[coat.bodies[2]], mass: 1 + MASS_RATIO_FLAG * 2 }
    const spine = 1
    const loose = rig.body('loose', rig.bone('loose', spine, [-3, 12, 0]), [-3, 11, 0])
    const long = rig.bone('long', spine, [-5, 12, 0])
    const longBody = rig.body('long', long, [-5, 7, 0], { shapeSize: [0.2, 0, 0] })
    rig.joint(trunk, longBody)
    const inspected = inspectRig(rig, garments, arms)
    expect(inspected.findings).toContainEqual({ kind: 'mass-ratio', body: coat.bodies[2], other: coat.bodies[1], ratio: 1 + MASS_RATIO_FLAG * 2, mass: 1 + MASS_RATIO_FLAG * 2, otherMass: 1, joint: 'hang' })
    expect(inspected.findings).toContainEqual({ kind: 'disconnected', body: loose, reason: 'no-joint' })
    // A bone 10 long sampled at its middle and end leaves 5 - 0.4 between two samples of radius 0.2.
    const gap = inspected.findings.find(finding => finding.kind === 'gap' && finding.body === longBody)
    expect(gap).toMatchObject({ spacing: 5, radius: 0.2 })
    expect(gap?.kind === 'gap' && gap.gap).toBeCloseTo(4.6)
  })
})

describe('frameInspector', () => {
  it('finds no contact on the rest pose, then a disabled forearm pair inside the coat and an allowed trunk pair', () => {
    const { rig, garments, arms, forearm, trunk, coat } = coatAndSleeve()
    const inspected = inspectRig(rig, garments, arms)
    const frame = new FrameInspector(inspected, rig)
    const coatSamples = new Set(coat.bodies.flatMap(body => inspected.bodies[body].samples))
    const onCoat = (contacts: ReturnType<FrameInspector['inspect']>['contacts']) => contacts.filter(contact => coatSamples.has(contact.sample))
    expect(onCoat(frame.inspect(skinAt()).contacts)).toEqual([])

    // The forearm moves back onto the coat's top: the solver never tests it, so the overlap stays.
    const lower = rig.rigidBodies[forearm].boneIndex
    const back = new Map([[lower, new Matrix4().makeTranslation(-3.5, -2.5, 1.5)]])
    const disabled = onCoat(frame.inspect(skinAt(back)).contacts)
    expect(disabled.length).toBeGreaterThan(0)
    expect(disabled.every(contact => contact.status === 'disabled' && contact.collider === inspected.bodies[forearm].collider && contact.beyondRest > 0)).toBe(true)

    // The trunk moves into the coat: an allowed pair, deeper than the coat rests against it.
    const spine = rig.rigidBodies[trunk].boneIndex
    const into = new Map([[spine, new Matrix4().makeTranslation(2.5, -1, 1)]])
    const allowed = onCoat(frame.inspect(skinAt(into)).contacts).filter(contact => contact.collider === inspected.bodies[trunk].collider)
    expect(allowed.length).toBeGreaterThan(0)
    expect(allowed.every(contact => contact.status === 'allowed' && contact.beyondRest === contact.depth - contact.allowance)).toBe(true)
  })

  it('moves colliders, particles and samples with the skeleton, so a root move moves every overlay by the same amount', () => {
    const { rig, garments, arms } = coatAndSleeve()
    const inspected = inspectRig(rig, garments, arms)
    const frame = new FrameInspector(inspected, rig)
    const still = frame.inspect(skinAt())
    const shift = new Matrix4().makeTranslation(7, 0, -3)
    const moved = frame.inspect(() => shift)
    for (let s = 0; s < inspected.tables.rig.samples.count; s++) {
      expect(moved.samples[s * 3] - still.samples[s * 3]).toBeCloseTo(7)
      expect(moved.samples[s * 3 + 2] - still.samples[s * 3 + 2]).toBeCloseTo(-3)
    }
    for (let p = 0; p < inspected.tables.rig.particleCount; p++)
      expect(moved.particles[p * 3] - still.particles[p * 3]).toBeCloseTo(7)
    expect(moved.colliders[12] - still.colliders[12]).toBeCloseTo(7)
    expect(moved.contacts).toEqual(still.contacts)
  })
})
