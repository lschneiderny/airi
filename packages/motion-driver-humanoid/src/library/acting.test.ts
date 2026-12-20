import type { MotionLibrary, Quat, Vec3 } from '@proj-airi/motion-library'

import type { LibraryStyle } from '../acting'
import type { LibraryActRequest, LibraryIntent, LibraryPerformerFrame } from './performer'
import type { LibraryRigRest } from './rig'

import { add, IDENTITY, loadMotionLibrary, MAX_ANGULAR_SPEED, multiply, REFERENCE_BONES, REST_HIPS_HEIGHT, rotate, solveWorld } from '@proj-airi/motion-library'
import { beforeAll, describe, expect, it } from 'vitest'

import { createLibraryPerformer } from './performer'
import { buildLibraryRig, createRigSolver, LIBRARY_ARM_HANG } from './rig'

let library: MotionLibrary

beforeAll(async () => {
  library = await loadMotionLibrary()
})

const DT = 1 / 60
/** She faces +Z at the origin; her right is -X. */
const START = { x: 0, z: 0, yaw: 0, restPhase: 0 }

type Script = (index: number, frames: LibraryPerformerFrame[]) => Partial<LibraryIntent>

function play(seconds: number, script: Script, options: { seed?: number, style?: LibraryStyle } = {}): LibraryPerformerFrame[] {
  const performer = createLibraryPerformer({ library, seed: options.seed ?? 1, start: START, style: options.style })
  const frames: LibraryPerformerFrame[] = []
  for (let index = 0; index < Math.round(seconds / DT); index++)
    frames.push(performer.step(DT, { goal: null, act: null, look: null, ...script(index, frames) }))
  return frames
}

/** An act request without its sequence number. */
type Ask = { [K in LibraryActRequest['kind']]: Omit<Extract<LibraryActRequest, { kind: K }>, 'seq'> }[LibraryActRequest['kind']]

/** An act request from `at` seconds on, so it reaches the performer once. */
function actAt(at: number, request: Ask, seq = 1): Script {
  return index => index * DT >= at ? { act: { seq, ...request } as LibraryActRequest } : {}
}

function choices(frames: LibraryPerformerFrame[]): (string | null)[] {
  return frames.flatMap(frame => frame.events.flatMap(event => event.kind === 'act-choice' ? [event.chosen] : []))
}

function angle(a: Quat, b: Quat): number {
  return 2 * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]))) * 180 / Math.PI
}

/** The largest turn of any bone between two updates, degrees. */
function largestStep(frames: LibraryPerformerFrame[]): number {
  let worst = 0
  for (let i = 1; i < frames.length; i++) {
    for (const [bone, rotation] of Object.entries(frames[i]!.pose.rotations))
      worst = Math.max(worst, angle(frames[i - 1]!.pose.rotations[bone as keyof typeof frames[number]['pose']['rotations']] ?? IDENTITY, rotation))
  }
  return worst
}

/** A rest pose of the reference body, as a rig reads it. */
function referenceRest(scale = 1, overrides: Partial<Record<string, Vec3>> = {}): LibraryRigRest {
  const world = solveWorld([0, REST_HIPS_HEIGHT, 0], {})
  const joints = Object.fromEntries(Object.keys(REFERENCE_BONES).map(bone => [bone, (overrides[bone] ?? world.position[bone as keyof typeof world.position]).map(value => value * scale) as unknown as Vec3]))
  return { joints }
}

function segmentDistance(point: [number, number], a: [number, number], b: [number, number]): number {
  const d = [b[0] - a[0], b[1] - a[1]]
  const t = Math.max(0, Math.min(1, ((point[0] - a[0]) * d[0]! + (point[1] - a[1]) * d[1]!) / (d[0]! ** 2 + d[1]! ** 2)))
  return Math.hypot(point[0] - a[0] - t * d[0]!, point[1] - a[1] - t * d[1]!)
}

/**
 * How close the waving forearm and hand come to the head's centre, front on and in profile, on the reference body. The
 * head's silhouette is about 0.11 leg lengths round its centre.
 */
