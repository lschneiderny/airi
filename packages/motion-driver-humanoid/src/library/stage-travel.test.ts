import type { LibraryBone, MotionLibrary, Vec3 } from '@proj-airi/motion-library'

import type { BodyDirectorInput } from '../director'

import { LIBRARY_BONES, loadMotionLibrary, multiply, REST_HIPS_HEIGHT, rotate, solveWorld } from '@proj-airi/motion-library'
import { beforeAll, describe, expect, it } from 'vitest'

import { decideBody, initialBodyDirectorMemory, NO_BODY_REFRACTORY, NO_WORLD_BODY_INPUT } from '../director'
import { yawQuat } from './math'
import { createLibraryPerformer } from './performer'
import { buildLibraryRig, createRigSolver } from './rig'
import { createStageTravel, stageGoalDepth } from './stage-travel'

let library: MotionLibrary

beforeAll(async () => {
  library = await loadMotionLibrary()
})

const DT = 1 / 60

/** The reference body at twice its size, so model units and leg lengths differ. */
function bigRig() {
  const joints: Partial<Record<LibraryBone, Vec3>> = {}
  for (const [bone, at] of Object.entries(solveWorld([0, REST_HIPS_HEIGHT, 0], {}).position) as [LibraryBone, Vec3][])
    joints[bone] = [at[0] * 2, at[1] * 2, at[2] * 2]
  return buildLibraryRig({ joints })
}

