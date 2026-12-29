import type { PerformanceMode } from '@proj-airi/stage-shared/performance-state'

import type { BodyIntent } from '../types'
import type { BodyActionRequest, BodyDirectorReport, BodyRefractory } from './index'

import { describe, expect, it } from 'vitest'

import { urgencySpeedShare } from '../locomotion'
import { createRandomStream } from '../random'
import { STROLL_URGENCY, WALK_URGENCY } from '../types'
import {
  decideBody,
  GOAL_MIN_DWELL_MS,
  GOAL_URGENCY,
  initialBodyDirectorMemory,
  LOOK_OVERRIDE_MS,
  NO_BODY_REFRACTORY,
  NO_WORLD_BODY_INPUT,
  PENDING_GOAL_TTL_MS,
  RETURN_HOME_DELAY_MS,
  STAND_SETTLE_MS,
  STEP_ONTO_CURSOR_MIN_LEGS,
  VISIT_SHARE,
  VISIT_STOP_LEGS,
} from './index'

type DirectorInput = Parameters<typeof decideBody>[0]

/** Natural's long idle states: settled in after a long idle, asleep while the user is away. */
const SETTLED = { settled: true, asleep: false }
const ASLEEP = { settled: false, asleep: true }

/**
 * Refractory lengths the character mind stamps, in milliseconds. The director reads only the times its input carries,
 * so these are the mind's values only to keep the scripts familiar.
 */
const ACTION_MS = 15_000
const DANCE_MS = 60_000
const GESTURE_MS = 4_000
const MOVE_TOOL_MS = 60_000
const LOOK_TOOL_MS = 15_000

/** The mind's refractories on the director clock, as the host stamps them into the input. */
function refractory(patch: Partial<BodyRefractory>): BodyRefractory {
  return { ...NO_BODY_REFRACTORY, ...patch }
}

function input(overrides: Partial<DirectorInput> = {}): DirectorInput {
  return {
    nowMs: 0,
    away: false,
    performance: {
      mode: 'idle',
    },
    slots: { sit: true, sleep: true },
    ground: null,
    rootX: 0,
    restX: null,
    homeX: 0,
    locomotionMode: 'idle',
    clipOwnsRoot: false,
    speaking: false,
    roamMode: 'stay',
    attend: { untilMs: null, touchSeq: 0, chatSeq: 0, chatOpenSeq: 0 },
    chat: null,

    actionRequest: null,
    actionFeedback: null,
    refractory: NO_BODY_REFRACTORY,
    dragging: false,
    cursorX: null,
    cursorOnStage: false,
    toolRequest: null,
    debugGoal: null,
    legLength: 1,
    seed: 1,
    idle: { settled: false, asleep: false },
    wander: null,
    ...overrides,
  }
}

function performance(
  mode: PerformanceMode = 'idle',
): DirectorInput['performance'] {
  return { mode }
}

function decide(
  frame: DirectorInput,
  memory = initialBodyDirectorMemory,
): { intent: BodyIntent, memory: typeof initialBodyDirectorMemory, reports: BodyDirectorReport[] } {
  return decideBody(frame, memory)
}

describe('body director', () => {
  it('sits when Natural has settled her in, however long the idle, and stands when she is no longer settled', () => {
    const started = decide(input({ nowMs: 0 }))
    const longIdle = decide(input({ nowMs: 300_000 }), started.memory)
    const settled = decide(input({ nowMs: 300_001, idle: SETTLED }), longIdle.memory)
    const up = decide(input({ nowMs: 304_000 }), settled.memory)

    expect(longIdle.intent.stance).toBe('stand')
    expect(settled.intent).toMatchObject({ stance: 'sit', rest: 'none' })
    expect(up.intent.stance).toBe('stand')
  })

  it('rests and dozes procedurally when Natural settles her in or she sleeps and the model has no clip for it', () => {
    const noClips = { slots: { sit: false, sleep: false } }
    const resting = decide(input({ nowMs: 0, idle: SETTLED, ...noClips }))
    const dozing = decide(input({ nowMs: 4_000, idle: ASLEEP, away: true, performance: performance('idle'), ...noClips }), resting.memory)
    const awake = decide(input({ nowMs: 8_000, ...noClips }), dozing.memory)

    expect(resting.intent).toMatchObject({ stance: 'stand', rest: 'rest' })
    expect(dozing.intent).toMatchObject({ stance: 'stand', rest: 'doze' })
    expect(awake.intent).toMatchObject({ stance: 'stand', rest: 'none' })
  })

  it('neither rests nor dozes while she talks, walks, is away from home or performs a full clip', () => {
    const rest = (overrides: Partial<DirectorInput>) => decide(world({ slots: { sit: false, sleep: false }, idle: SETTLED, ...overrides })).intent.rest
    const doze = (overrides: Partial<DirectorInput>) => decide(world({ slots: { sit: false, sleep: false }, idle: ASLEEP, ...overrides })).intent.rest

    expect(rest({})).toBe('rest')
    expect(rest({ performance: performance('talking') })).toBe('none')
    expect(rest({ locomotionMode: 'walking' })).toBe('none')
    expect(rest({ rootX: 5 })).toBe('none')
    expect(rest({ actionRequest: { seq: 1, clipId: 'dance', kind: 'dance', layer: 'full', loop: false, durationMs: 30_000, source: 'tool' } })).toBe('none')
    expect(doze({})).toBe('doze')
    expect(doze({ rootX: 5 })).toBe('none')
  })

  it('stands on every talking frame', () => {
    const result = decide(input({ performance: performance('talking') }))

    expect(result.intent.stance).toBe('stand')
  })

  it('sleeps when Natural is asleep and the sleep slot is present, and not merely because the user is away', () => {
    const prior = decide(input({ nowMs: 0 }))
    const away = decide(input({ nowMs: 3_000, away: true, performance: performance('idle') }), prior.memory)
    const asleep = decide(input({ nowMs: 3_000, away: true, performance: performance('idle'), idle: ASLEEP }), prior.memory)

    expect(away.intent.stance).toBe('stand')
    expect(asleep.intent).toMatchObject({ stance: 'sleep', rest: 'none' })
  })

  it('enforces the minimum dwell between stance changes', () => {
    const started = decide(input({ nowMs: 0 }))
    const sitting = decide(input({ nowMs: 120_000, idle: SETTLED }), started.memory)
    const beforeDwell = decide(input({
      nowMs: 122_999,
      away: true,
      performance: performance('idle'),
      idle: ASLEEP,
    }), sitting.memory)
    const afterDwell = decide(input({
      nowMs: 123_000,
      away: true,
      performance: performance('idle'),
      idle: ASLEEP,
    }), beforeDwell.memory)

    expect(sitting.intent.stance).toBe('sit')
    expect(beforeDwell.intent.stance).toBe('sit')
    expect(afterDwell.intent.stance).toBe('sleep')
  })

  it('returns to standing when talking starts after stance dwell', () => {
    const started = decide(input({ nowMs: 0 }))
    const sitting = decide(input({ nowMs: 120_000, idle: SETTLED }), started.memory)
    const talking = decide(input({
      nowMs: 123_000,
      performance: performance('talking'),
    }), sitting.memory)

    expect(sitting.intent.stance).toBe('sit')
    expect(talking.intent.stance).toBe('stand')
  })

  it('clamps a backwards clock to the latest observed time', () => {
    const started = decide(input({ nowMs: 0 }))
    const sitting = decide(input({ nowMs: 120_000, idle: SETTLED }), started.memory)
    const backwards = decide(input({ nowMs: 119_000, idle: SETTLED }), sitting.memory)

    expect(backwards.memory.nowMs).toBe(120_000)
    expect(backwards.intent.stance).toBe('sit')
  })

  it('keeps time stable when nowMs is NaN', () => {
    const atTime = decide(input({ nowMs: 7_000 }))
    const invalidTime = decide(input({ nowMs: Number.NaN }), atTime.memory)

    expect(invalidTime.memory.nowMs).toBe(7_000)
  })
})

const stage = { minX: -20, maxX: 20 }

/** An open chat at `x` that she stands one leg short of, on the side of a home at 0. */
function chatAt(x: number): NonNullable<DirectorInput['chat']> {
  return { x, standX: x - Math.sign(x) }
}

function world(overrides: Partial<DirectorInput> = {}): DirectorInput {
  return input({ ground: stage, ...overrides })
}

function run(frames: DirectorInput[], memory = initialBodyDirectorMemory) {
  let current = memory
  let last = decide(frames[0], current)
  current = last.memory
  for (const frame of frames.slice(1)) {
    last = decide(frame, current)
    current = last.memory
  }
  return last
}

