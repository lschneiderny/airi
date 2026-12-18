import type { AttendIntent } from '@proj-airi/character-mind'
import type { BodyActionRequest } from '@proj-airi/motion-driver-humanoid/director'
import type { PerformanceState } from '@proj-airi/stage-shared/performance-state'

import type { MMDStanceInteraction, MMDStanceSlots, MMDStanceWorld } from './stance'

import { ACTION_REFRACTORY_MS, CharacterMind } from '@proj-airi/character-mind'
import { GOAL_URGENCY, NO_BODY_REFRACTORY, NO_WORLD_BODY_INPUT } from '@proj-airi/motion-driver-humanoid/director'
import { STROLL_URGENCY, WALK_URGENCY } from '@proj-airi/motion-driver-humanoid/types'
import { AnimationClip, Euler, Quaternion, QuaternionKeyframeTrack, Vector3, VectorKeyframeTrack } from 'three'
import { describe, expect, it } from 'vitest'

import { createMMDAnimationManager } from './animation-manager'
import { MMDBody } from './body'
import { bodyFixture } from './body/fixture'
import { MMD_NATURAL_CAPABILITIES } from './natural/adapter'
import { CHAT_STAND_GAP_LEGS, chatStand, directorIdleStates, frameClocks, MMDAttendInbox, MMDRefractoryInbox, MMDStanceDirector, standingBaseMotion, wanderErrandAnswer } from './stance'

const idle: Pick<PerformanceState, 'mode' | 'attention' | 'away'> = { mode: 'idle', attention: 'camera', away: false }
const away: Pick<PerformanceState, 'mode' | 'attention' | 'away'> = { mode: 'idle', attention: 'camera', away: true }
const EPOCH_MS = 1_000_000
const quiet: MMDStanceInteraction = { away: false, attend: { untilMs: null, touchSeq: 0, chatSeq: 0, chatOpenSeq: 0 }, actionRequest: null, actionFeedback: null, refractory: NO_BODY_REFRACTORY, dragging: false }

describe('mMDAttendInbox', () => {
  it.each(['touch', 'drag', 'chat-send'] as const)('counts %s and stamps the full window on the next frame', (attendCause) => {
    const inbox = new MMDAttendInbox()
    const before = inbox.atFrame(100)
    const intent: AttendIntent = { id: '1-attend', cause: 1, channel: 'body', kind: 'attend', target: 'cursor', attendCause, windowMs: 60_000 }
    inbox.receive(intent)
    const frame = inbox.atFrame(120_000)

    expect(before).toEqual(quiet.attend)
    expect(frame).toEqual({ untilMs: 180_000, touchSeq: attendCause === 'chat-send' ? 0 : 1, chatSeq: attendCause === 'chat-send' ? 1 : 0, chatOpenSeq: 0 })
    expect(inbox.atFrame(121_000)).toEqual(frame)
  })

  it('counts chat opens without opening or extending a cursor window', () => {
    const inbox = new MMDAttendInbox()
    inbox.receive({ id: '1-attend', cause: 1, channel: 'body', kind: 'attend', target: 'chat', attendCause: 'chat-unfold' })
    expect(inbox.atFrame(100)).toEqual({ untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 })

    inbox.receive({ id: '2-attend', cause: 2, channel: 'body', kind: 'attend', target: 'cursor', attendCause: 'touch', windowMs: 60_000 })
    const touched = inbox.atFrame(200)
    inbox.receive({ id: '3-attend', cause: 3, channel: 'body', kind: 'attend', target: 'chat', attendCause: 'chat-unfold' })
    expect(inbox.atFrame(300)).toEqual({ untilMs: 60_200, touchSeq: 1, chatSeq: 2, chatOpenSeq: 2 })
    expect(touched.chatSeq).toBe(1)
  })
})

describe('mMDRefractoryInbox', () => {
  it('stamps the durations left on the director time of the next frame and keeps them until new ones arrive', () => {
    const inbox = new MMDRefractoryInbox()
    expect(inbox.atFrame(100)).toEqual(NO_BODY_REFRACTORY)

    // The loop stalls for two minutes before the next frame; the durations start there, not at the intent.
    inbox.receive({ actionMs: 15_000, danceMs: 0, gesture: { clipId: 'wave', remainingMs: 4_000 }, moveToolMs: 60_000, lookToolMs: 0 })
    const stamped = inbox.atFrame(120_000)

    expect(stamped).toEqual({ actionUntilMs: 135_000, danceUntilMs: 120_000, gesture: { clipId: 'wave', untilMs: 124_000 }, moveToolUntilMs: 180_000, lookToolUntilMs: 120_000 })
    expect(inbox.atFrame(121_000)).toEqual(stamped)
  })
})

