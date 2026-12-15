import type { SecondaryBody, SecondarySource } from '../secondary/measure'
import type { MovementFault } from './faults'
import type { MovementSource, MovementTurn } from './measure'

import { describe, expect, it } from 'vitest'

import { readSecondaryChains } from '../secondary/measure'
import { MovementFaultInjector } from './faults'
import { multiply } from './matrix'
import { MovementMeasure } from './measure'
import { movementBlock } from './report'

const ALL = 0xFFFF
const HZ = 60

/** A column-major 4x4 turning `degrees` about the world Z axis through `pivot`. */
function turnZ(degrees: number, pivot: readonly [number, number, number] = [0, 0, 0]): Float64Array {
  const a = degrees * Math.PI / 180
  const c = Math.cos(a)
  const s = Math.sin(a)
  const [x, y] = pivot
  return Float64Array.from([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, x - (c * x - s * y), y - (s * x + c * y), 0, 1])
}

function move(x: number, y: number, z: number): Float64Array {
  return Float64Array.from([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1])
}

function body(name: string, bone: number, mode: number, position: [number, number, number]): SecondaryBody {
  return { name, bone, mode, shape: 0, size: [0.2, 0, 0], group: 0, mask: ALL, rest: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, ...position, 1] }
}

/**
 * A made-up rig: two hair bones hang from the head, two skirt bones from the hips. Each simulated bone carries one
 * vertex at its body's centre. The first hair bone's hang joint allows 10 degrees.
 */
const BONES: SecondarySource['bones'] = [
  { name: 'root', parent: -1, position: [0, 0, 0] },
  { name: 'hips', parent: 0, position: [0, 10, 0] },
  { name: 'head', parent: 0, position: [0, 14, 0] },
  { name: 'hair1', parent: 2, position: [0, 14, -1] },
  { name: 'hair2', parent: 3, position: [0, 12, -1] },
  { name: 'skirt1', parent: 1, position: [1, 10, 0] },
  { name: 'skirt2', parent: 5, position: [1.5, 8, 0] },
]
const TEN = 10 * Math.PI / 180
const RIG: SecondarySource = {
  bones: BONES,
  bodies: [
    body('head', 2, 0, [0, 14, 0]),
    body('hair1', 3, 1, [0, 13, -1]),
    body('hair2', 4, 1, [0, 11, -1]),
    body('hips', 1, 0, [0, 10, 0]),
    body('skirt1', 5, 1, [1.25, 9, 0]),
    body('skirt2', 6, 1, [1.6, 7, 0]),
  ],
  joints: [
    { a: 0, b: 1, rotationMin: [-TEN, -TEN, -TEN], rotationMax: [TEN, TEN, TEN] },
    { a: 1, b: 2, rotationMin: [-1, -1, -1], rotationMax: [1, 1, 1] },
    { a: 3, b: 4, rotationMin: [-1, -1, -1], rotationMax: [1, 1, 1] },
    { a: 4, b: 5, rotationMin: [-1, -1, -1], rotationMax: [1, 1, 1] },
  ],
  head: 2,
}

function source(tracked: readonly string[] = []): MovementSource {
  const chains = readSecondaryChains(RIG)
  const vertexBones = [3, 4, 5, 6]
  const centres = vertexBones.map(bone => RIG.bodies[chains.firstOf.get(bone)!].rest)
  return {
    bones: BONES,
    bodyRest: new Map([...chains.firstOf].map(([bone, b]) => [bone, RIG.bodies[b].rest])),
    chains,
    vertices: {
      bind: Float64Array.from(centres.flatMap(rest => [rest[12], rest[13], rest[14]])),
      skinIndex: Uint16Array.from(vertexBones.flatMap(bone => [bone, 0, 0, 0])),
      skinWeight: Float32Array.from(vertexBones.flatMap(() => [1, 0, 0, 0])),
      part: Uint8Array.from([0, 0, 1, 1]),
      bone: Int32Array.from(vertexBones),
      anchor: Int32Array.from(vertexBones.map(bone => chains.anchor[bone])),
      skirt: Uint8Array.from([0, 0, 1, 1]),
    },
    height: 20,
    root: 0,
    hips: 1,
    tracked,
  }
}

