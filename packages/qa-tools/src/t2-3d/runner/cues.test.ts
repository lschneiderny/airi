import type { MotionTraceEvent } from '@proj-airi/motion-driver-humanoid/motion-trace'

import type { Motion3dClipControl } from './cues'

import { STROLL_URGENCY, WALK_URGENCY } from '@proj-airi/motion-driver-humanoid/types'
import { moveStep, restHold } from '@proj-airi/motion-driver-natural/cursor-attention'
import { expect, it, vi } from 'vitest'

import { cueDue, cueFrame, Motion3dCueDriver } from './cues'

function fakeStage() {
  const conductor = { emotion: vi.fn(), gesture: vi.fn(), touch: vi.fn(), chat: vi.fn(), idlePlay: vi.fn() }
  return { conductor, holdPet: vi.fn() }
}

function boundary(clip: Motion3dClipControl | null = null) {
  const stage = fakeStage()
  const events: MotionTraceEvent[] = []
  const driver = new Motion3dCueDriver(stage, 2, event => events.push(event), clip)
  return { stage, events, driver }
}

it('maps gaze head widths and clearing to attention and labelled events', () => {
  const { driver, events } = boundary()
  driver.apply({ at: 0, kind: 'gaze', cursor: { x: 1.5, y: 0 } }, 10)
  expect(driver.cursor).toEqual({ x: 1.5, y: 0 })
  expect(driver.performance.attention).toBe('cursor')
  expect(events[0]).toMatchObject({ t: 10, kind: 'gaze-jump', yaw: Math.asin(0.5), pitch: 0, source: 'scenario' })
  driver.apply({ at: 1, kind: 'gaze', cursor: null }, 11)
  expect(driver.cursor).toBeNull()
  expect(driver.performance.attention).toBe('camera')
})

it('holds a directed look still, labels it and returns control on the next gaze cue', () => {
  const { driver, events } = boundary()
  const cursor = { x: -2, y: 0.2 }
  driver.apply({ at: 0, kind: 'gaze', cursor, directed: true }, 10)
  driver.step(10.5)
  expect(driver.directedLook).toBe(true)
  expect(driver.cursor).toEqual(cursor)
  expect(events.map(event => event.kind === 'marker' ? event.label : event.kind)).toEqual(['gaze-jump', 'directed-look'])
  driver.apply({ at: 1, kind: 'gaze', cursor: null }, 11)
  driver.step(11.5)
  expect(driver.directedLook).toBe(false)
  expect(driver.cursor).toBeNull()
})

it('keeps a held gaze cursor moving by Natural\'s move step, as a hand on the mouse does', () => {
  for (const degrees of [0, 15, 80, -80]) {
    const { driver } = boundary()
    const target = { x: 3 * Math.sin(degrees * Math.PI / 180), y: 0 }
    driver.apply({ at: 0, kind: 'gaze', cursor: target }, 10)
    let anchor = { ...target }
    let movedAt = 10
    let longestRest = 0
    let farthest = 0
    for (let frame = 0; frame <= 5 * 60; frame++) {
      const t = 10 + frame / 60
      driver.step(t)
      const cursor = driver.cursor!
      // The scenario maps a cursor to angles by asin(x / 3) and asin(y / 3).
      expect(Math.max(Math.abs(cursor.x), Math.abs(cursor.y)), `${degrees} deg`).toBeLessThanOrEqual(3)
      farthest = Math.max(farthest, Math.hypot(Math.asin(cursor.x / 3) - Math.asin(target.x / 3), Math.asin(cursor.y / 3)) * 180 / Math.PI)
      if (Math.hypot(cursor.x - anchor.x, cursor.y - anchor.y) >= moveStep) {
        anchor = { ...cursor }
        movedAt = t
      }
      longestRest = Math.max(longestRest, t - movedAt)
    }
    expect(longestRest, `${degrees} deg`).toBeLessThan(restHold)
    expect(farthest, `${degrees} deg`).toBeLessThan(2.5)
  }
})