describe('stage travel', () => {
  it('walks to a goal in model units, then turns to face the viewer and rests', () => {
    const rig = bigRig()
    const travel = createStageTravel({ library, rig, seed: 1, start: { x: 0, yaw: Math.PI / 2 } })
    const goalX = 4 * rig.legLength
    const modes = new Set<string>()
    let last
    for (let index = 0; index < 900; index++) {
      last = travel.step(DT, { act: null }, { goal: index < 480 ? { x: goalX, urgency: 0.5 } : null, facing: 0 })
      modes.add(last.mode)
    }
    expect(modes).toEqual(new Set(['idle', 'starting', 'walking', 'stopping', 'turning']))
    expect(last!.mode).toBe('idle')
    expect(Math.abs(last!.root.x - goalX)).toBeLessThan(0.3 * rig.legLength)
    expect(Math.abs(last!.root.yaw)).toBeLessThan((20 * Math.PI) / 180)
    expect(travel.root).toEqual(last!.root)
  })

  it('keeps her eyes and head on an unchanged goal ahead through the stop, at any distance', () => {
    const rig = buildLibraryRig({ joints: solveWorld([0, REST_HIPS_HEIGHT, 0], {}).position })
    const L = rig.legLength
    for (const side of [1, -1]) {
      for (const hz of [30, 60]) {
        for (const span of [0.25, 1.5, 2.4, 4.6, 6, 8]) {
          const name = `${side * span} L at ${hz} Hz`
          const travel = createStageTravel({ library, rig, seed: 1, start: { x: 0, yaw: side * Math.PI / 2 } })
          let arrived = false
          let worst = 0
          for (let index = 0; index < 40 * hz && !arrived; index++) {
            const frame = travel.step(1 / hz, { act: null }, { goal: { x: side * span * L, urgency: 0.6 }, facing: 0 })
            arrived = frame.performer.events.some(event => event.kind === 'arrive')
            const { eyes, head, leading } = frame.performer.attention
            expect(leading, `${name}, frame ${index}`).toBe(false)
            worst = Math.max(worst, Math.abs(eyes.yaw), Math.abs(head.yaw))
          }
          expect(arrived, name).toBe(true)
          expect(worst * 180 / Math.PI, name).toBeLessThan(2)
        }
      }
    }
  })

  it('acknowledges a reversal home with the eyes on the first update, however near home she still is', () => {
    const rig = buildLibraryRig({ joints: solveWorld([0, REST_HIPS_HEIGHT, 0], {}).position })
    const L = rig.legLength
    for (const side of [1, -1]) {
      for (const hz of [30, 60]) {
        const dt = 1 / hz
        const travel = createStageTravel({ library, rig, seed: 1, start: { x: 0, yaw: side * Math.PI / 2 } })
        let goal = side * 6 * L
        let cue: number | null = null
        let arrived = false
        let index = 0
        for (; index < 10 * hz && !arrived; index++) {
          const frame = travel.step(dt, { act: null }, { goal: { x: goal, urgency: 0.6 }, facing: 0 })
          if (cue === index) {
            const { leading, eyes } = frame.performer.attention
            expect(leading, `side ${side}, ${hz} Hz`).toBe(true)
            expect(Math.abs(eyes.yaw), `side ${side}, ${hz} Hz`).toBeGreaterThan(0.01)
          }
          if (cue === null && side * frame.root.x / L > 0.35) {
            goal = 0
            cue = index + 1
          }
          arrived = cue !== null && frame.performer.events.some(event => event.kind === 'arrive')
        }
        expect(cue, `side ${side}, ${hz} Hz`).not.toBeNull()
        expect(arrived, `side ${side}, ${hz} Hz`).toBe(true)
      }
    }
  })

  it('gives no lead to a new goal behind her within arrival tolerance, which asks for no travel', () => {
    const rig = buildLibraryRig({ joints: solveWorld([0, REST_HIPS_HEIGHT, 0], {}).position })
    const L = rig.legLength
    for (const side of [1, -1]) {
      const travel = createStageTravel({ library, rig, seed: 1, start: { x: 0, yaw: side * Math.PI / 2 } })
      for (let index = 0; index < 120; index++) {
        const frame = travel.step(DT, { act: null }, { goal: { x: -side * 0.1 * L, urgency: 0.6 }, facing: 0 })
        expect(frame.performer.attention.leading, `side ${side}, frame ${index}`).toBe(false)
      }
    }
  })

  it('brakes onto a goal without running on past it faster than a hand-off sample counts as a step back', () => {
    // The hand-off gate samples her root every 95 to 125 ms at no fixed phase, and counts a step away from the goal as a
    // step back: past the goal, the rest of a stop counts. Its limit is 0.05 model units, 0.0053 leg on the 9.4-unit
    // MMD rig it checks. The short stop once ran its last hundredth of a leg out in a burst and sampled 0.0062.
    const rig = buildLibraryRig({ joints: solveWorld([0, REST_HIPS_HEIGHT, 0], {}).position })
    const L = rig.legLength
    for (const span of [1.5, 11, -9]) {
      const home = 2.5 * L
      const travel = createStageTravel({ library, rig, seed: 1, start: { x: home, yaw: 0 } })
      const xs: number[] = []
      const goals: number[] = []
      const braking: boolean[] = []
      for (const goal of [home + span * L, home]) {
        let arrived = false
        let stopped = false
        let rested = 0
        for (let index = 0; index < 1800 && rested < 90; index++) {
          // As the director: the stage loses its goal once she arrives, so she turns to face the viewer.
          const frame = travel.step(DT, { act: null }, { goal: arrived ? null : { x: goal, urgency: 0.6 }, facing: 0 })
          arrived ||= frame.performer.events.some(event => event.kind === 'arrive')
          stopped ||= frame.mode === 'stopping'
          rested = arrived && frame.mode === 'idle' ? rested + 1 : 0
          xs.push(frame.root.x / L)
          goals.push(goal / L)
          braking.push(stopped)
        }
        expect(arrived).toBe(true)
      }
      let worst = 0
      for (let period = 95; period <= 125; period += 5) {
        const every = period / 1000 / DT
        for (let offset = 0; offset < every; offset += 0.25) {
          let previous = xs[0]!
          for (let at = offset; at < xs.length; at += every) {
            const index = Math.floor(at)
            if (braking[index])
              worst = Math.max(worst, -(xs[index]! - previous) * (Math.sign(goals[index]! - previous) || 1))
            previous = xs[index]!
          }
        }
      }
      expect(worst, `span ${span}`).toBeLessThan(0.05 / 9.4)
    }
  })

  it('keeps a stride she chose for a goal while her depth, which the goal follows, changes under it', () => {
    // A start turned away from the goal: the walk out curves, so her depth changes by more than a goal change mid-stride.
    const rig = buildLibraryRig({ joints: solveWorld([0, REST_HIPS_HEIGHT, 0], {}).position })
    const travel = createStageTravel({ library, rig, seed: 1, start: { x: 0, yaw: (-55 * Math.PI) / 180 } })
    const redirects: string[] = []
    let arrived = false
    for (let index = 0; index < 600 && !arrived; index++) {
      const frame = travel.step(DT, { act: null }, { goal: { x: 5 * rig.legLength, urgency: 0.75 }, facing: 0 })
      for (const event of frame.performer.events) {
        arrived ||= event.kind === 'arrive'
        if (event.kind === 'travel-choice' && event.phase > 0)
          redirects.push(`${index}: ${event.from} -> ${event.chosen}`)
      }
    }
    expect(arrived).toBe(true)
    expect(redirects).toEqual([])
  })

  it('plays out the settle of a stop that leaves her goal a short step ahead', () => {
    // Turned a little off the line, she brakes short of a goal that stays on it and steps on once she has settled.
    const rig = buildLibraryRig({ joints: solveWorld([0, REST_HIPS_HEIGHT, 0], {}).position })
    const travel = createStageTravel({ library, rig, seed: 2, start: { x: 0, z: 0.2 * rig.legLength, yaw: 0.2 } })
    const choices = Array.from({ length: 300 }, () => travel.step(DT, { act: null }, { goal: { x: -1.6 * rig.legLength, urgency: 0.75 }, facing: 0 }))
      .flatMap(frame => frame.performer.events.flatMap(event => event.kind === 'travel-choice' ? [event] : []))
    const stop = choices.findIndex(choice => choice.chosen.startsWith('walk-stop-'))
    expect(stop).toBeGreaterThan(-1)
    expect(choices[stop + 1]!.time - choices[stop]!.time).toBeCloseTo(1.1, 6)
  })

  it('lands on a goal that moves while she turns toward it, then turns to the facing asked without leaving it', () => {
    const rig = bigRig()
    for (const facing of [Math.PI / 4, -Math.PI / 4, (3 * Math.PI) / 4]) {
      const travel = createStageTravel({ library, rig, seed: 1, start: { x: 0, yaw: 0 } })
      let goal: number | null = -0.86 * rig.legLength
      let mode = ''
      let faced: number | null = null
      for (let index = 0; index < 720; index++) {
        // The goal moves nearer as she turns toward it, as an approach to a chat that has just opened.
        if (index === 18)
          goal = -0.25 * rig.legLength
        const frame = travel.step(DT, { act: null }, { goal: goal === null ? null : { x: goal, urgency: 0.5 }, facing })
        if (frame.performer.events.some(event => event.kind === 'arrive'))
          goal = null
        if (mode === 'turning' && frame.mode === 'idle')
          faced = frame.root.x
        mode = frame.mode
      }
      expect(Math.abs(faced! / rig.legLength + 0.25)).toBeLessThan(0.02)
      expect(Math.abs(travel.root.yaw - facing)).toBeLessThan((10 * Math.PI) / 180)
    }
  })

  it('takes the root out of the pose exactly: root and pose together make the solver world pose', () => {
    const rig = bigRig()
    const travel = createStageTravel({ library, rig, seed: 3 })
    // The same performer and solver, stepped alongside, give the world pose.
    const performer = createLibraryPerformer({ library, seed: 3, start: { x: 0, z: 0, yaw: 0, restPhase: 0 } })
    const solver = createRigSolver(rig)
    for (let index = 0; index < 240; index++) {
      const z = stageGoalDepth(travel.root, -3 * rig.legLength, rig.legLength) / rig.legLength
      const frame = travel.step(DT, { act: null }, { goal: { x: -3 * rig.legLength, urgency: 0.5 }, facing: null })
      const world = solver.solve(performer.step(DT, { goal: { x: -3, z, urgency: 0.5 }, act: null }).pose, DT).pose
      const turn = yawQuat(frame.root.yaw)
      const hips = rotate(turn, [frame.pose.hips[0], 0, frame.pose.hips[2]])
      expect(hips[0] + frame.root.x).toBeCloseTo(world.hips[0], 6)
      expect(hips[2] + frame.root.z).toBeCloseTo(world.hips[2], 6)
      expect(frame.pose.hips[1]).toBeCloseTo(world.hips[1], 6)
      for (const bone of LIBRARY_BONES) {
        const rotation = world.rotations[bone]
        if (rotation)
          multiply(turn, frame.pose.rotations[bone]!).forEach((value, axis) => expect(value).toBeCloseTo(rotation[axis]!, 9))
      }
    }
  })

  it('gives a stage goal her own depth near the ground line, and leads her back toward it, no steeper than 10°, beyond', () => {
    const leg = 10
    expect(stageGoalDepth({ x: 0, z: 2 }, 30, leg)).toBe(2)
    expect(stageGoalDepth({ x: 0, z: -2.5 }, -30, leg)).toBe(-2.5)
    // 3 units past the band, with room to come all the way back within 10°.
    expect(stageGoalDepth({ x: 0, z: 5.5 }, 30, leg)).toBeCloseTo(2.5, 9)
    expect(stageGoalDepth({ x: 0, z: -5.5 }, -30, leg)).toBeCloseTo(-2.5, 9)
    // A short walk comes back only as far as 10° allows.
    expect(stageGoalDepth({ x: 4, z: 5.5 }, 5, leg)).toBeCloseTo(5.5 - Math.tan((10 * Math.PI) / 180), 9)
  })

  it('places her somewhere new and holds a rig that cannot walk where it stands', () => {
    const rig = bigRig()
    const travel = createStageTravel({ library, rig, seed: 1 })
    travel.place(5, 0.3)
    expect(travel.root).toEqual({ x: 5, z: 0, yaw: 0.3 })
    const frame = travel.step(DT, { act: null }, { goal: null, facing: null })
    expect(frame.root.x).toBeCloseTo(5, 1)

    const lame = buildLibraryRig({ joints: { ...Object.fromEntries(Object.entries(solveWorld([0, REST_HIPS_HEIGHT, 0], {}).position)), leftLowerLeg: undefined } })
    expect(lame.travel.available).toBe(false)
    const still = createStageTravel({ library, rig: lame, seed: 1 })
    for (let index = 0; index < 120; index++)
      expect(still.step(DT, { act: null }, { goal: { x: 4, urgency: 0.5 }, facing: null }).mode).toBe('idle')
  })
})