function forearmClearance(frames: LibraryPerformerFrame[]): { front: number, profile: number } {
  let front = Infinity
  let profile = Infinity
  for (const frame of frames.filter(candidate => candidate.act)) {
    const w = solveWorld(frame.pose.root, { ...frame.pose.rotations, hips: multiply(frame.pose.facing, frame.pose.rotations.hips ?? IDENTITY) })
    const head = add(w.position.head, rotate(w.rotation.head, [0, 0.1, 0.02]))
    const elbow = w.position.rightLowerArm
    const tip = add(w.position.rightHand, rotate(w.rotation.rightHand, [-0.08, 0, 0]))
    front = Math.min(front, segmentDistance([head[0], head[1]], [elbow[0], elbow[1]], [tip[0], tip[1]]))
    profile = Math.min(profile, segmentDistance([head[2], head[1]], [elbow[2], elbow[1]], [tip[2], tip[1]]))
  }
  return { front, profile }
}

const HEAD_RADIUS = 0.11

describe('library acting', () => {
  it('answers each request with the act its intent names', () => {
    expect(choices(play(1, actAt(0.2, { kind: 'nod' })))).toEqual(['nod'])
    expect(choices(play(1, actAt(0.2, { kind: 'touch', region: 'head' })))).toEqual(['react-head-pat'])
    expect(choices(play(1, actAt(0.2, { kind: 'touch', region: 'left' })))).toEqual(['react-touch-left'])
    expect(choices(play(1, actAt(0.2, { kind: 'touch', region: 'right' })))).toEqual(['react-touch-right'])
    // At rest she waves the big wave with the hand on the target's side.
    expect(choices(play(1, actAt(0.2, { kind: 'wave', target: [-2, 1.6, 3] })))).toEqual(['wave-right'])
    expect(choices(play(1, actAt(0.2, { kind: 'wave', target: [2, 1.6, 3] })))).toEqual(['wave-left'])
  })

  it('turns on the spot toward someone far round her side before she waves, unless the host keeps her facing', () => {
    // A person level with her right shoulder: 90 degrees round, past the 50 degrees she waves across.
    const wave = actAt(0.2, { kind: 'wave', target: [-3, 1.6, 0] })
    const frames = play(4, wave)
    expect(choices(frames)).toEqual(['wave-right'])
    const turn = frames.findIndex(frame => frame.events.some(event => event.kind === 'travel-choice' && event.chosen === 'turn-step-right'))
    const waving = frames.findIndex(frame => frame.act?.id === 'wave-right')
    expect(turn).toBeGreaterThanOrEqual(0)
    expect(waving).toBeGreaterThan(turn)
    // She turns until the person is 15 degrees off her front, not all the way round: about 90 - 15 degrees.
    expect(angle(frames.at(-1)!.pose.facing, IDENTITY)).toBeCloseTo(75, 0)

    const kept = createLibraryPerformer({ library, seed: 1, start: START, turnToWave: false })
    const keptFrames = Array.from({ length: 240 }, (_, index) => kept.step(DT, { goal: null, act: null, look: null, ...wave(index, []) }))
    expect(choices(keptFrames)).toEqual(['wave-right'])
    expect(keptFrames.some(frame => frame.events.some(event => event.kind === 'travel-choice'))).toBe(false)
  })

  it('turns twice toward someone behind her and waves only once she faces them', () => {
    const frames = play(7, actAt(0.2, { kind: 'wave', target: [-0.5, 1.6, -3] }))
    const turns = frames.flatMap(frame => frame.events.filter(event => event.kind === 'travel-choice'))
    expect(turns.length).toBe(2)
    const chosen = choices(frames)
    expect(chosen).toHaveLength(1)
    const waving = frames.find(frame => frame.act?.id === chosen[0])!
    const facing = rotate(waving.pose.facing, [0, 0, 1])
    const off = Math.atan2(facing[0], facing[2]) - Math.atan2(-0.5, -3)
    // The person stands within 50 degrees of her front when the wave begins.
    expect(Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) * 180 / Math.PI).toBeLessThan(50)
  })

  it('eases a cancelled wave out from where it was and reports it interrupted', () => {
    const performer = createLibraryPerformer({ library, seed: 1, start: START })
    const frames: LibraryPerformerFrame[] = []
    for (let index = 0; index < 180; index++) {
      if (index === 90)
        performer.cancel()
      frames.push(performer.step(DT, { goal: null, act: null, look: null, ...actAt(0.2, { kind: 'wave', target: [-2, 1.6, 3] })(index, frames) }))
    }
    expect(frames[89]!.act?.id).toBe('wave-right')
    expect(frames.some(frame => frame.events.some(event => event.kind === 'act-interrupted' && event.id === 'wave-right' && event.by === 'cancel'))).toBe(true)
    expect(frames.at(-1)!.act).toBeNull()
    expect(largestStep(frames)).toBeLessThan(MAX_ANGULAR_SPEED * DT)
  })

  it('bows in place with both feet planted and holds a goal until the bow ends', () => {
    const rig = buildLibraryRig(referenceRest())
    const solver = createRigSolver(rig)
    const frames = play(5, index => ({ ...actAt(0.2, { kind: 'bow' })(index, []), goal: index * DT >= 0.8 ? { x: 0, z: 3, urgency: 0.5 } : null }))
    const anchors = frames.map(frame => solver.solve(frame.pose, DT).report.anchors)
    const bowing = frames.flatMap((frame, index) => frame.act?.id === 'bow' ? [index] : [])
    expect(bowing.length).toBeGreaterThan(120)
    for (const index of bowing) {
      for (const foot of ['left', 'right'] as const)
        expect(anchors[index]![foot]!.point).toEqual(anchors[bowing[0]!]![foot]!.point)
    }
    const walk = frames.findIndex(frame => frame.events.some(event => event.kind === 'travel-choice'))
    expect(walk).toBeGreaterThan(bowing.at(-1)!)
    // Her hips draw back over her heels as the trunk folds forward.
    const deepest = frames[bowing[Math.floor(bowing.length / 2)]!]!
    expect(deepest.pose.root[2]).toBeLessThan(frames[0]!.pose.root[2] - 0.04)
  })

  it('refuses a bow while she walks and keeps walking', () => {
    const frames = play(4, index => ({ goal: { x: 0, z: 5, urgency: 0.5 }, ...actAt(1.5, { kind: 'bow' })(index, []) }))
    expect(choices(frames)).toEqual([null])
    expect(frames.some(frame => frame.events.some(event => event.kind === 'fallback' && event.reason === 'no-act-for-request'))).toBe(true)
    expect(frames.at(-1)!.travel.id).toMatch(/^walk-/)
  })

  it('recovers from an interrupted act from where it was, without a snap', () => {
    // A touch on her right cuts into the wave's stroke; the wave eases out under the reaction.
    const frames = play(3, index => index * DT >= 0.9 ? { act: { seq: 2, kind: 'touch', region: 'right' } } : actAt(0.2, { kind: 'wave', target: [-2, 1.6, 3] })(index, []))
    expect(frames.some(frame => frame.events.some(event => event.kind === 'act-interrupted' && event.id === 'wave-right'))).toBe(true)
    // No bone turns faster than the library lets an authored track turn: 900 degrees a second, 15 an update.
    expect(largestStep(frames)).toBeLessThan(MAX_ANGULAR_SPEED * DT)
    // A touch during a bow hands her back to her rest from the bowed pose.
    const bowed = play(3, index => index * DT >= 1.2 ? { act: { seq: 2, kind: 'touch', region: 'head' } } : actAt(0.2, { kind: 'bow' })(index, []))
    expect(bowed.some(frame => frame.events.some(event => event.kind === 'act-interrupted' && event.id === 'bow'))).toBe(true)
    expect(largestStep(bowed)).toBeLessThan(MAX_ANGULAR_SPEED * DT)
  })

  it('keeps the waving forearm clear of the head, front on and in profile, across the style range', () => {
    for (const energy of [-1, 0, 1]) {
      const clearance = forearmClearance(play(3, actAt(0.2, { kind: 'wave', target: [-2, 1.6, 3] }), { style: { energy, armCarry: 0 } }))
      expect(clearance.front, `energy ${energy}`).toBeGreaterThan(HEAD_RADIUS)
      expect(clearance.profile, `energy ${energy}`).toBeGreaterThan(HEAD_RADIUS)
    }
  })

  it('leads a glance with the eyes and lets the head follow', () => {
    // Something on her left, behind her shoulder line.
    const frames = play(1.5, index => index * DT >= 0.2 ? { look: { target: [3, 1.6, 1] } } : {})
    const onset = (pick: (frame: LibraryPerformerFrame) => number) => frames.findIndex(frame => pick(frame) > 5 * Math.PI / 180)
    const eyes = onset(frame => frame.attention.eyes.yaw)
    const head = onset(frame => frame.attention.head.yaw)
    expect(eyes).toBeGreaterThan(0)
    expect(head).toBeGreaterThan(eyes + 3)
    const last = frames.at(-1)!.attention
    expect(last.head.yaw + last.eyes.yaw).toBeCloseTo(Math.atan2(3, 1), 1)
    expect(last.head.yaw).toBeGreaterThan(last.eyes.yaw)
  })

  it('turns the head back from a look far round at its own pace, not just behind the eyes', () => {
    // Something level with her left shoulder, then nothing: she looks back ahead.
    const frames = play(3, index => index * DT >= 0.2 && index * DT < 1.5 ? { look: { target: [3, 1.6, 0.2] } } : {})
    const end = Math.round(1.5 / DT)
    const gaze = (frame: LibraryPerformerFrame) => (frame.attention.head.yaw + frame.attention.eyes.yaw) * 180 / Math.PI
    expect(gaze(frames[end - 1]!)).toBeGreaterThan(80)
    const held = frames[end - 1]!.attention.head.yaw
    // Chasing the eyes alone, the head takes 0.30 s to come half way and the gaze 0.35 s to come back.
    const halfway = frames.findIndex((frame, index) => index >= end && frame.attention.head.yaw < held / 2) - end
    const back = frames.findIndex((frame, index) => index >= end && Math.abs(gaze(frame)) < 5) - end
    expect(halfway * DT).toBeLessThan(0.25)
    expect(back * DT).toBeLessThan(0.3)
  })

  it('glances mid-walk without changing her route or footing, and looks back before she stops', () => {
    const goal = { x: 0, z: 6, urgency: 0.5 }
    const plain = play(9, () => ({ goal }))
    const looking = play(9, index => ({ goal, look: index * DT >= 2.5 && index * DT < 7 ? { target: [4, 1.6, 2] } : null }))
    for (let i = 0; i < plain.length; i++) {
      expect(looking[i]!.pose.root).toEqual(plain[i]!.pose.root)
      expect(looking[i]!.pose.contacts).toEqual(plain[i]!.pose.contacts)
    }
    const glance = looking.filter((_, index) => index * DT > 3 && index * DT < 3.5)
    expect(Math.max(...glance.map(frame => frame.attention.head.yaw + frame.attention.eyes.yaw))).toBeGreaterThan(0.6)
    // Before the stop begins, attention is back on her way.
    const stop = looking.findIndex(frame => frame.travel.id.startsWith('walk-stop-'))
    expect(stop).toBeGreaterThan(0)
    const returned = looking.findIndex(frame => frame.attention.returning)
    expect(returned).toBeGreaterThan(0)
    expect(returned).toBeLessThan(stop)
    expect(Math.abs(looking[stop]!.attention.head.yaw)).toBeLessThan(0.2)
  })

  it('acknowledges a goal changed behind her or off to her side with the eyes on the update it arrives, before any turn', () => {
    const cue = Math.round(2.5 / DT)
    for (const changed of [{ x: 0, z: -4, urgency: 0.5 }, { x: 5, z: 3, urgency: 0.5 }]) {
      const frames = play(4, index => ({ goal: index < cue ? { x: 0, z: 8, urgency: 0.5 } : changed }))
      const first = frames[cue]!.attention
      expect(first.leading).toBe(true)
      expect(Math.abs(first.eyes.yaw)).toBeGreaterThan(5 * Math.PI / 180)
      // The head follows the eyes within a few updates, before the turn step that answers the goal.
      const head = frames.findIndex((frame, index) => index >= cue && Math.abs(frame.attention.head.yaw) > 5 * Math.PI / 180)
      const turn = frames.findIndex((frame, index) => index > cue && frame.travel.id.startsWith('turn-step-'))
      expect(head).toBeGreaterThanOrEqual(cue)
      expect(head - cue).toBeLessThanOrEqual(6)
      expect(turn).toBeGreaterThan(head)
      expect(Math.sign(frames[head]!.attention.head.yaw)).toBe(Math.sign(first.eyes.yaw))
    }
  })

  it('turns toward the side her eyes led to when the new goal lies straight behind her', () => {
    for (const seed of [1, 2, 3, 4]) {
      for (const at of [2.2, 2.35, 2.5, 2.65]) {
        const cue = Math.round(at / DT)
        const frames = play(at + 2, index => ({ goal: index < cue ? { x: 0, z: 8, urgency: 0.5 } : { x: 0, z: -4, urgency: 0.5 } }), { seed })
        const eyes = frames[cue]!.attention.eyes.yaw
        const turn = frames.slice(cue).flatMap(frame => frame.events).find(event => event.kind === 'travel-choice' && Math.abs(event.steer) > 0.5)
        expect(Math.abs(eyes), `seed ${seed} at ${at}`).toBeGreaterThan(5 * Math.PI / 180)
        expect(turn, `seed ${seed} at ${at}`).toBeDefined()
        expect(Math.sign(turn!.kind === 'travel-choice' ? turn!.steer : 0), `seed ${seed} at ${at}`).toBe(Math.sign(eyes))
        // The eyes keep that side until she faces her way.
        const led = frames.slice(cue).filter(frame => frame.attention.leading)
        expect(led.every(frame => Math.sign(frame.attention.eyes.yaw + frame.attention.head.yaw) === Math.sign(eyes)), `seed ${seed} at ${at}`).toBe(true)
      }
    }
  })

  it('leads a new goal from rest on the update it arrives, through any look, before her first step starts', () => {
    const cue = Math.round(1 / DT)
    for (const changed of [{ x: 0, z: -4, urgency: 0.5 }, { x: -4, z: 1, urgency: 0.5 }]) {
      const frames = play(3, index => ({ goal: index < cue ? null : changed, look: { target: [1.5, 1.6, 4] } }))
      expect(frames[cue - 1]!.attention.looking).toBe(true)
      expect(frames[cue]!.attention).toMatchObject({ leading: true, looking: false, returning: true })
      // The eyes leave the look on that update, toward the side they then lead to.
      const moved = frames[cue]!.attention.eyes.yaw - frames[cue - 1]!.attention.eyes.yaw
      expect(Math.abs(moved)).toBeGreaterThan(2 * Math.PI / 180)
      expect(Math.sign(moved)).toBe(Math.sign(frames[cue + 6]!.attention.eyes.yaw))
      expect(frames.at(-1)!.attention.leading).toBe(false)
      // A host that leaves her performer unstepped at rest asks for the walk on its first update; no step plays yet.
      const first = play(DT, () => ({ goal: changed, look: { target: [1.5, 1.6, 4] } }))[0]!
      expect(first.attention).toMatchObject({ leading: true, looking: false })
    }
  })

  it('leads afresh only toward a new goal far round her, but keeps a running lead for the same goal moved a little', () => {
    const cue = Math.round(2.5 / DT)
    const next = cue + 3
    const toward = (frames: LibraryPerformerFrame[], degrees: number, distance: number) => {
      const root = frames[cue]!.pose.root
      const angle = degrees * Math.PI / 180
      return { x: root[0] + distance * Math.sin(angle), z: root[2] + distance * Math.cos(angle), urgency: 0.5 }
    }
    const walk = play(2.6, () => ({ goal: { x: 0, z: 8, urgency: 0.5 } }))
    const left = toward(walk, 60, 4)
    const right = toward(walk, -20, 4)
    const distinct = play(2.6, index => ({ goal: index < cue ? { x: 0, z: 8, urgency: 0.5 } : index < next ? left : right }))
    const moved = play(2.6, index => ({ goal: index < cue ? { x: 0, z: 8, urgency: 0.5 } : index < next ? left : { ...left, x: left.x + 0.1 } }))

    expect(distinct[cue]!.attention.leading).toBe(true)
    expect(distinct[next]!.attention.leading).toBe(false)
    expect(moved[next]!.attention.leading).toBe(true)
    expect(Math.sign(moved[next]!.attention.eyes.yaw)).toBe(Math.sign(moved[cue]!.attention.eyes.yaw))
  })

  it('keeps her eyes and head still while attention is off, steers the same, and leads again once it is back on', () => {
    const cue = Math.round(2.5 / DT)
    const back = cue + 6
    const goal = (index: number) => index < cue ? { x: 0, z: 8, urgency: 0.5 } : { x: 0, z: -4, urgency: 0.5 }
    const on = play(4, index => ({ goal: goal(index), look: { target: [3, 1.6, 4] } }))
    const off = play(4, index => ({ goal: goal(index), look: { target: [3, 1.6, 4] }, attend: false }))
    const plain = play(4, index => ({ goal: goal(index) }))
    const toggled = play(4, index => ({ goal: goal(index), attend: index >= back }))

    for (let i = 0; i < on.length; i++) {
      expect(off[i]!.pose.root).toEqual(on[i]!.pose.root)
      expect(off[i]!.attention).toMatchObject({ eyes: { yaw: 0, pitch: 0 }, head: { yaw: 0, pitch: 0 }, looking: false, leading: false })
    }
    expect(off.map(frame => frame.travel.id)).toEqual(on.map(frame => frame.travel.id))
    expect(toggled[back - 1]!.attention.leading).toBe(false)
    expect(toggled[back]!.attention.leading).toBe(true)
    // It eases in from her way, not from where attention would have reached by then.
    expect(Math.abs(toggled[back]!.attention.head.yaw)).toBeLessThan(Math.abs(plain[back]!.attention.head.yaw))
  })

  it('changes rest now and then without moving her feet, the same way for the same seed', () => {
    const rig = buildLibraryRig(referenceRest())
    const solver = createRigSolver(rig)
    const frames = play(40, () => ({}), { seed: 3 })
    const rests = frames.flatMap(frame => frame.events.flatMap(event => event.kind === 'rest-choice' ? [event.chosen] : []))
    expect(new Set(rests).size).toBeGreaterThanOrEqual(2)
    const anchors = frames.map(frame => solver.solve(frame.pose, DT).report.anchors)
    for (const foot of ['left', 'right'] as const)
      expect(new Set(anchors.map(anchor => anchor[foot]!.point.join(','))).size).toBe(1)
    expect(largestStep(frames)).toBeLessThan(2)
    expect(play(40, () => ({}), { seed: 3 }).map(frame => frame.travel.id)).toEqual(frames.map(frame => frame.travel.id))
  })
})