it('samples voice envelopes at 60 Hz, records peaks when due and ends speech', () => {
  const { driver, events } = boundary()
  driver.apply({ at: 0, kind: 'voice', seconds: 0.05, envelope: [0.2, 0.9, 0.4], emphasis: [{ at: 1 / 60, strength: 0.9 }] }, 10)
  driver.step(10 + 1 / 60)
  expect(driver.voice).toEqual({ speaking: true, speechActiveOrRecent: true, level: 0.9 })
  expect(driver.performance.mode).toBe('talking')
  expect(events.filter(event => event.kind === 'emphasis')).toEqual([{ t: 10 + 1 / 60, kind: 'emphasis', strength: 0.9, source: 'scenario' }])
  driver.step(10.05)
  expect(driver.voice.speaking).toBe(false)
  expect(driver.voice.level).toBe(0)
  expect(driver.performance.mode).toBe('idle')
})

it('sends an emotion cue to the mind at its band\'s nominal, as the motion lab does, and a placebo nowhere', () => {
  const { stage, driver, events } = boundary()
  driver.apply({ at: 0, kind: 'emotion', emotion: 'angry', band: 'clear', trialId: 'trial' }, 10)
  expect(stage.conductor.emotion).toHaveBeenCalledExactlyOnceWith('angry', 0.6, 'devtools')
  driver.apply({ at: 12, kind: 'placebo', trialId: 'null' }, 22)
  expect(stage.conductor.emotion).toHaveBeenCalledTimes(1)
  expect(events).toEqual([
    { t: 10, kind: 'emotion', emotion: 'angry', band: 'clear', phase: 'pulse', trialId: 'trial' },
    { t: 22, kind: 'emotion', emotion: 'neutral', band: 'clear', phase: 'placebo', trialId: 'null' },
  ])
})

it('sends a gesture cue to the mind with its count', () => {
  const { stage, driver } = boundary()
  driver.apply({ at: 0, kind: 'gesture', gesture: 'nod', count: 2 }, 0)
  driver.apply({ at: 1, kind: 'gesture', gesture: 'shake' }, 1)
  expect(stage.conductor.gesture.mock.calls).toEqual([['nod', 2, 'devtools'], ['shake', 1, 'devtools']])
})

it('reports pokes and pets to the mind as the stage classifies them, holding the pet hand for the pet\'s span', () => {
  const { stage, driver, events } = boundary()
  driver.apply({ at: 0, kind: 'touch', touch: 'poke', region: 'body', x: 0.2, y: -0.4 }, 10)
  driver.apply({ at: 1, kind: 'touch', touch: 'pet-start', region: 'head', x: 0.1, y: 0.3 }, 11)
  driver.apply({ at: 5, kind: 'touch', touch: 'pet-end', region: 'head', x: 0, y: 0 }, 15)
  expect(stage.conductor.touch.mock.calls).toEqual([
    [{ gesture: 'poke', region: 'body', point: { x: 0.2, y: -0.4 } }],
    [{ gesture: 'pet-start', region: 'head' }],
    [{ gesture: 'pet-end', region: 'head', durationMs: 4000 }],
  ])
  // The hand is held before the mind may grant the pet, and withdrawn after it answers the end.
  expect(stage.holdPet.mock.calls).toEqual([[{ x: 0.1, y: 0.3 }], [null]])
  expect(stage.holdPet.mock.invocationCallOrder[0]).toBeLessThan(stage.conductor.touch.mock.invocationCallOrder[1])
  expect(stage.holdPet.mock.invocationCallOrder[1]).toBeGreaterThan(stage.conductor.touch.mock.invocationCallOrder[2])
  expect(events.map(event => event.kind === 'touch' && event.touch)).toEqual(['poke', 'pet-start', 'pet-end'])
})

it('refuses a pet end without its start', () => {
  const { driver } = boundary()
  expect(() => driver.apply({ at: 0, kind: 'touch', touch: 'pet-end', region: 'head', x: 0, y: 0 }, 0)).toThrow(TypeError)
})

it('scales goals by leg length and signals cancellation', () => {
  const { driver, events } = boundary()
  driver.apply({ at: 0, kind: 'goal', x: 30, urgency: STROLL_URGENCY }, 0)
  expect(driver.debugGoal).toEqual({ seq: 1, x: 60, urgency: STROLL_URGENCY })
  driver.apply({ at: 1, kind: 'goal', x: null, urgency: WALK_URGENCY }, 1)
  expect(driver.debugGoal).toBeNull()
  expect(driver.goalCancelled).toBe(true)
  expect(events[1]).toEqual({ t: 1, kind: 'goal', x: null, urgency: null })
})

