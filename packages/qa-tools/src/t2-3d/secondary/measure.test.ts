import type { SecondaryBody, SecondarySource } from './measure'

import { describe, expect, it } from 'vitest'

import { SecondaryMotionMeasure } from './measure'

const ALL = 0xFFFF

function at(x: number, y: number, z: number): number[] {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]
}

function body(name: string, bone: number, mode: number, shape: number, size: [number, number, number], position: [number, number, number], mask = ALL): SecondaryBody {
  return { name, bone, mode, shape, size, group: 0, mask, rest: at(...position) }
}

/** Each bone's skinning matrix: the bind pose, with the given bones moved by a translation. */
function pose(bones: number, moved: Record<number, [number, number, number]> = {}) {
  const skin = new Float64Array(bones * 16)
  for (let i = 0; i < bones; i++)
    skin.set(at(...moved[i] ?? [0, 0, 0]), i * 16)
  return { skin }
}

/**
 * A made-up rig: a skirt bone hangs from the hips, whose sphere holds the skirt's body at rest; a leg capsule on its own
 * bone beside it; and a hair bone under the head whose body touches nothing.
 */
const BONES = [
  { name: 'root', parent: -1, position: [0, 0, 0] as const },
  { name: 'hips', parent: 0, position: [0, 10, 0] as const },
  { name: 'leg', parent: 1, position: [1, 9, 0] as const },
  { name: 'skirt', parent: 1, position: [0, 9.5, 0] as const },
  { name: 'head', parent: 0, position: [0, 14, 0] as const },
  { name: 'hair', parent: 4, position: [0, 15, -1] as const },
]
const piercingRig: SecondarySource = {
  bones: BONES,
  bodies: [
    body('hips', 1, 0, 0, [2, 0, 0], [0, 10, 0]),
    body('leg', 2, 0, 2, [0.5, 4, 0], [1, 7, 0]),
    body('skirt', 3, 1, 0, [0.3, 0, 0], [0, 9, 0]),
    body('hair', 5, 1, 0, [0.3, 0, 0], [0, 15, -1], 0),
  ],
  // A joint to a bone-following body: the skirt still hangs from the hips by the skeleton.
  joints: [{ a: 0, b: 2 }],
  head: 4,
}