describe('body director home, goals, roam and tools', () => {
  it('reports a stay intent and keeps the stance logic when there is no world', () => {
    const stay = decide(input({ homeX: 2, attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 }, chat: chatAt(6) }))
    const started = decide(input({ nowMs: 0, rootX: 9 }))
    const sitting = decide(input({ nowMs: 120_000, rootX: 9, idle: SETTLED }), started.memory)

    expect(stay.intent.locomotion).toEqual({ homeX: 2, goalX: null, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'stay' })
    expect(sitting.intent.stance).toBe('sit')
  })

  const blockers: Array<[string, Partial<DirectorInput>]> = [
    ['speaking', { speaking: true }],
    ['the clip owning the root', { clipOwnsRoot: true }],
    ['talking mode', { performance: performance('talking') }],
  ]
  it('keeps the legacy six-field input on the old stance behaviour when spread with the no-world constant', () => {
    const legacy = (nowMs: number, mode: PerformanceMode = 'idle', away = false, idle = { settled: false, asleep: false }): DirectorInput => ({
      nowMs,
      performance: performance(mode),
      away,
      slots: { sit: true, sleep: true },
      ...NO_WORLD_BODY_INPUT,
      attend: { untilMs: null, touchSeq: 0, chatSeq: 0, chatOpenSeq: 0 },

      actionRequest: null,
      actionFeedback: null,
      refractory: NO_BODY_REFRACTORY,
      dragging: false,
      idle,
    })
    const started = decide(legacy(0))
    const sitting = decide(legacy(120_000, 'idle', false, SETTLED), started.memory)
    const sleeping = decide(legacy(123_000, 'idle', true, ASLEEP), sitting.memory)
    const talking = decide(legacy(126_000, 'talking'), sleeping.memory)

    expect([started, sitting, sleeping, talking].map(result => result.intent.stance)).toEqual(['stand', 'sit', 'sleep', 'stand'])
    expect(talking.intent.locomotion).toEqual({ homeX: 0, goalX: null, urgency: WALK_URGENCY, arriveFacing: 0, reason: 'stay' })
    expect(talking.intent.look).toBeNull()
  })

  it.each(blockers)('holds a goal as pending while %s blocks it', (_name, blocked) => {
    const held = decide(world({ attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 }, chat: chatAt(6), ...blocked }))

    expect(held.intent.locomotion.goalX).toBeNull()
    expect(held.memory.pendingGoal).toMatchObject({ reason: 'approach-chat', requestedAtMs: 0 })
  })

  it('issues a pending goal when the gate opens inside the time to live', () => {
    const held = decide(world({ attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 }, chat: chatAt(6), speaking: true }))
    const issued = decide(world({ nowMs: 10_000, attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 }, chat: chatAt(6) }), held.memory)

    expect(issued.intent.locomotion).toMatchObject({ goalX: 5, reason: 'approach-chat' })
    expect(issued.memory.pendingGoal).toBeNull()
  })

  it('drops a pending goal once the time to live has passed', () => {
    const blocked = world({ attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 }, chat: chatAt(6), speaking: true })
    const first = decide(blocked)
    const held = decide({ ...blocked, nowMs: PENDING_GOAL_TTL_MS - 1 }, first.memory)
    const dropped = decide(world({ nowMs: PENDING_GOAL_TTL_MS, attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 }, chat: chatAt(6) }), held.memory)

    expect(held.memory.pendingGoal).not.toBeNull()
    expect(dropped.intent.locomotion.goalX).toBeNull()
    expect(dropped.memory.pendingGoal).toBeNull()
  })

  it('keeps only the latest blocked request as the pending goal', () => {
    const chat = decide(world({ attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 }, chat: chatAt(6), speaking: true }))
    const debug = decide(world({ nowMs: 1_000, speaking: true, debugGoal: { seq: 1, x: -4, urgency: STROLL_URGENCY } }), chat.memory)
    const issued = decide(world({ nowMs: 2_000 }), debug.memory)

    expect(issued.intent.locomotion).toMatchObject({ goalX: -4, reason: 'debug', urgency: STROLL_URGENCY })
  })

  it('replaces a goal in progress at once when the user asks again', () => {
    const first = decide(world({ debugGoal: { seq: 1, x: 4, urgency: WALK_URGENCY } }))
    const redirected = decide(world({ nowMs: 500, rootX: 1, locomotionMode: 'walking', debugGoal: { seq: 2, x: -4, urgency: WALK_URGENCY } }), first.memory)

    expect(redirected.intent.locomotion).toMatchObject({ goalX: -4, reason: 'debug' })
    expect(redirected.memory.pendingGoal).toBeNull()
  })

  it('keeps the user\'s walk against a chase in the window open at the request and in a newer one', () => {
    const base = { attend: { untilMs: 60_000, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 }, cursorOnStage: true, cursorX: 0 }
    const asked = decide(world({ ...base, nowMs: 1_000, debugGoal: { seq: 1, x: 8, urgency: WALK_URGENCY } }))
    const walking = decide(world({ ...base, nowMs: 1_000 + GOAL_MIN_DWELL_MS, rootX: 5, locomotionMode: 'walking' }), asked.memory)
    const newAttend = decide(world({ ...base, attend: { ...base.attend, untilMs: 70_000, touchSeq: 2 }, nowMs: 2_000 + GOAL_MIN_DWELL_MS, rootX: 6, locomotionMode: 'walking' }), walking.memory)

    expect(walking.intent.locomotion).toMatchObject({ goalX: 8, reason: 'debug' })
    expect(newAttend.intent.locomotion).toMatchObject({ goalX: 8, reason: 'debug' })
  })

  it('keeps no hurry once she stands at the goal she hurried to', () => {
    const hurried = decide(world({ debugGoal: { seq: 1, x: 4, urgency: 1 } }))
    const arrived = decide(world({ nowMs: 5_000, rootX: 4, locomotionMode: 'idle' }), hurried.memory)

    expect(hurried.intent.locomotion).toMatchObject({ goalX: 4, urgency: 1 })
    expect(arrived.intent.locomotion).toMatchObject({ goalX: null, urgency: WALK_URGENCY })
  })

  it('clamps a debug goal to the ground and tags it debug', () => {
    const result = decide(world({ debugGoal: { seq: 1, x: 50, urgency: STROLL_URGENCY } }))

    expect(result.intent.locomotion).toMatchObject({ goalX: 20, reason: 'debug', urgency: STROLL_URGENCY })
    expect(result.memory.lastDebugSeq).toBe(1)
  })

  it('applies the talking gate to a debug goal and issues it afterwards', () => {
    const talking = decide(world({ performance: performance('talking'), debugGoal: { seq: 1, x: 4, urgency: WALK_URGENCY } }))
    const idle = decide(world({ nowMs: 1_000, debugGoal: { seq: 1, x: 4, urgency: WALK_URGENCY } }), talking.memory)

    expect(talking.intent.locomotion.goalX).toBeNull()
    expect(talking.memory.pendingGoal).toMatchObject({ reason: 'debug' })
    expect(idle.intent.locomotion).toMatchObject({ goalX: 4, reason: 'debug' })
  })

  it('approaches the spot the host measured beside the chat, facing the chat side', () => {
    const right = decide(world({ attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 }, chat: chatAt(6) }))
    const left = decide(world({ attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 }, chat: chatAt(-6) }))
    const clamped = decide(world({ attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 }, chat: chatAt(30) }))

    // A chat that unfolds draws her a little slower than a walk (plan walk-style 2.5; it walked at 0.6 before).
    expect(right.intent.locomotion).toEqual({ homeX: 0, goalX: 5, urgency: 0.5, arriveFacing: Math.PI / 4, reason: 'approach-chat' })
    expect(left.intent.locomotion).toMatchObject({ goalX: -5, arriveFacing: -Math.PI / 4 })
    expect(clamped.intent.locomotion.goalX).toBe(20)
    expect(right.intent.facingYaw).toBe(0)
  })

  it('records the interaction sequence it has seen', () => {
    const result = decide(world({ attend: { untilMs: null, touchSeq: 3, chatSeq: 0, chatOpenSeq: 0 } }))

    expect(result.memory.lastTouchSeq).toBe(3)
  })

  it('chases while the attend window is open, through its last millisecond, and not after it', () => {
    const base = { attend: { untilMs: null, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 }, cursorOnStage: true, cursorX: 8 }
    const results = [
      decide(world({ ...base, nowMs: 5_000, attend: { untilMs: 5_000, touchSeq: 0, chatSeq: 0, chatOpenSeq: 0 } })),
      decide(world({ ...base, nowMs: 5_001, attend: { untilMs: 5_000, touchSeq: 0, chatSeq: 0, chatOpenSeq: 0 } })),
      decide(world({ ...base, nowMs: 5_000, attend: { untilMs: null, touchSeq: 0, chatSeq: 0, chatOpenSeq: 0 } })),
    ]

    expect(results.map(result => result.intent.locomotion.reason)).toEqual(['approach-cursor', 'stay', 'stay'])
  })

  it('chases the cursor to one leg length short of it inside the attend window', () => {
    const result = decide(world({ nowMs: 1_000, attend: { untilMs: 60_000, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 }, cursorOnStage: true, cursorX: 8 }))

    // A chase hurries (plan walk-style 2.5; it walked at 0.6 before).
    expect(result.intent.locomotion).toMatchObject({ goalX: 7, urgency: 0.75, reason: 'approach-cursor', arriveFacing: 0 })
    expect(result.intent.locomotion.step).toBeUndefined()
  })

  it('does not chase outside the window, off stage, when close, or without a cursor', () => {
    const base = { attend: { untilMs: 60_000, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 }, cursorOnStage: true, cursorX: 8 }
    const results = [
      decide(world({ ...base, nowMs: 60_001 })),
      decide(world({ ...base, nowMs: 1_000, cursorOnStage: false })),
      decide(world({ ...base, nowMs: 1_000, cursorX: 1 })),
      decide(world({ ...base, nowMs: 1_000, cursorX: null })),
      decide(world({ ...base, nowMs: 1_000, attend: { untilMs: null, touchSeq: 0, chatSeq: 0, chatOpenSeq: 0 } })),
    ]

    expect(results.map(result => result.intent.locomotion.goalX)).toEqual([null, null, null, null, null])
  })

  it('re-issues a chase goal at most once per minimum dwell', () => {
    const base = { attend: { untilMs: 60_000, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 }, cursorOnStage: true }
    const first = decide(world({ ...base, nowMs: 1_000, cursorX: 8 }))
    const early = decide(world({ ...base, nowMs: 2_000, cursorX: 12 }), first.memory)
    const later = decide(world({ ...base, nowMs: 1_000 + GOAL_MIN_DWELL_MS, cursorX: 12 }), early.memory)

    expect(early.intent.locomotion.goalX).toBe(7)
    expect(later.intent.locomotion.goalX).toBe(11)
  })

  it('ends a chase goal before the goal dwell once her rest point reaches a cursor within one leg', () => {
    const base = { attend: { untilMs: 60_000, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 }, cursorOnStage: true }
    const first = decide(world({ ...base, nowMs: 1_000, cursorX: 8 }))
    const walking = { ...base, rootX: 3, locomotionMode: 'walking' as const, cursorX: 3.5 }
    const short = decide(world({ ...walking, nowMs: 2_000, restX: 3.49 }), first.memory)
    const reached = decide(world({ ...walking, nowMs: 2_008, restX: 3.5 }), short.memory)
    const behind = decide(world({ ...walking, nowMs: 2_000, restX: 3.4, cursorX: 2.9 }), first.memory)

    expect(2_008 - 1_000).toBeLessThan(GOAL_MIN_DWELL_MS)
    expect(short.intent.locomotion).toMatchObject({ goalX: 7, reason: 'approach-cursor' })
    expect(reached.intent.locomotion).toMatchObject({ goalX: null, reason: 'stay' })
    expect(behind.intent.locomotion).toMatchObject({ goalX: null, reason: 'stay' })
    expect(short.memory.cursorStepPending).toBe(false)
    expect(reached.memory.cursorStepPending).toBe(true)
  })

  it('walks on a chase that has not set off until her rest point reaches a cursor ahead, and ends it for one under her', () => {
    const base = { attend: { untilMs: 60_000, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 }, cursorOnStage: true }
    const first = decide(world({ ...base, nowMs: 1_000, cursorX: 8 }))
    const ahead = decide(world({ ...base, nowMs: 1_100, locomotionMode: 'starting', restX: 0, cursorX: 0.5 }), first.memory)
    const under = decide(world({ ...base, nowMs: 1_100, locomotionMode: 'starting', restX: 0, cursorX: 0 }), first.memory)

    expect(ahead.intent.locomotion).toMatchObject({ goalX: 7, reason: 'approach-cursor' })
    expect(under.intent.locomotion).toMatchObject({ goalX: null, reason: 'stay' })
  })

  it('issues no chase while the cursor stays within one leg', () => {
    const base = { attend: { untilMs: 60_000, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 }, cursorOnStage: true, rootX: 3 }
    const frames = [0, 1_000, 4_000, 8_000].map(nowMs => world({ ...base, nowMs, cursorX: 3.8 }))

    expect(run(frames).intent.locomotion.goalX).toBeNull()
  })

  describe('one corrective step after a chase', () => {
    const base = { attend: { untilMs: 60_000, touchSeq: 0, chatSeq: 0, chatOpenSeq: 0 }, cursorOnStage: true, cursorX: 3, rootX: 3.4 }
    const armed = { ...initialBodyDirectorMemory, nowMs: 2_000, goalSinceMs: 1_000, cursorStepPending: true }

    it('waits for rest, then strolls onto the cursor before the old goal dwell and never arms another step', () => {
      const stopping = decide(world({ ...base, nowMs: 2_100, locomotionMode: 'stopping' }), armed)
      const step = decide(world({ ...base, nowMs: 2_200 }), stopping.memory)
      const walking = decide(world({ ...base, nowMs: 2_300, rootX: 3.2, restX: 3.1, locomotionMode: 'walking' }), step.memory)
      const arrived = decide(world({ ...base, nowMs: 2_400, rootX: 3.1, restX: 3, locomotionMode: 'walking' }), walking.memory)
      const rested = decide(world({ ...base, nowMs: 2_500, rootX: 3.2 }), arrived.memory)

      expect(stopping.intent.locomotion.goalX).toBeNull()
      expect(stopping.memory.cursorStepPending).toBe(true)
      expect(step.intent.locomotion).toMatchObject({ goalX: 3, urgency: STROLL_URGENCY, reason: 'approach-cursor' })
      expect(step.intent.locomotion.step).toBe('sidestep')
      expect(step.memory.cursorStepPending).toBe(false)
      expect(walking.intent.locomotion.goalX).toBe(3)
      expect(walking.intent.locomotion.step).toBe('sidestep')
      expect(arrived.intent.locomotion.goalX).toBeNull()
      expect(arrived.memory.cursorStepPending).toBe(false)
      expect(rested.intent.locomotion.goalX).toBeNull()
    })

    it('clamps the step to the nearest reachable zone', () => {
      const result = decide(world({ ...base, nowMs: 2_100, rootX: 3.8, cursorX: 4.2, reach: [{ minX: 0, maxX: 4 }, { minX: 6, maxX: 10 }] }), armed)

      expect(result.intent.locomotion.goalX).toBe(4)
    })

    it.each([0, STEP_ONTO_CURSOR_MIN_LEGS])('spends the correction when resting within %s legs', (cursorX) => {
      const result = decide(world({ ...base, nowMs: 2_100, rootX: 0, cursorX }), armed)
      const later = decide(world({ ...base, nowMs: 2_200, rootX: 0, cursorX: 0.4 }), result.memory)

      expect(result.intent.locomotion.goalX).toBeNull()
      expect(result.memory.cursorStepPending).toBe(false)
      expect(later.intent.locomotion.goalX).toBeNull()
    })

    it.each([
      { attend: { untilMs: 2_099, touchSeq: 0, chatSeq: 0, chatOpenSeq: 0 } },
      { attend: { untilMs: null, touchSeq: 0, chatSeq: 0, chatOpenSeq: 0 } },
      { cursorOnStage: false },
      { cursorX: null },
    ])('cancels the correction when the cursor or attend window is unavailable: %j', (overrides) => {
      const result = decide(world({ ...base, ...overrides, nowMs: 2_100, locomotionMode: 'stopping' }), armed)
      const later = decide(world({ ...base, nowMs: 2_200 }), result.memory)

      expect(result.intent.locomotion.goalX).toBeNull()
      expect(result.memory.cursorStepPending).toBe(false)
      expect(later.intent.locomotion.goalX).toBeNull()
    })

    it('lets a new goal consume the correction instead', () => {
      const result = decide(world({ ...base, nowMs: 2_100, debugGoal: { seq: 1, x: 8, urgency: WALK_URGENCY } }), armed)

      expect(result.intent.locomotion).toMatchObject({ goalX: 8, reason: 'debug' })
      expect(result.memory.cursorStepPending).toBe(false)
    })

    it('cancels the correction when the cursor leaves reach, even if she cannot start a new chase yet', () => {
      const result = decide(world({ ...base, nowMs: 2_100, cursorX: 5, speaking: true }), armed)
      const later = decide(world({ ...base, nowMs: 2_200 }), result.memory)

      expect(result.intent.locomotion.goalX).toBeNull()
      expect(result.memory.cursorStepPending).toBe(false)
      expect(later.intent.locomotion.goalX).toBeNull()
    })

    it('holds the correction behind the same speaking gate as a chase', () => {
      const blocked = decide(world({ ...base, nowMs: 2_100, speaking: true }), armed)
      const open = decide(world({ ...base, nowMs: 2_200 }), blocked.memory)

      expect(blocked.intent.locomotion.goalX).toBeNull()
      expect(blocked.memory.cursorStepPending).toBe(true)
      expect(open.intent.locomotion).toMatchObject({ goalX: 3, urgency: STROLL_URGENCY })
    })
  })

  it('returns home slowly after the return-home delay with no reason', () => {
    const started = decide(world({ rootX: 5 }))
    const early = decide(world({ nowMs: RETURN_HOME_DELAY_MS - 1, rootX: 5 }), started.memory)
    const due = decide(world({ nowMs: RETURN_HOME_DELAY_MS, rootX: 5 }), early.memory)
    const home = run([world({ rootX: 0.05 }), world({ nowMs: RETURN_HOME_DELAY_MS, rootX: 0.05 })])

    expect(early.intent.locomotion.goalX).toBeNull()
    expect(due.intent.locomotion).toMatchObject({ goalX: 0, urgency: STROLL_URGENCY, reason: 'return-home', arriveFacing: 0 })
    expect(home.intent.locomotion.goalX).toBeNull()
  })

  it('walks a seeded wander at least three legs away when Natural asks for one in roam mode, and answers it', () => {
    const frames = (seed: number) => {
      const roaming = { roamMode: 'roam' as const, seed, slots: { sit: false, sleep: false } }
      const before = decide(world({ ...roaming, nowMs: 2_000_000 }))
      const due = decide(world({ ...roaming, nowMs: 2_001_000, wander: { seq: 1, pick: 0.9, lingerSeconds: 60 } }), before.memory)
      return { before, due }
    }
    const a = frames(7)
    const b = frames(7)
    const goalX = a.due.intent.locomotion.goalX as number

    expect(a.before.intent.locomotion.goalX).toBeNull()
    // A wander ambles below a stroll (plan walk-style 2.5; it strolled at 0.3 before).
    expect(a.due.intent.locomotion).toMatchObject({ urgency: 0.2, reason: 'wander', arriveFacing: 0 })
    expect(Math.abs(goalX)).toBeGreaterThanOrEqual(3)
    expect(Math.abs(goalX)).toBeLessThanOrEqual(20)
    expect(a.due.memory).toMatchObject({ pendingWander: null, wanderAnswer: { seq: 1, accepted: true } })
    expect(b.due).toEqual(a.due)
  })

  it('wanders at the default height on a 1440 DIP work area, where three legs fit on neither side of home', () => {
    // Measured on the real surface (task-16-chisa-4.json): standard Chisa at 560 DIP, root at home.
    const ground = { minX: 5.87, maxX: 44.41 }
    const homeX = 19.13
    const legLength = 9.7
    const frame = (nowMs: number) => world({ nowMs, ground, rootX: homeX, homeX, legLength, roamMode: 'roam', seed: 7, slots: { sit: false, sleep: false } })
    const started = decide(frame(0))
    const due = decide({ ...frame(1_000), wander: { seq: 1, pick: 0.9, lingerSeconds: 60 } }, started.memory)
    const goalX = due.intent.locomotion.goalX as number

    expect(due.intent.locomotion).toMatchObject({ urgency: 0.2, reason: 'wander' })
    expect(goalX).toBeGreaterThanOrEqual(ground.minX)
    expect(goalX).toBeLessThanOrEqual(ground.maxX)
    expect(Math.abs(goalX - homeX)).toBeGreaterThanOrEqual(legLength)
  })

  it('refuses an asked wander when neither side of her has one leg length of ground', () => {
    const frame = (nowMs: number) => world({ nowMs, ground: { minX: 0, maxX: 15 }, rootX: 7.5, homeX: 7.5, legLength: 9.7, roamMode: 'roam', seed: 7, slots: { sit: false, sleep: false } })
    const started = decide(frame(0))
    const due = decide({ ...frame(1_000), wander: { seq: 1, pick: 0.9, lingerSeconds: 60 } }, started.memory)

    expect(due.intent.locomotion.goalX).toBeNull()
    expect(due.memory).toMatchObject({ pendingWander: null, wanderAnswer: { seq: 1, accepted: false } })
  })

  it('refuses an asked wander in stay mode, holds one until she may walk, and spends it after the pending time', () => {
    const stay = run([world({ seed: 7 }), world({ nowMs: 2_000_000, seed: 7, wander: { seq: 1, pick: 0.9, lingerSeconds: 60 } })])
    const roaming = { roamMode: 'roam' as const, seed: 7, wander: { seq: 1, pick: 0.9, lingerSeconds: 60 } }
    const thinking = decide(world({ ...roaming, performance: performance('thinking') }))
    const free = decide(world({ ...roaming, nowMs: 5_000 }), thinking.memory)
    const spent = decide(world({ ...roaming, nowMs: PENDING_GOAL_TTL_MS, performance: performance('thinking') }), thinking.memory)

    expect(stay.intent.locomotion.goalX).toBeNull()
    expect(stay.memory.wanderAnswer).toEqual({ seq: 1, accepted: false })
    expect(thinking.intent.locomotion.goalX).toBeNull()
    expect(thinking.memory.pendingWander).toEqual({ seq: 1, pick: 0.9, lingerSeconds: 60, sinceMs: 0 })
    expect(free.intent.locomotion.reason).toBe('wander')
    expect(spent.memory).toMatchObject({ pendingWander: null, wanderAnswer: { seq: 1, accepted: false } })
  })

  it('accepts come-here toward the chat and go-home toward home', () => {
    const come = decide(world({ chat: chatAt(6), toolRequest: { seq: 1, kind: 'come-here' } }))
    const home = decide(world({ rootX: 8, homeX: 1, toolRequest: { seq: 1, kind: 'go-home' } }))

    expect(come.intent.locomotion).toMatchObject({ goalX: 5, reason: 'tool', urgency: WALK_URGENCY, arriveFacing: 0 })
    expect(come.memory).toMatchObject({ lastToolSeq: 1, toolRefused: false })
    expect(come.reports).toEqual([{ kind: 'tool-accepted', tool: 'come-here' }])
    expect(home.reports).toEqual([{ kind: 'tool-accepted', tool: 'go-home' }])
    expect(home.intent.locomotion).toMatchObject({ goalX: 1, reason: 'tool', urgency: WALK_URGENCY })
  })

  it('refuses a second movement tool inside the shared refractory once her walk has ended, and accepts it after', () => {
    const moving = refractory({ moveToolUntilMs: MOVE_TOOL_MS })
    const first = decide(world({ chat: chatAt(6), toolRequest: { seq: 1, kind: 'come-here' } }))
    const arrived = decide(world({ nowMs: 8_000, rootX: 5, chat: chatAt(6), refractory: moving }), first.memory)
    const refused = decide(world({ nowMs: 9_000, rootX: 5, chat: chatAt(6), refractory: moving, toolRequest: { seq: 2, kind: 'go-home' } }), arrived.memory)
    const accepted = decide(world({ nowMs: MOVE_TOOL_MS, rootX: 5, chat: chatAt(6), refractory: moving, toolRequest: { seq: 3, kind: 'go-home' } }), refused.memory)

    expect(arrived.memory.goalEnd).toMatchObject({ outcome: 'arrived', reason: 'tool' })
    expect(refused.memory).toMatchObject({ lastToolSeq: 2, toolRefused: true, toolRetryAfterMs: MOVE_TOOL_MS - 9_000 })
    expect(refused.reports).toEqual([])
    expect(refused.intent.locomotion.goalX).toBeNull()
    expect(accepted.memory.toolRefused).toBe(false)
    expect(accepted.intent.locomotion.goalX).toBe(0)
  })

  describe('a fresh explicit destination during the user\'s walk', () => {
    const moving = refractory({ moveToolUntilMs: MOVE_TOOL_MS })
    const comeHere = (overrides: Partial<DirectorInput> = {}) => decide(world({ rootX: 0, chat: chatAt(8), toolRequest: { seq: 1, kind: 'come-here' }, ...overrides }))
    const goHome = (overrides: Partial<DirectorInput> = {}) => decide(world({ rootX: 7, homeX: 0, chat: chatAt(8), toolRequest: { seq: 1, kind: 'go-home' }, ...overrides }))

    it.each([
      ['Go home during Come here', comeHere, { kind: 'go-home' as const, rootX: 3, goalX: 0 }],
      ['Come here during Go home', goHome, { kind: 'come-here' as const, rootX: 4, goalX: 7 }],
    ])('%s replaces the walk inside the move refractory, and the mind re-arms it', (_name, start, next) => {
      const first = start()
      const replaced = decide(world({ nowMs: 2_000, rootX: next.rootX, locomotionMode: 'walking', chat: chatAt(8), refractory: moving, toolRequest: { seq: 2, kind: next.kind } }), first.memory)

      expect(replaced.memory).toMatchObject({ lastToolSeq: 2, toolRefused: false, toolRefusalReason: null })
      expect(replaced.reports).toEqual([{ kind: 'tool-accepted', tool: next.kind }])
      expect(replaced.intent.locomotion).toMatchObject({ goalX: next.goalX, reason: 'tool' })
      expect(replaced.memory.goalEnd).toMatchObject({ outcome: 'replaced', reason: 'tool' })
    })

    it('refuses the same request again, and one whose destination lies within arrival tolerance of her goal', () => {
      const first = comeHere()
      const repeated = decide(world({ nowMs: 2_000, rootX: 3, locomotionMode: 'walking', chat: chatAt(8), refractory: moving, toolRequest: { seq: 2, kind: 'come-here' } }), first.memory)
      // Her home lies where the chat would stand her: Go home names the walk she is already on.
      const sameSpot = decide(world({ nowMs: 3_000, rootX: 4, homeX: 7.1, locomotionMode: 'walking', chat: chatAt(8), refractory: moving, toolRequest: { seq: 3, kind: 'go-home' } }), repeated.memory)

      for (const refused of [repeated, sameSpot]) {
        expect(refused.memory).toMatchObject({ toolRefused: true, toolRefusalReason: 'refractory' })
        expect(refused.reports).toEqual([])
        expect(refused.intent.locomotion).toMatchObject({ goalX: 7, reason: 'tool' })
      }
    })

    it('keeps the refractory for a walk she chose herself, after Stop walking, and after a drag', () => {
      const chase = decide(world({ cursorX: 10, cursorOnStage: true, attend: { untilMs: 60_000, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 } }))
      const duringChase = decide(world({ nowMs: 1_000, rootX: 2, locomotionMode: 'walking', cursorX: 10, cursorOnStage: true, attend: { untilMs: 60_000, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 }, refractory: moving, toolRequest: { seq: 2, kind: 'go-home' } }), chase.memory)
      const first = comeHere()
      const stopped = decide(world({ nowMs: 1_000, rootX: 2, locomotionMode: 'walking', chat: chatAt(8), refractory: moving, stopWalkingSeq: 1 }), first.memory)
      const afterStop = decide(world({ nowMs: 2_000, rootX: 2.2, chat: chatAt(8), refractory: moving, stopWalkingSeq: 1, toolRequest: { seq: 2, kind: 'go-home' } }), stopped.memory)
      const dragged = decide(world({ nowMs: 1_000, rootX: 2, chat: chatAt(8), refractory: moving, dragging: true }), first.memory)
      const afterDrag = decide(world({ nowMs: 2_000, rootX: 2, chat: chatAt(8), refractory: moving, dragEnd: { seq: 1, cursorX: 2 }, toolRequest: { seq: 2, kind: 'go-home' } }), dragged.memory)

      expect(chase.intent.locomotion.reason).toBe('approach-cursor')
      for (const refused of [duringChase, afterStop, afterDrag])
        expect(refused.memory).toMatchObject({ toolRefused: true, toolRefusalReason: 'refractory' })
      expect(afterStop.intent.locomotion.goalX).toBeNull()
      expect(afterDrag.intent.locomotion.goalX).toBeNull()
    })

    it('replaces the walk at once while she talks, as she already walks', () => {
      const first = comeHere()
      const replaced = decide(world({ nowMs: 2_000, rootX: 3, locomotionMode: 'walking', speaking: true, performance: performance('talking'), chat: chatAt(8), refractory: moving, toolRequest: { seq: 2, kind: 'go-home' } }), first.memory)

      expect(replaced.intent.locomotion).toMatchObject({ goalX: 0, reason: 'tool' })
      expect(replaced.memory.pendingGoal).toBeNull()
    })

    it('holds a request from rest while she talks, and walks it once she stops', () => {
      const talking = { speaking: true, performance: performance('talking'), chat: chatAt(8) }
      const held = decide(world({ ...talking, toolRequest: { seq: 1, kind: 'come-here' } }))
      const walked = decide(world({ nowMs: 1_000, chat: chatAt(8), refractory: moving, toolRequest: { seq: 1, kind: 'come-here' } }), held.memory)

      expect(held.memory).toMatchObject({ toolRefused: false, pendingGoal: { x: 7, reason: 'tool' } })
      expect(held.intent.locomotion.goalX).toBeNull()
      expect(walked.intent.locomotion).toMatchObject({ goalX: 7, reason: 'tool' })
    })

    it('refuses a replacement on the update a held walk ages out, but not when the clip that held it ends there', () => {
      const talking = { speaking: true, performance: performance('talking'), chat: chatAt(8) }
      const held = decide(world({ ...talking, toolRequest: { seq: 1, kind: 'come-here' } }))
      const aged = decide(world({ ...talking, nowMs: PENDING_GOAL_TTL_MS, refractory: moving, toolRequest: { seq: 2, kind: 'go-home' } }), held.memory)
      const first = comeHere()
      const bowing = decide(world({ nowMs: 500, rootX: 1, locomotionMode: 'walking', chat: chatAt(8), refractory: moving, actionRequest: action(1) }), first.memory)
      const home = decide(world({ nowMs: 1_000, rootX: 1, chat: chatAt(8), refractory: moving, actionRequest: action(1), toolRequest: { seq: 2, kind: 'go-home' } }), bowing.memory)
      const ended = decide(world({ nowMs: 1_000 + PENDING_GOAL_TTL_MS, rootX: 1, chat: chatAt(8), refractory: moving, actionRequest: action(1), actionFeedback: { seq: 1, state: 'finished' }, toolRequest: { seq: 3, kind: 'come-here' } }), home.memory)

      expect(held.memory.pendingGoal).toMatchObject({ x: 7, reason: 'tool' })
      expect(aged.memory).toMatchObject({ toolRefused: true, toolRefusalReason: 'refractory', pendingGoal: null })
      expect(aged.reports).toEqual([])
      expect(home.memory.pendingGoal).toMatchObject({ x: 0, reason: 'tool' })
      expect(ended.memory.toolRefused).toBe(false)
      expect(ended.intent.locomotion).toMatchObject({ goalX: 7, reason: 'tool' })
    })

    it('judges each request against the newest one while a closed gate holds it, so a return to the first walk wins too', () => {
      const first = comeHere()
      // A full-body clip that started before the walk was asked for holds every request; her goal stays the first.
      const bowing = decide(world({ nowMs: 500, rootX: 1, locomotionMode: 'walking', chat: chatAt(8), refractory: moving, actionRequest: action(1) }), first.memory)
      const home = decide(world({ nowMs: 1_000, rootX: 1, chat: chatAt(8), refractory: moving, actionRequest: action(1), toolRequest: { seq: 2, kind: 'go-home' } }), bowing.memory)
      const back = decide(world({ nowMs: 1_500, rootX: 1, chat: chatAt(8), refractory: moving, actionRequest: action(1), toolRequest: { seq: 3, kind: 'come-here' } }), home.memory)
      const again = decide(world({ nowMs: 2_000, rootX: 1, chat: chatAt(8), refractory: moving, actionRequest: action(1), toolRequest: { seq: 4, kind: 'come-here' } }), back.memory)
      const released = decide(world({ nowMs: 3_000, rootX: 1, chat: chatAt(8), refractory: moving, actionRequest: action(1), actionFeedback: { seq: 1, state: 'finished' } }), again.memory)

      expect(home.memory).toMatchObject({ toolRefused: false, pendingGoal: { x: 0, reason: 'tool' } })
      expect(home.reports).toContainEqual({ kind: 'tool-accepted', tool: 'go-home' })
      expect(back.memory).toMatchObject({ toolRefused: false, pendingGoal: { x: 7, reason: 'tool' } })
      expect(again.memory).toMatchObject({ toolRefused: true, toolRefusalReason: 'refractory', pendingGoal: { x: 7 } })
      expect(released.intent.locomotion).toMatchObject({ goalX: 7, reason: 'tool' })
    })

    it('judges a request against the replacement a clip that owns her root holds, not the walk it replaces', () => {
      const first = comeHere()
      const owned = { rootX: 3, locomotionMode: 'walking' as const, clipOwnsRoot: true, chat: chatAt(8), refractory: moving }
      const home = decide(world({ nowMs: 1_000, ...owned, toolRequest: { seq: 2, kind: 'go-home' } }), first.memory)
      const back = decide(world({ nowMs: 1_500, ...owned, toolRequest: { seq: 3, kind: 'come-here' } }), home.memory)
      const released = decide(world({ nowMs: 2_000, rootX: 3, locomotionMode: 'walking', chat: chatAt(8), refractory: moving }), back.memory)

      expect(home.intent.locomotion.goalX).toBe(7)
      expect(home.memory).toMatchObject({ toolRefused: false, pendingGoal: { x: 0, reason: 'tool' } })
      expect(home.reports).toContainEqual({ kind: 'tool-accepted', tool: 'go-home' })
      expect(back.memory).toMatchObject({ toolRefused: false, toolRefusalReason: null, pendingGoal: { x: 7, reason: 'tool' } })
      expect(released.intent.locomotion).toMatchObject({ goalX: 7, reason: 'tool' })
      expect(released.memory.pendingGoal).toBeNull()
    })

    it('refuses a replacement on the frame Stop walking or a drag ends the walk, so the refractory runs on', () => {
      const first = comeHere()
      const request = { nowMs: 2_000, rootX: 3, locomotionMode: 'walking' as const, chat: chatAt(8), refractory: moving, toolRequest: { seq: 2, kind: 'go-home' as const } }
      const stopped = decide(world({ ...request, stopWalkingSeq: 1 }), first.memory)
      const dropped = decide(world({ ...request, dragEnd: { seq: 1, cursorX: 3 } }), first.memory)

      for (const both of [stopped, dropped]) {
        expect(both.memory).toMatchObject({ toolRefused: true, toolRefusalReason: 'refractory', pendingGoal: null })
        expect(both.reports).toEqual([])
        expect(both.intent.locomotion.goalX).toBeNull()
      }
    })
  })

  it('keeps the look refractory independent of the movement refractory', () => {
    const looking = refractory({ lookToolUntilMs: LOOK_TOOL_MS })
    const first = decide(world({ toolRequest: { seq: 1, kind: 'look-at', target: 'camera' } }))
    const refused = decide(world({ nowMs: 1_000, refractory: looking, toolRequest: { seq: 2, kind: 'look-at', target: 'chat' } }), first.memory)
    const move = decide(world({ nowMs: 2_000, chat: chatAt(6), refractory: looking, toolRequest: { seq: 3, kind: 'come-here' } }), refused.memory)
    const after = decide(world({ nowMs: LOOK_TOOL_MS, refractory: { ...looking, moveToolUntilMs: 2_000 + MOVE_TOOL_MS }, toolRequest: { seq: 4, kind: 'look-at', target: 'chat' } }), move.memory)

    expect(first.reports).toEqual([{ kind: 'tool-accepted', tool: 'look-at' }])
    expect(refused.memory).toMatchObject({ toolRefused: true, toolRetryAfterMs: LOOK_TOOL_MS - 1_000 })
    expect(move.memory.toolRefused).toBe(false)
    expect(after.memory.toolRefused).toBe(false)
  })

  it.each(['camera', 'cursor', 'chat', 'away'] as const)('carries a stable look request for %s until the override expires', (target) => {
    const accepted = decide(world({ toolRequest: { seq: 1, kind: 'look-at', target } }))
    const looking = refractory({ lookToolUntilMs: LOOK_TOOL_MS })
    const still = decide(world({ nowMs: LOOK_OVERRIDE_MS - 1, refractory: looking, toolRequest: { seq: 2, kind: 'look-at', target } }), accepted.memory)
    const expired = decide(world({ nowMs: LOOK_OVERRIDE_MS, refractory: looking, toolRequest: { seq: 2, kind: 'look-at', target } }), still.memory)
    const next = decide(world({ nowMs: LOOK_TOOL_MS, refractory: looking, toolRequest: { seq: 3, kind: 'look-at', target } }), expired.memory)

    expect(accepted.intent.look).toEqual({ seq: 1, target, holdMs: LOOK_OVERRIDE_MS })
    expect(still.intent.look).toEqual(accepted.intent.look)
    expect(still.memory).toMatchObject({ lastToolSeq: 2, toolRefused: true })
    expect(expired.intent.look).toBeNull()
    expect(next.intent.look).toEqual({ seq: 3, target, holdMs: LOOK_OVERRIDE_MS })
  })

  it('allows sit and sleep only when idle at home', () => {
    const sit = (overrides: Partial<DirectorInput>) => {
      const started = decide(world({ nowMs: 0, ...overrides }))
      return decide(world({ nowMs: 120_000, idle: SETTLED, ...overrides }), started.memory).intent.stance
    }
    const sleep = (overrides: Partial<DirectorInput>) => {
      const started = decide(world({ nowMs: 0, ...overrides }))
      return decide(world({ nowMs: 3_000, away: true, performance: performance('idle'), idle: ASLEEP, ...overrides }), started.memory).intent.stance
    }

    expect(sit({ rootX: 5 })).toBe('stand')
    expect(sit({ locomotionMode: 'walking' })).toBe('stand')
    expect(sit({ rootX: 0.05 })).toBe('sit')
    expect(sleep({ rootX: 5 })).toBe('stand')
    expect(sleep({})).toBe('sleep')
  })

  it('stands a sitting character up to take a pending goal', () => {
    const started = decide(world({ nowMs: 0 }))
    const sitting = decide(world({ nowMs: 120_000, idle: SETTLED }), started.memory)
    const requested = decide(world({ nowMs: 123_000, idle: SETTLED, debugGoal: { seq: 1, x: 4, urgency: WALK_URGENCY } }), sitting.memory)
    const standing = decide(world({ nowMs: 124_000, idle: SETTLED, debugGoal: { seq: 1, x: 4, urgency: WALK_URGENCY } }), requested.memory)

    expect(requested.intent.stance).toBe('sit')
    expect(requested.intent.locomotion.goalX).toBeNull()
    expect(standing.intent.stance).toBe('stand')
    expect(standing.intent.locomotion).toMatchObject({ goalX: 4, reason: 'debug' })
  })

  it('clears the goal on arrival once the character is idle', () => {
    const issued = decide(world({ debugGoal: { seq: 1, x: 4, urgency: WALK_URGENCY } }))
    const walking = decide(world({ nowMs: 1_000, rootX: 4, locomotionMode: 'stopping', debugGoal: { seq: 1, x: 4, urgency: WALK_URGENCY } }), issued.memory)
    const arrived = decide(world({ nowMs: 2_000, rootX: 4, debugGoal: { seq: 1, x: 4, urgency: WALK_URGENCY } }), walking.memory)

    expect(walking.intent.locomotion.goalX).toBe(4)
    expect(arrived.intent.locomotion).toMatchObject({ goalX: null, reason: 'stay' })
  })

  it('arrives within the host arrival tolerance where matched travel stops short', () => {
    const goal = { debugGoal: { seq: 1, x: 4, urgency: WALK_URGENCY } }
    const issued = decide(world(goal))
    const short = { nowMs: 2_000, rootX: 3.8, ...goal }
    expect(decide(world(short), issued.memory).intent.locomotion.goalX).toBe(4)
    expect(decide(world({ ...short, arrivalTolerance: 0.25 }), issued.memory).intent.locomotion).toMatchObject({ goalX: null, reason: 'stay' })
  })
})