it('sets energy, shows and hides the chat with an unfold sent to the mind, and drives the clip with labelled markers', () => {
  const clip = { claim: vi.fn(), release: vi.fn() }
  const { stage, driver, events } = boundary(clip)
  expect(driver.energy).toBe(0.5)
  driver.apply({ at: 0, kind: 'energy', level: 0.85 }, 0)
  driver.apply({ at: 1, kind: 'chat', target: { x: 1, y: -0.5 }, unfold: true }, 1)
  expect(driver.energy).toBe(0.85)
  expect(driver.chat).toEqual({ target: { x: 1, y: -0.5 }, typing: false })
  expect(stage.conductor.chat).toHaveBeenCalledExactlyOnceWith('unfold')
  driver.apply({ at: 2, kind: 'clip-claim' }, 2)
  driver.apply({ at: 3, kind: 'clip-release' }, 3)
  driver.apply({ at: 4, kind: 'chat', target: null, unfold: false }, 4)
  expect(driver.chat).toBeNull()
  expect(stage.conductor.chat).toHaveBeenCalledTimes(1)
  expect(clip.claim).toHaveBeenCalledTimes(1)
  expect(clip.release).toHaveBeenCalledTimes(1)
  expect(events.map(event => event.kind === 'marker' ? event.label : event.kind)).toEqual(['energy:0.85', 'chat:show:unfold', 'clip-claim', 'clip-release', 'chat:hide'])
})

it('asks the mind to play an idle act by name and labels it', () => {
  const { stage, driver, events } = boundary()
  driver.apply({ at: 3, kind: 'idle-play', act: 'shoulder-roll' }, 3)
  expect(stage.conductor.idlePlay).toHaveBeenCalledExactlyOnceWith('shoulder-roll')
  expect(events).toEqual([{ t: 3, kind: 'marker', label: 'play:shoulder-roll' }])
})

it('refuses a clip cue without the runner clip', () => {
  const { driver } = boundary()
  expect(() => driver.apply({ at: 0, kind: 'clip-claim' }, 0)).toThrow(TypeError)
})

it('sets activity and away, records an away activity as mode away, and records observation markers without a stimulus', () => {
  const { driver, events } = boundary()
  driver.apply({ at: 0, kind: 'activity', mode: 'watching', away: true }, 0)
  driver.apply({ at: 1, kind: 'marker', label: 'observe' }, 1)
  expect(driver.performance).toMatchObject({ mode: 'watching', away: true })
  driver.apply({ at: 2, kind: 'activity', mode: 'listening' }, 2)
  expect(driver.performance).toMatchObject({ mode: 'listening', away: false })
  expect(events).toEqual([{ t: 0, kind: 'mode', mode: 'away' }, { t: 1, kind: 'marker', label: 'observe' }, { t: 2, kind: 'mode', mode: 'listening' }])
})

it('holds a mood cue for the body without a stimulus, and labels it', () => {
  const { stage, driver, events } = boundary()
  expect(driver.bodyMood).toBeNull()
  driver.apply({ at: 0, kind: 'mood', mood: { valence: -0.8, arousal: -0.6, tension: 0.15 } }, 3)
  expect(driver.bodyMood).toEqual({ valence: -0.8, arousal: -0.6, tension: 0.15 })
  expect(stage.conductor.emotion).not.toHaveBeenCalled()
  expect(events).toEqual([{ t: 3, kind: 'marker', label: 'mood:-0.8,-0.6,0.15' }])
})

it('holds the skeleton from a hold cue on and marks it', () => {
  const { driver, events } = boundary()
  expect(driver.holding).toBe(false)
  driver.apply({ at: 26, kind: 'hold' }, 36)
  expect(driver.holding).toBe(true)
  expect(events).toEqual([{ t: 36, kind: 'marker', label: 'hold' }])
})

it('finds the run frame on which the runner applies a cue, warm-up included', () => {
  expect(cueFrame(20, 10)).toBe(1800)
  // A cue between frames applies on the next one.
  expect(cueFrame(20.004, 10)).toBe(1801)
  // A cue before the run applies on its first frame.
  expect(cueFrame(-12, 10)).toBe(0)
  for (const at of [0, 0.1, 20.004, 7 / 3]) {
    const frame = cueFrame(at, 10.004)
    expect([cueDue(at, frame - 1, 10.004), cueDue(at, frame, 10.004)]).toEqual([false, true])
  }
})