describe('piercing', () => {
  it('does not report a body resting inside its anchor\'s collider', () => {
    const measure = new SecondaryMotionMeasure(piercingRig, null)
    for (let frame = 0; frame < 3; frame++)
      measure.sample(frame, pose(BONES.length))
    expect(measure.finish().piercing.bodyHung).toEqual({ pairs: 2, piercedFrames: 0, deepest: 0, deepestPair: null })
  })

  it('reports a body pushed into a collider it rests outside of at its full depth', () => {
    const measure = new SecondaryMotionMeasure(piercingRig, null)
    measure.sample(0, pose(BONES.length))
    // The skirt's body moves onto the top of the leg capsule's axis, 0.5 inside its surface.
    measure.sample(1, pose(BONES.length, { 3: [1, 0, 0] }))
    const { bodyHung } = measure.finish().piercing
    expect(bodyHung).toMatchObject({ piercedFrames: 1, deepestPair: { body: 'skirt', collider: 'leg' } })
    expect(bodyHung !== 'no pair' && bodyHung.deepest).toBeCloseTo(0.5, 12)
  })

  it('reports a body only past its rest depth in a collider that is not on its anchor', () => {
    // At rest the skirt's body already sits 0.1 inside the leg capsule, which hangs from another bone.
    const measure = new SecondaryMotionMeasure({ ...piercingRig, bodies: piercingRig.bodies.map(body => body.name === 'leg' ? { ...body, rest: at(0.4, 9, 0) } : body) }, null)
    measure.sample(0, pose(BONES.length))
    // The skirt's body moves onto the leg capsule's axis, 0.5 inside its surface and 0.4 past its rest depth.
    measure.sample(1, pose(BONES.length, { 3: [0.4, 0, 0] }))
    const { bodyHung } = measure.finish().piercing
    expect(bodyHung).toMatchObject({ piercedFrames: 1, deepestPair: { body: 'skirt', collider: 'leg' } })
    expect(bodyHung !== 'no pair' && bodyHung.deepest).toBeCloseTo(0.4, 12)
  })

  it('does not charge a body for the depth the skeleton forces on its bone\'s head, only for depth past it', () => {
    // A chest sphere of radius 1 on the leg bone, at rest far from the skirt; without the hips sphere, which would
    // charge the same move.
    const rig = { ...piercingRig, bodies: [...piercingRig.bodies.filter(body => body.name !== 'hips'), body('chest', 2, 0, 0, [1, 0, 0], [3, 9.5, 0])] }
    const measure = new SecondaryMotionMeasure(rig, null)
    measure.sample(0, pose(BONES.length))
    // The sphere comes to sit on the skirt bone's head, which the hips place: the body's centre, 0.5 from that head,
    // cannot be less than 0.5 inside the sphere, so that much is not charged.
    measure.sample(1, pose(BONES.length, { 2: [-3, 0, 0] }))
    expect(measure.finish().piercing.bodyHung).toMatchObject({ piercedFrames: 0, deepest: 0 })
    // The hips, which carry the skirt's head, move up 1 with the sphere above them: still nothing is charged.
    measure.sample(2, pose(BONES.length, { 1: [0, 1, 0], 2: [-3, 1, 0], 3: [0, 1, 0] }))
    expect(measure.finish().piercing.bodyHung).toMatchObject({ piercedFrames: 0, deepest: 0 })
    // The skirt's body then turns 0.3 further in than its head forces it: that is charged.
    measure.sample(3, pose(BONES.length, { 2: [-3, 0, 0], 3: [0, 0.3, 0] }))
    const { bodyHung } = measure.finish().piercing
    expect(bodyHung).toMatchObject({ piercedFrames: 1, deepestPair: { body: 'skirt', collider: 'chest' } })
    expect(bodyHung !== 'no pair' && bodyHung.deepest).toBeCloseTo(0.3, 12)
  })

  it('forces no depth on a simulated bone without a parent', () => {
    // The skirt bone is a root: nothing places its head, so a sphere over its bind head forgives nothing.
    const rig = {
      ...piercingRig,
      bones: piercingRig.bones.map(bone => bone.name === 'skirt' ? { ...bone, parent: -1 } : bone),
      bodies: [...piercingRig.bodies.filter(body => body.name !== 'hips'), body('chest', 2, 0, 0, [1, 0, 0], [3, 9.5, 0])],
    }
    const measure = new SecondaryMotionMeasure(rig, null)
    measure.sample(0, pose(BONES.length))
    measure.sample(1, pose(BONES.length, { 2: [-3, 0, 0] }))
    const { bodyHung } = measure.finish().piercing
    expect(bodyHung !== 'no pair' && bodyHung.deepest).toBeCloseTo(0.5, 12)
  })

  it('reports "no pair" for a class without pairs', () => {
    const measure = new SecondaryMotionMeasure(piercingRig, null)
    measure.sample(0, pose(BONES.length))
    expect(measure.finish().piercing.headHung).toBe('no pair')
  })
})

/** Two unjoined chains side by side under the hips, 2 units apart, each body 0.3 in radius. */
const crossingRig: SecondarySource = {
  bones: [
    { name: 'root', parent: -1, position: [0, 0, 0] },
    { name: 'hips', parent: 0, position: [0, 10, 0] },
    { name: 'left', parent: 1, position: [-1, 9, 0] },
    { name: 'right', parent: 1, position: [1, 9, 0] },
  ],
  bodies: [
    body('left', 2, 1, 0, [0.3, 0, 0], [-1, 8, 0]),
    body('right', 3, 1, 0, [0.3, 0, 0], [1, 8, 0]),
  ],
  joints: [],
  head: null,
}

describe('layer crossing', () => {
  it('does not report two chains resting side by side', () => {
    const measure = new SecondaryMotionMeasure(crossingRig, null)
    for (let frame = 0; frame < 3; frame++)
      measure.sample(frame, pose(4))
    expect(measure.finish().layerCrossing).toEqual({ pairs: 1, crossedFrames: 0, closest: { share: 2 / 0.6, bodies: ['left', 'right'] } })
  })

  it('reports one chain driven through another', () => {
    const measure = new SecondaryMotionMeasure(crossingRig, null)
    measure.sample(0, pose(4))
    measure.sample(1, pose(4, { 2: [1.9, 0, 0] }))
    measure.sample(2, pose(4, { 2: [4, 0, 0] }))
    const crossing = measure.finish().layerCrossing
    expect(crossing).toMatchObject({ pairs: 1, crossedFrames: 1 })
    expect(crossing !== 'no pair' && crossing.closest.share).toBeCloseTo(0.1 / 0.6, 12)
  })

  it('counts a pair already that close at rest for the closest pair, never as crossing', () => {
    const measure = new SecondaryMotionMeasure({ ...crossingRig, bodies: [crossingRig.bodies[0], { ...crossingRig.bodies[1], rest: at(-0.8, 8, 0) }] }, null)
    measure.sample(0, pose(4))
    const crossing = measure.finish().layerCrossing
    expect(crossing).toMatchObject({ pairs: 1, crossedFrames: 0 })
    expect(crossing !== 'no pair' && crossing.closest.share).toBeCloseTo(0.2 / 0.6, 12)
  })

  it('has no pair between chains the author joined', () => {
    const measure = new SecondaryMotionMeasure({ ...crossingRig, joints: [{ a: 0, b: 1 }] }, null)
    measure.sample(0, pose(4))
    expect(measure.finish().layerCrossing).toBe('no pair')
  })
})