describe('body director twenty minute scenario', () => {
  it('approaches the chat then the cursor, holds still while speaking, goes home, then wanders', () => {
    const timeline: Array<{ atMs: number, reason: string, x: number, urgency: number }> = []
    let memory = initialBodyDirectorMemory
    let rootX = 0
    let mode: DirectorInput['locomotionMode'] = 'idle'
    let lastSinceMs: number | null = null

    for (let nowMs = 0; nowMs <= 1_200_000; nowMs += 500) {
      const speaking = nowMs >= 70_000 && nowMs < 80_000
      const out = decide(world({
        nowMs,
        rootX,
        locomotionMode: mode,
        speaking,
        performance: performance(speaking ? 'talking' : 'idle'),
        roamMode: 'roam',
        seed: 11,
        attend: { untilMs: nowMs >= 60_000 ? 120_000 : null, touchSeq: nowMs >= 60_000 ? 1 : 0, chatSeq: nowMs >= 10_000 ? 1 : 0, chatOpenSeq: nowMs >= 10_000 ? 1 : 0 },
        chat: chatAt(6),

        cursorOnStage: nowMs >= 60_000 && nowMs < 75_000,
        cursorX: 13,
        // Natural asks for a wander ten minutes in, the earliest the old interval allowed.
        wander: nowMs >= 600_000 ? { seq: 1, pick: 0.9, lingerSeconds: 60 } : null,
      }), memory)
      memory = out.memory

      const { goalX, urgency, reason } = out.intent.locomotion
      if (goalX !== null && memory.goalSinceMs !== lastSinceMs) {
        lastSinceMs = memory.goalSinceMs
        timeline.push({ atMs: nowMs, reason, x: goalX, urgency })
      }
      if (goalX !== null && Math.abs(goalX - rootX) > 0.1) {
        const stepSize = urgencySpeedShare(urgency) * 0.5
        rootX += Math.sign(goalX - rootX) * Math.min(stepSize, Math.abs(goalX - rootX))
        mode = 'walking'
      }
      else {
        mode = 'idle'
      }
    }

    console.info(timeline.map(entry => `goal t=${(entry.atMs / 1000).toFixed(1)}s ${entry.reason} x=${entry.x.toFixed(2)} urgency ${entry.urgency}`).join('\n'))

    // The chat is open from t=10 s, so the character also goes home once, 20 s after arriving, before the cursor chase.
    const reasons = timeline.map(entry => entry.reason)
    const chat = reasons.indexOf('approach-chat')
    const cursor = reasons.indexOf('approach-cursor')
    const home = reasons.indexOf('return-home', cursor)
    const wander = reasons.indexOf('wander', home)

    expect(chat).toBe(0)
    expect(cursor).toBeGreaterThan(chat)
    expect(home).toBeGreaterThan(cursor)
    expect(wander).toBeGreaterThan(home)
    expect(timeline.filter(entry => entry.atMs >= 70_000 && entry.atMs < 80_000)).toEqual([])
    expect(timeline[wander].atMs).toBeGreaterThanOrEqual(600_000)
  })
})