function pose(name: string, center: number, legPitch: number, kneePitch: number): AnimationClip {
  const quaternion = (pitch: number) => new Quaternion().setFromEuler(new Euler(pitch, 0, 0)).toArray()
  return new AnimationClip(name, 2, [
    new VectorKeyframeTrack('.bones[センター].position', [0, 2], [0, center, 0, 0, center, 0]),
    ...['左足', '右足'].map(bone => new QuaternionKeyframeTrack(`.bones[${bone}].quaternion`, [0, 2], [...quaternion(legPitch), ...quaternion(legPitch)])),
    ...['左ひざ', '右ひざ'].map(bone => new QuaternionKeyframeTrack(`.bones[${bone}].quaternion`, [0, 2], [...quaternion(kneePitch), ...quaternion(kneePitch)])),
  ])
}

describe('standingBaseMotion', () => {
  it('never plays a sit or sleep slot clip as the standing idle', () => {
    expect(standingBaseMotion('sit-vmd', { sit: 'sit-vmd' })).toBeNull()
    expect(standingBaseMotion('sleep-vmd', { sleep: 'sleep-vmd' })).toBeNull()
    expect(standingBaseMotion('sit-vmd', { sit: 'sit-vmd', idle: 'breathe' })).toBe('breathe')
    expect(standingBaseMotion('breathe', { sit: 'sit-vmd' })).toBe('breathe')
    expect(standingBaseMotion('global', { idle: 'per-model' })).toBe('per-model')
    expect(standingBaseMotion('', {})).toBeNull()
  })

  it('never plays a stance clip that is also the per-model idle slot while standing', () => {
    expect(standingBaseMotion('', { idle: 'qa-sit', sit: 'qa-sit' })).toBeNull()
    expect(standingBaseMotion('qa-sit', { idle: 'qa-sit', sit: 'qa-sit' })).toBeNull()
    expect(standingBaseMotion('breathe', { idle: 'nap', sleep: 'nap' })).toBe('breathe')

    const director = new MMDStanceDirector()
    const result = director.update({ interaction: quiet, nowMs: EPOCH_MS, performance: idle, slots: { idle: 'qa-sit', sit: 'qa-sit' }, idleMotionName: '', isRegistered: () => true })
    expect(director.diagnostics.stance).toBe('stand')
    expect(result.motion).toBeNull()
  })
})