/**
 * Each bone's skinning matrix for one frame. `world` places the whole body; `head` turns the head (and the hair with it)
 * about its own joint; `hair` and `skirt` turn each chain's first bone against its anchor about its head.
 */
function pose(options: { world?: Float64Array, head?: number, hair?: number, skirt?: number, skirt2?: Float64Array } = {}): Float64Array {
  const skin = new Float64Array(BONES.length * 16)
  const world = options.world ?? move(0, 0, 0)
  const head = new Float64Array(16)
  multiply(world, 0, turnZ(options.head ?? 0, [0, 14, 0]), 0, head, 0)
  const hair = new Float64Array(16)
  multiply(head, 0, turnZ(options.hair ?? 0, [0, 14, -1]), 0, hair, 0)
  const skirt = new Float64Array(16)
  multiply(world, 0, turnZ(options.skirt ?? 0, [1, 10, 0]), 0, skirt, 0)
  const skirt2 = new Float64Array(16)
  multiply(skirt, 0, options.skirt2 ?? move(0, 0, 0), 0, skirt2, 0)
  for (const [bone, m] of [[0, world], [1, world], [2, head], [3, hair], [4, hair], [5, skirt], [6, skirt2]] as const)
    skin.set(m, bone * 16)
  return skin
}

function measure(frames: number, at: (frame: number) => Float64Array, options: { turns?: MovementTurn[], tracked?: string[], faults?: MovementFault[], rig?: MovementSource } = {}) {
  const rig = options.rig ?? source(options.tracked)
  const faults = options.faults ?? []
  const m = new MovementMeasure(rig, frames, 1 / HZ, options.turns ?? [], faults)
  const injector = new MovementFaultInjector(rig, faults, frames)
  for (let frame = 0; frame < frames; frame++)
    m.sample(frame, injector.apply(frame, at(frame)))
  return m.finish()
}

/** The source without the vertices at the given indices. */
function without(full: MovementSource, drop: readonly number[]): MovementSource {
  const keep = [...full.vertices.part.keys()].filter(v => !drop.includes(v))
  const pick = (values: ArrayLike<number>, width: number) => keep.flatMap(v => Array.from({ length: width }, (_, k) => values[v * width + k]))
  const v = full.vertices
  return {
    ...full,
    vertices: {
      bind: Float64Array.from(pick(v.bind, 3)),
      skinIndex: Uint16Array.from(pick(v.skinIndex, 4)),
      skinWeight: Float32Array.from(pick(v.skinWeight, 4)),
      part: Uint8Array.from(pick(v.part, 1)),
      bone: Int32Array.from(pick(v.bone, 1)),
      anchor: Int32Array.from(pick(v.anchor, 1)),
      skirt: Uint8Array.from(pick(v.skirt, 1)),
    },
  }
}

/** An ordinary sway: the body walks along X while each chain swings a few degrees against its anchor. */
function sway(frame: number): Float64Array {
  const t = frame / HZ
  return pose({ world: move(0.5 * t, 0, 0), hair: 8 * Math.sin(2 * Math.PI * 0.7 * t), skirt: 6 * Math.sin(2 * Math.PI * 0.7 * t + 1) })
}