function action(seq: number, overrides: Partial<BodyActionRequest> = {}): BodyActionRequest {
  return { seq, clipId: 'clip', kind: 'action', layer: 'full', loop: false, durationMs: 10_000, source: 'tool', ...overrides }
}

function gesture(seq: number, overrides: Partial<BodyActionRequest> = {}): BodyActionRequest {
  return action(seq, { clipId: 'wave', kind: 'gesture', layer: 'upper', durationMs: 2_000, ...overrides })
}

function dance(seq: number, overrides: Partial<BodyActionRequest> = {}): BodyActionRequest {
  return action(seq, { clipId: 'dance', kind: 'dance', durationMs: 45_000, ...overrides })
}

describe('body director actions', () => {
  it('(a) moves the goal to pending for a full action mid-walk, plays once idle and issues the goal again after it', () => {
    const goal = { seq: 1, x: 10, urgency: WALK_URGENCY }
    const walking = decide(world({ debugGoal: goal }))
    const accepted = decide(world({ nowMs: 5_000, rootX: 4, locomotionMode: 'walking', debugGoal: goal, actionRequest: action(1, { durationMs: 60_000 }) }), walking.memory)
    const stillWalking = decide(world({ nowMs: 5_500, rootX: 4, locomotionMode: 'walking', debugGoal: goal, actionRequest: action(1, { durationMs: 60_000 }) }), accepted.memory)
    const playing = decide(world({ nowMs: 6_000, rootX: 4, debugGoal: goal, actionRequest: action(1, { durationMs: 60_000 }) }), stillWalking.memory)
    const fadeTail = decide(world({ nowMs: 40_000, rootX: 4, clipOwnsRoot: true, debugGoal: goal, actionRequest: action(1, { durationMs: 60_000 }), actionFeedback: { seq: 1, state: 'finished' } }), playing.memory)
    const resumed = decide(world({ nowMs: 41_000, rootX: 4, debugGoal: goal, actionRequest: action(1, { durationMs: 60_000 }), actionFeedback: { seq: 1, state: 'finished' } }), fadeTail.memory)

    expect(walking.intent.locomotion.goalX).toBe(10)
    expect(accepted.intent.action).toMatchObject({ seq: 1, clipId: 'clip', layer: 'full', phase: 'settling' })
    expect(accepted.intent.locomotion.goalX).toBeNull()
    expect(accepted.memory.pendingGoal).toMatchObject({ x: 10, reason: 'debug', requestedAtMs: 5_000 })
    expect(stillWalking.intent.action?.phase).toBe('settling')
    expect(playing.intent.action).toMatchObject({ seq: 1, phase: 'playing' })
    expect(playing.intent.locomotion.goalX).toBeNull()
    // The pending goal outlives the 30 s time to live while the full clip runs.
    expect(fadeTail.intent.action).toBeNull()
    expect(fadeTail.memory.pendingGoal).toMatchObject({ x: 10, requestedAtMs: 40_000 })
    expect(fadeTail.intent.locomotion.goalX).toBeNull()
    expect(resumed.intent.locomotion).toMatchObject({ goalX: 10, reason: 'debug' })
    expect(resumed.memory.pendingGoal).toBeNull()
  })

  it('(b) keeps a pending approach-chat through a 45 second dance and issues it afterwards', () => {
    const started = decide(world({ actionRequest: dance(1) }))
    const unfolded = decide(world({ nowMs: 1_000, attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 }, chat: chatAt(6), actionRequest: dance(1) }), started.memory)
    const during = decide(world({ nowMs: 40_000, attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 }, chat: chatAt(6), actionRequest: dance(1) }), unfolded.memory)
    const finished = decide(world({ nowMs: 46_000, attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 }, chat: chatAt(6), actionRequest: dance(1), actionFeedback: { seq: 1, state: 'finished' } }), during.memory)

    expect(started.intent.action).toMatchObject({ phase: 'playing', layer: 'full' })
    expect(unfolded.memory.pendingGoal).toMatchObject({ reason: 'approach-chat' })
    expect(unfolded.intent.action).not.toBeNull()
    expect(during.memory.pendingGoal).toMatchObject({ reason: 'approach-chat' })
    expect(during.intent.locomotion.goalX).toBeNull()
    expect(finished.intent.action).toBeNull()
    expect(finished.intent.locomotion).toMatchObject({ goalX: 5, reason: 'approach-chat' })
  })

  it('(c) stands a sitting character up for a full action and keeps the sit under an upper gesture', () => {
    const started = decide(world({ nowMs: 0 }))
    const sitting = decide(world({ nowMs: 120_000, idle: SETTLED }), started.memory)
    // 1 s after the sit, inside the stance dwell: a performance is not held back by it.
    const requested = decide(world({ nowMs: 121_000, idle: SETTLED, actionRequest: action(1) }), sitting.memory)
    const early = decide(world({ nowMs: 121_000 + STAND_SETTLE_MS - 1, idle: SETTLED, actionRequest: action(1) }), requested.memory)
    const settled = decide(world({ nowMs: 121_000 + STAND_SETTLE_MS, idle: SETTLED, actionRequest: action(1) }), early.memory)
    const waving = decide(world({ nowMs: 121_000, idle: SETTLED, actionRequest: gesture(1) }), sitting.memory)
    const later = decide(world({ nowMs: 122_000, idle: SETTLED, actionRequest: gesture(1) }), waving.memory)

    expect(sitting.intent.stance).toBe('sit')
    expect(requested.intent.stance).toBe('stand')
    expect(requested.intent.action?.phase).toBe('settling')
    expect(early.intent.action?.phase).toBe('settling')
    expect(settled.intent.action?.phase).toBe('playing')
    expect(waving.intent.stance).toBe('sit')
    expect(waving.intent.action).toMatchObject({ layer: 'upper', phase: 'playing' })
    expect(later.intent.stance).toBe('sit')
  })

  it('(d) reports the retry time of a refractory refusal and still advances the sequence', () => {
    const started = decide(world({ actionRequest: action(1) }))
    const finished = decide(world({ nowMs: 5_000, actionRequest: action(1), actionFeedback: { seq: 1, state: 'finished' } }), started.memory)
    const acting = refractory({ actionUntilMs: 5_000 + ACTION_MS })
    const refused = decide(world({
      nowMs: 6_000,
      refractory: acting,
      actionRequest: action(2),
      toolRequest: { seq: 1, kind: 'look-at', target: 'chat' },
    }), finished.memory)
    const accepted = decide(world({ nowMs: 5_000 + ACTION_MS, refractory: acting, actionRequest: action(3) }), refused.memory)

    expect(finished.intent.action).toBeNull()
    expect(finished.reports).toEqual([{ kind: 'clip-ended', clip: 'action', source: 'tool' }])
    expect(refused.memory).toMatchObject({ lastActionSeq: 2, actionRefusal: 'refractory', actionRetryAfterMs: ACTION_MS - 1_000, toolRefused: false })
    expect(refused.intent.action).toBeNull()
    expect(accepted.memory).toMatchObject({ lastActionSeq: 3, actionRefusal: null, actionRetryAfterMs: null })
    expect(accepted.intent.action?.seq).toBe(3)
  })

  it('(d) drops a repeated gesture inside the per-clip cooldown without a retry time', () => {
    const waved = refractory({ gesture: { clipId: 'wave', untilMs: GESTURE_MS } })
    const first = decide(world({ actionRequest: gesture(1) }))
    const finished = decide(world({ nowMs: 1_000, refractory: waved, actionRequest: gesture(1), actionFeedback: { seq: 1, state: 'finished' } }), first.memory)
    const repeated = decide(world({ nowMs: 2_000, refractory: waved, actionRequest: gesture(2) }), finished.memory)
    const other = decide(world({ nowMs: 2_500, refractory: waved, actionRequest: gesture(3, { clipId: 'nod' }) }), repeated.memory)
    const again = decide(world({ nowMs: GESTURE_MS, refractory: waved, actionRequest: gesture(4) }), other.memory)

    expect(first.reports).toEqual([{ kind: 'gesture-clip', clipId: 'wave', source: 'tool' }])
    expect(repeated.memory).toMatchObject({ lastActionSeq: 2, actionRefusal: 'refractory', actionRetryAfterMs: null })
    expect(repeated.intent.action).toBeNull()
    expect(other.intent.action).toMatchObject({ seq: 3, clipId: 'nod' })
    expect(again.memory.lastActionSeq).toBe(4)
  })

  it('lets a looping debug gesture repeat inside the per-clip cooldown and keeps the busy and dragging rules', () => {
    const waved = refractory({ gesture: { clipId: 'wave', untilMs: GESTURE_MS } })
    const first = decide(world({ actionRequest: gesture(1, { source: 'debug', loop: true }) }))
    const stopped = decide(world({ nowMs: 1_000, refractory: waved, actionRequest: gesture(2, { clipId: '', source: 'debug' }) }), first.memory)
    const again = decide(world({ nowMs: 1_500, refractory: waved, actionRequest: gesture(3, { source: 'debug', loop: true }) }), stopped.memory)
    const oneShot = decide(world({ nowMs: 1_500, refractory: waved, actionRequest: gesture(3, { source: 'debug' }) }), stopped.memory)
    const toolLoop = decide(world({ nowMs: 1_500, refractory: waved, actionRequest: gesture(3, { loop: true }) }), stopped.memory)
    const busy = decide(world({ nowMs: 2_000, refractory: waved, actionRequest: gesture(4, { clipId: 'nod', source: 'debug', loop: true }) }), again.memory)
    const dragged = decide(world({ nowMs: 1_500, refractory: waved, dragging: true, actionRequest: gesture(3, { source: 'debug', loop: true }) }), stopped.memory)

    expect(first.reports).toEqual([{ kind: 'gesture-clip', clipId: 'wave', source: 'debug' }])
    expect(stopped.reports).toEqual([{ kind: 'clip-ended', clip: 'gesture', source: 'debug' }])
    expect(stopped.intent.action).toBeNull()
    expect(again.memory).toMatchObject({ lastActionSeq: 3, actionRefusal: null })
    expect(again.intent.action).toMatchObject({ seq: 3, clipId: 'wave', loop: true, phase: 'playing' })
    expect(oneShot.memory).toMatchObject({ lastActionSeq: 3, actionRefusal: 'refractory' })
    expect(toolLoop.memory).toMatchObject({ lastActionSeq: 3, actionRefusal: 'refractory' })
    expect(busy.memory).toMatchObject({ lastActionSeq: 4, actionRefusal: 'busy' })
    expect(busy.intent.action?.seq).toBe(3)
    expect(dragged.memory).toMatchObject({ lastActionSeq: 3, actionRefusal: 'dragging' })
  })

  it('(h) holds a full action in settling while she speaks, with no timeout, but plays a gesture at once', () => {
    const speaking = { speaking: true, performance: performance('talking') }
    const held = decide(world({ ...speaking, actionRequest: action(1) }))
    const longHeld = decide(world({ ...speaking, nowMs: 60_000, actionRequest: action(1) }), held.memory)
    const released = decide(world({ nowMs: 61_000, actionRequest: action(1) }), longHeld.memory)
    const wave = decide(world({ ...speaking, actionRequest: gesture(1) }))

    expect(held.intent.action?.phase).toBe('settling')
    expect(longHeld.intent.action?.phase).toBe('settling')
    expect(released.intent.action?.phase).toBe('playing')
    expect(wave.intent.action).toMatchObject({ layer: 'upper', phase: 'playing' })
  })

  it('(e) ends a looping dance on a chat unfold and on a move tool, but not a one-shot', () => {
    const loop = decide(world({ actionRequest: dance(1, { loop: true }) }))
    const unfolded = decide(world({ nowMs: 1_000, attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 }, chat: chatAt(6), actionRequest: dance(1, { loop: true }) }), loop.memory)
    const moved = decide(world({ nowMs: 1_000, chat: chatAt(6), actionRequest: dance(1, { loop: true }), toolRequest: { seq: 1, kind: 'come-here' } }), loop.memory)
    const oneShot = decide(world({ actionRequest: dance(1) }))
    const oneShotUnfolded = decide(world({ nowMs: 1_000, attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 }, chat: chatAt(6), actionRequest: dance(1) }), oneShot.memory)
    const oneShotMoved = decide(world({ nowMs: 1_000, chat: chatAt(6), actionRequest: dance(1), toolRequest: { seq: 1, kind: 'come-here' } }), oneShot.memory)

    expect(loop.intent.action?.loop).toBe(true)
    expect(unfolded.intent.action).toBeNull()
    expect(unfolded.intent.locomotion).toMatchObject({ goalX: 5, reason: 'approach-chat' })
    expect(unfolded.reports).toEqual([{ kind: 'clip-ended', clip: 'dance', source: 'tool' }])
    expect(moved.intent.action).toBeNull()
    expect(moved.intent.locomotion).toMatchObject({ goalX: 5, reason: 'tool' })
    expect(oneShotUnfolded.intent.action?.phase).toBe('playing')
    expect(oneShotUnfolded.memory.pendingGoal).toMatchObject({ reason: 'approach-chat' })
    expect(oneShotUnfolded.intent.locomotion.goalX).toBeNull()
    expect(oneShotMoved.intent.action?.phase).toBe('playing')
    expect(oneShotMoved.memory.pendingGoal).toMatchObject({ reason: 'tool' })
  })

  it('(e) ends a one-shot that never reports back with the watchdog, two seconds after its duration', () => {
    const request = action(1, { durationMs: 10_000 })
    const started = decide(world({ actionRequest: request }))
    // The performance lasts without its request, which the host may have cleared.
    const nearly = decide(world({ nowMs: 11_999 }), started.memory)
    const ended = decide(world({ nowMs: 12_000 }), nearly.memory)

    expect(started.intent.action?.phase).toBe('playing')
    expect(nearly.intent.action).toEqual({ seq: 1, clipId: 'clip', layer: 'full', loop: false, phase: 'playing' })
    expect(ended.intent.action).toBeNull()
    expect(ended.reports).toEqual([{ kind: 'clip-ended', clip: 'action', source: 'tool' }])
  })

  it('ends a failed performance without reporting it, so no refractory is armed', () => {
    const started = decide(world({ actionRequest: action(1) }))
    const failed = decide(world({ nowMs: 1_000, actionRequest: action(1), actionFeedback: { seq: 1, state: 'failed' } }), started.memory)
    const again = decide(world({ nowMs: 1_500, actionRequest: action(2) }), failed.memory)

    expect(failed.intent.action).toBeNull()
    expect(failed.reports).toEqual([])
    expect(again.intent.action?.seq).toBe(2)
  })

  it('stops a performance on an empty clip id from a tool or debug source', () => {
    const loop = decide(world({ actionRequest: dance(1, { loop: true }) }))
    const stopped = decide(world({ nowMs: 1_000, actionRequest: action(2, { clipId: '', source: 'debug' }) }), loop.memory)

    expect(stopped.intent.action).toBeNull()
    expect(stopped.memory.lastActionSeq).toBe(2)
    expect(stopped.memory.actionRefusal).toBeNull()
  })

  it('(f) refuses while dragging and ends a full performance or a loop when the drag starts', () => {
    const refused = decide(world({ dragging: true, actionRequest: action(1) }))
    const full = decide(world({ actionRequest: action(1) }))
    const dragged = decide(world({ nowMs: 1_000, dragging: true, actionRequest: action(1) }), full.memory)
    const upper = decide(world({ actionRequest: gesture(1) }))
    const upperDragged = decide(world({ nowMs: 500, dragging: true, actionRequest: gesture(1) }), upper.memory)
    const loop = decide(world({ actionRequest: gesture(1, { loop: true }) }))
    const loopDragged = decide(world({ nowMs: 500, dragging: true, actionRequest: gesture(1, { loop: true }) }), loop.memory)

    expect(refused.intent.action).toBeNull()
    expect(refused.memory).toMatchObject({ lastActionSeq: 1, actionRefusal: 'dragging' })
    expect(dragged.intent.action).toBeNull()
    expect(upperDragged.intent.action).not.toBeNull()
    expect(loopDragged.intent.action).toBeNull()
  })

  it('refuses asleep while away and busy while another clip runs, and lets an action replace a gesture', () => {
    const away = decide(world({ away: true, performance: performance('idle'), actionRequest: action(1) }))
    const full = decide(world({ actionRequest: action(1, { durationMs: 10_000 }) }))
    const busy = decide(world({ nowMs: 3_000, actionRequest: action(2, { clipId: 'other' }) }), full.memory)
    const loopBusy = decide(world({ nowMs: 3_000, actionRequest: gesture(2) }), decide(world({ actionRequest: dance(1, { loop: true }) })).memory)
    const upper = decide(world({ actionRequest: gesture(1) }))
    const gestureBusy = decide(world({ nowMs: 500, actionRequest: gesture(2, { clipId: 'nod' }) }), upper.memory)
    const replaced = decide(world({ nowMs: 500, actionRequest: action(2) }), upper.memory)

    expect(away.memory).toMatchObject({ lastActionSeq: 1, actionRefusal: 'asleep' })
    expect(busy.memory).toMatchObject({ lastActionSeq: 2, actionRefusal: 'busy', actionRetryAfterMs: 7_000 })
    expect(busy.intent.action?.seq).toBe(1)
    expect(loopBusy.memory).toMatchObject({ actionRefusal: 'busy', actionRetryAfterMs: 0 })
    expect(gestureBusy.memory).toMatchObject({ actionRefusal: 'busy', actionRetryAfterMs: 1_500 })
    expect(replaced.intent.action?.seq).toBe(2)
    expect(replaced.intent.action?.layer).toBe('full')
  })

  it('(g) names why a movement tool was refused', () => {
    const closed = decide(world({ chat: null, toolRequest: { seq: 1, kind: 'come-here' } }))
    const noWorld = decide(input({ toolRequest: { seq: 1, kind: 'go-home' } }))
    const first = decide(world({ chat: chatAt(6), toolRequest: { seq: 1, kind: 'come-here' } }))
    const moving = refractory({ moveToolUntilMs: MOVE_TOOL_MS })
    const refused = decide(world({ nowMs: 1_000, chat: chatAt(6), refractory: moving, toolRequest: { seq: 2, kind: 'come-here' } }), first.memory)
    const accepted = decide(world({ nowMs: MOVE_TOOL_MS, chat: chatAt(6), refractory: moving, toolRequest: { seq: 3, kind: 'go-home' } }), refused.memory)

    expect(closed.memory).toMatchObject({ toolRefused: true, toolRefusalReason: 'chat-closed' })
    expect(noWorld.memory).toMatchObject({ toolRefused: true, toolRefusalReason: 'no-world' })
    expect(first.memory.toolRefusalReason).toBeNull()
    expect(refused.memory).toMatchObject({ toolRefused: true, toolRefusalReason: 'refractory' })
    expect(accepted.memory.toolRefusalReason).toBeNull()
  })

  describe('cancel and resume', () => {
    const goal = { seq: 1, x: 10, urgency: WALK_URGENCY }
    const enders: Array<[string, Partial<DirectorInput>]> = [
      ['an interaction', { attend: { untilMs: null, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 } }],
      ['a chat unfold', { attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 }, chat: chatAt(6) }],
      ['going away', { away: true, performance: performance('idle') }],
    ]

    it.each(enders)('refreshes the pending goal time to live when %s ends a performance, then accepts a re-request after the refractory', (_name, ender) => {
      const request = dance(1, { loop: true })
      const walking = decide(world({ debugGoal: goal }))
      const accepted = decide(world({ nowMs: 5_000, rootX: 4, locomotionMode: 'walking', debugGoal: goal, actionRequest: request }), walking.memory)
      const playing = decide(world({ nowMs: 6_000, rootX: 4, debugGoal: goal, actionRequest: request }), accepted.memory)
      // 35 s in: older than the time to live, kept alive only because the full clip runs.
      const ended = decide(world({ nowMs: 40_000, rootX: 4, clipOwnsRoot: true, debugGoal: goal, actionRequest: request, ...ender }), playing.memory)
      const settled = decide(world({ nowMs: 40_001, rootX: 4, clipOwnsRoot: true, debugGoal: goal, actionRequest: request, ...ender, dragging: false }), ended.memory)
      const stillHeld = decide(world({ nowMs: 69_999, rootX: 4, clipOwnsRoot: true, debugGoal: goal, actionRequest: request }), settled.memory)
      // The mind stamps the dance refractory from the reported end.
      const dancing = refractory({ danceUntilMs: 40_000 + DANCE_MS })
      const early = decide(world({ nowMs: 40_000 + DANCE_MS - 1, rootX: 4, refractory: dancing, actionRequest: dance(2) }), stillHeld.memory)
      // A refused request is consumed; the caller asks again with a new sequence number.
      const again = decide(world({ nowMs: 40_000 + DANCE_MS, rootX: 4, refractory: dancing, actionRequest: dance(3) }), early.memory)

      expect(playing.intent.action?.phase).toBe('playing')
      expect(playing.memory.pendingGoal).toMatchObject({ requestedAtMs: 5_000 })
      expect(ended.intent.action).toBeNull()
      expect(ended.reports).toEqual([{ kind: 'clip-ended', clip: 'dance', source: 'tool' }])
      expect(ended.memory.pendingGoal?.requestedAtMs).toBe(40_000)
      expect(stillHeld.memory.pendingGoal).not.toBeNull()
      expect(early.memory).toMatchObject({ lastActionSeq: 2, actionRefusal: 'refractory', actionRetryAfterMs: 1 })
      expect(early.intent.action).toBeNull()
      expect(again.intent.action).toMatchObject({ seq: 3, clipId: 'dance' })
      expect(again.memory.actionRefusal).toBeNull()
    })

    it('ends a full one-shot on an interaction but lets an upper one-shot continue', () => {
      const full = decide(world({ actionRequest: action(1) }))
      const fullPoked = decide(world({ nowMs: 1_000, attend: { untilMs: null, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 }, actionRequest: action(1) }), full.memory)
      const upper = decide(world({ actionRequest: gesture(1) }))
      const upperPoked = decide(world({ nowMs: 500, attend: { untilMs: null, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 }, actionRequest: gesture(1) }), upper.memory)

      expect(fullPoked.intent.action).toBeNull()
      expect(upperPoked.intent.action).toMatchObject({ layer: 'upper', phase: 'playing' })
    })
  })

  describe('a sent chat message', () => {
    const goal = { seq: 1, x: 10, urgency: WALK_URGENCY }
    const start = (request: BodyActionRequest) => {
      const walking = decide(world({ debugGoal: goal }))
      const accepted = decide(world({ nowMs: 5_000, rootX: 4, locomotionMode: 'walking', debugGoal: goal, actionRequest: request }), walking.memory)
      return decide(world({ nowMs: 6_000, rootX: 4, debugGoal: goal, actionRequest: request }), accepted.memory)
    }

    it('keeps a full one-shot playing with the goal pending, issues it after the clip, while a poke still ends it', () => {
      const request = dance(1)
      const playing = start(request)
      const sent = decide(world({ nowMs: 7_000, rootX: 4, clipOwnsRoot: true, attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 0 }, actionRequest: request }), playing.memory)
      const finished = decide(world({ nowMs: 8_000, rootX: 4, clipOwnsRoot: true, attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 0 }, actionRequest: request, actionFeedback: { seq: 1, state: 'finished' } }), sent.memory)
      const poked = decide(world({ nowMs: 7_000, rootX: 4, clipOwnsRoot: true, attend: { untilMs: null, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 }, actionRequest: request }), playing.memory)

      expect(playing.intent.action?.phase).toBe('playing')
      expect(sent.intent.action).toMatchObject({ seq: 1, phase: 'playing' })
      expect(sent.memory.pendingGoal).not.toBeNull()
      expect(finished.intent.action).toBeNull()
      expect(poked.intent.action).toBeNull()
    })

    it('ends a looping clip, like a chat unfold', () => {
      const request = dance(1, { loop: true })
      const playing = start(request)
      const sent = decide(world({ nowMs: 7_000, rootX: 4, clipOwnsRoot: true, attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 0 }, actionRequest: request }), playing.memory)

      expect(playing.intent.action?.phase).toBe('playing')
      expect(sent.intent.action).toBeNull()
    })
  })

  it('works without a world: the classic window still performs and ends on a poke', () => {
    const quiet = { ...NO_WORLD_BODY_INPUT, attend: { untilMs: null, touchSeq: 0, chatSeq: 0, chatOpenSeq: 0 }, actionRequest: null, actionFeedback: null, refractory: NO_BODY_REFRACTORY, dragging: false, idle: { settled: false, asleep: false } }
    const frame = (nowMs: number, patch: Partial<DirectorInput> = {}): DirectorInput => ({
      nowMs,
      performance: performance(),
      away: false,
      slots: { sit: true, sleep: true },
      ...quiet,
      ...patch,
    })
    const started = decide(frame(0, { actionRequest: action(1) }))
    const poked = decide(frame(1_000, { actionRequest: action(1), attend: { untilMs: null, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 } }), started.memory)

    expect(started.intent.action).toMatchObject({ phase: 'playing' })
    expect(poked.intent.action).toBeNull()
  })
})

