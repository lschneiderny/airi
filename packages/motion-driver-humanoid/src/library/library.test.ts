import type { Foot, LibraryBone, MotionLibrary, Quat, Vec3 } from '@proj-airi/motion-library'

import type { LibraryIntent, LibraryPerformerFrame } from './performer'
import type { FootPoints, LibraryRigRest, RigPose } from './rig'
import type { LibraryTrialCue, LibraryTrialFrame } from './trial'

import { angleBetween, fromEulerDegrees, IDENTITY, loadMotionLibrary, multiply, REST_HIPS_HEIGHT, rotate, sampleTrack, solveWorld, trackDuration } from '@proj-airi/motion-library'
import { beforeAll, describe, expect, it } from 'vitest'

import { chooseTravel } from './matching'
import { yawQuat } from './math'
import { createLibraryPerformer } from './performer'
import { buildLibraryRig, createRigSolver, heldPivots, restingLibraryPose } from './rig'
import { createLibraryTrial } from './trial'

let library: MotionLibrary

beforeAll(async () => {
  library = await loadMotionLibrary()
})

const DT = 1 / 60
const START = { x: 0, z: 0, yaw: Math.PI / 2, restPhase: 0 }

function run(options: { seconds: number, cues: LibraryTrialCue[], start?: typeof START, seed?: number, dt?: number }): LibraryTrialFrame[] {
  const trial = createLibraryTrial({ library, seed: options.seed ?? 1, start: options.start ?? START, cues: options.cues })
  const dt = options.dt ?? DT
  return Array.from({ length: Math.round(options.seconds / dt) }, () => trial.step(dt))
}

function chosen(frames: Pick<LibraryTrialFrame, 'events'>[]): string[] {
  return frames.flatMap(frame => frame.events.flatMap(event => event.kind === 'travel-choice' ? [event.chosen] : []))
}