describe('rest jitter', () => {
  it('reports the largest turn per frame of a simulated bone inside the window, and nothing without one', () => {
    const turned = (degrees: number) => {
      const r = degrees * Math.PI / 180
      const skin = pose(4).skin
      skin.set([Math.cos(r), Math.sin(r), 0, 0, -Math.sin(r), Math.cos(r), 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 3 * 16)
      return { skin }
    }
    const measure = new SecondaryMotionMeasure(crossingRig, 3)
    // A 10 degree swing before the window does not count; inside it the bone turns 0.5 then 0.25 degrees.
    ;[0, 10, 10, 10.5, 10.75].forEach((degrees, frame) => measure.sample(frame, turned(degrees)))
    const { restJitter } = measure.finish()
    expect(restJitter?.bone).toBe('right')
    expect(restJitter?.degPerFrame).toBeCloseTo(0.5, 6)
    expect(new SecondaryMotionMeasure(crossingRig, null).finish().restJitter).toBeUndefined()
  })
})

describe('jumps', () => {
  it('reads each jump\'s spike and how far the bones still turn in the last two seconds before the next jump or the end', () => {
    const turned = (degrees: number) => {
      const r = degrees * Math.PI / 180
      const skin = pose(4).skin
      skin.set([Math.cos(r), Math.sin(r), 0, 0, -Math.sin(r), Math.cos(r), 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 3 * 16)
      return { skin }
    }
    // Jumps at frames 100 and 300 of 500. Each throws the bone 20 and 40 degrees, a turn of 2 degrees is left 50 frames
    // later, inside the first spike's second but before the settled window, and a small turn lands in each settled window.
    const steps = new Map([[100, 20], [150, 2], [250, 0.3], [300, 40], [450, 0.05]])
    const measure = new SecondaryMotionMeasure(crossingRig, null, [{ degrees: 5, frame: 100 }, { degrees: 25, frame: 300 }], 500)
    let angle = 0
    for (let frame = 0; frame < 500; frame++) {
      angle += steps.get(frame) ?? 0
      measure.sample(frame, turned(angle))
    }
    const { jumps, restJitter } = measure.finish()

    expect(restJitter).toBeUndefined()
    expect(jumps?.map(jump => [jump.degrees, jump.frame, jump.spike.bone, jump.settled.bone])).toEqual([[5, 100, 'right', 'right'], [25, 300, 'right', 'right']])
    expect(jumps?.[0].spike.degPerFrame).toBeCloseTo(20, 6)
    expect(jumps?.[0].settled.degPerFrame).toBeCloseTo(0.3, 6)
    expect(jumps?.[1].spike.degPerFrame).toBeCloseTo(40, 6)
    expect(jumps?.[1].settled.degPerFrame).toBeCloseTo(0.05, 6)
    expect(new SecondaryMotionMeasure(crossingRig, null).finish().jumps).toBeUndefined()
  })

  it('refuses a jump the run does not reach or holds too briefly to read as settled', () => {
    expect(() => new SecondaryMotionMeasure(crossingRig, null, [{ degrees: 5, frame: 100 }, { degrees: 25, frame: 300 }], 300)).toThrow(RangeError)
    expect(() => new SecondaryMotionMeasure(crossingRig, null, [{ degrees: 5, frame: 100 }, { degrees: 25, frame: 220 }], 500)).toThrow(RangeError)
    expect(() => new SecondaryMotionMeasure(crossingRig, null, [{ degrees: 5, frame: 0 }, { degrees: 25, frame: 300 }], 500)).toThrow(RangeError)
  })
})

describe('turn past the limit', () => {
  /** A hips bone and two bones hung from its body: `locked` locks rotation, `limited` allows 20 degrees on one axis. */
  const degree = Math.PI / 180
  const limitRig: SecondarySource = {
    bones: [
      { name: 'hips', parent: -1, position: [0, 10, 0] },
      { name: 'locked', parent: 0, position: [-1, 9, 0] },
      { name: 'limited', parent: 0, position: [1, 9, 0] },
      { name: 'free', parent: 0, position: [0, 9, 1] },
    ],
    bodies: [
      body('hips', 0, 0, 0, [1, 0, 0], [0, 10, 0]),
      body('locked', 1, 1, 0, [0.3, 0, 0], [-1, 8, 0]),
      body('limited', 2, 1, 0, [0.3, 0, 0], [1, 8, 0]),
      body('free', 3, 1, 0, [0.3, 0, 0], [0, 8, 1]),
    ],
    joints: [
      { a: 0, b: 1, rotationMin: [0, 0, 0], rotationMax: [0, 0, 0] },
      { a: 0, b: 2, rotationMin: [-20 * degree, 0, 0], rotationMax: [20 * degree, 0, 0] },
      // An axis whose lower limit is above its upper is free, so this bone has no limit to pass.
      { a: 0, b: 3, rotationMin: [1, 0, 0], rotationMax: [-1, 0, 0] },
    ],
    head: null,
  }
  /** The bind pose with the hips turned by `hips` degrees and the given bones by their own about z. */
  const turned = (hips: number, bones: Record<number, number>) => {
    const skin = pose(4).skin
    const rotate = (bone: number, degrees: number) => {
      const r = degrees * degree
      skin.set([Math.cos(r), Math.sin(r), 0, 0, -Math.sin(r), Math.cos(r), 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], bone * 16)
    }
    rotate(0, hips)
    for (const [bone, degrees] of Object.entries(bones))
      rotate(Number(bone), hips + degrees)
    return { skin }
  }

  it('reports the largest and the median turn against the parent past each bone\'s limit', () => {
    const measure = new SecondaryMotionMeasure(limitRig, null)
    // The hips turn 40 degrees and carry everything with them: no bone turns against its parent.
    measure.sample(0, turned(40, { 1: 0, 2: 0, 3: 0 }))
    // The locked bone turns 5 degrees against the hips, the limited one 30 and the free one 90.
    measure.sample(1, turned(40, { 1: 5, 2: 30, 3: 90 }))
    measure.sample(2, turned(0, { 1: 3, 2: 10, 3: 0 }))
    const { limitExcess } = measure.finish()
    expect(limitExcess.bones).toBe(2)
    expect(limitExcess.largest.bone).toBe('limited')
    expect(limitExcess.largest.degrees).toBeCloseTo(10, 6)
    expect(limitExcess.median).toBeCloseTo(7.5, 6)
  })

  it('reports the largest swing against the parent between two frames and the frames with a fast one', () => {
    const measure = new SecondaryMotionMeasure(limitRig, null)
    // The hips turn 60 degrees in one frame and carry everything with them: nothing swings against its parent.
    measure.sample(0, turned(0, { 1: 0, 2: 0 }))
    measure.sample(1, turned(60, { 1: 0, 2: 0 }))
    // The limited bone swings 50 degrees in one frame, then 20 back.
    measure.sample(2, turned(60, { 1: 0, 2: 50 }))
    measure.sample(3, turned(60, { 1: 0, 2: 30 }))
    const { swingStep } = measure.finish()
    expect(swingStep.largest.bone).toBe('limited')
    expect(swingStep.largest.degrees).toBeCloseTo(50, 6)
    expect(swingStep.fastFrames).toBe(1)
  })

  it('does not count a twist about the bone as a swing', () => {
    const measure = new SecondaryMotionMeasure(limitRig, null)
    const twisted = pose(4).skin
    // The locked bone turns 90 degrees about y, its body's Y axis.
    twisted.set([0, 0, -1, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 1], 16)
    measure.sample(0, pose(4))
    measure.sample(1, { skin: twisted })
    const { swingStep, limitExcess } = measure.finish()
    expect(limitExcess.largest.degrees).toBeCloseTo(90, 6)
    expect(swingStep.largest.degrees).toBeCloseTo(0, 6)
  })

  it('leaves out a bone the rig reader holds drawn: one under a moved bone without a body of its own', () => {
    // `locked` is simulated; `bare` below it has no body, so physics moves it; `held` below that is drawn by the reader.
    const rig: SecondarySource = {
      ...limitRig,
      bones: [...limitRig.bones, { name: 'bare', parent: 1, position: [-1, 8, 0] }, { name: 'held', parent: 4, position: [-1, 7, 0] }],
      bodies: [...limitRig.bodies, body('held', 5, 1, 0, [0.3, 0, 0], [-1, 6, 0])],
      joints: [...limitRig.joints, { a: 0, b: 4, rotationMin: [0, 0, 0], rotationMax: [0, 0, 0] }],
    }
    const measure = new SecondaryMotionMeasure(rig, null)
    measure.sample(0, { skin: pose(6).skin })
    expect(measure.finish().limitExcess.bones).toBe(2)
  })
})