describe('body director clip ownership', () => {
  /** Ten minutes or so of random touches, drags, chats, walks, speech and clip feedback, with clip requests if `asked`. */
  function session(seed: number, asked: boolean) {
    const random = createRandomStream(seed)
    const chance = (share: number) => random() < share
    const pick = <T>(values: readonly T[]): T => values[Math.floor(random() * values.length)]
    const attend = { untilMs: null, touchSeq: 0, chatSeq: 0, chatOpenSeq: 0 }
    let memory = initialBodyDirectorMemory
    let nowMs = 0
    let latest: BodyActionRequest | null = null
    let debugGoal: DirectorInput['debugGoal'] = null

    return Array.from({ length: 1_000 }, () => {
      nowMs += 100 + Math.floor(random() * 1_000)
      attend.touchSeq += chance(0.05) ? 1 : 0
      attend.chatSeq += chance(0.05) ? 1 : 0
      if (chance(0.03))
        debugGoal = { seq: (debugGoal?.seq ?? 0) + 1, x: random() * 20 - 10, urgency: WALK_URGENCY }
      const fresh = chance(0.25)
      if (fresh) {
        const request = pick([action, gesture, dance])((latest?.seq ?? 0) + 1, { loop: chance(0.3), source: pick(['act', 'tool', 'debug', 'idle']) })
        // The clip name is unique, so an action can match only its own request. An empty name asks to stop.
        latest = { ...request, clipId: chance(0.15) ? '' : `${request.clipId}-${request.seq}`, layer: request.kind === 'gesture' ? 'upper' : pick(['full', 'upper']) }
      }
      // A host may hold the latest request or clear it.
      const request = asked && (fresh || chance(0.5)) ? latest : null
      const before = memory
      const result = decide(world({
        nowMs,
        attend: { ...attend },
        debugGoal,
        away: chance(0.05),
        dragging: chance(0.05),
        speaking: chance(0.1),
        performance: performance(pick(['idle', 'idle', 'watching', 'thinking', 'talking'])),
        locomotionMode: pick(['idle', 'idle', 'walking']),
        idle: { settled: chance(0.3), asleep: chance(0.05) },
        refractory: refractory({ actionUntilMs: chance(0.1) ? nowMs + ACTION_MS : 0, danceUntilMs: chance(0.1) ? nowMs + DANCE_MS : 0 }),
        actionRequest: request,
        actionFeedback: chance(0.1) ? { seq: before.performing?.request.seq ?? 1, state: pick(['playing', 'finished', 'failed']) } : null,
      }), before)
      memory = result.memory
      return { ...result, before, request: fresh ? request : null }
    })
  }

  it.each([1, 2, 3])('names no clip while nobody asks for one, whatever else happens, seed %i', (seed) => {
    for (const { intent, memory, reports } of session(seed, false)) {
      expect(intent.action).toBeNull()
      expect(memory.lastActionSeq).toBe(0)
      expect(reports.filter(report => report.kind !== 'tool-accepted')).toEqual([])
    }
  })

  it.each([1, 2, 3])('performs only a request it was given, once, and reads each request even when it refuses, seed %i', (seed) => {
    const seen = { started: 0, continued: 0, ended: 0, refused: new Set<string | null>() }
    let performed: BodyActionRequest | null = null
    let lastSeq = 0
    for (const { intent, memory, request } of session(seed, true)) {
      const previous: BodyActionRequest | null = performed
      lastSeq = request?.seq ?? lastSeq
      expect(memory.lastActionSeq).toBe(lastSeq)

      if (intent.action === null)
        performed = null
      // Another sequence than the last frame's is a start, which only this frame's new request can cause.
      else if (intent.action.seq !== previous?.seq)
        performed = request
      if (intent.action !== null) {
        const { phase, ...echoed } = intent.action
        expect(echoed).toEqual({ seq: performed?.seq, clipId: performed?.clipId, layer: performed?.layer, loop: performed?.loop })
        expect(echoed.clipId).not.toBe('')
      }

      if (request !== null && request.clipId !== '' && performed !== request) {
        expect(memory.actionRefusal).not.toBeNull()
        seen.refused.add(memory.actionRefusal)
      }
      seen.started += performed !== null && performed !== previous ? 1 : 0
      seen.continued += performed !== null && performed === previous && request === null ? 1 : 0
      seen.ended += previous !== null && performed === null ? 1 : 0
    }

    expect(seen.refused).toEqual(new Set(['refractory', 'busy', 'asleep', 'dragging']))
    expect(seen.started).toBeGreaterThan(20)
    expect(seen.continued).toBeGreaterThan(20)
    expect(seen.ended).toBeGreaterThan(20)
  })
})

describe('body director three minute performance scenario', () => {
  it('walks to the chat, dances through a come_here, resumes it, then a poke ends the second action', () => {
    const labels: Array<{ atMs: number, label: string }> = []
    const log = (atMs: number, label: string) => labels.push({ atMs, label })
    const first = dance(1, { durationMs: 50_000 })
    const second = action(2, { clipId: 'spin', durationMs: 30_000 })
    let memory = initialBodyDirectorMemory
    let rootX = 0
    let mode: DirectorInput['locomotionMode'] = 'idle'

    for (let nowMs = 0; nowMs <= 180_000; nowMs += 500) {
      const previous = memory
      const frame = world({
        nowMs,
        rootX,
        locomotionMode: mode,
        attend: { untilMs: null, touchSeq: nowMs >= 90_000 ? 1 : 0, chatSeq: nowMs >= 10_000 ? 1 : 0, chatOpenSeq: nowMs >= 10_000 ? 1 : 0 },
        chat: chatAt(14),
        toolRequest: nowMs >= 40_000 ? { seq: 1, kind: 'come-here' } : null,
        actionRequest: nowMs >= 80_000 ? second : nowMs >= 20_000 ? first : null,
        actionFeedback: nowMs >= 70_000 ? { seq: 1, state: 'finished' } : null,

      })
      const out = decide(frame, previous)
      memory = out.memory

      if (previous.performing && !memory.performing)
        log(nowMs, memory.lastTouchSeq > previous.lastTouchSeq ? 'ended by interaction' : 'finished')
      if (memory.goalSinceMs !== previous.goalSinceMs && memory.goalX !== null)
        log(nowMs, memory.reason === 'tool' ? 'tool issued' : memory.reason)
      if (memory.performing && memory.performing.phase !== previous.performing?.phase)
        log(nowMs, `performing ${memory.performing.phase}`)
      if (memory.pendingGoal?.reason === 'tool' && previous.pendingGoal?.reason !== 'tool')
        log(nowMs, 'pending tool')

      const { goalX, urgency } = out.intent.locomotion
      if (goalX !== null && Math.abs(goalX - rootX) > 0.1) {
        rootX += Math.sign(goalX - rootX) * Math.min(urgencySpeedShare(urgency) * 0.5, Math.abs(goalX - rootX))
        mode = 'walking'
      }
      else {
        mode = 'idle'
      }
    }

    console.info(labels.map(entry => `scenario t=${(entry.atMs / 1000).toFixed(1)}s ${entry.label}`).join('\n'))

    const order = ['approach-chat', 'performing settling', 'performing playing', 'pending tool', 'finished', 'tool issued', 'performing playing', 'ended by interaction']
    let cursor = -1
    for (const label of order) {
      const index = labels.findIndex((entry, at) => at > cursor && entry.label === label)
      expect(index, `${label} after position ${cursor}`).toBeGreaterThan(cursor)
      cursor = index
    }
    expect(labels.find(entry => entry.label === 'finished')?.atMs).toBe(70_000)
    expect(labels.find(entry => entry.label === 'ended by interaction')?.atMs).toBe(90_000)
  })
})