describe('stage travel under the director', () => {
  /** What a stage host hands the director each update besides the root and the mode it feeds back. */
  function stageInput(nowMs: number, legLength: number, patch: Partial<BodyDirectorInput>): BodyDirectorInput {
    return {
      ...NO_WORLD_BODY_INPUT,
      nowMs,
      performance: { mode: 'idle' },
      away: false,
      slots: { sit: false, sleep: false },
      attend: { untilMs: null, touchSeq: 0, chatSeq: 0, chatOpenSeq: 0 },
      actionRequest: null,
      actionFeedback: null,
      refractory: NO_BODY_REFRACTORY,
      dragging: false,
      idle: { settled: false, asleep: false },
      ground: { minX: -20 * legLength, maxX: 20 * legLength },
      legLength,
      seed: 1,
      // The tolerance both renderers pass for matched travel: a quarter of a leg.
      arrivalTolerance: 0.25 * legLength,
      ...patch,
    }
  }

  /**
   * Plays the director and stage travel together at 60 Hz, feeding the stage root and locomotion mode back as a host
   * does, until the director holds no goal. Returns the updates it took, or null when a goal is still held at `limit`.
   */
  function settle(travel: ReturnType<typeof createStageTravel>, patch: (update: number) => Partial<BodyDirectorInput>, limit: number) {
    let memory = initialBodyDirectorMemory
    let mode: BodyDirectorInput['locomotionMode'] = 'idle'
    const startX = travel.root.x
    let moved = 0
    for (let update = 0; update < limit; update++) {
      const decision = decideBody(stageInput(update * 1000 / 60, travel.legLength, { rootX: travel.root.x, locomotionMode: mode, ...patch(update) }), memory)
      memory = decision.memory
      const { goalX, urgency, arriveFacing } = decision.intent.locomotion
      if (goalX === null && update > 0)
        return { updates: update, moved }
      const frame = travel.step(DT, { act: null }, { goal: goalX === null ? null : { x: goalX, urgency }, facing: arriveFacing })
      mode = frame.mode
      moved = Math.max(moved, Math.abs(frame.root.x - startX))
    }
    return null
  }

  it('walks the short way home it once stood still for, from either side and facing away, and settles there', () => {
    // From a quarter of a leg and a little more, facing away from home, a single Go home once left her resting with
    // the goal held: no step reached the matcher's arrival, yet the director's quarter of a leg was not met either.
    const rig = bigRig()
    for (const side of [1, -1]) {
      const travel = createStageTravel({ library, rig, seed: 1, start: { x: side * 0.26 * rig.legLength, yaw: side * Math.PI / 2 } })
      const settled = settle(travel, update => ({ toolRequest: update === 0 ? { seq: 1, kind: 'go-home' } : null }), 600)
      expect(settled).not.toBeNull()
      expect(settled!.moved).toBeGreaterThan(0.1 * rig.legLength)
      expect(Math.abs(travel.root.x)).toBeLessThanOrEqual(0.25 * rig.legLength)
    }
  })

  it('catches up with a cursor a short way off from either side, long before attention lapses', () => {
    const rig = bigRig()
    for (const side of [1, -1]) {
      const travel = createStageTravel({ library, rig, seed: 1, start: { x: side * 0.26 * rig.legLength, yaw: side * Math.PI / 2 } })
      // The cursor stands a leg beyond home, so the chase ends a leg short of it: at home, a quarter of a leg away.
      const settled = settle(travel, () => ({ attend: { untilMs: 12_000, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 }, cursorOnStage: true, cursorX: -side * rig.legLength }), 600)
      expect(settled).not.toBeNull()
      expect(Math.abs(travel.root.x)).toBeLessThanOrEqual(0.25 * rig.legLength)
    }
  })

  it('settles after a walk turns back on itself and after a short walk the other way', () => {
    const rig = bigRig()
    const legs = rig.legLength
    const travel = createStageTravel({ library, rig, seed: 2, start: { x: 0, yaw: 0 } })
    // Two legs out, then back home a second and a half in, while she walks.
    const reversed = settle(travel, update => ({ debugGoal: update < 90 ? { seq: 1, x: 2 * legs, urgency: 0.5 } : { seq: 2, x: 0, urgency: 0.5 } }), 1200)
    expect(reversed).not.toBeNull()
    expect(Math.abs(travel.root.x)).toBeLessThanOrEqual(0.25 * legs)
    // Then a third of a leg the other way from where she stands.
    const goal = travel.root.x - 0.3 * legs
    const short = settle(travel, () => ({ debugGoal: { seq: 3, x: goal, urgency: 0.5 } }), 600)
    expect(short).not.toBeNull()
    expect(Math.abs(travel.root.x - goal)).toBeLessThanOrEqual(0.25 * legs)
  })
})