describe('library trial', () => {
  it('walks to a goal through matched entries and stops near it', () => {
    const frames = run({ seconds: 8, cues: [{ at: 0.5, kind: 'goal', x: 4, urgency: 0.5 }] })
    const picks = chosen(frames)
    expect(picks[0]).toMatch(/^walk-start-/)
    expect(picks.at(-1)).toMatch(/^walk-stop-/)
    expect(picks.filter(id => id.includes('stride')).length).toBeGreaterThanOrEqual(3)
    const last = frames.at(-1)!
    expect(last.travel.id).toBe('idle-breathe')
    expect(Math.abs(last.pose.root[0] - 4)).toBeLessThan(0.2)
  })

  it('changes the first step with her weight and the strides with the distance', () => {
    const goal: LibraryTrialCue[] = [{ at: 0.1, kind: 'goal', x: 4, urgency: 0.5 }]
    // The rest loop carries her weight to one foot and then the other; she steps off with the free foot.
    const early = chosen(run({ seconds: 2, cues: goal, start: { ...START, restPhase: 1.6 } }))[0]
    const late = chosen(run({ seconds: 2, cues: goal, start: { ...START, restPhase: 4.8 } }))[0]
    expect(new Set([early, late])).toEqual(new Set(['walk-start-left', 'walk-start-right']))
    const near = chosen(run({ seconds: 8, cues: [{ at: 0.1, kind: 'goal', x: 2, urgency: 0.5 }] }))
    const far = chosen(run({ seconds: 10, cues: [{ at: 0.1, kind: 'goal', x: 6, urgency: 0.5 }] }))
    expect(far.length).toBeGreaterThan(near.length)
  })

  it('steps off with the foot on the side of the goal', () => {
    const start = library.travel.entries.find(entry => entry.role === 'start')!.entry
    const first = (heading: number) => chooseTravel(library.travel, { from: 'rest', current: null, pose: { ...start, support: 'both' }, lean: 0, goal: { distance: 3, heading, urgency: 0.5 }, repeats: 0 }, () => 0.5).entry?.id
    expect(first(0.2)).toBe('walk-start-left')
    expect(first(-0.2)).toBe('walk-start-right')
  })

  it('turns on the spot toward a goal far round that steering cannot reach, pivoting on the foot nearer it', () => {
    const start = library.travel.entries.find(entry => entry.role === 'start')!.entry
    const first = (heading: number) => chooseTravel(library.travel, { from: 'rest', current: null, pose: { ...start, support: 'both' }, lean: 0, goal: { distance: 2, heading, urgency: 0.5 }, repeats: 0 }, () => 0.5).entry?.id
    // Turning left, she pivots on the left foot and steps round with the right, so her hips orbit toward the goal.
    expect(first(1.48)).toBe('turn-step-right')
    expect(first(-1.48)).toBe('turn-step-left')
  })

  it('keeps her hips moving toward the goal through the opening and return pivots, the stop and the final turn', () => {
    // The largest root step against the goal over each 0.1 s, in leg lengths, by what plays. Before the pivots turned
    // on the foot nearer the goal and carried the hips along the chord, a turn stepped back 0.137.
    const journey = (side: number, seed: number) => {
      const performer = createLibraryPerformer({ library, seed, start: { x: 0, z: 0, yaw: 0, restPhase: 0 } })
      const back: Record<string, number> = {}
      const shifts: number[] = []
      for (const goalX of [4 * side, 0]) {
        let goal: { x: number, z: number, urgency: number } | null = { x: goalX, z: 0, urgency: 0.5 }
        let previous = performer.step(DT, { goal, act: null, facing: 0 }).pose.root[0]
        let arrived: number | null = null
        let x = previous
        for (let index = 1; index < 1200; index++) {
          const frame = performer.step(DT, { goal, act: null, facing: 0 })
          x = frame.pose.root[0]
          if (frame.events.some(event => event.kind === 'arrive')) {
            goal = null
            arrived = x
          }
          if (index % 6 === 0) {
            const phase = arrived !== null ? 'final' : frame.travel.id.replace(/-(?:left|right)$/, '')
            back[phase] = Math.max(back[phase] ?? 0, -(x - previous) * Math.sign(goalX - previous))
            previous = x
          }
          if (arrived !== null && frame.travel.id.startsWith('idle') && Math.abs(2 * Math.atan2(frame.pose.facing[1], frame.pose.facing[3])) < 0.35)
            break
        }
        expect(arrived).not.toBeNull()
        shifts.push(Math.abs(x - arrived!))
      }
      return { back, shifts }
    }
    for (const side of [1, -1]) {
      for (const seed of [1, 2]) {
        const { back, shifts } = journey(side, seed)
        expect(back['turn-step']).toBeLessThan(0.025)
        expect(back['walk-stop'] ?? back['walk-stop-short']).toBeLessThan(0.02)
        expect(Math.max(back['walk-start'], back['walk-stride'])).toBeLessThan(0.002)
        // The turn to face the viewer moves her no further than a pivot must, along the way she came.
        expect(Math.max(...shifts)).toBeLessThan(0.06)
      }
    }
  })

  it('prefers the lively stride when the goal is urgent', () => {
    const calm = chosen(run({ seconds: 6, cues: [{ at: 0.1, kind: 'goal', x: 5, urgency: 0.4 }] }))
    const urgent = chosen(run({ seconds: 6, cues: [{ at: 0.1, kind: 'goal', x: 5, urgency: 0.9 }] }))
    expect(calm.some(id => id.includes('lively'))).toBe(false)
    expect(urgent.some(id => id.includes('lively'))).toBe(true)
  })

  it('turns round on the spot and walks to a goal behind her', () => {
    const frames = run({ seconds: 12, cues: [{ at: 0.1, kind: 'goal', x: -4, urgency: 0.5 }] })
    const picks = chosen(frames)
    expect(picks.slice(0, 2).every(id => id.startsWith('turn-step-'))).toBe(true)
    expect(picks.at(-1)).toMatch(/^walk-stop-/)
    expect(frames.at(-1)!.travel.id).toBe('idle-breathe')
    expect(Math.abs(frames.at(-1)!.pose.root[0] + 4)).toBeLessThan(0.1)
  })

  it('shares a near goal between steps that land on it, where a walk would overshoot', () => {
    for (const x of [0.45, 0.8, 1]) {
      const frames = run({ seconds: 6, cues: [{ at: 0.1, kind: 'goal', x, urgency: 0.5 }] })
      expect(chosen(frames).every(id => id.startsWith('step-'))).toBe(true)
      // Along the way she came; a step to the side leaves her a little off it.
      const arrived = frames.find(frame => frame.events.some(event => event.kind === 'arrive'))!
      expect(Math.abs(arrived.pose.root[0] - x)).toBeLessThan(0.02)
    }
  })

  it('takes short steps to a goal too near for a walk and stays for one within half a step', () => {
    const near = run({ seconds: 6, cues: [{ at: 0.1, kind: 'goal', x: 1, urgency: 0.5 }] })
    expect(chosen(near).every(id => id.startsWith('step-'))).toBe(true)
    expect(Math.abs(near.at(-1)!.pose.root[0] - 1)).toBeLessThan(0.1)
    const kinds = (frames: LibraryTrialFrame[]) => frames.flatMap(frame => frame.events.map(event => event.kind === 'fallback' ? event.reason : event.kind))
    expect(kinds(near).at(-1)).toBe('arrive')
    const there = run({ seconds: 2, cues: [{ at: 0.1, kind: 'goal', x: 0.1, urgency: 0.5 }] })
    expect(chosen(there)).toEqual([])
    expect(there.at(-1)!.travel.id).toBe('idle-breathe')
  })

  it('brakes over the landing foot when the goal reverses one update before or after either heel strike', () => {
    // The performer directly, so the reversal reaches it on an exact update, early in the walk.
    const play = (reverseAt: number | null) => {
      const performer = createLibraryPerformer({ library, seed: 2, start: START })
      return Array.from({ length: 360 }, (_, index) => performer.step(DT, { goal: reverseAt !== null && index >= reverseAt ? { x: 0, z: 0, urgency: 0.5 } : { x: 6, z: 0, urgency: 0.5 }, act: null }))
    }
    const strikes: { index: number, foot: Foot }[] = []
    const seen: Record<Foot, number | null> = { left: null, right: null }
    play(null).forEach((frame, index) => {
      for (const foot of ['left', 'right'] as const) {
        const contact = frame.pose.contacts[foot]
        if (contact && contact.id !== seen[foot] && contact.pivot === 'heel' && index > 60)
          strikes.push({ index, foot })
        seen[foot] = contact?.id ?? seen[foot]
      }
    })
    expect(new Set(strikes.slice(0, 2).map(strike => strike.foot))).toEqual(new Set(['left', 'right']))
    for (const strike of strikes.slice(0, 2)) {
      for (const cue of [strike.index - 1, strike.index + 1]) {
        const frames = play(cue)
        const planted = (['left', 'right'] as const).filter(foot => frames[cue]!.pose.contacts[foot])
        const lift = frames.findIndex((frame, index) => index > cue && planted.some(foot => !frame.pose.contacts[foot]))
        const choice = frames.findIndex((frame, index) => index >= cue && frame.events.some(event => event.kind === 'travel-choice'))
        // Before the next free step lifts, she brakes or pivots; no stride carries her on toward the goal she left.
        expect(choice).toBeGreaterThanOrEqual(cue)
        expect(choice).toBeLessThan(lift)
        expect(chosen(frames.slice(choice))[0]).toMatch(/^walk-(stop|turn)-/)
      }
    }
  })

  it('turns back from a brake once her weight crosses onto the foot that landed, and plays out the settle of a stop that arrives or is withdrawn', () => {
    const play = (goalAt: (index: number) => LibraryIntent['goal'], frames = 480) => {
      const performer = createLibraryPerformer({ library, seed: 2, start: START })
      return Array.from({ length: frames }, (_, index) => performer.step(DT, { goal: goalAt(index), act: null }))
    }
    const choices = (frames: LibraryPerformerFrame[]) => frames.flatMap(frame => frame.events.flatMap(event => event.kind === 'travel-choice' ? [event] : []))
    const ahead = { x: 6, z: 0, urgency: 0.5 }
    const back = { x: 0, z: 0, urgency: 0.5 }
    // The goal reverses on the update after a heel strike: she brakes over the landing foot.
    const strike = play(() => ahead).findIndex((frame, index) => index > 60 && frame.events.some(event => event.kind === 'travel-choice' && event.chosen.includes('stride')))
    const reversed = play(index => index > strike ? back : ahead)
    const [brake, turn] = choices(reversed).filter(choice => choice.time > (strike + 1) * DT)
    expect(brake!.chosen).toMatch(/^walk-(stop|turn)-/)
    const stop = library.tracks.get(brake!.chosen)!
    // Her free foot lands flat and her hips come over the middle of her feet; the turn takes over there, pivoting on that
    // foot, long before the settle would end.
    const exit = brake!.time - brake!.phase + stop.exits[0]!
    expect(stop.exits[0]).toBeLessThanOrEqual(trackDuration(stop) - 0.3)
    expect(turn!.time).toBeCloseTo(exit, 6)
    expect(turn!.chosen).toBe(`turn-step-${brake!.chosen.endsWith('-right') ? 'left' : 'right'}`)
    const landed = brake!.chosen.endsWith('-right') ? 'right' : 'left'
    const at = (time: number) => reversed[Math.round(time / DT) - 1]!
    expect(at(exit).pose.contacts[landed]?.pivot).toBe('flat')
    expect(at(exit + DT).pose.contacts[landed]?.id).toBe(at(exit).pose.contacts[landed]?.id)
    // Withdrawn before the exit, the stop plays its whole settle and nothing starts again.
    const withdrawn = play(index => index <= strike ? ahead : index === strike + 1 ? back : null)
    const after = choices(withdrawn).filter(choice => choice.time > brake!.time + DT / 2)
    expect(after).toEqual([])
    // A stop that brings her to her goal settles to its end before the rest takes over.
    const arrival = play(() => ahead, 720)
    const last = choices(arrival).at(-1)!
    expect(last.chosen).toMatch(/^walk-stop-/)
    const arrive = arrival.flatMap(frame => frame.events).find(event => event.kind === 'arrive')!
    expect(arrive.time).toBeCloseTo(last.time - last.phase + trackDuration(library.tracks.get(last.chosen)!), 6)
    // Reversed during that stop, she turns at its exit on the foot that landed and never lifts that foot first.
    const braking = arrival.findIndex(frame => frame.events.some(event => event.kind === 'travel-choice' && event.chosen === last.chosen))
    const late = choices(play(index => index < braking + 9 ? ahead : back)).find(choice => choice.time > last.time + DT / 2)!
    expect(late.chosen).toBe(`turn-step-${last.chosen.endsWith('-right') ? 'left' : 'right'}`)
    expect(late.time).toBeCloseTo(last.time - last.phase + library.tracks.get(last.chosen)!.exits[0]!, 6)
    // A goal far off to her side asks for a walk, not a turn on the spot: the stop settles first.
    const aside = choices(play(index => index < braking + 10 ? ahead : { x: 5.9, z: 15, urgency: 0.5 })).find(choice => choice.time > last.time + DT / 2)!
    expect(aside.time).toBeCloseTo(last.time - last.phase + trackDuration(library.tracks.get(last.chosen)!), 6)
  })

  it('reconsiders a landed stride when only the depth of a goal moves, unless the goal is a place on a line', () => {
    const play = (line: boolean, cue: number | null) => {
      const performer = createLibraryPerformer({ library, seed: 2, start: START })
      return Array.from({ length: 240 }, (_, index) => performer.step(DT, { goal: { x: 6, z: cue !== null && index >= cue ? 0.5 : 0, urgency: 0.5, line }, act: null }))
    }
    const seen: Record<Foot, number | null> = { left: null, right: null }
    const strike = play(false, null).findIndex((frame, index) => (['left', 'right'] as const).some((foot) => {
      const contact = frame.pose.contacts[foot]
      const landed = contact !== null && contact.id !== seen[foot] && contact.pivot === 'heel' && index > 60
      seen[foot] = contact?.id ?? seen[foot]
      return landed
    }))
    const cue = strike + 1
    const midStride = (frames: Pick<LibraryTrialFrame, 'events'>[]) => frames[cue]!.events.filter(event => event.kind === 'travel-choice' && event.phase > 0)
    // A goal in the room that moves only in depth is a new goal: the stride that just landed hands over at once.
    expect(midStride(play(false, cue))).toHaveLength(1)
    // A place on a line names only `x`; its depth is hers, which changes as she steps, so it is the same goal.
    expect(midStride(play(true, cue))).toHaveLength(0)
  })

  it('turns on the spot to face the viewer after she arrives, without a second arrival', () => {
    const performer = createLibraryPerformer({ library, seed: 1, start: START })
    const frames = Array.from({ length: 900 }, (_, index) => performer.step(DT, {
      goal: index < 480 ? { x: 4, z: 0, urgency: 0.5 } : null,
      act: null,
      facing: 0,
    }))
    const arrivals = frames.flatMap((frame, index) => frame.events.some(event => event.kind === 'arrive') ? [index] : [])
    expect(arrivals).toHaveLength(1)
    const turns = chosen(frames.slice(arrivals[0]))
    expect(turns.length).toBeGreaterThan(0)
    expect(turns.every(id => id.startsWith('turn-step-right'))).toBe(true)
    const last = frames.at(-1)!
    expect(last.travel.id).toBe('idle-breathe')
    expect(Math.abs(2 * Math.atan2(last.pose.facing[1], last.pose.facing[3]))).toBeLessThan((20 * Math.PI) / 180)
    expect(Math.abs(last.pose.root[0] - 4)).toBeLessThan(0.3)
  })

  it('turns to face the viewer with the foot on that side once a walk is withdrawn short of its goal', () => {
    for (const side of [1, -1]) {
      const performer = createLibraryPerformer({ library, seed: 1, start: START })
      const frames = Array.from({ length: 900 }, (_, index) => performer.step(DT, {
        goal: index < 150 ? { x: 6 * side, z: 0, urgency: 0.5 } : null,
        act: null,
        facing: 0,
      }))
      const stop = frames.findIndex(frame => frame.events.some(event => event.kind === 'arrive'))
      expect(Math.abs(frames[stop]!.pose.root[0] - 6 * side)).toBeGreaterThan(1)
      const turns = chosen(frames.slice(stop))
      expect(turns.length).toBeGreaterThan(0)
      expect(turns.every(id => id === (side > 0 ? 'turn-step-right' : 'turn-step-left'))).toBe(true)
    }
  })

  it('varies the strides of a long walk by seed and replays each seed', () => {
    const strides = (seed: number) => chosen(run({ seconds: 12, cues: [{ at: 0.1, kind: 'goal', x: 9, urgency: 0.5 }], seed })).join(' ')
    const runs = [1, 2, 3, 4].map(strides)
    expect(new Set(runs).size).toBeGreaterThan(1)
    expect(strides(3)).toBe(runs[2])
  })

  it('waves with the hand on the target side while the legs keep walking', () => {
    const wave = (target: Vec3) => run({ seconds: 5, cues: [{ at: 0.1, kind: 'goal', x: 5, urgency: 0.5 }, { at: 2, kind: 'wave', target }] })
    // She heads along +X, so her left is -Z.
    const leftSide = wave([4, 1.4, -2])
    const rightSide = wave([4, 1.4, 2])
    const hand = (frames: LibraryTrialFrame[]) => frames.flatMap(frame => frame.events.flatMap(event => event.kind === 'act-choice' ? [event.chosen] : []))
    // While she walks the small wave fits better than the big one.
    expect(hand(leftSide)).toEqual(['wave-small-left'])
    expect(hand(rightSide)).toEqual(['wave-small-right'])
    const waving = rightSide.filter(frame => frame.act)
    expect(waving.length).toBeGreaterThan(60)
    expect(waving.every(frame => frame.travel.id.startsWith('walk-'))).toBe(true)
  })

  it('layers the wave once through a travel switch', () => {
    // A wave started just before the start-to-stride switch: the switch must not turn the arm or trunk by the wave twice.
    const frames = run({ seconds: 4, cues: [{ at: 0.5, kind: 'goal', x: 4.6, urgency: 0.5 }, { at: 1.55, kind: 'wave', target: [3.5, 1.5, 3] }] })
    const bones = ['rightUpperArm', 'rightLowerArm', 'spine', 'chest', 'upperChest', 'neck', 'head'] as const
    const step = (a: Quat, b: Quat) => 2 * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]))) * 180 / Math.PI
    let worst = 0
    for (let i = 1; i < frames.length; i++) {
      for (const bone of bones)
        worst = Math.max(worst, step(frames[i - 1]!.pose.rotations[bone]!, frames[i]!.pose.rotations[bone]!))
    }
    // The act's own fastest turn in one 60 Hz update; a doubled layer turned the forearm about three times as far.
    const id = frames.flatMap(frame => frame.events.flatMap(event => event.kind === 'act-choice' ? [event.chosen] : []))[0]!
    const track = library.tracks.get(id)!
    let own = 0
    for (let t = DT; t <= trackDuration(track); t += DT) {
      for (const bone of track.bones.filter(name => (bones as readonly string[]).includes(name)))
        own = Math.max(own, step(sampleTrack(track, t - DT).rotations[bone]!, sampleTrack(track, t).rotations[bone]!))
    }
    expect(worst).toBeLessThan(own + 3)
  })

  it('replays the same frames from the same seed and inputs', () => {
    const cues: LibraryTrialCue[] = [{ at: 0.3, kind: 'goal', x: 5, urgency: 0.6 }, { at: 2.4, kind: 'wave', target: [5, 1.4, 2] }]
    const a = run({ seconds: 8, cues, seed: 7 })
    const b = run({ seconds: 8, cues, seed: 7 })
    expect(JSON.stringify(b)).toBe(JSON.stringify(a))
  })
})