describe('body director reach zones', () => {
  const left = stage
  const right = { minX: 30, maxX: 70 }
  const reach = [left, right]
  /** A root in the wing between the two zones. */
  const wingX = 26
  const chase = { attend: { untilMs: 60_000, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 }, cursorOnStage: true }

  it('decides exactly as without reach when the ground line is the only zone', () => {
    const frames = (extra: Partial<DirectorInput>) => [
      world({ ...extra, ...chase, nowMs: 1_000, cursorX: 40 }),
      world({ ...extra, ...chase, nowMs: 5_000, cursorX: -40, rootX: 12, locomotionMode: 'walking' }),
      world({ ...extra, nowMs: 70_000, rootX: 19, attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 }, chat: chatAt(30) }),
      world({ ...extra, nowMs: 75_000, rootX: 19, toolRequest: { seq: 1, kind: 'go-home' }, debugGoal: { seq: 1, x: 99, urgency: STROLL_URGENCY } }),
      world({ ...extra, nowMs: 200_000, rootX: 25 }),
    ]

    expect(run(frames({ reach: [stage] }))).toEqual(run(frames({})))
  })

  it('chases a cursor on another zone to one leg short of it', () => {
    const crossing = decide(world({ ...chase, nowMs: 1_000, reach, cursorX: 50 }))
    const single = decide(world({ ...chase, nowMs: 1_000, cursorX: 50 }))

    expect(crossing.intent.locomotion).toMatchObject({ goalX: 49, reason: 'approach-cursor' })
    expect(single.intent.locomotion.goalX).toBe(20)
  })

  it('stops a goal that falls in a wing at the edge of the nearest zone', () => {
    const nearRight = decide(world({ reach, debugGoal: { seq: 1, x: 28, urgency: WALK_URGENCY } }))
    const nearLeft = decide(world({ reach, debugGoal: { seq: 1, x: 22, urgency: WALK_URGENCY } }))

    expect(nearRight.intent.locomotion).toMatchObject({ goalX: 30, reason: 'debug' })
    expect(nearLeft.intent.locomotion).toMatchObject({ goalX: 20, reason: 'debug' })
  })

  it('returns home across zones, and takes the home tool and the chat there too', () => {
    const onRight = { ground: right, reach, rootX: 50, homeX: 0 }
    const started = decide(input(onRight))
    const home = decide(input({ ...onRight, nowMs: RETURN_HOME_DELAY_MS }), started.memory)
    const tool = decide(input({ ...onRight, toolRequest: { seq: 1, kind: 'go-home' } }))
    const chat = decide(input({ ...onRight, attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 }, chat: chatAt(6) }))

    expect(home.intent.locomotion).toMatchObject({ goalX: 0, urgency: STROLL_URGENCY, reason: 'return-home' })
    expect(tool.intent.locomotion).toMatchObject({ goalX: 0, reason: 'tool' })
    // One leg short of the chat on the side of home, as on a single zone.
    expect(chat.intent.locomotion).toMatchObject({ goalX: 5, reason: 'approach-chat' })
  })

  it('keeps a wander on the ground line she stands on', () => {
    for (const seed of [1, 7, 42, 1234]) {
      // She lives at the edge next to the other zone, so a wander that used the zones could cross.
      const roaming = { reach, rootX: 18, homeX: 18, roamMode: 'roam' as const, seed, slots: { sit: false, sleep: false } }
      const started = decide(world(roaming))
      const due = decide(world({ ...roaming, nowMs: 1_000, wander: { seq: 1, pick: 0.9, lingerSeconds: 60 } }), started.memory)

      expect(due.intent.locomotion.reason).toBe('wander')
      expect(due.intent.locomotion.goalX).toBeGreaterThanOrEqual(left.minX)
      expect(due.intent.locomotion.goalX).toBeLessThanOrEqual(left.maxX)
    }
  })

  it('refuses a clip that stops her as busy in a wing, and still plays a gesture there', () => {
    const walking = { reach, rootX: wingX, locomotionMode: 'walking' as const }
    const full = decide(world({ ...walking, actionRequest: action(1) }))
    const waved = decide(world({ ...walking, actionRequest: gesture(1) }))
    const onStage = decide(world({ reach, rootX: 19, actionRequest: action(1) }))
    const single = decide(world({ rootX: wingX, actionRequest: action(1) }))

    expect(full.memory).toMatchObject({ lastActionSeq: 1, actionRefusal: 'busy', actionRetryAfterMs: null, performing: null })
    expect(waved.intent.action).toMatchObject({ seq: 1, phase: 'playing' })
    expect(onStage.intent.action?.seq).toBe(1)
    expect(single.intent.action?.seq).toBe(1)
  })

  it('walks a root at rest in a wing to the nearest zone', () => {
    const rest = decide(world({ reach, rootX: wingX }))
    const nearLeft = decide(world({ reach, rootX: 23 }))
    const beyond = decide(input({ ground: right, reach, rootX: 80, homeX: 80 }))

    expect(rest.intent.locomotion).toMatchObject({ goalX: 30, urgency: WALK_URGENCY, reason: 'enter-stage' })
    expect(nearLeft.intent.locomotion.goalX).toBe(20)
    expect(beyond.intent.locomotion.goalX).toBe(70)
  })

  it('leaves her alone in a wing while she walks to a goal, and without reach', () => {
    const goal = decide(world({ ...chase, nowMs: 1_000, reach, cursorX: 50 }))
    const crossing = decide(world({ ...chase, nowMs: 1_500, reach, cursorX: 50, rootX: wingX, locomotionMode: 'walking' }), goal.memory)
    const single = decide(world({ rootX: wingX, homeX: wingX }))

    expect(crossing.intent.locomotion).toMatchObject({ goalX: 49, reason: 'approach-cursor' })
    expect(single.intent.locomotion.goalX).toBeNull()
  })
})

describe('body director visits and lingering', () => {
  /** A roaming frame with the cursor resting on the stage at `cursorX`. */
  const roaming = (overrides: Partial<DirectorInput> = {}) => world({ roamMode: 'roam', seed: 7, cursorOnStage: true, cursorX: 14, slots: { sit: false, sleep: false }, ...overrides })

  it('walks over to where the user works while they are active, and stops short of the cursor', () => {
    const started = decide(roaming())
    const due = decide(roaming({ nowMs: 1_000, performance: performance('watching'), wander: { seq: 1, pick: 0.9, lingerSeconds: 60 } }), started.memory)

    expect(due.intent.locomotion).toMatchObject({ goalX: 14 - VISIT_STOP_LEGS, urgency: STROLL_URGENCY, reason: 'visit' })
    expect(due.intent.locomotion.step).toBeUndefined()
    expect(due.memory.wanderAnswer).toEqual({ seq: 1, accepted: true })
  })

  it('stays put while the user is active and the cursor is already beside her', () => {
    const started = decide(roaming({ cursorX: 1.6 }))
    const due = decide(roaming({ nowMs: 1_000, cursorX: 1.6, performance: performance('watching'), wander: { seq: 1, pick: 0.9, lingerSeconds: 60 } }), started.memory)

    expect(due.intent.locomotion.goalX).toBeNull()
    expect(due.memory.pendingWander).toEqual({ seq: 1, pick: 0.9, lingerSeconds: 60, sinceMs: 1_000 })
  })

  it('arrives in place when a visit is due with the cursor within the visit stop distance', () => {
    const started = decide(roaming({ cursorX: 1.2 }))
    const due = decide(roaming({ nowMs: 1_000, cursorX: 1.2, performance: performance('watching'), wander: { seq: 1, pick: 0.9, lingerSeconds: 60 } }), started.memory)
    const lingerMs = due.memory.lingerUntilMs - 1_000

    expect(due.intent.locomotion).toMatchObject({ goalX: null, reason: 'stay' })
    expect(due.memory.wanderAnswer).toEqual({ seq: 1, accepted: true })
    expect(due.memory.pendingWander).toBeNull()
    // The stay the mind drew with the errand, stamped on the director clock.
    expect(lingerMs).toBe(60_000)
  })

  it('ends a visit in progress with a linger when the cursor comes within the visit stop distance', () => {
    const started = decide(roaming())
    const due = decide(roaming({ nowMs: 1_000, performance: performance('watching'), wander: { seq: 1, pick: 0.9, lingerSeconds: 60 } }), started.memory)
    const met = decide(roaming({ nowMs: 2_000, rootX: 3, locomotionMode: 'walking', cursorX: 4, performance: performance('watching') }), due.memory)
    const lingerMs = met.memory.lingerUntilMs - 2_000

    expect(due.intent.locomotion.reason).toBe('visit')
    expect(met.intent.locomotion).toMatchObject({ goalX: null, reason: 'stay' })
    // The stay the mind drew with the errand, stamped on the director clock.
    expect(lingerMs).toBe(60_000)
  })

  it('uses the same wander pick for a distant visit and a visit in place', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const wander = { seq: 1, pick: seed / 51, lingerSeconds: 60 }
      const far = decide(roaming({ nowMs: 1_000, seed, wander }), decide(roaming({ seed })).memory)
      const near = decide(roaming({ nowMs: 1_000, seed, cursorX: 1.2, wander }), decide(roaming({ seed, cursorX: 1.2 })).memory)

      if (far.intent.locomotion.reason === 'visit') {
        expect(near.intent.locomotion).toMatchObject({ goalX: null, reason: 'stay' })
      }
      else {
        expect(near.intent.locomotion).toMatchObject({ goalX: far.intent.locomotion.goalX, reason: 'wander' })
        expect(near.memory.rngState).toBe(far.memory.rngState)
      }
    }
  })

  it('visits in the visit share of uniformly spaced mind picks', () => {
    let visits = 0
    const seeds = 200
    for (let seed = 1; seed <= seeds; seed++) {
      const started = decide(roaming({ seed }))
      const due = decide(roaming({ nowMs: 1_000, seed, wander: { seq: 1, pick: (seed - 0.5) / seeds, lingerSeconds: 60 } }), started.memory)
      expect(['visit', 'wander']).toContain(due.intent.locomotion.reason)
      if (due.intent.locomotion.reason === 'visit')
        visits++
    }
    expect(visits / seeds).toBe(VISIT_SHARE)
  })

  it.each([1, 7, 42])('uses the mind pick at the share boundary without a director draw, seed %i', (seed) => {
    const started = decide(roaming({ seed }))
    const visit = decide(roaming({ nowMs: 1_000, seed, wander: { seq: 1, pick: 0.59, lingerSeconds: 60 } }), started.memory)
    const wander = decide(roaming({ nowMs: 1_000, seed, wander: { seq: 1, pick: 0.61, lingerSeconds: 60 } }), started.memory)
    const noVisit = decide(roaming({ nowMs: 1_000, seed, cursorOnStage: false, wander: { seq: 1, pick: 0.61, lingerSeconds: 60 } }), started.memory)

    expect(visit.intent.locomotion.reason).toBe('visit')
    expect(visit.memory.rngState).toBe(started.memory.rngState)
    expect(wander.intent.locomotion.reason).toBe('wander')
    // Both draw just the position; a possible visit no longer spends an extra draw first.
    expect(wander.memory.rngState).toBe(noVisit.memory.rngState)
    expect(wander.intent.locomotion.goalX).toBe(noVisit.intent.locomotion.goalX)
  })

  it('keeps the mind pick while a wander waits for the body', () => {
    const held = decide(roaming({ speaking: true, wander: { seq: 1, pick: 0.59, lingerSeconds: 60 } }))
    const free = decide(roaming({ nowMs: 1_000 }), held.memory)

    expect(held.memory.pendingWander).toMatchObject({ seq: 1, pick: 0.59, lingerSeconds: 60 })
    expect(free.intent.locomotion.reason).toBe('visit')
    expect(free.memory.rngState).toBe(held.memory.rngState)
  })

  it('stays where a visit took her before walking home', () => {
    const started = decide(roaming())
    const dueMs = 1_000
    const due = decide(roaming({ nowMs: dueMs, performance: performance('watching'), wander: { seq: 1, pick: 0.9, lingerSeconds: 60 } }), started.memory)
    const goalX = due.intent.locomotion.goalX as number
    const arrived = decide(roaming({ nowMs: dueMs + 10_000, rootX: goalX }), due.memory)
    const lingerMs = arrived.memory.lingerUntilMs - (dueMs + 10_000)

    expect(arrived.intent.locomotion.reason).toBe('stay')
    // The stay the mind drew with the errand, stamped on the director clock.
    expect(lingerMs).toBe(60_000)
    // Past the old 20 s return delay she is still there; after the stay she strolls home.
    const staying = decide(roaming({ nowMs: dueMs + 10_000 + 60_000 - 1_000, rootX: goalX }), arrived.memory)
    expect(staying.intent.locomotion.goalX).toBeNull()
    const leaving = decide(roaming({ nowMs: arrived.memory.lingerUntilMs, rootX: goalX }), staying.memory)
    expect(leaving.intent.locomotion).toMatchObject({ goalX: 0, urgency: STROLL_URGENCY, reason: 'return-home' })
  })

  it('keeps the wander errand from its acceptance through the stay, and ends it at the walk home', () => {
    const started = decide(roaming())
    const due = decide(roaming({ nowMs: 1_000, performance: performance('watching'), wander: { seq: 1, pick: 0.9, lingerSeconds: 45 } }), started.memory)
    const goalX = due.intent.locomotion.goalX as number
    const arrived = decide(roaming({ nowMs: 5_000, rootX: goalX }), due.memory)
    const staying = decide(roaming({ nowMs: 49_999, rootX: goalX }), arrived.memory)
    const leaving = decide(roaming({ nowMs: 50_000, rootX: goalX }), staying.memory)

    expect(due.memory.wanderStay).toEqual({ seq: 1, lingerSeconds: 45 })
    expect(arrived.memory).toMatchObject({ lingerUntilMs: 50_000, wanderStay: { seq: 1, lingerSeconds: 45 } })
    expect(staying.memory.wanderStay).toEqual({ seq: 1, lingerSeconds: 45 })
    expect(leaving.intent.locomotion.reason).toBe('return-home')
    expect(leaving.memory.wanderStay).toBeNull()
  })

  it('ends the wander errand without a walk when the stay is at home, and when another goal takes her away', () => {
    const started = decide(roaming({ cursorX: 1.2 }))
    const inPlace = decide(roaming({ nowMs: 1_000, cursorX: 1.2, performance: performance('watching'), wander: { seq: 1, pick: 0.9, lingerSeconds: 45 } }), started.memory)
    const before = decide(roaming({ nowMs: 45_999, cursorX: 1.2 }), inPlace.memory)
    const over = decide(roaming({ nowMs: 46_000, cursorX: 1.2 }), before.memory)

    expect(inPlace.memory.wanderStay).toEqual({ seq: 1, lingerSeconds: 45 })
    expect(before.memory.wanderStay).not.toBeNull()
    expect(over.intent.locomotion.goalX).toBeNull()
    expect(over.memory.wanderStay).toBeNull()

    const visiting = decide(roaming({ nowMs: 1_000, performance: performance('watching'), wander: { seq: 1, pick: 0.9, lingerSeconds: 45 } }), decide(roaming()).memory)
    // Past the goal dwell, so the tool may replace the visit.
    const tool = decide(roaming({ nowMs: 5_000, rootX: 3, locomotionMode: 'walking', homeX: 0, toolRequest: { seq: 1, kind: 'go-home' } }), visiting.memory)
    expect(tool.intent.locomotion.reason).toBe('tool')
    expect(tool.memory.wanderStay).toBeNull()
  })

  it('keeps the return-home delay for walks the mind did not order', () => {
    const started = decide(world({ chat: chatAt(6), rootX: 0 }))
    const tool = decide(world({ nowMs: 1_000, chat: chatAt(6), toolRequest: { seq: 1, kind: 'come-here' } }), started.memory)
    // The delay counts from the last frame that still had the goal.
    const walking = decide(world({ nowMs: 4_000, chat: chatAt(6), rootX: 4, locomotionMode: 'walking' }), tool.memory)
    const there = decide(world({ nowMs: 4_500, chat: chatAt(6), rootX: 5 }), walking.memory)
    const early = decide(world({ nowMs: 4_000 + RETURN_HOME_DELAY_MS - 1, chat: chatAt(6), rootX: 5 }), there.memory)
    const home = decide(world({ nowMs: 4_000 + RETURN_HOME_DELAY_MS, chat: chatAt(6), rootX: 5 }), early.memory)

    expect(there.memory.lingerUntilMs).toBe(0)
    expect(early.intent.locomotion.goalX).toBeNull()
    expect(home.intent.locomotion.reason).toBe('return-home')
  })

  it('waits to walk home while a free chat covers home, and walks home once it clears', () => {
    // Issue 431: she came to the chat beside home; the chat spans home, so the walk home would take her into it.
    const over = { x: 0.5, standX: 3, coversHome: true }
    const started = decide(world({ chat: over, rootX: 0 }))
    const tool = decide(world({ nowMs: 1_000, chat: over, toolRequest: { seq: 1, kind: 'come-here' } }), started.memory)
    const there = decide(world({ nowMs: 4_000, chat: over, rootX: 3 }), tool.memory)
    const waiting = decide(world({ nowMs: 4_000 + 3 * RETURN_HOME_DELAY_MS, chat: over, rootX: 3 }), there.memory)

    expect(there.memory.goalEnd?.outcome).toBe('arrived')
    expect(waiting.intent.locomotion.goalX).toBeNull()
    expect(waiting.memory.goalEnd).toEqual(there.memory.goalEnd)

    // Closed, or moved clear of home: the walk home is overdue and starts on that frame, once.
    for (const chat of [null, { ...over, coversHome: false }]) {
      const cleared = decide(world({ nowMs: 4_000 + 3 * RETURN_HOME_DELAY_MS + 100, chat, rootX: 3 }), waiting.memory)
      const walking = decide(world({ nowMs: 4_000 + 3 * RETURN_HOME_DELAY_MS + 200, chat, rootX: 2.9, locomotionMode: 'walking' }), cleared.memory)
      expect(cleared.intent.locomotion).toMatchObject({ goalX: 0, reason: 'return-home' })
      expect(walking.memory.goalSinceMs).toBe(cleared.memory.goalSinceMs)
    }

    // A free chat moved over home during the walk home ends it where she is; the walk home comes back after the delay.
    const walkingHome = decide(world({ nowMs: 4_000 + 3 * RETURN_HOME_DELAY_MS + 100, chat: null, rootX: 3 }), waiting.memory)
    const covered = decide(world({ nowMs: 4_000 + 3 * RETURN_HOME_DELAY_MS + 600, chat: over, rootX: 2, locomotionMode: 'walking' }), walkingHome.memory)
    const clearEarly = decide(world({ nowMs: 4_000 + 4 * RETURN_HOME_DELAY_MS + 99, chat: null, rootX: 1.8 }), covered.memory)
    const clearDue = decide(world({ nowMs: 4_000 + 4 * RETURN_HOME_DELAY_MS + 100, chat: null, rootX: 1.8 }), clearEarly.memory)
    expect(covered.intent.locomotion.goalX).toBeNull()
    expect(covered.memory.goalEnd).toMatchObject({ reason: 'return-home', outcome: 'cancelled', rootX: 2 })
    expect(covered.memory.standstill).toBe(false)
    expect(clearEarly.intent.locomotion.goalX).toBeNull()
    expect(clearDue.intent.locomotion).toMatchObject({ goalX: 0, reason: 'return-home' })

    // A walk home that a clip held goes when the chat covers home, instead of starting for one frame as the clip ends.
    const held = { ...waiting.memory, pendingGoal: { x: 0, urgency: GOAL_URGENCY.returnHome, reason: 'return-home' as const, requestedAtMs: 4_000 + 3 * RETURN_HOME_DELAY_MS } }
    const released = decide(world({ nowMs: 4_000 + 3 * RETURN_HOME_DELAY_MS + 100, chat: over, rootX: 3 }), held)
    expect(released.intent.locomotion.goalX).toBeNull()
    expect(released.memory.pendingGoal).toBeNull()
    expect(decide(world({ nowMs: 4_000 + 3 * RETURN_HOME_DELAY_MS + 100, chat: null, rootX: 3 }), held).intent.locomotion.reason).toBe('return-home')

    // Go home is the user's: it walks home under the chat at once.
    const goHome = decide(world({ nowMs: 4_000 + 3 * RETURN_HOME_DELAY_MS, chat: over, rootX: 3, toolRequest: { seq: 2, kind: 'go-home' } }), there.memory)
    expect(goHome.intent.locomotion).toMatchObject({ goalX: 0, reason: 'tool' })
  })
})