describe('mmd stance director', () => {
  const registered = () => true

  it('applies the clock offset to the director input only', () => {
    const nowMs = EPOCH_MS + 5_000
    expect(frameClocks(nowMs, 0)).toEqual({ naturalSeconds: nowMs / 1000, directorMs: nowMs })
    expect(frameClocks(nowMs, 120_000)).toEqual({ naturalSeconds: nowMs / 1000, directorMs: nowMs + 120_000 })

    const director = new MMDStanceDirector()
    const slots: MMDStanceSlots = { sit: 'sit-vmd' }
    const naturalTimes: number[] = []
    for (const offset of [0, 60_000, 120_000]) {
      const clocks = frameClocks(nowMs, offset)
      naturalTimes.push(clocks.naturalSeconds)
      director.update({ interaction: quiet, nowMs: clocks.directorMs, performance: idle, slots, idleMotionName: '', isRegistered: registered, idle: { settled: offset === 120_000, asleep: false } })
    }
    expect(new Set(naturalTimes).size).toBe(1)
    expect(director.diagnostics).toMatchObject({ stance: 'sit', sinceMs: nowMs + 120_000, stanceReason: 'idle-timeout' })
  })

  it('reports the director clock of every frame while the stance start holds', () => {
    const director = new MMDStanceDirector()
    director.update({ interaction: quiet, nowMs: EPOCH_MS, performance: idle, slots: {}, idleMotionName: '', isRegistered: registered })
    const first = director.diagnostics
    director.update({ interaction: quiet, nowMs: EPOCH_MS + 2_500, performance: idle, slots: {}, idleMotionName: '', isRegistered: registered })
    const second = director.diagnostics
    expect(first).toMatchObject({ nowMs: EPOCH_MS, sinceMs: EPOCH_MS })
    expect(second).toMatchObject({ nowMs: EPOCH_MS + 2_500, sinceMs: EPOCH_MS })
  })

  it('stands while away until Natural sleeps, dozes without a sleep slot, and sleeps with one', () => {
    const director = new MMDStanceDirector()
    const asleep = { settled: false, asleep: true }
    for (let second = 0; second <= 300; second += 10)
      director.update({ interaction: { ...quiet, away: true }, nowMs: EPOCH_MS + second * 1000, performance: away, slots: { sit: 'sit-vmd' }, idleMotionName: '', isRegistered: registered })
    expect(director.diagnostics).toMatchObject({ stance: 'stand', stanceReason: 'no-sleep-slot' })
    director.update({ interaction: { ...quiet, away: true }, nowMs: EPOCH_MS + 305_000, performance: away, slots: { sit: 'sit-vmd' }, idleMotionName: '', isRegistered: registered, idle: asleep })
    expect(director.intent?.rest).toBe('doze')
    expect(director.diagnostics).toMatchObject({ stance: 'stand', stanceReason: 'doze-fallback' })

    const result = director.update({ interaction: { ...quiet, away: true }, nowMs: EPOCH_MS + 310_000, performance: away, slots: { sleep: 'sleep-vmd' }, idleMotionName: '', isRegistered: registered, idle: asleep })
    expect(director.diagnostics.stance).toBe('sleep')
    expect(result).toEqual({ motion: 'sleep-vmd', changed: true, reports: [] })
  })

  it('ignores a stance slot whose motion is not registered on this model and rests without a clip instead', () => {
    const director = new MMDStanceDirector()
    director.update({ interaction: quiet, nowMs: EPOCH_MS, performance: idle, slots: { sit: 'missing' }, idleMotionName: '', isRegistered: () => false })
    director.update({ interaction: quiet, nowMs: EPOCH_MS + 200_000, performance: idle, slots: { sit: 'missing' }, idleMotionName: '', isRegistered: () => false })
    expect(director.diagnostics).toMatchObject({ stance: 'stand', stanceReason: 'no-sit-slot' })
    director.update({ interaction: quiet, nowMs: EPOCH_MS + 201_000, performance: idle, slots: { sit: 'missing' }, idleMotionName: '', isRegistered: () => false, idle: { settled: true, asleep: false } })
    expect(director.diagnostics).toMatchObject({ stance: 'stand', stanceReason: 'rest-fallback' })
  })

  it('cross-fades a stance switch on the base layer without pose pops', async () => {
    const { mmd, rig, input, bones, bone } = bodyFixture()
    const animation = createMMDAnimationManager(mmd, { physicsEnabled: false })
    const director = new MMDStanceDirector()
    const body = new MMDBody(mmd, rig, { modelKey: 'stance', input: () => ({ ...input, stanceClips: director.baseClips, target: new Vector3(4, 21, 30) }) })
    animation.pipeline.poseStages.push(...body.poseStages)
    animation.pipeline.surfaceStages.push(body.surfaceStage)
    await animation.init()
    animation.registerClip('stand', pose('stand', 10, 0, 0))
    animation.registerClip('sit', pose('sit', 3.5, -80 * Math.PI / 180, 80 * Math.PI / 180))

    // The global idle names the sit clip, as the import handler would after
    // importing it first; the per-model idle slot owns standing instead.
    const slots: MMDStanceSlots = { idle: 'stand', sit: 'sit' }
    const centerY = () => mmd.mesh.worldToLocal(bone('センター').getWorldPosition(new Vector3())).y
    const previous = bones.map(b => b.getWorldQuaternion(new Quaternion()))
    let offset = 0
    let maxDelta = 0
    let standingY = Number.NaN
    let transitionFrames = 0
    for (let frame = 0; frame < 360; frame++) {
      if (frame === 120)
        offset += 120_000
      const clocks = frameClocks(EPOCH_MS + frame * 1000 / 60, offset)
      // Natural settles her in from the skip on, as it would after two minutes of idle.
      const base = director.update({ interaction: quiet, nowMs: clocks.directorMs, performance: idle, slots, idleMotionName: 'sit', isRegistered: name => animation.availableClips().includes(name), idle: { settled: frame >= 120, asleep: false } })
      if (base.changed)
        animation.setBaseMotion(base.motion)
      animation.update(1 / 60)
      if (frame === 119) {
        standingY = centerY()
        expect(animation.snapshot().idle).toBe('stand')
      }
      if (frame > 120 && centerY() < standingY - 0.01 && centerY() > standingY - 6.49)
        transitionFrames++
      if (frame > 30) {
        bones.forEach((b, index) => {
          const current = b.getWorldQuaternion(new Quaternion())
          maxDelta = Math.max(maxDelta, current.angleTo(previous[index]))
        })
      }
      bones.forEach((b, index) => b.getWorldQuaternion(previous[index]))
    }

    expect(director.diagnostics.stance).toBe('sit')
    expect(animation.snapshot().idle).toBe('sit')
    expect(standingY - centerY()).toBeGreaterThan(4)
    // 0.6 s at 60 fps; a cut would finish in one or two frames.
    expect(transitionFrames).toBeGreaterThanOrEqual(30)
    expect(transitionFrames).toBeLessThanOrEqual(40)
    expect(maxDelta * 180 / Math.PI).toBeLessThan(5)
  })
})