describe('arm carriage', () => {
  /** The hang of the solved left arm, radians out from straight down. */
  function hang(rest: LibraryRigRest, armCarry: number): number {
    const rig = buildLibraryRig(rest)
    const solver = createRigSolver(rig)
    const frame = play(0.1, () => ({}), { style: { energy: 0, armCarry } }).at(-1)!
    const { pose } = solver.solve(frame.pose, DT)
    const down = rotate(pose.rotations.leftUpperArm!, [1, 0, 0])
    const lower = rotate(pose.rotations.leftLowerArm!, [1, 0, 0])
    const along = [down[0] * 0.28 + lower[0] * 0.25, down[1] * 0.28 + lower[1] * 0.25]
    return Math.atan2(along[0]!, -along[1]!)
  }

  it('hangs the arms closer on a rig with narrow hips and keeps the hands outside them', () => {
    const world = solveWorld([0, REST_HIPS_HEIGHT, 0], {})
    const narrow = referenceRest(1, { leftUpperLeg: [0.06, world.position.leftUpperLeg[1], 0], rightUpperLeg: [-0.06, world.position.rightUpperLeg[1], 0] })
    const wide = referenceRest(1, { leftUpperLeg: [0.14, world.position.leftUpperLeg[1], 0], rightUpperLeg: [-0.14, world.position.rightUpperLeg[1], 0] })
    const narrowRig = buildLibraryRig(narrow)
    const wideRig = buildLibraryRig(wide)
    expect(narrowRig.arms!.hang).toBeLessThan(LIBRARY_ARM_HANG)
    expect(wideRig.arms!.hang).toBeGreaterThan(narrowRig.arms!.hang)
    expect(hang(narrow, 0)).toBeLessThan(hang(wide, 0))
    // The style moves the hang either way, never inside the clearance.
    expect(hang(narrow, 6)).toBeGreaterThan(hang(narrow, 0))
    expect(hang(wide, -6)).toBeGreaterThanOrEqual(wideRig.arms!.clear - 0.02)
  })
})