describe('body director unasked clips', () => {
  const idle = (seq: number, overrides: Partial<BodyActionRequest> = {}) => gesture(seq, { source: 'idle', ...overrides })

  it('plays an unasked clip on a quiet body and reports it with its source, which the mind leaves unarmed', () => {
    const playing = decide(world({ actionRequest: idle(1) }))
    const ended = decide(world({ nowMs: 2_100, actionRequest: idle(1), actionFeedback: { seq: 1, state: 'finished' } }), playing.memory)
    const full = decide(world({ nowMs: 3_000, actionRequest: action(2, { source: 'idle' }) }), ended.memory)
    const fullEnded = decide(world({ nowMs: 20_000, actionRequest: action(2, { source: 'idle' }), actionFeedback: { seq: 2, state: 'finished' } }), full.memory)

    expect(playing.intent.action).toMatchObject({ seq: 1, clipId: 'wave', phase: 'playing' })
    expect(playing.reports).toEqual([{ kind: 'gesture-clip', clipId: 'wave', source: 'idle' }])
    expect(full.intent.action).toMatchObject({ seq: 2, layer: 'full' })
    expect(fullEnded.reports).toEqual([{ kind: 'clip-ended', clip: 'action', source: 'idle' }])
  })

  it('refuses an unasked clip while she talks, thinks, walks, or already performs', () => {
    const talking = decide(world({ speaking: true, actionRequest: idle(1) }))
    const thinking = decide(world({ performance: performance('thinking'), actionRequest: idle(1) }))
    const goal = { seq: 1, x: 10, urgency: WALK_URGENCY }
    const walking = decide(world({ nowMs: 1_000, rootX: 2, locomotionMode: 'walking', debugGoal: goal, actionRequest: idle(1) }), decide(world({ debugGoal: goal })).memory)
    const performing = decide(world({ actionRequest: gesture(1) }))
    const second = decide(world({ nowMs: 500, actionRequest: idle(2, { clipId: 'nod' }) }), performing.memory)

    for (const refused of [talking, thinking, walking, second])
      expect(refused.memory.actionRefusal).toBe('busy')
    expect(talking.intent.action).toBeNull()
    expect(second.intent.action).toMatchObject({ seq: 1 })
  })

  it('gives way to any asked request', () => {
    const unasked = decide(world({ actionRequest: action(1, { source: 'idle', durationMs: 30_000 }) }))
    const playing = decide(world({ nowMs: 1_000, actionRequest: action(1, { source: 'idle', durationMs: 30_000 }) }), unasked.memory)
    const asked = decide(world({ nowMs: 5_000, actionRequest: dance(2) }), playing.memory)

    expect(asked.memory.actionRefusal).toBeNull()
    expect(asked.intent.action).toMatchObject({ seq: 2, clipId: 'dance' })
  })

  it('ends an unasked clip when the user sends a message, touches her, or she starts to talk', () => {
    const start = () => decide(world({ actionRequest: idle(1, { durationMs: 6_000 }) }))
    const sent = decide(world({ nowMs: 1_000, attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 0 }, actionRequest: idle(1) }), start().memory)
    const touched = decide(world({ nowMs: 1_000, attend: { untilMs: null, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 }, actionRequest: idle(1) }), start().memory)
    const talking = decide(world({ nowMs: 1_000, performance: performance('talking'), actionRequest: idle(1) }), start().memory)

    for (const ended of [sent, touched, talking])
      expect(ended.intent.action).toBeNull()
  })

  it('never stops a performance with an empty unasked request', () => {
    const playing = decide(world({ actionRequest: dance(1) }))
    const stop = decide(world({ nowMs: 1_000, actionRequest: action(2, { clipId: '', source: 'idle' }) }), playing.memory)

    expect(stop.intent.action).toMatchObject({ seq: 1 })
  })
})

describe('body director stop walking and drag', () => {
  const goal = { seq: 1, x: 10, urgency: WALK_URGENCY }
  const chase = { untilMs: 60_000, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 }

  it('drops the walk at once and stays where she stopped, past the return-home delay and a stale chase window', () => {
    const walking = decide(world({ debugGoal: goal }))
    const stopped = decide(world({ nowMs: 1_000, rootX: 4, locomotionMode: 'walking', debugGoal: goal, stopWalkingSeq: 1 }), walking.memory)
    const later = run([
      world({ nowMs: 2_000, rootX: 4.3, debugGoal: goal, stopWalkingSeq: 1 }),
      world({ nowMs: 1_000 + RETURN_HOME_DELAY_MS + 1, rootX: 4.3, debugGoal: goal, stopWalkingSeq: 1 }),
    ], stopped.memory)

    expect(walking.intent.locomotion.goalX).toBe(10)
    expect(stopped.intent.locomotion).toMatchObject({ goalX: null, reason: 'stay' })
    expect(stopped.memory).toMatchObject({ standstill: true, answeredAttendUntilMs: null })
    expect(later.intent.locomotion.goalX).toBeNull()
  })

  it('ends a looping clip on a drag and drops the walk it held', () => {
    const walking = decide(world({ debugGoal: goal }))
    const playing = run([
      world({ nowMs: 5_000, rootX: 4, locomotionMode: 'walking', debugGoal: goal, actionRequest: dance(1, { loop: true }) }),
      world({ nowMs: 6_000, rootX: 4, debugGoal: goal, actionRequest: dance(1, { loop: true }) }),
    ], walking.memory)
    const dragged = decide(world({ nowMs: 7_000, rootX: 4, clipOwnsRoot: true, debugGoal: goal, actionRequest: dance(1, { loop: true }), dragging: true }), playing.memory)
    const released = decide(world({ nowMs: 8_000, rootX: 5, debugGoal: goal, actionRequest: dance(1, { loop: true }) }), dragged.memory)

    expect(playing.memory.pendingGoal).toMatchObject({ x: 10 })
    expect(dragged.intent.action).toBeNull()
    expect(dragged.reports).toEqual([{ kind: 'clip-ended', clip: 'dance', source: 'tool' }])
    expect(dragged.memory.pendingGoal).toBeNull()
    expect(released.intent.locomotion.goalX).toBeNull()
  })

  it('walks again for a fresh request, a new attend window with a moved cursor or a new wander, which end the standstill', () => {
    const walking = decide(world({ attend: chase, roamMode: 'roam' }))
    const stopped = decide(world({ nowMs: 1_000, rootX: 4, attend: chase, roamMode: 'roam', cursorOnStage: true, cursorX: 12, stopWalkingSeq: 1 }), walking.memory)
    const stale = decide(world({ nowMs: 2_000, rootX: 4, attend: chase, roamMode: 'roam', cursorOnStage: true, cursorX: 12, stopWalkingSeq: 1 }), stopped.memory)
    const request = decide(world({ nowMs: 2_000, rootX: 4, attend: chase, stopWalkingSeq: 1, debugGoal: { seq: 2, x: -4, urgency: WALK_URGENCY } }), stopped.memory)
    const attended = decide(world({ nowMs: 2_000, rootX: 4, attend: { ...chase, untilMs: 70_000, touchSeq: 2 }, cursorOnStage: true, cursorX: 16, stopWalkingSeq: 1 }), stopped.memory)
    const wandered = decide(world({ nowMs: 2_000, rootX: 4, roamMode: 'roam', slots: { sit: false, sleep: false }, stopWalkingSeq: 1, wander: { seq: 1, pick: 0.9, lingerSeconds: 60 } }), stopped.memory)

    expect(stopped.memory).toMatchObject({ standstill: true, answeredAttendUntilMs: 60_000 })
    expect(stale.intent.locomotion.goalX).toBeNull()
    expect(request.intent.locomotion).toMatchObject({ goalX: -4, reason: 'debug' })
    expect(request.memory.standstill).toBe(false)
    expect(attended.intent.locomotion).toMatchObject({ goalX: 15, reason: 'approach-cursor' })
    expect(wandered.intent.locomotion.reason).toBe('wander')
  })

  it('drops a goal a full clip holds, so a later Stop clip releases no walk, while Stop clip alone resumes it', () => {
    const walking = decide(world({ debugGoal: goal }))
    const held = run([
      world({ nowMs: 5_000, rootX: 4, locomotionMode: 'walking', debugGoal: goal, actionRequest: action(1, { durationMs: 60_000 }) }),
      world({ nowMs: 6_000, rootX: 4, debugGoal: goal, actionRequest: action(1, { durationMs: 60_000 }) }),
    ], walking.memory)
    const clipStopped = (stopWalkingSeq: number) => run([
      world({ nowMs: 7_000, rootX: 4, debugGoal: goal, actionRequest: action(1, { durationMs: 60_000 }), stopWalkingSeq }),
      world({ nowMs: 8_000, rootX: 4, debugGoal: goal, actionRequest: action(2, { clipId: '', source: 'tool' }), stopWalkingSeq }),
      world({ nowMs: 9_000, rootX: 4, debugGoal: goal, actionRequest: action(2, { clipId: '', source: 'tool' }), stopWalkingSeq }),
    ], held.memory)

    expect(held.memory.pendingGoal).toMatchObject({ x: 10 })
    expect(clipStopped(0).intent.locomotion).toMatchObject({ goalX: 10, reason: 'debug' })
    const cancelled = clipStopped(1)
    expect(cancelled.intent.action).toBeNull()
    expect(cancelled.intent.locomotion.goalX).toBeNull()
    expect(cancelled.memory.pendingGoal).toBeNull()
  })

  it('issues a held goal her stop already reached after Stop clip, and ends it as arrived on the next update (issue 480)', () => {
    const walking = decide(world({ debugGoal: goal }))
    const held = run([
      world({ nowMs: 5_000, rootX: 8, locomotionMode: 'walking', debugGoal: goal, actionRequest: action(1, { durationMs: 60_000 }) }),
      // Her stop carried her onto the goal before the clip played.
      world({ nowMs: 6_000, rootX: 10, debugGoal: goal, actionRequest: action(1, { durationMs: 60_000 }) }),
    ], walking.memory)
    const released = decide(world({ nowMs: 8_000, rootX: 10, debugGoal: goal, actionRequest: action(2, { clipId: '', source: 'debug' }) }), held.memory)
    const next = decide(world({ nowMs: 8_016, rootX: 10, debugGoal: goal, actionRequest: action(2, { clipId: '', source: 'debug' }) }), released.memory)

    expect(held.memory.pendingGoal).toMatchObject({ x: 10 })
    expect(released.intent.locomotion).toMatchObject({ goalX: 10, reason: 'debug' })
    expect(next.intent.locomotion.goalX).toBeNull()
    expect(next.memory.goalEnd).toMatchObject({ goalX: 10, reason: 'debug', outcome: 'arrived' })
  })

  it('refuses a wander she was asked for and drops the corrective step onto the cursor', () => {
    const roaming = { roamMode: 'roam' as const, slots: { sit: false, sleep: false } }
    const asked = decide(world({ ...roaming, speaking: true, wander: { seq: 1, pick: 0.9, lingerSeconds: 60 } }))
    const stopped = decide(world({ ...roaming, nowMs: 1_000, wander: { seq: 1, pick: 0.9, lingerSeconds: 60 }, stopWalkingSeq: 1 }), asked.memory)
    const stepping = run([
      world({ attend: chase, cursorOnStage: true, cursorX: 5 }),
      world({ nowMs: 1_000, rootX: 4.2, restX: 4.2, locomotionMode: 'walking', attend: chase, cursorOnStage: true, cursorX: 5 }),
    ])
    const stepStopped = decide(world({ nowMs: 2_000, rootX: 4.3, attend: chase, cursorOnStage: true, cursorX: 5, stopWalkingSeq: 1 }), stepping.memory)

    expect(asked.memory.pendingWander).not.toBeNull()
    expect(stopped.memory).toMatchObject({ pendingWander: null, wanderAnswer: { seq: 1, accepted: false } })
    expect(stopped.intent.locomotion.goalX).toBeNull()
    expect(stepping.memory.cursorStepPending).toBe(true)
    expect(stepStopped.memory.cursorStepPending).toBe(false)
    expect(stepStopped.intent.locomotion.goalX).toBeNull()
  })

  it('cancels the walk and issues nothing while dragged, then chases only a newer window and a cursor that moved', () => {
    const walking = decide(world({ debugGoal: goal, attend: chase }))
    const dragged = run([
      world({ nowMs: 1_000, rootX: 4, locomotionMode: 'walking', debugGoal: goal, attend: chase, dragging: true }),
      world({ nowMs: 1_500, rootX: 6, debugGoal: { seq: 2, x: -4, urgency: WALK_URGENCY }, attend: chase, cursorOnStage: true, cursorX: 12, dragging: true }),
    ], walking.memory)
    const released = decide(world({ nowMs: 2_000, rootX: 6, attend: chase, cursorOnStage: true, cursorX: 12 }), dragged.memory)
    // The release opens a new attend window; the cursor still rests where it let her go.
    const releaseWindow = { ...chase, untilMs: 70_000, touchSeq: 2 }
    const resting = decide(world({ nowMs: 2_000, rootX: 6, attend: releaseWindow, cursorOnStage: true, cursorX: 12 }), dragged.memory)
    const moved = decide(world({ nowMs: 2_500, rootX: 6, attend: releaseWindow, cursorOnStage: true, cursorX: 16 }), resting.memory)

    expect(dragged.intent.locomotion.goalX).toBeNull()
    expect(dragged.memory.pendingGoal).toBeNull()
    expect(released.intent.locomotion.goalX).toBeNull()
    expect(resting.intent.locomotion.goalX).toBeNull()
    expect(moved.intent.locomotion).toMatchObject({ goalX: 15, reason: 'approach-cursor' })
    expect(moved.memory).toMatchObject({ standstill: false, standstillCursorX: null })
  })

  it('settles after a drag that began and ended between two frames, and chases only a cursor that moved', () => {
    const walking = decide(world({ debugGoal: goal, attend: chase, cursorOnStage: true, cursorX: 8 }))
    // The drag put her at 6 and let go at 12 before the next frame, whose cursor sample still reads the press at 8.
    const dragEnd = { seq: 1, cursorX: 12 }
    const flicked = decide(world({ nowMs: 1_000, rootX: 6, debugGoal: goal, attend: chase, cursorOnStage: true, cursorX: 8, dragEnd }), walking.memory)
    const releaseWindow = { ...chase, untilMs: 70_000, touchSeq: 2 }
    // The cursor sample catches up with the resting pointer.
    const resting = run([
      world({ nowMs: 1_100, rootX: 6, debugGoal: goal, attend: releaseWindow, cursorOnStage: true, cursorX: 12, dragEnd }),
      world({ nowMs: 1_000 + RETURN_HOME_DELAY_MS + 1, rootX: 6, debugGoal: goal, attend: releaseWindow, cursorOnStage: true, cursorX: 12, dragEnd }),
    ], flicked.memory)
    const moved = decide(world({ nowMs: 2_500, rootX: 6, attend: releaseWindow, cursorOnStage: true, cursorX: 16, dragEnd }), flicked.memory)
    // The host holds the cursor at the release point until a reading from after it arrives, so a release window open on
    // the first frame, or opening while that holds, sees no movement.
    const heldOpen = run([
      world({ nowMs: 1_000, rootX: 6, debugGoal: goal, attend: releaseWindow, cursorOnStage: true, cursorX: 12, dragEnd }),
      world({ nowMs: 1_100, rootX: 6, debugGoal: goal, attend: releaseWindow, cursorOnStage: true, cursorX: 12, dragEnd }),
    ], walking.memory)
    // A press that never became a drag reports no ended drag, so her walk goes on.
    const clicked = decide(world({ nowMs: 1_000, rootX: 4, debugGoal: goal, attend: chase, cursorOnStage: true, cursorX: 8 }), walking.memory)

    expect(flicked.intent.locomotion).toMatchObject({ goalX: null, reason: 'stay' })
    expect(flicked.memory).toMatchObject({ standstill: true, standstillCursorX: 12, pendingGoal: null, answeredAttendUntilMs: walking.memory.answeredAttendUntilMs })
    expect(resting.intent.locomotion.goalX).toBeNull()
    expect(heldOpen.intent.locomotion.goalX).toBeNull()
    expect(moved.intent.locomotion).toMatchObject({ goalX: 15, reason: 'approach-cursor' })
    expect(clicked.intent.locomotion.goalX).toBe(10)
  })

  it('keeps come-here to a distant chat while a short cursor walk arrives, and ends only a walk to where she stands', () => {
    const cursor = { attend: chase, cursorOnStage: true, cursorX: 3 }
    const chasing = decide(world({ ...cursor }))
    const asked = decide(world({ ...cursor, nowMs: 1_000, rootX: 1.9, restX: 2, locomotionMode: 'walking', chat: chatAt(-8), toolRequest: { seq: 1, kind: 'come-here' } }), chasing.memory)
    const old = { ...cursor, chat: chatAt(-8), toolRequest: { seq: 1, kind: 'come-here' as const } }
    const later = run([
      world({ ...old, nowMs: 1_100, rootX: 1.95, restX: 2, locomotionMode: 'stopping' }),
      world({ ...old, nowMs: 1_500, rootX: 2, locomotionMode: 'idle' }),
      world({ ...old, nowMs: 5_000, rootX: 0, locomotionMode: 'walking', cursorX: 6 }),
    ], asked.memory)
    const arrived = decide(world({ ...old, nowMs: 9_000, rootX: -7, locomotionMode: 'idle' }), later.memory)
    const there = decide(world({ ...old, nowMs: 10_000, rootX: -7, locomotionMode: 'idle', toolRequest: { seq: 2, kind: 'come-here' } }), arrived.memory)
    const next = decide(world({ ...old, nowMs: 10_100, rootX: -7, locomotionMode: 'idle', toolRequest: { seq: 2, kind: 'come-here' } }), there.memory)

    expect(chasing.intent.locomotion).toMatchObject({ goalX: 2, reason: 'approach-cursor' })
    expect(asked.reports).toEqual([{ kind: 'tool-accepted', tool: 'come-here' }])
    expect(asked.intent.locomotion).toMatchObject({ goalX: -7, reason: 'tool' })
    expect(later.intent.locomotion).toMatchObject({ goalX: -7, reason: 'tool' })
    expect(arrived.intent.locomotion).toMatchObject({ goalX: null, reason: 'stay' })
    // Asked to come where she already stands, she is there: the goal is accepted and ends on the next idle frame.
    expect(there.intent.locomotion).toMatchObject({ goalX: -7, reason: 'tool' })
    expect(next.intent.locomotion).toMatchObject({ goalX: null, reason: 'stay' })
  })

  it('still walks a root at rest in a wing back onto the nearest zone, and keeps the standstill', () => {
    const zones = [{ minX: -10, maxX: 10 }, { minX: 14, maxX: 30 }]
    const stopped = decide(world({ ground: zones[0], reach: zones, rootX: 12, stopWalkingSeq: 1 }))
    const entered = decide(world({ ground: zones[0], reach: zones, nowMs: 1_000, rootX: 12, stopWalkingSeq: 1 }), stopped.memory)

    expect(entered.intent.locomotion.reason).toBe('enter-stage')
    expect(entered.memory.standstill).toBe(true)
  })
})