describe('mmd stance director in the stage world', () => {
  const registered = () => true
  const talking: Pick<PerformanceState, 'mode' | 'attention' | 'away'> = { mode: 'talking', attention: 'camera', away: false }
  const world = (patch: Partial<MMDStanceWorld> = {}): MMDStanceWorld => ({
    ...NO_WORLD_BODY_INPUT,
    ground: { minX: -10, maxX: 10 },
    legLength: 1,
    ...patch,
  })
  function frame(director: MMDStanceDirector, atMs: number, input: MMDStanceWorld, performance = idle, offsetMs = 0, interaction: MMDStanceInteraction = quiet) {
    return director.update({
      interaction,
      nowMs: frameClocks(EPOCH_MS + atMs, offsetMs).directorMs,
      performance,
      slots: {},
      idleMotionName: '',
      isRegistered: registered,
      world: input,
    })
  }

  it('walks to the spot beside the chat after an unfold', () => {
    const director = new MMDStanceDirector()
    frame(director, 0, world())
    expect(director.diagnostics).toMatchObject({ goalX: null, reason: 'stay' })
    frame(director, 100, world({ chat: { x: 5, standX: 4 } }), idle, 0, { ...quiet, attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 } })
    expect(director.diagnostics).toMatchObject({ goalX: 4, reason: 'approach-chat', urgency: GOAL_URGENCY.approachChat })
    expect(director.intent?.locomotion).toMatchObject({ goalX: 4, reason: 'approach-chat' })
  })

  it('stands on the other side of a chat at the ground edge when her side has no ground beside it', () => {
    const legLength = 9
    const halfWidth = 4.9
    const ground = { minX: 5.9, maxX: 88 }
    // Measured on the real surface: a 380 DIP chat at x 94 DIP, 0.065 units per DIP, her root behind it at x 8.
    const chat = { minX: 6.1, maxX: 30.9 }
    const director = new MMDStanceDirector()
    const input = (patch: Partial<MMDStanceWorld>) => world({ ground, legLength, rootX: 8, homeX: 35.7, ...patch })
    frame(director, 0, input({}))
    frame(director, 100, input({ chat: chatStand(chat, 8, halfWidth, legLength, ground) }), idle, 0, { ...quiet, attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 } })

    const goalX = director.diagnostics.goalX!
    expect(goalX).toBeCloseTo(chat.maxX + halfWidth + CHAT_STAND_GAP_LEGS * legLength)
    expect(goalX - halfWidth).toBeGreaterThanOrEqual(chat.maxX)
  })

  it('stops beside a 380 DIP chat for either root side and either home side, never over it', () => {
    const unitsPerDip = 1 / 15
    const legLength = 9
    const halfWidth = 2.7
    // A 380 DIP chat centred at x 0, inside a wide ground line.
    const chat = { minX: -190 * unitsPerDip, maxX: 190 * unitsPerDip }
    for (const rootSide of [1, -1]) {
      for (const homeSide of [1, -1]) {
        const rootX = rootSide * 30
        const homeX = homeSide * 40
        const director = new MMDStanceDirector()
        const input = (patch: Partial<MMDStanceWorld>) => world({ ground: { minX: -80, maxX: 80 }, legLength, rootX, homeX, ...patch })
        frame(director, 0, input({}))
        frame(director, 100, input({ chat: chatStand(chat, rootX, halfWidth, legLength, { minX: -80, maxX: 80 }) }), idle, 0, { ...quiet, attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 } })
        const goalX = director.diagnostics.goalX!
        const edge = rootSide > 0 ? chat.maxX : chat.minX
        const label = `root ${rootSide > 0 ? 'right' : 'left'}, home ${homeSide > 0 ? 'right' : 'left'}`
        expect(director.diagnostics.reason, label).toBe('approach-chat')
        expect(goalX, label).toBeCloseTo(edge + rootSide * (halfWidth + CHAT_STAND_GAP_LEGS * legLength))
        // Her body rect [goalX - halfWidth, goalX + halfWidth] does not overlap the chat.
        expect(goalX - halfWidth >= chat.maxX || goalX + halfWidth <= chat.minX, label).toBe(true)
      }
    }
  })

  it('stops beside a chat that home overlaps, for the chat and for come_here, on either side', () => {
    const ground = { minX: -20, maxX: 20 }
    const chat = { minX: -1, maxX: 1 }
    const halfWidth = 0.5
    const opened = { ...quiet, attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 } }
    for (const side of [-1, 1]) {
      // Root at -2 and home at -0.3, inside the chat, and the mirror case. Before #411 she walked to 0.25, over the chat.
      const rootX = side * 2
      const homeX = side * 0.3
      const input = (patch: Partial<MMDStanceWorld> = {}) => world({ ground, legLength: 1, rootX, homeX, chat: chatStand(chat, rootX, halfWidth, 1, ground), ...patch })
      const unfolded = new MMDStanceDirector()
      frame(unfolded, 0, input())
      frame(unfolded, 100, input(), idle, 0, opened)
      const asked = new MMDStanceDirector()
      frame(asked, 0, input())
      frame(asked, 100, input({ toolRequest: { seq: 1, kind: 'come-here' } }))

      for (const [label, director] of [['chat', unfolded], ['come_here', asked]] as const) {
        const goalX = director.diagnostics.goalX!
        expect(goalX, `${label}, side ${side}`).toBeCloseTo(side * 1.75)
        expect(goalX - halfWidth >= chat.maxX || goalX + halfWidth <= chat.minX, `${label}, side ${side}`).toBe(true)
      }
      // She turns toward the chat, not away from it, when she arrives for the chat.
      expect(Math.sign(unfolded.intent!.locomotion.arriveFacing)).toBe(-side)
    }
  })

  it('stands where the ground leaves room beside a chat at the edge of a display, and as clear of it as the ground allows', () => {
    const ground = { minX: -10, maxX: 10 }
    const halfWidth = 0.5
    // A chat against the right edge: her side has no room, the left side has.
    expect(chatStand({ minX: 8, maxX: 9.9 }, 9.5, halfWidth, 1, ground).standX).toBeCloseTo(8 - 0.75)
    // A chat against the left edge, mirrored.
    expect(chatStand({ minX: -9.9, maxX: -8 }, -9.5, halfWidth, 1, ground).standX).toBeCloseTo(-8 + 0.75)
    // A chat across almost the whole display: neither side has room, so she stops at the edge that cuts least.
    expect(chatStand({ minX: -9.6, maxX: 9.8 }, 9, halfWidth, 1, ground).standX).toBe(-10)
    expect(chatStand({ minX: -9.8, maxX: 9.6 }, -9, halfWidth, 1, ground).standX).toBe(10)
  })

  it('ignores requests that predate its first frame', () => {
    const director = new MMDStanceDirector()
    frame(director, 0, world({ chat: { x: 5, standX: 4 }, debugGoal: { seq: 2, x: 6, urgency: WALK_URGENCY } }), idle, 0, { ...quiet, attend: { untilMs: null, touchSeq: 0, chatSeq: 3, chatOpenSeq: 3 } })
    expect(director.diagnostics).toMatchObject({ goalX: null, reason: 'stay', pendingGoal: null })
  })

  it('chases a cursor eight leg lengths away after a poke', () => {
    const director = new MMDStanceDirector()
    frame(director, 0, world())
    frame(director, 1_000, world({ cursorX: 8, cursorOnStage: true }), idle, 0, { ...quiet, attend: { untilMs: EPOCH_MS + 61_000, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 } })
    expect(director.diagnostics).toMatchObject({ goalX: 7, reason: 'approach-cursor' })
  })

  it('opens an attend window on the director time of the next frame, however long the loop stalled', () => {
    const director = new MMDStanceDirector()
    const attend = new MMDAttendInbox()
    const attendFrame = (atMs: number, input: MMDStanceWorld) =>
      frame(director, atMs, input, idle, 0, { ...quiet, attend: attend.atFrame(frameClocks(EPOCH_MS + atMs, 0).directorMs) })
    attendFrame(0, world())

    // The loop stalls for two minutes, as on a paused stage, and the intent arrives before the next frame.
    attend.receive({ id: '1-attend', cause: 1, channel: 'body', kind: 'attend', target: 'cursor', attendCause: 'touch', windowMs: 60_000 })
    attendFrame(120_000, world({ cursorX: 8, cursorOnStage: true }))
    expect(director.diagnostics).toMatchObject({ goalX: 7, reason: 'approach-cursor' })
  })

  it('holds a goal while speaking, finishes the one in flight, then issues the held goal', () => {
    const director = new MMDStanceDirector()
    frame(director, 0, world())
    frame(director, 100, world({ chat: { x: 5, standX: 4 } }), idle, 0, { ...quiet, attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 } })
    expect(director.diagnostics.goalX).toBe(4)

    // Speaking starts mid-walk: the relocation finishes.
    frame(director, 4_000, world({ speaking: true, rootX: 2, locomotionMode: 'walking' }))
    expect(director.diagnostics).toMatchObject({ goalX: 4, reason: 'approach-chat' })
    frame(director, 8_000, world({ speaking: true, rootX: 4, locomotionMode: 'idle' }))
    expect(director.diagnostics.goalX).toBeNull()

    frame(director, 9_000, world({ speaking: true, rootX: 4, debugGoal: { seq: 1, x: -6, urgency: WALK_URGENCY } }))
    expect(director.diagnostics).toMatchObject({ goalX: null, pendingGoal: { x: -6, reason: 'debug' } })
    expect(director.debugGoal).toBe('held')
    frame(director, 20_000, world({ speaking: true, rootX: 4, debugGoal: { seq: 1, x: -6, urgency: WALK_URGENCY } }))
    expect(director.diagnostics.pendingGoal).not.toBeNull()
    frame(director, 21_000, world({ speaking: false, rootX: 4, debugGoal: { seq: 1, x: -6, urgency: WALK_URGENCY } }))
    expect(director.diagnostics).toMatchObject({ goalX: -6, reason: 'debug', pendingGoal: null })
    expect(director.debugGoal).toBe('issued')
  })

  it('drops a held goal after the time to live, and treats the talking performance as speaking', () => {
    const director = new MMDStanceDirector()
    frame(director, 0, world(), talking)
    frame(director, 1_000, world({ debugGoal: { seq: 1, x: -6, urgency: WALK_URGENCY } }), talking)
    expect(director.diagnostics.pendingGoal).not.toBeNull()
    frame(director, 36_000, world({ debugGoal: { seq: 1, x: -6, urgency: WALK_URGENCY } }), talking)
    expect(director.diagnostics).toMatchObject({ goalX: null, pendingGoal: null })
    frame(director, 37_000, world(), idle)
    expect(director.diagnostics.goalX).toBeNull()
  })

  it('walks home after twenty seconds with no reason', () => {
    const director = new MMDStanceDirector()
    frame(director, 0, world({ rootX: 3, homeX: 0 }))
    frame(director, 19_000, world({ rootX: 3, homeX: 0 }))
    expect(director.diagnostics.goalX).toBeNull()
    frame(director, 20_000, world({ rootX: 3, homeX: 0 }))
    expect(director.diagnostics).toMatchObject({ goalX: 0, reason: 'return-home', urgency: STROLL_URGENCY })
  })

  it('wanders when Natural asks only in roam mode, and reports its answer', () => {
    const wander = (roamMode: 'stay' | 'roam') => {
      const director = new MMDStanceDirector()
      frame(director, 0, world({ roamMode, seed: 7 }))
      frame(director, 1_000, world({ roamMode, seed: 7, wander: { seq: 1, pick: 0.9, lingerSeconds: 60 } }))
      return director.diagnostics
    }
    expect(wander('roam')).toMatchObject({ reason: 'wander', roamMode: 'roam', wanderAnswer: { seq: 1, accepted: true } })
    expect(wander('roam').goalX).not.toBeNull()
    expect(wander('stay')).toMatchObject({ goalX: null, reason: 'stay', roamMode: 'stay', wanderAnswer: { seq: 1, accepted: false } })
  })

  it('does not wander again on arrival when Natural asked for the next wander during the walk', () => {
    const director = new MMDStanceDirector()
    const roam = (patch: Partial<MMDStanceWorld> = {}) => world({ roamMode: 'roam', seed: 7, ...patch })
    frame(director, 0, roam())
    frame(director, 100, roam({ wander: { seq: 1, pick: 0.9, lingerSeconds: 60 } }))
    const first = director.diagnostics
    expect(first.reason).toBe('wander')
    const goalX = first.goalX!

    frame(director, 2_000, roam({ rootX: goalX / 2, locomotionMode: 'walking', wander: { seq: 2, pick: 0.9, lingerSeconds: 60 } }))
    expect(director.diagnostics).toMatchObject({ reason: 'wander', goalX, pendingWander: { seq: 2, pick: 0.9, lingerSeconds: 60 } })

    frame(director, 4_000, roam({ rootX: goalX, locomotionMode: 'idle', wander: { seq: 2, pick: 0.9, lingerSeconds: 60 } }))
    expect(director.diagnostics).toMatchObject({ goalX: null, reason: 'stay', pendingWander: null, wanderAnswer: { seq: 2, accepted: false } })

    frame(director, 4_100, roam({ rootX: goalX, locomotionMode: 'idle', wander: { seq: 2, pick: 0.9, lingerSeconds: 60 } }))
    expect(director.diagnostics.goalX).toBeNull()
  })

  it('keeps the errand through the walk and the stay, and ends it at the walk home', () => {
    const director = new MMDStanceDirector()
    const roam = (nowMs: number, overrides: Partial<MMDStanceWorld> = {}) => frame(director, nowMs, world({ roamMode: 'roam', seed: 7, wander: { seq: 1, pick: 0.9, lingerSeconds: 45 }, ...overrides }))
    roam(100)
    const goalX = director.diagnostics.goalX as number
    expect(wanderErrandAnswer(director.diagnostics, 1)).toBeNull()
    roam(5_000, { rootX: goalX })
    expect(director.diagnostics.reason).toBe('stay')
    expect(wanderErrandAnswer(director.diagnostics, 1)).toBeNull()
    roam(50_000, { rootX: goalX })
    expect(director.diagnostics.reason).toBe('return-home')
    expect(wanderErrandAnswer(director.diagnostics, 1)).toBe('done')
  })

  it('drops its goal and held goal when the host places her, and waits before walking home', () => {
    const director = new MMDStanceDirector()
    frame(director, 0, world())
    frame(director, 100, world({ chat: { x: 5, standX: 4 } }), idle, 0, { ...quiet, attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 } })
    frame(director, 200, world({ speaking: true, debugGoal: { seq: 1, x: 6, urgency: WALK_URGENCY } }))
    director.clearGoal()
    expect(director.diagnostics).toMatchObject({ goalX: null, reason: 'stay', pendingGoal: null })
    frame(director, 15_000, world({ rootX: 8, homeX: 0 }))
    expect(director.diagnostics.goalX).toBeNull()
    frame(director, 21_000, world({ rootX: 8, homeX: 0 }))
    expect(director.diagnostics.reason).toBe('return-home')
  })

  it('never issues a goal without a ground line', () => {
    const director = new MMDStanceDirector()
    const classic = { ...NO_WORLD_BODY_INPUT }
    frame(director, 0, classic)
    frame(director, 100, { ...classic, chat: { x: 5, standX: 4 }, debugGoal: { seq: 1, x: 6, urgency: WALK_URGENCY } }, idle, 0, { ...quiet, attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 1 } })
    expect(director.diagnostics).toMatchObject({ goalX: null, reason: 'stay', pendingGoal: null })
    expect(director.intent?.locomotion.goalX).toBeNull()
  })
})