/** Forward kinematics of a solved rig pose: each present bone's joint, in model units. */
function positions(rig: ReturnType<typeof buildLibraryRig>, pose: RigPose): Partial<Record<LibraryBone, Vec3>> {
  const position: Partial<Record<LibraryBone, Vec3>> = { hips: pose.hips }
  for (const bone of rig.bones) {
    const parent = rig.parent[bone]
    if (!parent)
      continue
    const offset = rotate(pose.rotations[parent]!, [rig.rest[bone]![0] - rig.rest[parent]![0], rig.rest[bone]![1] - rig.rest[parent]![1], rig.rest[bone]![2] - rig.rest[parent]![2]])
    position[bone] = [position[parent]![0] + offset[0], position[parent]![1] + offset[1], position[parent]![2] + offset[2]]
  }
  return position
}

describe('rig solver', () => {
  /** The reference body at rest, then the same body with longer shins, arms hanging in an A pose and a higher toe joint. */
  function restOf(shin: number, armDrop: number, toeHeight = 0.02) {
    const world = solveWorld([0, REST_HIPS_HEIGHT, 0], {})
    const joints = { ...world.position }
    for (const side of ['left', 'right'] as const) {
      const sign = side === 'left' ? 1 : -1
      joints[`${side}Foot`] = [joints[`${side}Foot`][0], joints[`${side}LowerLeg`][1] - shin, 0]
      joints[`${side}Toes`] = [joints[`${side}Foot`][0], joints[`${side}Foot`][1] - 0.06, 0.13]
      const shoulder = joints[`${side}UpperArm`]
      const along = (length: number): Vec3 => [sign * length * Math.cos(armDrop), -length * Math.sin(armDrop), 0]
      joints[`${side}LowerArm`] = [shoulder[0] + along(0.28)[0], shoulder[1] + along(0.28)[1], 0]
      joints[`${side}Hand`] = [shoulder[0] + along(0.53)[0], shoulder[1] + along(0.53)[1], 0]
    }
    const lift = joints.leftToes[1] - toeHeight
    for (const bone of Object.keys(joints) as (keyof typeof joints)[])
      joints[bone] = [joints[bone][0], joints[bone][1] - lift, joints[bone][2]]
    return { joints }
  }

  it.each([[0.5, 0], [0.6, 0.7]])('keeps planted pivots on the ground on a rig with shin %s and arm drop %s', (shin, armDrop) => {
    const rig = buildLibraryRig(restOf(shin, armDrop))
    if (!rig.travel.available)
      throw new Error(`expected a rig that walks, got ${rig.travel.reason}`)
    const pivots = heldPivots(rig)
    const solver = createRigSolver(rig)
    // A walk out, a wave, a pivot stop for a goal behind her, a turn on the spot and the walk back.
    const frames = run({ seconds: 12, cues: [{ at: 0.2, kind: 'goal', x: 4, urgency: 0.5 }, { at: 2, kind: 'wave', target: [4, 1.4, 2] }, { at: 3.6, kind: 'goal', x: 0, urgency: 0.5 }] })
    let worst = 0
    const held: Record<Foot, { id: number, pivot: string, point: Vec3 } | null> = { left: null, right: null }
    for (const frame of frames) {
      const { pose, report } = solver.solve(frame.pose, DT)
      // Forward kinematics of the solved rig, with each pivot measured where the rig's own foot puts it.
      const position = positions(rig, pose)
      for (const foot of ['left', 'right'] as const) {
        const contact = frame.pose.contacts[foot]
        expect(report.reach[foot]).toBeLessThan(0.01)
        if (!contact) {
          held[foot] = null
          continue
        }
        const pivot = contact.pivot === 'ball' ? 'ball' : 'heel'
        const at = rotate(pose.rotations[`${foot}Foot`]!, pivots[foot][pivot].offset)
        const point: Vec3 = [position[`${foot}Foot`]![0] + at[0], position[`${foot}Foot`]![1] + at[1], position[`${foot}Foot`]![2] + at[2]]
        const same = held[foot] && held[foot]!.id === contact.id && held[foot]!.pivot === pivot
        if (!same)
          held[foot] = { id: contact.id, pivot, point }
        worst = Math.max(worst, Math.hypot(point[0] - held[foot]!.point[0], point[2] - held[foot]!.point[2]) / rig.legLength, Math.abs(point[1] - pivots[foot][pivot].height) / rig.legLength)
      }
    }
    expect(worst).toBeLessThan(0.005)
  })

  it.each([[0.5, 0.02, 60], [0.55, 0.04, 60], [0.55, 0.04, 144]])('keeps every foot on or above the ground through walks, stops and turns on a rig with shin %s and toe joint %s high at %s Hz', (shin, toeHeight, hz) => {
    const rig = buildLibraryRig(restOf(shin, 0, toeHeight))
    if (!rig.travel.available)
      throw new Error(`expected a rig that walks, got ${rig.travel.reason}`)
    const { pivots } = rig.travel
    const solver = createRigSolver(rig)
    const frames = run({ dt: 1 / hz, seconds: 12, cues: [{ at: 0.2, kind: 'goal', x: 4, urgency: 0.5 }, { at: 3.6, kind: 'goal', x: 0, urgency: 0.5 }, { at: 8, kind: 'goal', x: 0.6, urgency: 0.6 }] })
    let lowest = Infinity
    for (const frame of frames) {
      const { pose } = solver.solve(frame.pose, 1 / hz)
      const position = positions(rig, pose)
      for (const foot of ['left', 'right'] as const) {
        const ankle = position[`${foot}Foot`]!
        const toes = position[`${foot}Toes`]!
        const at = (from: Vec3, rotation: Quat, offset: Vec3) => from[1] + rotate(rotation, offset)[1]
        // Heel and ball under the foot, and the sole of the toes under their joint and a toe length ahead of it.
        lowest = Math.min(
          lowest,
          at(ankle, pose.rotations[`${foot}Foot`]!, pivots[foot].heel),
          at(ankle, pose.rotations[`${foot}Foot`]!, pivots[foot].ball),
          at(toes, pose.rotations[`${foot}Toes`]!, [0, -toeHeight, 0]),
          at(toes, pose.rotations[`${foot}Toes`]!, [0, -toeHeight, 0.05]),
        )
      }
    }
    expect(lowest / rig.legLength).toBeGreaterThan(-1e-3)
  })

  it('plants a foot where it already stands at the heading it stands at, and holds it there until it lifts', () => {
    const rig = buildLibraryRig(referenceRest())
    if (!rig.travel.available)
      throw new Error(`expected a rig that walks, got ${rig.travel.reason}`)
    const pivots = heldPivots(rig)
    const pivotOf = (pose: RigPose, foot: Foot, pivot: 'heel' | 'ball'): Vec3 => {
      const position = positions(rig, pose)
      const at = rotate(pose.rotations[`${foot}Foot`]!, pivots[foot][pivot].offset)
      return [position[`${foot}Foot`]![0] + at[0], 0, position[`${foot}Foot`]![2] + at[2]]
    }
    // She stands with each foot turned 40° off the track's heading about its heel, as Natural leaves her after turning
    // to the viewer, and then sets off.
    const frames = run({ seconds: 3, cues: [{ at: 0.2, kind: 'goal', x: 4, urgency: 0.5 }] })
    const track = createRigSolver(rig).solve(frames[0]!.pose, DT).pose
    const seeds: Record<Foot, FootPoints> = { left: { heel: [0, 0, 0], ball: [0, 0, 0] }, right: { heel: [0, 0, 0], ball: [0, 0, 0] } }
    for (const [foot, turn] of [['left', 40], ['right', -40]] as const) {
      const heel = pivotOf(track, foot, 'heel')
      const along = rotate(yawQuat((turn * Math.PI) / 180), [pivotOf(track, foot, 'ball')[0] - heel[0], 0, pivotOf(track, foot, 'ball')[2] - heel[2]])
      seeds[foot] = { heel, ball: [heel[0] + along[0], 0, heel[2] + along[2]] }
    }
    const solver = createRigSolver(rig)
    solver.plant(seeds)
    const first: Record<Foot, number | null> = { left: frames[0]!.pose.contacts.left?.id ?? null, right: frames[0]!.pose.contacts.right?.id ?? null }
    let worst = 0
    let held = 0
    for (const frame of frames) {
      const { pose } = solver.solve(frame.pose, DT)
      for (const foot of ['left', 'right'] as const) {
        const contact = frame.pose.contacts[foot]
        if (!contact || contact.id !== first[foot])
          continue
        held++
        // A flat foot holds its heel and so its ball; one rolled onto its ball holds that ball.
        for (const pivot of contact.pivot === 'ball' ? ['ball'] as const : ['heel', 'ball'] as const) {
          const at = pivotOf(pose, foot, pivot)
          worst = Math.max(worst, Math.hypot(at[0] - seeds[foot][pivot][0], at[2] - seeds[foot][pivot][2]) / rig.legLength)
        }
      }
    }
    expect(held).toBeGreaterThan(20)
    expect(worst).toBeLessThan(0.005)
  })

  it.each([-0.3, 0.3])('stands a foot planted mid-step %f legs along from the track at the track\'s own pitch, on its place', (along) => {
    // A walk that takes her while a foot still steps in plants it far from where the track stands it. Its pitch was fitted
    // to the track's ankle, a stride away, so the takeover's first frame turned the foot by up to 12 degrees.
    const rig = buildLibraryRig(referenceRest())
    const pivots = heldPivots(rig)
    const frame = run({ seconds: DT, cues: [] })[0]!
    const track = createRigSolver(rig).solve(frame.pose, DT).pose
    // The track rolls the foot 10 degrees back on its heel.
    frame.pose.rotations.leftFoot = multiply(frame.pose.rotations.leftFoot!, fromEulerDegrees([-10, 0, 0]))
    frame.pose.contacts.left = { ...frame.pose.contacts.left!, pivot: 'heel' }
    const at = (pivot: 'heel' | 'ball'): Vec3 => {
      const ankle = positions(rig, track).leftFoot!
      const offset = rotate(track.rotations.leftFoot!, pivots.left[pivot].offset)
      return [ankle[0] + offset[0], 0, ankle[2] + offset[2] + along * rig.legLength]
    }
    const stand = () => {
      const solver = createRigSolver(rig)
      solver.plant({ left: { heel: at('heel'), ball: at('ball'), midStep: true } })
      const { pose } = solver.solve(frame.pose, DT)
      const heel = rotate(pose.rotations.leftFoot!, pivots.left.heel.offset)
      const place = positions(rig, pose).leftFoot![2] + heel[2]
      return { pitch: Math.asin(rotate(pose.rotations.leftFoot!, [0, 0, 1])[1]) * 180 / Math.PI, off: (place - at('heel')[2]) / rig.legLength }
    }
    const { pitch, off } = stand()
    expect(pitch).toBeCloseTo(10, 2)
    expect(off).toBeCloseTo(0, 6)
  })

  it.each([[[3]], [[-3]], [[-3, 3]]])('holds a foot planted where it stands on its ball by that ball until the track sets its heel down, the track pitching it %j°', (tilts) => {
    // Taken from a stance on the balls of her feet, a foot the track stands flat but rocks toe-up was held by its heel, so
    // its toe joint rose and slid on the first frames the library held it (0.055 and 0.023 units on the stage fixture).
    const rig = buildLibraryRig(restOf(0.5, 0, 0.04))
    if (!rig.travel.available)
      throw new Error(`expected a rig that walks, got ${rig.travel.reason}`)
    const pivots = heldPivots(rig)
    const pivotOf = (pose: RigPose, foot: Foot, pivot: 'heel' | 'ball'): Vec3 => {
      const position = positions(rig, pose)
      const at = rotate(pose.rotations[`${foot}Foot`]!, pivots[foot][pivot].offset)
      return [position[`${foot}Foot`]![0] + at[0], position[`${foot}Foot`]![1] + at[1], position[`${foot}Foot`]![2] + at[2]]
    }
    // The track stands both feet flat, pitched toe-up (positive) or toe-down, frame by frame in turn, for its first sixth
    // of a second. A toe-down frame raises the heel off the ground, so it must not settle a foot the next frame tips up.
    const frames = run({ seconds: 2, cues: [{ at: 0, kind: 'goal', x: 4, urgency: 0.5 }] })
    for (const [n, frame] of frames.slice(0, 10).entries()) {
      for (const foot of ['left', 'right'] as const)
        frame.pose.rotations[`${foot}Foot`] = multiply(frame.pose.rotations[`${foot}Foot`]!, fromEulerDegrees([-tilts[n % tilts.length]!, 0, 0]))
    }
    // She stands where the untilted track stands her.
    const seeds: Partial<Record<Foot, FootPoints>> = {}
    const track = createRigSolver(rig).solve(run({ seconds: DT, cues: [] })[0]!.pose, DT).pose
    for (const foot of ['left', 'right'] as const)
      seeds[foot] = { heel: pivotOf(track, foot, 'heel'), ball: pivotOf(track, foot, 'ball'), onBall: true }
    const solver = createRigSolver(rig)
    solver.plant(seeds)
    const first: Record<Foot, number | null> = { left: frames[0]!.pose.contacts.left?.id ?? null, right: frames[0]!.pose.contacts.right?.id ?? null }
    let moved = 0
    let lowest = Infinity
    const settled = new Set<Foot>()
    for (const frame of frames) {
      const { pose, report } = solver.solve(frame.pose, DT)
      for (const foot of ['left', 'right'] as const) {
        const contact = frame.pose.contacts[foot]
        if (!contact || contact.id !== first[foot])
          continue
        const joint = pivotOf(pose, foot, 'ball')
        moved = Math.max(moved, Math.hypot(joint[0] - seeds[foot]!.ball[0], joint[1] - seeds[foot]!.ball[1], joint[2] - seeds[foot]!.ball[2]) / rig.legLength)
        lowest = Math.min(lowest, pivotOf(pose, foot, 'heel')[1] / rig.legLength)
        if (contact.pivot !== 'ball' && report.anchors[foot]?.pivot !== 'ball')
          settled.add(foot)
      }
    }
    // Each toe joint stays where it stood, the heel never sinks, and each foot hands over to its heel once the track
    // stands it flat.
    expect(moved).toBeLessThan(0.002)
    expect(lowest).toBeGreaterThan(-1e-3)
    expect([...settled].sort()).toEqual(['left', 'right'])
  })

  /** The reference body's rest with some bones taken away, or moved, to stand in for an untuned import. */
  type Joints = Partial<Record<LibraryBone, Vec3>>

  function referenceRest(change: (joints: Joints) => void = () => {}): LibraryRigRest {
    const joints: Joints = { ...solveWorld([0, REST_HIPS_HEIGHT, 0], {}).position }
    change(joints)
    return { joints }
  }

  function lower(joints: Joints, by: number) {
    for (const bone of Object.keys(joints) as LibraryBone[])
      joints[bone] = [joints[bone]![0], joints[bone]![1] - by, joints[bone]![2]]
  }

  it.each([
    ['a missing shin', (j: Joints) => delete j.leftLowerLeg, { reason: 'missing-leg-bones', bones: ['leftLowerLeg'] }],
    ['a collapsed knee', (j: Joints) => { j.rightLowerLeg = j.rightFoot }, { reason: 'collapsed-leg', side: 'right' }],
    ['legs of different lengths', (j: Joints) => { j.leftFoot = [j.leftFoot![0], j.leftFoot![1] + 0.3, j.leftFoot![2]] }, { reason: 'uneven-legs' }],
    ['feet below the origin', (j: Joints) => lower(j, 0.2), { reason: 'feet-off-floor', side: 'left' }],
  ])('withholds travel from a rig with %s and still poses it standing', (_name, change, block) => {
    const rig = buildLibraryRig(referenceRest(change))
    expect(rig.travel).toEqual({ available: false, ...block })
    expect(rig.legLength).toBeGreaterThan(0)
    const solved = createRigSolver(rig).solve(restingLibraryPose(), DT)
    expect(solved.report.anchors).toEqual({ left: null, right: null })
    expect(solved.pose.hips[1]).toBeCloseTo(rig.rest.hips![1], 6)
  })

  it('walks the untouched reference body', () => {
    expect(buildLibraryRig(referenceRest()).travel.available).toBe(true)
  })

  it('spreads a missing chest turn along the trunk and keeps the neck where the library put it', () => {
    const full = buildLibraryRig(referenceRest())
    const gapped = buildLibraryRig(referenceRest(j => delete j.chest))
    expect(gapped.missing).toContain('chest')
    const bow = fromEulerDegrees([30, 0, 0])
    const pose = { ...restingLibraryPose(), rotations: { spine: bow, chest: bow, upperChest: IDENTITY } }
    const a = createRigSolver(full).solve(pose, DT).pose.rotations
    const b = createRigSolver(gapped).solve(pose, DT).pose.rotations
    // The bone above the gap points as on the full rig; the spine below it takes half of the chest's 30 degrees.
    expect(angleBetween(b.upperChest!, a.upperChest!)).toBeLessThan(1e-6)
    expect(angleBetween(b.spine!, multiply(a.spine!, fromEulerDegrees([15, 0, 0])))).toBeLessThan(1e-6)
  })
})