describe('body director explicit travel and the cursor chase', () => {
  const window60 = { untilMs: 60_000, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 }
  // A touch at 1,100 ms renews her attention until 61,000 ms.
  const renewed = { untilMs: 61_000, touchSeq: 2, chatSeq: 0, chatOpenSeq: 0 }
  // The cursor rests at -2; the source read it before she set off and sends nothing new while it rests.
  const resting = { cursorOnStage: true, cursorX: -2, cursorSampledAtMs: 0 }
  const tools = [['come-here', { chat: { x: 6, standX: 5 } }], ['go-home', { homeX: 5 }]] as const

  for (const [kind, place] of tools) {
    const base = { ...place, ...resting, toolRequest: { seq: 1, kind } }

    it(`keeps ${kind} through a touch that renews attention and through the goal dwell, then holds the chase at arrival`, () => {
      const asked = decide(world({ ...base, attend: window60 }))
      const stopping = run([
        world({ ...base, nowMs: 1_100, rootX: 1.5, locomotionMode: 'walking', attend: renewed }),
        world({ ...base, nowMs: 3_001, rootX: 4.98, locomotionMode: 'stopping', attend: renewed }),
      ], asked.memory)
      const arrived = decide(world({ ...base, nowMs: 3_400, rootX: 4.98, attend: renewed }), stopping.memory)
      const dwell = run([
        world({ ...base, nowMs: 6_500, rootX: 4.98, attend: renewed }),
        // A new reading at the same place is not movement.
        world({ ...base, nowMs: 7_000, rootX: 4.98, attend: renewed, cursorSampledAtMs: 6_900 }),
      ], arrived.memory)

      expect(asked.intent.locomotion).toMatchObject({ goalX: 5, reason: 'tool' })
      // Before #411 the chase to -1 replaced the walk here, three seconds after it was issued.
      expect(stopping.intent.locomotion).toMatchObject({ goalX: 5, reason: 'tool' })
      expect(arrived.intent.locomotion).toMatchObject({ goalX: null, reason: 'stay' })
      expect(arrived.memory.goalEnd).toEqual({ goalX: 5, reason: 'tool', outcome: 'arrived', rootX: 4.98, atMs: 3_400 })
      expect(arrived.memory.arrivalHold).toEqual({ cursorX: -2, sinceMs: 3_400 })
      expect(dwell.intent.locomotion.goalX).toBeNull()
    })

    it(`after ${kind} arrives, chases a cursor that moved after the arrival in the same window, but not a late reading`, () => {
      const asked = decide(world({ ...base, attend: window60 }))
      const arrived = run([
        // The pointer moves during the walk, and that reading reaches her at once.
        world({ ...base, nowMs: 2_000, rootX: 3, locomotionMode: 'walking', attend: window60, cursorX: -2.5, cursorSampledAtMs: 2_000 }),
        world({ ...base, nowMs: 3_001, rootX: 4.98, locomotionMode: 'stopping', attend: window60, cursorX: -2.5, cursorSampledAtMs: 2_000 }),
        world({ ...base, nowMs: 3_400, rootX: 4.98, attend: window60, cursorX: -2.5, cursorSampledAtMs: 2_000 }),
      ], asked.memory)
      const fresh = decide(world({ ...base, nowMs: 3_500, rootX: 4.98, attend: window60, cursorX: -4, cursorSampledAtMs: 3_500 }), arrived.memory)
      // A reading the source took during the walk reaches her only after she arrived.
      const late = decide(world({ ...base, nowMs: 3_500, rootX: 4.98, attend: window60, cursorX: -4, cursorSampledAtMs: 3_100 }), arrived.memory)
      const stillLate = decide(world({ ...base, nowMs: 7_000, rootX: 4.98, attend: window60, cursorX: -4, cursorSampledAtMs: 6_000 }), late.memory)
      const moved = decide(world({ ...base, nowMs: 7_100, rootX: 4.98, attend: window60, cursorX: -6, cursorSampledAtMs: 7_100 }), stillLate.memory)

      expect(arrived.intent.locomotion.goalX).toBeNull()
      expect(arrived.memory.answeredAttendUntilMs).toBeNull()
      // Before #411 the window the request answered kept this chase off.
      expect(fresh.intent.locomotion).toMatchObject({ goalX: -3, reason: 'approach-cursor' })
      expect(fresh.memory.arrivalHold).toBeNull()
      expect(late.intent.locomotion.goalX).toBeNull()
      expect(late.memory.arrivalHold).toEqual({ cursorX: -4, sinceMs: 3_400 })
      expect(stillLate.intent.locomotion.goalX).toBeNull()
      expect(moved.intent.locomotion).toMatchObject({ goalX: -5, reason: 'approach-cursor' })
    })
  }

  it('lets Stop walking, a drag and a new request end the user\'s walk at once, and the chase rules of each still hold', () => {
    const base = { homeX: 5, ...resting, toolRequest: { seq: 1, kind: 'go-home' as const }, attend: window60 }
    const asked = decide(world(base))
    const walking = { ...base, nowMs: 1_000, rootX: 2, locomotionMode: 'walking' as const }
    const stopped = decide(world({ ...walking, stopWalkingSeq: 1 }), asked.memory)
    const dragged = decide(world({ ...walking, dragging: true }), asked.memory)
    const redirected = decide(world({ ...walking, chat: { x: -8, standX: -7 }, toolRequest: { seq: 2, kind: 'come-here' } }), asked.memory)
    const touched = decide(world({ ...walking, nowMs: 1_100, stopWalkingSeq: 1, attend: renewed, cursorX: -6, cursorSampledAtMs: 1_100 }), stopped.memory)

    expect(stopped.intent.locomotion).toMatchObject({ goalX: null, reason: 'stay' })
    expect(stopped.memory).toMatchObject({ standstill: true, goalEnd: { goalX: 5, reason: 'tool', outcome: 'cancelled', rootX: 2, atMs: 1_000 } })
    expect(dragged.intent.locomotion.goalX).toBeNull()
    expect(dragged.memory.goalEnd).toMatchObject({ outcome: 'cancelled' })
    // Within the goal dwell: the user's redirect replaces her walk on the same frame.
    expect(redirected.intent.locomotion).toMatchObject({ goalX: -7, reason: 'tool' })
    expect(redirected.memory.goalEnd).toMatchObject({ goalX: 5, outcome: 'replaced' })
    // After Stop walking the standstill rules decide the chase, not the arrival hold.
    expect(touched.memory.arrivalHold).toBeNull()
    expect(touched.intent.locomotion).toMatchObject({ goalX: -5, reason: 'approach-cursor' })
  })

  it('tells an arrival with a new request on the same frame from a walk that request replaced while she stopped', () => {
    const base = { homeX: 5, toolRequest: { seq: 1, kind: 'go-home' as const } }
    const asked = decide(world(base))
    const again = { chat: { x: -8, standX: -7 }, toolRequest: { seq: 2, kind: 'come-here' as const } }
    const idle = decide(world({ ...base, nowMs: 3_400, rootX: 4.98 }), asked.memory)
    const idleAndAsked = decide(world({ ...base, ...again, nowMs: 3_400, rootX: 4.98 }), asked.memory)
    const stoppingAndAsked = decide(world({ ...base, ...again, nowMs: 3_400, rootX: 4.98, locomotionMode: 'stopping' }), asked.memory)

    expect(idle.memory.goalEnd).toMatchObject({ goalX: 5, outcome: 'arrived' })
    expect(idleAndAsked.memory.goalEnd).toMatchObject({ goalX: 5, outcome: 'arrived' })
    expect(idleAndAsked.intent.locomotion).toMatchObject({ goalX: -7, reason: 'tool' })
    expect(idleAndAsked.memory.arrivalHold).toBeNull()
    expect(stoppingAndAsked.memory.goalEnd).toMatchObject({ goalX: 5, outcome: 'replaced' })
    expect(stoppingAndAsked.intent.locomotion).toMatchObject({ goalX: -7, reason: 'tool' })
  })

  it('follows the chat while she walks to it, for the chat approach and come-here, and not for another walk', () => {
    const opened = { attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 } }
    // The chat window is still sliding into place on the frame it opens.
    const sliding = { x: 8, standX: 6 }
    const placed = { x: -8, standX: -6 }
    for (const ask of [opened, { toolRequest: { seq: 1, kind: 'come-here' as const } }]) {
      const started = decide(world({ ...ask, chat: sliding }))
      const moved = decide(world({ ...ask, nowMs: 100, rootX: 0.2, locomotionMode: 'walking', chat: placed }), started.memory)
      const jitter = decide(world({ ...ask, nowMs: 200, rootX: 0.1, locomotionMode: 'walking', chat: { x: -8, standX: -6.05 } }), moved.memory)
      const arrived = decide(world({ ...ask, nowMs: 3_000, rootX: -6, chat: placed }), jitter.memory)

      expect(started.intent.locomotion.goalX).toBe(6)
      expect(moved.intent.locomotion.goalX).toBe(-6)
      expect(moved.memory.goalEnd).toBeNull()
      expect(jitter.intent.locomotion.goalX).toBe(-6.05)
      expect(arrived.memory.goalEnd).toMatchObject({ goalX: -6, outcome: 'arrived' })
    }
    const home = decide(world({ homeX: 5, chat: sliding, toolRequest: { seq: 1, kind: 'go-home' } }))
    const homeMoved = decide(world({ homeX: 5, nowMs: 100, rootX: 0.2, locomotionMode: 'walking', chat: placed, toolRequest: { seq: 1, kind: 'go-home' } }), home.memory)
    expect(homeMoved.intent.locomotion.goalX).toBe(5)
  })

  it('keeps the arrival hold through her own walk home, until the cursor moves', () => {
    const base = { chat: { x: 6, standX: 5 }, ...resting, toolRequest: { seq: 1, kind: 'come-here' as const }, attend: renewed }
    const arrived = run([
      world(base),
      world({ ...base, nowMs: 3_400, rootX: 4.98 }),
    ])
    const home = decide(world({ ...base, nowMs: 23_500, rootX: 4.98 }), arrived.memory)
    // Past the goal dwell of the walk home, with the cursor still resting.
    const walking = decide(world({ ...base, nowMs: 27_000, rootX: 3, locomotionMode: 'walking' }), home.memory)
    const moved = decide(world({ ...base, nowMs: 27_100, rootX: 3, locomotionMode: 'walking', cursorX: -6, cursorSampledAtMs: 27_100 }), walking.memory)

    expect(home.intent.locomotion).toMatchObject({ goalX: 0, reason: 'return-home' })
    expect(walking.intent.locomotion).toMatchObject({ goalX: 0, reason: 'return-home' })
    expect(walking.memory.arrivalHold).toEqual({ cursorX: -2, sinceMs: 3_400 })
    expect(moved.intent.locomotion).toMatchObject({ goalX: -5, reason: 'approach-cursor' })
  })

  it('cancels on a Stop walking that lands on the frame she would arrive', () => {
    const base = { homeX: 5, ...resting, toolRequest: { seq: 1, kind: 'go-home' as const }, attend: window60 }
    const stopped = decide(world({ ...base, nowMs: 3_400, rootX: 4.98, stopWalkingSeq: 1 }), decide(world(base)).memory)

    expect(stopped.memory).toMatchObject({ goalEnd: { goalX: 5, outcome: 'cancelled' }, arrivalHold: null, answeredAttendUntilMs: 60_000, standstill: true })
  })

  it('walks to where the chat is now, on the frame she would arrive and for a walk to it that waited', () => {
    const ask = { toolRequest: { seq: 1, kind: 'come-here' as const } }
    const started = decide(world({ ...ask, chat: { x: 6, standX: 5 } }))
    const settling = decide(world({ ...ask, nowMs: 3_400, rootX: 4.98, chat: { x: 4, standX: 3 } }), started.memory)
    const held = decide(world({ ...ask, speaking: true, chat: { x: 6, standX: 5 } }))
    const released = decide(world({ ...ask, nowMs: 1_000, chat: { x: 4, standX: 3 } }), held.memory)

    expect(settling.intent.locomotion).toMatchObject({ goalX: 3, reason: 'tool' })
    expect(settling.memory.goalEnd).toBeNull()
    expect(held.intent.locomotion.goalX).toBeNull()
    expect(released.intent.locomotion).toMatchObject({ goalX: 3, reason: 'tool' })
  })

  it('reports a chase that reached the cursor and a walk a full clip holds', () => {
    const cursor = { attend: window60, cursorOnStage: true, cursorX: 8 }
    const chasing = decide(world(cursor))
    const reached = decide(world({ ...cursor, nowMs: 1_000, rootX: 7.2, restX: 8.1, locomotionMode: 'walking', cursorX: 8 }), chasing.memory)
    const walking = decide(world({ debugGoal: { seq: 1, x: 10, urgency: WALK_URGENCY } }))
    const held = decide(world({ nowMs: 1_000, rootX: 4, locomotionMode: 'walking', debugGoal: { seq: 1, x: 10, urgency: WALK_URGENCY }, actionRequest: action(1) }), walking.memory)

    expect(chasing.intent.locomotion).toMatchObject({ goalX: 7, reason: 'approach-cursor' })
    expect(reached.memory.goalEnd).toMatchObject({ goalX: 7, reason: 'approach-cursor', outcome: 'reached-cursor', rootX: 7.2 })
    expect(held.memory.goalEnd).toMatchObject({ goalX: 10, reason: 'debug', outcome: 'held' })
  })
})