describe('movement measure', () => {
  it('splits a one-frame turn of the anchor into its frame, first second, settling and final hold', () => {
    // The head turns 25 degrees on frame 60 and the hair stays where it was in world space for that frame, then swings
    // back to the head's direction over the next 30 frames and rests.
    const turnFrame = 60
    const at = (frame: number) => {
      if (frame < turnFrame)
        return pose()
      const lag = frame === turnFrame ? -25 : -25 * Math.max(0, 1 - (frame - turnFrame) / 30)
      return pose({ head: 25, hair: lag })
    }
    const reading = measure(300, at, { turns: [{ degrees: 25, frame: turnFrame }] })
    const [turn] = reading.turns
    expect(turn.turnFrame).toMatchObject({ from: 60, to: 61 })
    // On the turn's frame the hair did not move in the world, but against its anchor it swept the head's turn.
    expect(turn.turnFrame.parts.hair!.travel!.world.peak).toBeCloseTo(0, 9)
    expect(turn.turnFrame.parts.hair!.travel!.anchor.peak!.value).toBeGreaterThan(1)
    // Over the first second it swings back against the head, then the last two seconds are still.
    expect(turn.firstSecond.parts.hair!.travel!.anchor.peak!.frame).toBeGreaterThan(60)
    expect(turn.firstSecond.parts.hair!.swing.degrees).toBeCloseTo(25 / 30, 6)
    expect(turn.final.parts.hair!.travel!.anchor.peak?.value ?? 0).toBeCloseTo(0, 9)
    // The last step of the swing back lands on frame 90, so the hair has settled 31 frames after the turn.
    expect(turn.settle.hair!.seconds).toBeCloseTo(31 / HZ, 9)
    // The skirt never moved against the hips.
    expect(turn.settle.cloth).toEqual({ level: 0, seconds: 0 })
  })

  it('reports a turn that is still moving at the end of its hold as unsettled', () => {
    const at = (frame: number) => frame < 60 ? pose() : pose({ head: 25, hair: 10 * Math.sin(frame) })
    expect(measure(300, at, { turns: [{ degrees: 25, frame: 60 }] }).turns[0].settle.hair!.seconds).toBeNull()
  })

  it('finds an injected one-frame hair flip with its interval and spares the same motion without it', () => {
    const clean = measure(240, sway)
    expect(clean.flips.hair.episodes).toBe(0)
    expect(clean.flips.cloth.episodes).toBe(0)
    const flipped = measure(240, sway, { faults: [{ kind: 'flip', bone: 'hair1', frame: 100 }] })
    expect(flipped.flips.hair).toMatchObject({ episodes: 1, frames: 2 })
    expect(flipped.flips.hair.worst[0]).toMatchObject({ bone: 'hair1', from: { frame: 100 }, to: { frame: 101 } })
    expect(flipped.flips.hair.worst[0].peak.value).toBeGreaterThan(100)
    expect(flipped.run.parts.hair!.travel!.anchor.peak!.frame).toBeOneOf([100, 101])
    expect(flipped.flips.cloth.episodes).toBe(0)
  })

  it('reads a chain whose every hang joint allows no turn as locked, not frozen', () => {
    const zero = [0, 0, 0] as [number, number, number]
    const lockedRig: SecondarySource = { ...RIG, joints: RIG.joints.map((joint, i) => i >= 2 ? { ...joint, rotationMin: zero, rotationMax: zero } : joint) }
    const chains = readSecondaryChains(lockedRig)
    expect([...chains.locked].map((locked, bone) => locked ? BONES[bone].name : null).filter(Boolean)).toEqual(['skirt1', 'skirt2'])
    // One free joint above breaks the lock: the hair's first joint allows 10 degrees.
    const halfLocked = readSecondaryChains({ ...RIG, joints: RIG.joints.map((joint, i) => i === 1 ? { ...joint, rotationMin: zero, rotationMax: zero } : joint) })
    expect(halfLocked.locked[4]).toBe(0)
    const reading = measure(240, sway, { rig: { ...source(), chains }, faults: [{ kind: 'freeze', bone: 'skirt1', from: 60, to: 180 }] })
    expect(reading.follow.cloth!.frozen.episodes).toBe(0)
    expect(reading.follow.cloth!.locked).toEqual(['skirt2'])
    expect(reading.follow.hair!.locked).toEqual([])
  })

  it('finds an injected frozen chain while its anchor moves, and spares a chain at rest under a still anchor', () => {
    const clean = measure(240, sway)
    expect(clean.follow.hair!.frozen.episodes).toBe(0)
    expect(clean.follow.cloth!.frozen.episodes).toBe(0)
    const frozen = measure(240, sway, { faults: [{ kind: 'freeze', bone: 'skirt1', from: 60, to: 180 }] })
    expect(frozen.follow.cloth!.frozen).toMatchObject({ episodes: 1, frames: 119 })
    expect(frozen.follow.cloth!.frozen.longest[0]).toMatchObject({ bone: 'skirt2', from: { frame: 61 }, to: { frame: 179 } })
    expect(frozen.follow.hair!.frozen.episodes).toBe(0)
    // Nothing moves at all: a chain at rest is not frozen while its anchor rests too.
    expect(measure(240, () => pose()).follow.cloth!.frozen.episodes).toBe(0)
    // Ordinary motion trails and swings back; a frozen chain loses most of that.
    expect(clean.follow.cloth!.rebound.perSecond).toBeGreaterThan(frozen.follow.cloth!.rebound.perSecond)
    expect(clean.follow.cloth!.lag.p95).toBeGreaterThan(0)
  })

  it('reads a chain\'s tip at its lowest bone that the mesh follows, not at a helper bone below it', () => {
    // Without the vertex on hair2, hair2 is a helper no vertex follows, and hair1 is the hair's tip.
    const { follow } = measure(240, sway, { rig: without(source(), [1]) })
    expect(follow.hair!.tips).toBe(1)
    expect(follow.hair!.lag.at.bone).toBe('hair1')
  })

  it('reads a skirt that narrows', () => {
    const reading = measure(120, frame => pose({ skirt2: move(frame === 90 ? -0.3 : 0, 0, 0) }))
    expect(reading.skirt).toMatchObject({ vertices: 2, median: 1, min: { frame: 90 } })
    // The skirt measure keeps float32 widths.
    expect(reading.skirt!.min.share).toBeCloseTo(0.05 / 0.35, 6)
  })

  it('reads a tracked bone\'s turn past its limit, its longest excess and its largest swing', () => {
    // hair1 turns 30 degrees against the head (20 past its 10 degree limit) on frames 50 to 59, in one frame each way.
    const reading = measure(120, frame => pose({ hair: frame >= 50 && frame < 60 ? 30 : 0 }), { tracked: ['hair1', 'head', 'nobody'] })
    const hair1 = reading.limits.readings.find(entry => entry.bone === 'hair1')!
    expect(hair1.limit).toBeCloseTo(10, 9)
    expect(hair1.median).toBe(0)
    expect(hair1.max.degrees).toBeCloseTo(20, 6)
    expect(hair1.max.frame).toBe(50)
    expect(hair1.longest).toMatchObject({ from: { frame: 50 }, to: { frame: 59 }, frames: 10 })
    expect(hair1.swing.degrees).toBeCloseTo(30, 6)
    expect(hair1.swing.frame).toBe(50)
    expect(reading.limits.missing).toEqual([{ bone: 'head', reason: 'not-limited' }, { bone: 'nobody', reason: 'no-bone' }])
  })

  it('reads travel against the root apart from world space', () => {
    // The whole body walks: in world space every vertex moves, against the root nothing does.
    const reading = measure(60, frame => pose({ world: move(frame * 0.1, 0, 0) }))
    expect(reading.run.parts.cloth!.travel!.world.peak).toBeCloseTo(0.1 * HZ / 20, 6)
    expect(reading.run.parts.cloth!.travel!.root.peak).toBeCloseTo(0, 9)
    expect(reading.run.parts.cloth!.travel!.anchor.peak?.value ?? 0).toBeCloseTo(0, 9)
  })

  it('leaves the pose it is given unchanged when it writes a fault', () => {
    const faults = new MovementFaultInjector(source(), [{ kind: 'flip', bone: 'hair1', frame: 3 }], 10)
    const skin = pose()
    const before = skin.slice()
    expect(faults.apply(3, skin)).not.toBe(skin)
    expect(skin).toEqual(before)
    expect(faults.apply(4, skin)).toBe(skin)
  })

  it('flips a bone whose axis lies along world X as a swing, not a twist', () => {
    // hair1's body lies along X: a turn about X would only twist it.
    const rig = source()
    const along: number[] = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 0, 13, -1, 1]
    const flipped = measure(240, sway, { rig: { ...rig, bodyRest: new Map([...rig.bodyRest, [3, along]]) }, faults: [{ kind: 'flip', bone: 'hair1', frame: 100 }] })
    expect(flipped.faults[0].flips.map(e => [e.bone, e.from.frame, e.to.frame])).toContainEqual(['hair1', 100, 101])
    // The sway adds a fraction of a degree to the injected turn.
    expect(flipped.faults[0].flips.find(e => e.bone === 'hair1')!.peak.value).toBeCloseTo(120, 0)
  })

  it('keeps each injected fault\'s detection apart from the worst-first lists', () => {
    const reading = measure(240, sway, { faults: [{ kind: 'flip', bone: 'hair1', frame: 100 }, { kind: 'freeze', bone: 'skirt1', from: 60, to: 180 }] })
    expect(reading.faults.map(f => [f.fault.kind, f.flips.length > 0, f.frozen.map(e => [e.bone, e.from.frame, e.to.frame])])).toEqual([
      ['flip', true, []],
      ['freeze', false, [['skirt2', 61, 179]]],
    ])
  })

  it('refuses a fault the measure could not see', () => {
    const refuse = (fault: MovementFault) => () => new MovementFaultInjector(source(), [fault], 240)
    expect(refuse({ kind: 'flip', bone: 'head', frame: 100 })).toThrow('does not swing')
    expect(refuse({ kind: 'flip', bone: 'nobody', frame: 100 })).toThrow('does not have')
    expect(refuse({ kind: 'flip', bone: 'hair1', frame: 0 })).toThrow('scored frame on each side')
    expect(refuse({ kind: 'flip', bone: 'hair1', frame: 239 })).toThrow('scored frame on each side')
    expect(refuse({ kind: 'freeze', bone: 'skirt1', from: 200, to: 260 })).toThrow('must lie in the run')
    expect(refuse({ kind: 'freeze', bone: 'skirt1', from: 60, to: 80 })).toThrow('must lie in the run')
    // Without the skirt's vertices the measure reads no skirt tip, so a frozen skirt would go unseen.
    expect(() => new MovementFaultInjector(without(source(), [2, 3]), [{ kind: 'freeze', bone: 'skirt1', from: 60, to: 180 }], 240)).toThrow('no chain tip')
  })

  it('reads no travel for a part whose bones swing but no vertex follows, and marks the reading missing', () => {
    const reading = measure(60, sway, { rig: without(source(), [0, 1]) })
    expect(reading.run.parts.hair).toMatchObject({ travel: null })
    expect(reading.run.parts.hair!.swing.degrees).toBeGreaterThan(0)
    expect(movementBlock(reading, 60, false, [])).toMatchObject({ status: 'missing', missing: ['no-vertex:hair'] })
    expect(movementBlock(measure(60, sway), 60, false, [])).toMatchObject({ status: 'measured', missing: [] })
  })

  it('reads the step into scored frame 0 from the frame before it', () => {
    // The hair turns 60 degrees on frame 0 only: a fast swing into it and out of it.
    const at = (frame: number) => pose({ hair: frame === 0 ? 60 : 0 })
    const unprimed = measure(10, at)
    expect(unprimed.flips.hair.episodes).toBe(1)
    expect(unprimed.flips.hair.worst[0].from.frame).toBe(1)
    const m = new MovementMeasure(source(), 10, 1 / HZ)
    m.prime(pose())
    for (let frame = 0; frame < 10; frame++)
      m.sample(frame, at(frame))
    const primed = m.finish()
    expect(primed.flips.hair.worst[0]).toMatchObject({ from: { frame: 0 }, to: { frame: 1 } })
    expect(primed.run.parts.hair!.travel!.anchor.peak!.frame).toBeOneOf([0, 1])
  })
})