describe('mmd stance director with clip performances', () => {
  const full: BodyActionRequest = { seq: 1, clipId: 'dance', kind: 'action', layer: 'full', loop: false, durationMs: 3_000, source: 'tool' }
  const upper: BodyActionRequest = { seq: 1, clipId: 'wave', kind: 'gesture', layer: 'upper', loop: false, durationMs: 2_000, source: 'tool' }
  const world = (patch: Partial<MMDStanceWorld> = {}): MMDStanceWorld => ({ ...NO_WORLD_BODY_INPUT, ground: { minX: -10, maxX: 10 }, legLength: 1, ...patch })

  function run(director: MMDStanceDirector, atMs: number, interaction: Partial<MMDStanceInteraction>, input?: MMDStanceWorld, baseEligible?: (name: string) => boolean) {
    return director.update({
      nowMs: EPOCH_MS + atMs,
      performance: idle,
      slots: {},
      idleMotionName: '',
      isRegistered: () => true,
      baseEligible,
      world: input,
      interaction: { ...quiet, ...interaction },
    })
  }

  it('never uses an ineligible clip as a standing base', () => {
    const eligible = (name: string) => name !== 'wave'
    expect(standingBaseMotion('wave', {}, eligible)).toBeNull()
    expect(standingBaseMotion('breathe', { idle: 'wave' }, eligible)).toBe('breathe')
    expect(standingBaseMotion('breathe', {}, eligible)).toBe('breathe')

    const director = new MMDStanceDirector()
    const result = run(director, 0, {}, undefined, eligible)
    expect(result.motion).toBeNull()
    director.update({ interaction: quiet, nowMs: EPOCH_MS + 1, performance: idle, slots: { idle: 'wave' }, idleMotionName: 'wave', isRegistered: () => true, baseEligible: eligible })
    expect(director.baseClips.has('wave')).toBe(false)
  })

  it('keeps the mind\'s refractories across a model reload, which builds a new director', () => {
    let directorMs = EPOCH_MS
    const mind = new CharacterMind({ seed: 1, clock: () => directorMs })
    mind.receive({ kind: 'performer', capabilities: MMD_NATURAL_CAPABILITIES })
    const inbox = new MMDRefractoryInbox()
    /** One scene frame: the director runs on the inbox, and its reports reach the mind, whose answer the inbox keeps. */
    const frame = (director: MMDStanceDirector, atMs: number, interaction: Partial<MMDStanceInteraction>) => {
      directorMs = EPOCH_MS + atMs
      const { reports } = run(director, atMs, { ...interaction, refractory: inbox.atFrame(directorMs) })
      for (const report of reports) {
        for (const intent of mind.receive({ kind: 'performer-report', report })) {
          if (intent.kind === 'refractory')
            inbox.receive(intent.remaining)
        }
      }
    }
    const first = new MMDStanceDirector()
    frame(first, 0, {})
    let at = 100
    frame(first, at, { actionRequest: full })
    while (first.intent?.action?.phase !== 'playing' && at < 20_000) {
      at += 100
      frame(first, at, { actionRequest: full })
    }
    expect(first.intent?.action).toMatchObject({ seq: 1, phase: 'playing' })
    // The action ends at `at + 100`; the mind stamps its refractory then.
    frame(first, at + 100, { actionRequest: full, actionFeedback: { seq: 1, state: 'finished' } })

    // The model reloads: a new director reads the same scene inbox, which stamps the refractory on this frame.
    const second = new MMDStanceDirector()
    frame(second, at + 200, { actionRequest: full })
    frame(second, at + 300, { actionRequest: { ...full, seq: 2 } })

    expect(second.diagnostics).toMatchObject({ lastActionSeq: 2, actionRefusal: 'refractory', actionRetryAfterMs: ACTION_REFRACTORY_MS - 100 })
    expect(second.intent?.action).toBeNull()
    expect(mind.refractories().actionMs).toBe(ACTION_REFRACTORY_MS - 200)
  })

  it('keeps a walk goal across a full action and issues it again after the clip finishes', () => {
    const director = new MMDStanceDirector()
    run(director, 0, {}, world())
    run(director, 100, {}, world({ debugGoal: { seq: 1, x: 6, urgency: WALK_URGENCY } }))
    expect(director.diagnostics).toMatchObject({ goalX: 6, reason: 'debug' })

    run(director, 200, { actionRequest: full }, world({ rootX: 1, locomotionMode: 'walking' }))
    expect(director.diagnostics).toMatchObject({ goalX: null, pendingGoal: { x: 6, reason: 'debug' } })
    expect(director.intent?.action).toMatchObject({ clipId: 'dance', phase: 'settling' })

    let at = 200
    while (director.intent?.action?.phase !== 'playing' && at < 20_000) {
      at += 100
      run(director, at, { actionRequest: full }, world({ rootX: 1, locomotionMode: 'idle' }))
    }
    expect(director.intent?.action).toMatchObject({ seq: 1, phase: 'playing' })
    expect(director.diagnostics.goalX).toBeNull()

    run(director, at + 100, { actionRequest: full, actionFeedback: { seq: 1, state: 'finished' } }, world({ rootX: 1, locomotionMode: 'idle' }))
    expect(director.intent?.action).toBeNull()
    expect(director.diagnostics).toMatchObject({ goalX: 6, reason: 'debug', pendingGoal: null })
  })

  it('keeps a full one-shot playing across a sent chat message with the goal pending, but a poke still ends it', () => {
    const director = new MMDStanceDirector()
    run(director, 0, {}, world())
    run(director, 100, {}, world({ debugGoal: { seq: 1, x: 6, urgency: WALK_URGENCY } }))
    run(director, 200, { actionRequest: full }, world({ rootX: 1, locomotionMode: 'walking' }))
    let at = 200
    while (director.intent?.action?.phase !== 'playing' && at < 20_000) {
      at += 100
      run(director, at, { actionRequest: full }, world({ rootX: 1, locomotionMode: 'idle' }))
    }
    expect(director.intent?.action).toMatchObject({ seq: 1, phase: 'playing' })

    run(director, at + 100, { actionRequest: full, attend: { untilMs: EPOCH_MS + at + 60_100, touchSeq: 0, chatSeq: 1, chatOpenSeq: 0 } }, world({ rootX: 1 }))
    expect(director.intent?.action).toMatchObject({ seq: 1, phase: 'playing' })
    expect(director.diagnostics).toMatchObject({ goalX: null, pendingGoal: { x: 6, reason: 'debug' } })

    run(director, at + 200, { actionRequest: full, attend: { untilMs: null, touchSeq: 0, chatSeq: 1, chatOpenSeq: 0 }, actionFeedback: { seq: 1, state: 'finished' } }, world({ rootX: 1 }))
    expect(director.intent?.action).toBeNull()
    expect(director.diagnostics).toMatchObject({ goalX: 6, pendingGoal: null })

    const poked = new MMDStanceDirector()
    run(poked, 0, {})
    let pokedAt = 0
    while (poked.intent?.action?.phase !== 'playing' && pokedAt < 20_000) {
      pokedAt += 100
      run(poked, pokedAt, { actionRequest: full })
    }
    run(poked, pokedAt + 100, { actionRequest: full, attend: { untilMs: null, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 } })
    expect(poked.intent?.action).toBeNull()
  })

  it('accepts an action request without a world, reaches playing and ends a full clip on a poke', () => {
    const director = new MMDStanceDirector()
    run(director, 0, {})
    run(director, 100, { actionRequest: upper })
    expect(director.diagnostics).toMatchObject({ lastActionSeq: 1, performing: { clipId: 'wave', layer: 'upper', phase: 'playing' } })

    run(director, 3_000, { actionRequest: upper, actionFeedback: { seq: 1, state: 'finished' } })
    expect(director.diagnostics.performing).toBeNull()

    const dance = { ...full, seq: 2 }
    let at = 3_000
    while (director.intent?.action?.phase !== 'playing' && at < 30_000) {
      at += 100
      run(director, at, { actionRequest: dance })
    }
    expect(director.intent?.action).toMatchObject({ seq: 2, layer: 'full', phase: 'playing' })
    run(director, at + 100, { actionRequest: dance, attend: { untilMs: EPOCH_MS + at + 60_100, touchSeq: 1, chatSeq: 0, chatOpenSeq: 0 } })
    expect(director.intent?.action).toBeNull()
    expect(director.diagnostics.lastActionSeq).toBe(2)
  })
})

describe('wanderErrandAnswer', () => {
  it('answers a refused wander at once, and an accepted one only once she has left where it took her', () => {
    expect(wanderErrandAnswer({ wanderAnswer: null, wanderStay: null }, 1)).toBeNull()
    expect(wanderErrandAnswer({ wanderAnswer: { seq: 1, accepted: false }, wanderStay: null }, 1)).toBe('refused')
    expect(wanderErrandAnswer({ wanderAnswer: { seq: 1, accepted: true }, wanderStay: { seq: 1, lingerSeconds: 60 } }, 1)).toBeNull()
    expect(wanderErrandAnswer({ wanderAnswer: { seq: 1, accepted: true }, wanderStay: null }, 1)).toBe('done')
    // An answer to an older errand says nothing about this one.
    expect(wanderErrandAnswer({ wanderAnswer: { seq: 1, accepted: true }, wanderStay: null }, 2)).toBeNull()
  })
})

describe('directorIdleStates', () => {
  it('reports asleep only while a sleep is under way, and settled as the mind\'s settle intent says', () => {
    const sleep = { kind: 'sleep', releasedAt: null }
    expect(directorIdleStates(false, null)).toEqual({ settled: false, asleep: false })
    expect(directorIdleStates(true, { kind: 'yawn', releasedAt: null })).toEqual({ settled: true, asleep: false })
    expect(directorIdleStates(true, sleep)).toEqual({ settled: true, asleep: true })
    expect(directorIdleStates(false, { ...sleep, releasedAt: 12 })).toEqual({ settled: false, asleep: false })
  })
})
