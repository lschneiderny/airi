import type { PerformanceState } from '@proj-airi/stage-shared/performance-state'

import type { IdleReport } from './idle-schedule'
import type { NaturalAttentionEvent, NaturalMotionEvent } from './natural-motion'

import { defaultExpressionPerformanceSettings, Emotion } from '@proj-airi/stage-shared/expression-performance'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { NaturalBreathLayer } from './breath'
import { lostTau, mapCursor, releaseAt } from './cursor-attention'
import { answerCursorReports } from './cursor-report-answers'
import { NaturalPerformanceEnergy } from './energy'
import { NaturalGazeLayer } from './gaze'
import { NaturalHoldLayer } from './hold'
import { NaturalMotion } from './natural-motion'
import { NaturalPostureLayers } from './posture'
import { withPostureShiftsHeld } from './posture-shift-hold'
import { NaturalSpeechEmphasis } from './speech-emphasis'

import * as random from './random'

const idle: PerformanceState = { mode: 'idle', attention: 'camera', away: false }

// The character mind draws every cursor episode; here each controller answers its own reports as the mind would.
let stopAnswering: () => void
/** Answers the cursor reports of every controller made from now on with the mind's draws on a stream of `seed`. */
function answerWith(seed: number) {
  stopAnswering?.()
  stopAnswering = answerCursorReports(seed)
}
beforeEach(() => answerWith(1))
afterEach(() => stopAnswering())
const headAxes = ['headX', 'headY', 'headZ'] as const

it.each([
  { band: 'slight', intensity: 0.25 },
  { band: 'clear', intensity: 0.6 },
  { band: 'strong', intensity: 0.9 },
] as const)('isolates $band recruitment at the facade', ({ band, intensity }) => {
  const motion = new NaturalMotion({ seed: 41 })
  const control = new NaturalMotion({ seed: 41 })
  motion.setPerformanceSettings({ ...defaultExpressionPerformanceSettings, heldEmotions: false, mood: false })
  motion.impulse({ id: band, emotion: Emotion.Happy, nominal: intensity, intensity, band, escalation: false })
  motion.advance(0)
  control.advance(0)
  let headPeak = 0
  let bodyPeak = 0
  let facePeak = 0
  for (let i = 0; i <= 8 * 120; i++) {
    const actual = motion.advance(i / 120)
    const baseline = control.advance(i / 120)
    headPeak = Math.max(headPeak, Math.hypot(...headAxes.map(axis => actual.pose[axis] - baseline.pose[axis])))
    bodyPeak = Math.max(bodyPeak, Math.hypot(...(['bodyX', 'bodyY', 'bodyZ'] as const).map(axis => actual.pose[axis]! - baseline.pose[axis]!)))
    facePeak = Math.max(facePeak, actual.face.eyeSmile - baseline.face.eyeSmile)
  }
  expect(facePeak).toBeGreaterThan(0)
  if (band === 'slight')
    expect(headPeak).toBe(0)
  if (band === 'clear')
    expect(headPeak).toBeGreaterThanOrEqual(0.05)
  if (band === 'strong')
    expect(bodyPeak).toBeGreaterThan(0)
  else
    expect(bodyPeak).toBe(0)
})

// Each dose is the character mind's `moodEpisodeDose` of the episode from its initial mood.
it.each([
  { band: 'slight', intensity: 0.25, mood: { valence: 0.02625, arousal: 0.01875, tension: -0.0075 } },
  { band: 'clear', intensity: 0.6, mood: { valence: 0.105, arousal: 0.075, tension: -0.03 } },
  { band: 'strong', intensity: 0.9, mood: { valence: 0.252, arousal: 0.18, tension: -0.072 } },
] as const)('isolates $band recruitment from mood posture modulation', ({ band, intensity, mood }) => {
  const episode = { id: band, emotion: Emotion.Happy, nominal: intensity, intensity, band, escalation: false } as const
  const motion = new NaturalMotion({ seed: 41 })
  const matched = new NaturalMotion({ seed: 41 })
  const rest = new NaturalMotion({ seed: 41 })
  // The matched control receives the same episode but its band gains are zero, so only mood and shared overlays remain.
  const withoutRecruitment = structuredClone(defaultExpressionPerformanceSettings)
  withoutRecruitment.heldEmotions = false
  withoutRecruitment.naturalBands.headGain = 0
  withoutRecruitment.naturalBands.bodyGain = 0
  motion.setPerformanceSettings({ ...defaultExpressionPerformanceSettings, heldEmotions: false })
  matched.setPerformanceSettings(withoutRecruitment)
  rest.setPerformanceSettings({ ...withoutRecruitment, mood: false })
  // The mind's mood dose travels beside the episode; `rest` has mood off and ignores it.
  const dose = { id: `${band}@0`, ...mood }
  for (const instance of [motion, matched, rest]) {
    instance.advance(0)
    instance.impulse(episode)
    instance.advance(0)
    instance.addMood(dose)
    instance.advance(0)
  }
  let moodHeadPeak = 0
  let headPulsePeak = 0
  let moodBodyPeak = 0
  let bodyLeanPeak = 0
  for (let i = 0; i <= 8 * 120; i++) {
    const actual = motion.advance(i / 120)
    const control = matched.advance(i / 120)
    const baseline = rest.advance(i / 120)
    moodHeadPeak = Math.max(moodHeadPeak, Math.hypot(...headAxes.map(axis => control.pose[axis] - baseline.pose[axis])))
    headPulsePeak = Math.max(headPulsePeak, Math.hypot(...headAxes.map(axis => actual.pose[axis] - control.pose[axis])))
    moodBodyPeak = Math.max(moodBodyPeak, Math.hypot(...(['bodyX', 'bodyY', 'bodyZ'] as const).map(axis => control.pose[axis]! - baseline.pose[axis]!)))
    bodyLeanPeak = Math.max(bodyLeanPeak, Math.hypot(...(['bodyX', 'bodyY', 'bodyZ'] as const).map(axis => actual.pose[axis]! - control.pose[axis]!)))
  }
  // Mood alone legitimately shifts posture, so recruitment is measured against the matched-mood control.
  expect(moodHeadPeak).toBeGreaterThan(0)
  if (band === 'slight')
    expect(headPulsePeak).toBe(0)
  if (band === 'clear')
    expect(headPulsePeak).toBeGreaterThanOrEqual(0.05)
  if (band === 'strong')
    expect(bodyLeanPeak).toBeGreaterThan(0)
  else
    expect(bodyLeanPeak).toBe(0)
  expect(moodBodyPeak).toBeGreaterThan(0)
})

it.each(['wake', 'screen-change'] as const)('starts the fixed reacting overlay for desktop %s', (reaction) => {
  const react = vi.spyOn(NaturalPerformanceEnergy.prototype, 'react')
  try {
    const motion = new NaturalMotion({ seed: 41 })
    motion.advance(0, { performance: { state: idle, energy: 0.5 } })
    motion.react(reaction)
    motion.advance(0)
    motion.advance(2 / 120)
    expect(react).toHaveBeenCalledWith(expect.any(Number))
  }
  finally {
    react.mockRestore()
  }
})

it('recruits body lean without writing physics-owned body axes', () => {
  const motion = new NaturalMotion({ seed: 41 })
  motion.setPerformanceSettings({ ...defaultExpressionPerformanceSettings, heldEmotions: false })
  const control = new NaturalMotion({ seed: 41 })
  motion.setRigTraits({ bodyFromHeadPhysics: { x: true, y: false, z: true } })
  motion.impulse({ id: 'strong', emotion: Emotion.Happy, nominal: 0.9, intensity: 0.9, band: 'strong', escalation: false })
  motion.advance(0)
  control.advance(0)
  let peak = 0
  for (let i = 0; i <= 120; i++) {
    const frame = motion.advance(i / 120)
    const baseline = control.advance(i / 120)
    expect(frame.pose.bodyX).toBeNull()
    expect(frame.pose.bodyZ).toBeNull()
    peak = Math.max(peak, Math.abs(frame.pose.bodyY! - baseline.pose.bodyY!))
  }
  expect(peak).toBeGreaterThan(0)
})

type Frame = ReturnType<NaturalMotion['advance']>

function maximumDelta(a: Frame, b: Frame, axes = Object.keys(a.pose) as (keyof Frame['pose'])[]) {
  // Without a rig profile no axis is null; a null on either side counts as a full-range jump.
  return Math.max(...axes.map((axis) => {
    const [from, to] = [a.pose[axis], b.pose[axis]]
    return from === null || to === null ? 2 : Math.abs(from - to)
  }))
}

function standardDeviation(values: number[]) {
  const mean = values.reduce((sum, value) => sum + value, 0) / values.length
  return Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length)
}

describe('natural motion', () => {
  it('establishes its time origin and home posture on first advance', () => {
    const late = new NaturalMotion({ seed: 7 })
    const early = new NaturalMotion({ seed: 7 })
    const initial = late.advance(100)
    expect(initial.pose.headX).toBe(0)
    expect(initial.pose.headY).toBeCloseTo(-0.1, 12)
    expect(initial.fixation).toEqual({ x: 0, y: 0 })
    early.advance(0)
    expect(late.advance(102.5)).toEqual(early.advance(2.5))
  })

  it('keeps zero-duration advances idempotent', () => {
    const motion = new NaturalMotion({ seed: 3 })
    motion.advance(0)
    const frame = motion.advance(4.2)
    expect(motion.advance(4.2)).toEqual(frame)
    motion.advance(4.2, { cursor: null })
    expect(motion.advance(4.2)).toEqual(frame)
  })

  it('keeps every output finite and within normalized bounds', () => {
    const motion = new NaturalMotion({ seed: 11 })
    let finite = true
    let maximum = 0
    for (let frame = 0; frame <= 10 * 60 * 60; frame++) {
      const time = frame / 60
      // Alternate extreme cursor attention with autonomous motion.
      if (frame % 600 === 0)
        motion.advance(time, { cursor: frame % 1200 === 0 ? { x: 1, y: -1 } : null })
      for (const value of Object.values(motion.advance(time).pose)) {
        finite &&= value !== null && Number.isFinite(value)
        maximum = Math.max(maximum, Math.abs(value ?? 0))
      }
    }
    expect(finite).toBe(true)
    expect(maximum).toBeLessThanOrEqual(1)
  })

  it('freezes during suspension and resumes without a jump or reset', () => {
    const suspended = new NaturalMotion({ seed: 5 })
    const continuous = new NaturalMotion({ seed: 5 })
    suspended.advance(0)
    continuous.advance(0)
    suspended.advance(30)
    suspended.advance(30)
    suspended.suspend(true)
    const frozen = suspended.advance(30)
    expect(suspended.advance(100)).toEqual(frozen)
    suspended.advance(100)
    suspended.suspend(false)
    expect(suspended.advance(100)).toEqual(frozen)
    const resumed = suspended.advance(100 + 1 / 60)
    expect(maximumDelta(resumed, frozen)).toBeLessThan(0.02)
    // Active time continues where it stopped, so the path matches an uninterrupted run.
    expect(maximumDelta(resumed, continuous.advance(30 + 1 / 60))).toBeLessThan(1e-9)
  })

  it('returns from cursor expiry gradually without resetting followers', () => {
    const motion = new NaturalMotion({ seed: 9 })
    motion.advance(0)
    motion.advance(2, { cursor: { x: 1, y: 1 } })
    const attended = motion.advance(2.5)
    motion.advance(2.5, { cursor: null })
    expect(motion.advance(2.5)).toEqual(attended)
    const released = motion.advance(2.5 + 1 / 60)
    // Loss fades attention before releasing pursuit; head and body must not snap.
    expect(maximumDelta(released, attended, ['headX', 'headY', 'headZ', 'bodyX', 'bodyY', 'bodyZ'])).toBeLessThan(0.02)
    expect(Math.hypot(released.fixation.x - attended.fixation.x, released.fixation.y - attended.fixation.y)).toBeLessThan(1.5 / 60)
    expect(released.fixation.x).toBeGreaterThan(mapCursor({ x: 1, y: 1 }).eye.x - 0.05)
    // From weight <= 1, loss crosses releaseAt by lostTau * ln(1/releaseAt).
    // Disengagement then allows a 0.3 s hold and a saccade of at most 0.09 s.
    const autonomousAt = 2.5 + lostTau * Math.log(1 / releaseAt) + 0.3 + 0.09 + 2 / 120
    expect(motion.advance(autonomousAt).fixation.x).toBeLessThan(0.2)
  })

  it('keeps disabled cursor input equivalent to autonomous output', () => {
    const motion = new NaturalMotion({ seed: 13 })
    const reference = new NaturalMotion({ seed: 13 })
    motion.advance(0)
    reference.advance(0)
    for (const time of [0.1, 1.4, 1.8, 5, 10]) {
      motion.advance(time, { cursor: null })
      expect(motion.advance(time)).toEqual(reference.advance(time))
    }
  })

  it('reports physics-derived body axes as null, and changes nothing but the posture it smooths', () => {
    const motion = new NaturalMotion({ seed: 17 })
    const reference = new NaturalMotion({ seed: 17 })
    motion.setRigTraits({ bodyFromHeadPhysics: { x: true, y: false, z: false } })
    motion.advance(0)
    reference.advance(0)
    const frame = motion.advance(4)
    const expected = reference.advance(4)
    expect(frame.pose.bodyX).toBeNull()
    // The trait draws nothing: every layer outside the posture reports the reference's values.
    expect(frame.fixation).toEqual(expected.fixation)
    expect(frame.face).toEqual(expected.face)
    expect(frame.blink).toEqual(expected.blink)
    expect(frame.breath).toEqual(expected.breath)
    // The head is the reference's idle posture, late (hung body smoothing).
    expect(frame.pose.headX).not.toBe(expected.pose.headX)
    expect(frame.pose.headX).toBeCloseTo(expected.pose.headX, 1)
  })

  it('drives face, blink, and breath on every advance', () => {
    const motion = new NaturalMotion({ seed: 23 })
    const frames = Array.from({ length: 5 * 60 * 60 + 1 }, (_, frame) => motion.advance(frame / 60))
    expect(Math.min(...frames.map(frame => frame.blink.blinkFactor))).toBeLessThan(0.1)
    expect(standardDeviation(frames.map(frame => frame.face.browLY))).toBeGreaterThan(0.01)
    expect(standardDeviation(frames.map(frame => frame.face.mouthForm))).toBeGreaterThan(0.01)
    expect(Math.max(...frames.map(frame => frame.face.silentMouthOpen))).toBeGreaterThan(0)
    const breath = frames.map(frame => frame.breath.value)
    expect(Math.max(...breath) - Math.min(...breath)).toBeGreaterThan(0.2)
  })

  it('applies voice activity to mouth, breath, and head pitch only', () => {
    const voiced = new NaturalMotion({ seed: 29 })
    const quiet = new NaturalMotion({ seed: 29 })
    voiced.advance(0, { voice: { speaking: true, speechActiveOrRecent: true, level: 0 } })
    const pairs = Array.from({ length: 5 * 60 * 60 + 1 }, (_, frame) => [voiced.advance(frame / 60), quiet.advance(frame / 60)])
    expect(Math.max(...pairs.map(([v]) => v.face.silentMouthOpen))).toBe(0)
    expect(Math.max(...pairs.map(([, q]) => q.face.silentMouthOpen))).toBeGreaterThan(0)
    const depth = (index: number) => Math.max(...pairs.map(pair => Math.abs(pair[index].breath.value - 0.45)))
    expect(depth(0)).toBeLessThan(0.8 * depth(1))
    // Breath couples into head pitch only, and by at most 0.001 normalized.
    expect(pairs.every(([v, q]) => v.pose.headX === q.pose.headX)).toBe(true)
    const pitch = pairs.map(([v, q]) => Math.abs(v.pose.headY - q.pose.headY))
    expect(Math.max(...pitch)).toBeGreaterThan(0)
    expect(Math.max(...pitch)).toBeLessThanOrEqual(0.001)
  })

  it('cross-fades a state switch without a frame jump', () => {
    const switched = new NaturalMotion({ seed: 31 })
    const control = new NaturalMotion({ seed: 31 })
    for (let frame = 0; frame <= 20 * 60; frame++) {
      switched.advance(frame / 60)
      control.advance(frame / 60)
    }
    switched.advance(20, { performance: { state: { ...idle, mode: 'talking' }, energy: 1 } })
    let largestStep = 0
    let largestGap = 0
    let previousGap = [0, 0, 0]
    for (let frame = 20 * 60 + 1; frame <= 40 * 60; frame++) {
      const [a, b] = [switched.advance(frame / 60), control.advance(frame / 60)]
      const gap = headAxes.map(axis => a.pose[axis] - b.pose[axis])
      // Around the switch the paths share shift timing; later, rescaled holds desynchronize
      // shifts, so gap steps there measure different shifts rather than a jump.
      if (frame <= 20 * 60 + 30)
        largestStep = Math.max(largestStep, ...gap.map((value, axis) => Math.abs(value - previousGap[axis])))
      largestGap = Math.max(largestGap, ...gap.map(Math.abs))
      previousGap = gap
    }
    // The switch never jumps a frame, yet the state visibly changes the motion.
    expect(largestStep).toBeLessThan(0.02)
    expect(largestGap).toBeGreaterThan(0.05)
  })

  it('scales head variability with user energy', () => {
    const deviation = (energy: number) => {
      const motion = new NaturalMotion({ seed: 37 })
      motion.advance(0, { performance: { state: idle, energy } })
      const axes: number[][] = [[], [], []]
      for (let frame = 0; frame <= 30 * 60 * 30; frame++) {
        const { pose } = motion.advance(frame / 30)
        headAxes.forEach((axis, index) => axes[index].push(pose[axis]))
      }
      return Math.hypot(...axes.map(standardDeviation))
    }
    const ratio = deviation(0) / deviation(1)
    expect(ratio).toBeGreaterThanOrEqual(0.45)
    expect(ratio).toBeLessThanOrEqual(0.65)
  }, 20_000)

  it('adds emotion impulses on top of the pose without resetting it', () => {
    const excited = new NaturalMotion({ seed: 41 })
    excited.setPerformanceSettings({ ...defaultExpressionPerformanceSettings, heldEmotions: false })
    const control = new NaturalMotion({ seed: 41 })
    for (let frame = 0; frame <= 10 * 60; frame++) {
      excited.advance(frame / 60)
      control.advance(frame / 60)
    }
    excited.impulse({ id: 'happy', emotion: Emotion.Happy, nominal: 1, intensity: 1, band: 'clear', escalation: false })
    excited.advance(10)
    const start = excited.advance(10 + 1 / 60)
    // The frame the impulse starts in stays continuous with the control path.
    for (const axis of headAxes)
      expect(Math.abs(start.pose[axis] - control.advance(10 + 1 / 60).pose[axis])).toBeLessThan(0.02)
    let peakSmile = 0
    let peakLift = 0
    for (let frame = 10 * 60 + 2; frame <= 13 * 60; frame++) {
      const [a, b] = [excited.advance(frame / 60), control.advance(frame / 60)]
      peakSmile = Math.max(peakSmile, a.face.eyeSmile - b.face.eyeSmile)
      peakLift = Math.max(peakLift, Math.abs(a.pose.headY - b.pose.headY))
      if (frame === 13 * 60) {
        // Three seconds later the impulse has decayed onto the unreset control posture.
        for (const axis of headAxes)
          expect(Math.abs(a.pose[axis] - b.pose[axis])).toBeLessThanOrEqual(0.03)
      }
    }
    expect(peakSmile).toBeGreaterThan(0.3)
    expect(peakLift).toBeGreaterThan(0.03)
  })

  it('treats a neutral impulse as a no-op', () => {
    const neutral = new NaturalMotion({ seed: 43 })
    const control = new NaturalMotion({ seed: 43 })
    neutral.advance(0)
    control.advance(0)
    neutral.impulse({ id: 'neutral', emotion: Emotion.Neutral, nominal: 1, intensity: 1, band: 'clear', escalation: false })
    neutral.advance(5)
    for (const time of [5, 5.5, 8, 12])
      expect(neutral.advance(time)).toEqual(control.advance(time))
  })

  it('nods on speech onsets from the voice level', () => {
    const voiced = new NaturalMotion({ seed: 47 })
    const control = new NaturalMotion({ seed: 47 })
    let largest = 0
    for (let frame = 0; frame <= 60 * 60; frame++) {
      const time = frame / 60
      // Syllable bursts every 0.3 s; `speaking` stays false so only the level differs.
      voiced.advance(Math.max(0, frame - 1) / 60, { voice: { speaking: false, speechActiveOrRecent: false, level: time % 0.3 < 0.12 ? 0.8 : 0 } })
      const [a, b] = [voiced.advance(time), control.advance(time)]
      largest = Math.max(largest, ...headAxes.map(axis => Math.abs(a.pose[axis] - b.pose[axis])))
    }
    expect(largest).toBeGreaterThan(0.015)
    expect(largest).toBeLessThan(0.1)
  })

  it('lifts the head and glances at the camera on a desktop wake reaction', () => {
    const woken = new NaturalMotion({ seed: 53 })
    const control = new NaturalMotion({ seed: 53 })
    woken.advance(0, { performance: { state: idle, energy: 0.5 } })
    control.advance(0, { performance: { state: idle, energy: 0.5 } })
    expect(woken.advance(3)).toEqual(control.advance(3))
    woken.react('wake')
    woken.advance(3)
    let lift = 0
    for (let frame = 3 * 60 + 1; frame <= 4 * 60; frame++)
      lift = Math.max(lift, woken.advance(frame / 60).pose.headY - control.advance(frame / 60).pose.headY)
    expect(lift).toBeGreaterThan(0.03)
    // The camera glance moves the gaze toward (0, 0).
    expect(Math.hypot(woken.advance(4).fixation.x, woken.advance(4).fixation.y)).toBeLessThan(0.05)
  })

  it('keeps ACT aside attention through a held emotion and returns to it after an emotion glance', () => {
    const motion = new NaturalMotion({ seed: 71 })
    // Love raises camera fixation by 0.25 while it is held.
    motion.advance(0, { heldEmotion: { emotion: 'love', strength: 1 } })
    motion.advance(0, { performance: { state: { ...idle, mode: 'talking', attention: 'aside' }, energy: 0.5 } })
    const held = []
    for (let frame = 30; frame <= 4 * 60; frame++)
      held.push(motion.advance(frame / 60).fixation)
    const side = Math.sign(held[0].x)
    // Think glances aside and up at (+-0.3, 0.25) for the clear band's 1.2 s hold.
    motion.impulse({ id: 'think', emotion: Emotion.Think, nominal: 0.6, intensity: 0.6, band: 'clear', escalation: false })
    motion.advance(4)
    const glancing = motion.advance(4.6).fixation
    const returned = motion.advance(6.5).fixation
    motion.advance(6.5, { performance: { state: { ...idle, mode: 'talking', attention: 'camera' }, energy: 0.5 } })
    const released = motion.advance(6.7).fixation

    expect(held.every(point => Math.abs(point.x - side * 0.55) < 0.1 && Math.abs(point.y + 0.15) < 0.1)).toBe(true)
    expect(glancing.y).toBeGreaterThan(0.2)
    expect(Math.abs(returned.x - side * 0.55)).toBeLessThan(0.1)
    expect(Math.abs(returned.y + 0.15)).toBeLessThan(0.1)
    expect(Math.hypot(released.x, released.y)).toBeLessThan(0.1)
  })

  describe('the ACT look cue across a pause between speech clips', () => {
    const talkingAside: PerformanceState = { ...idle, mode: 'talking', attention: 'aside' }
    // During the pause the mode leaves talking, and Model.vue reports the cursor again because attention is no longer aside.
    const pause: PerformanceState = { ...idle, mode: 'watching', attention: 'cursor' }
    const cursor = { x: 0.5, y: 0.5 }

    /** Fixations from `from` to `to` seconds at 120 Hz. */
    function sample(motion: NaturalMotion, from: number, to: number) {
      const points = []
      for (let frame = Math.round(from * 120); frame < Math.round(to * 120); frame++)
        points.push(motion.advance(frame / 120).fixation)
      return points
    }

    function isAside(point: { x: number, y: number }, side: number) {
      return Math.abs(point.x - side * 0.55) < 0.1 && Math.abs(point.y + 0.15) < 0.1
    }

    /** Talks with the aside cue until 2 s and pauses from 2 s; returns the controller and the side it drew. */
    function pausedAside() {
      const motion = new NaturalMotion({ seed: 71 })
      motion.advance(0, { performance: { state: talkingAside, energy: 0.5 } })
      const side = Math.sign(sample(motion, 0, 2).at(-1)!.x)
      motion.advance(2, { performance: { state: pause, energy: 0.5 } })
      motion.advance(2, { cursor })
      return { motion, side }
    }

    it.each([0.3, 0.55])('keeps the aside target through a %s s pause between two talking spans', (gap) => {
      const { motion, side } = pausedAside()
      const paused = sample(motion, 2, 2 + gap)
      motion.advance(2 + gap, { cursor: null, cursorDismissed: true })
      motion.advance(2 + gap, { performance: { state: talkingAside, energy: 0.5 } })
      const resumed = sample(motion, 2 + gap, 3.5)

      expect(paused.every(point => isAside(point, side))).toBe(true)
      expect(resumed.every(point => isAside(point, side))).toBe(true)
    })

    it('releases the cue when the pause outlasts 0.6 s, as at the end of the turn, and keeps the side if speech resumes', () => {
      const { motion, side } = pausedAside()
      const held = sample(motion, 2, 2.58)
      // The release saccade lasts at most 90 ms after the step that ends the hold.
      const released = sample(motion, 2.58, 2.75).at(-1)!
      motion.advance(2.8, { cursor: null, cursorDismissed: true })
      motion.advance(2.8, { performance: { state: talkingAside, energy: 0.5 } })
      // The first aside saccade lasts at most 90 ms; the 2 s side memory keeps the side.
      const resumed = sample(motion, 2.9, 3.5)

      expect(held.every(point => isAside(point, side))).toBe(true)
      expect(isAside(released, side)).toBe(false)
      expect(Math.abs(released.x - side * 0.55)).toBeGreaterThan(0.3)
      expect(resumed.every(point => isAside(point, side))).toBe(true)
    })

    it.each([
      { name: 'a new ACT without the cue', next: { ...idle, mode: 'talking', attention: 'camera' } },
      { name: 'the user speaking', next: { ...idle, mode: 'listening', attention: 'camera' } },
    ] satisfies { name: string, next: PerformanceState }[])('ends the cue at once for $name during the pause', ({ next }) => {
      const { motion } = pausedAside()
      sample(motion, 2, 2.1)
      // The cursor permission reopens at this step, and the mind's episode starts one step later, after the switch,
      // where a notice would orient to the cursor. Dismissing it keeps the check on the cue alone.
      motion.advance(2.1, { cursor: null, cursorDismissed: true })
      motion.advance(2.1, { performance: { state: next, energy: 0.5 } })
      const point = sample(motion, 2.1, 2.25).at(-1)!

      expect(Math.hypot(point.x, point.y)).toBeLessThan(0.1)
    })

    it('follows the cursor within 0.6 s after notice during a pause without a look cue', () => {
      const motion = new NaturalMotion({ seed: 71 })
      const events: NaturalMotionEvent[] = []
      motion.setObserver(event => events.push(event))
      motion.advance(0, { performance: { state: { ...idle, mode: 'talking' }, energy: 0.5 } })
      sample(motion, 0, 2)
      motion.advance(2, { performance: { state: pause, energy: 0.5 } })
      motion.advance(2, { cursor })
      const points = sample(motion, 2, 2.6)

      const target = mapCursor(cursor).eye
      // Notice reaches the hand within this window; subsequent autonomous
      // fixations may legitimately look elsewhere before the window ends.
      expect(events.filter(event => event.kind === 'attention').map(event => event.phase)).toEqual(['notice', 'engage'])
      expect(points.some(point => Math.hypot(point.x - target.x, point.y - target.y) < 0.01)).toBe(true)
    })
  })

  describe('screen attention with a moving cursor', () => {
    // The radial cursor target stays up and left of every autonomous target.
    const cursorAt = (time: number) => ({ x: -0.9 + 0.1 * Math.sin(5 * time), y: 0.8 })
    // mapCursor gives x between -0.38 and -0.31; autonomous targets stay within 0.2.
    const offCursor = (point: { x: number, y: number }) => point.x > -0.25

    /** Moves the cursor every frame from `from` to `to` seconds at 120 Hz, as Model.vue reports it, and returns the fixations. */
    function track(motion: NaturalMotion, from: number, to: number) {
      const points = []
      for (let frame = Math.round(from * 120); frame < Math.round(to * 120); frame++) {
        motion.advance(frame / 120, { cursor: cursorAt(frame / 120) })
        points.push(motion.advance(frame / 120).fixation)
      }
      return points
    }

    it.each([
      { name: 'a game in front while watching', state: { ...idle, mode: 'watching', attention: 'screen' } },
      { name: 'the ACT look:"screen" cue while talking', state: { ...idle, mode: 'talking', attention: 'screen' } },
    ] satisfies { name: string, state: PerformanceState }[])('never fixates the cursor for $name', ({ state }) => {
      const motion = new NaturalMotion({ seed: 83 })
      motion.advance(0, { performance: { state, energy: 0.5 } })

      expect(track(motion, 0, 20).every(offCursor)).toBe(true)
    })

    it('still follows the cursor under cursor attention', () => {
      const motion = new NaturalMotion({ seed: 83 })
      motion.advance(0, { performance: { state: { ...idle, mode: 'watching', attention: 'cursor' }, energy: 0.5 } })
      const points = track(motion, 0, 20)

      expect(points.filter(point => !offCursor(point)).length / points.length).toBeGreaterThan(0.5)
    })

    it('keeps the look:"screen" cue off the cursor through a pause between speech clips', () => {
      const motion = new NaturalMotion({ seed: 83 })
      motion.advance(0, { performance: { state: { ...idle, mode: 'talking', attention: 'screen' }, energy: 0.5 } })
      track(motion, 0, 2)
      // During the pause Model.vue reports cursor attention, and the held cue must still win.
      motion.advance(2, { performance: { state: { ...idle, mode: 'watching', attention: 'cursor' }, energy: 0.5 } })

      expect(track(motion, 2, 2.3).every(offCursor)).toBe(true)
    })

    it('leaves the cursor with one eased saccade when screen attention begins', () => {
      const motion = new NaturalMotion({ seed: 83 })
      motion.advance(0, { performance: { state: { ...idle, mode: 'watching', attention: 'cursor' }, energy: 0.5 } })
      motion.advance(2)
      // A newly active cursor draws the gaze at once.
      const onCursor = track(motion, 2, 2.2).at(-1)!
      motion.advance(2.2, { performance: { state: { ...idle, mode: 'watching', attention: 'screen' }, energy: 0.5 } })
      const after = track(motion, 2.2, 6)
      // A saccade lasts at most 90 ms, so 150 ms after the switch the gaze has landed.
      const saccade = [onCursor, ...after.slice(0, 18)]
      const landed = saccade.at(-1)!
      const distance = Math.hypot(landed.x - onCursor.x, landed.y - onCursor.y)
      const steps = saccade.slice(1).map((point, i) => Math.hypot(point.x - saccade[i].x, point.y - saccade[i].y))
      const between = saccade.filter((point) => {
        const travelled = Math.hypot(point.x - onCursor.x, point.y - onCursor.y)
        return travelled > 0.05 * distance && travelled < 0.95 * distance
      })

      expect(offCursor(onCursor)).toBe(false)
      expect(distance).toBeGreaterThan(0.3)
      // Eased: the move passes through several intermediate frames, and no frame jumps a large share of it.
      expect(between.length).toBeGreaterThanOrEqual(3)
      expect(Math.max(...steps)).toBeLessThan(0.35 * distance)
      expect(after.slice(18).every(offCursor)).toBe(true)
    })
  })

  it('flinches away from a poke, shows surprise, and meets the camera', () => {
    const poked = new NaturalMotion({ seed: 61 })
    const control = new NaturalMotion({ seed: 61 })
    poked.advance(0)
    control.advance(0)
    poked.poke('head', 1, 0, true)
    poked.advance(2)
    let flinch = 0
    let brow = 0
    let glanceDistance = Number.NaN
    for (let frame = 2 * 60 + 1; frame <= 3 * 60; frame++) {
      const [a, b] = [poked.advance(frame / 60), control.advance(frame / 60)]
      // Half a second in, the 0.9 s camera glance still holds.
      if (frame === 2.5 * 60)
        glanceDistance = Math.hypot(a.fixation.x, a.fixation.y)
      // A poke right of center turns the head left (negative yaw).
      flinch = Math.min(flinch, a.pose.headX - b.pose.headX)
      brow = Math.max(brow, a.face.browLY - b.face.browLY)
    }
    expect(flinch).toBeLessThan(-0.03)
    expect(brow).toBeGreaterThan(0.1)
    expect(glanceDistance).toBeLessThan(0.05)
  })

  it('only flinches at a poke the mind ordered without surprise, and surprises again at one with it', () => {
    const single = new NaturalMotion({ seed: 61 })
    const repeated = new NaturalMotion({ seed: 61 })
    single.advance(0)
    repeated.advance(0)
    single.poke('head', 1, 0, true)
    single.advance(2)
    repeated.poke('head', 1, 0, true)
    repeated.advance(2)
    // Time only moves forward: each window starts one frame after the previous one ends.
    const browPeak = (motion: NaturalMotion, from: number, to: number) => {
      let brow = 0
      for (let frame = from * 60 + 1; frame <= to * 60; frame++)
        brow = Math.max(brow, motion.advance(frame / 60).face.browLY)
      return brow
    }
    browPeak(single, 2, 3)
    browPeak(repeated, 2, 3)
    repeated.poke('head', 1, 0, false)
    repeated.advance(3)
    // The repeat adds no surprise of its own, so the brows match the single poke.
    expect(browPeak(repeated, 3, 4)).toBeCloseTo(browPeak(single, 3, 4), 6)
    browPeak(single, 4, 5)
    browPeak(repeated, 4, 5)
    repeated.poke('head', 1, 0, true)
    repeated.advance(5)
    expect(browPeak(repeated, 5, 6)).toBeGreaterThan(browPeak(single, 5, 6) + 0.05)
  })

  it('lets the pet own gaze and head with happy closed eyes, then lets go', () => {
    const petted = new NaturalMotion({ seed: 67 })
    petted.advance(0)
    petted.advance(0, { cursor: { x: 1, y: 1 } })
    petted.advance(1, { pet: { x: 0, y: 0 } })
    // The level crosses 0.5 in 0.35 * ln(2) seconds, then the override saccade lands.
    for (let frame = 90; frame <= 4 * 60; frame++) {
      const { fixation, pose } = petted.advance(frame / 60)
      expect(fixation.y).toBeLessThan(-0.05)
      expect(pose.headY).toBeLessThan(0)
    }
    const held = petted.advance(4)
    expect(held.face.eyeOpenMultiplier).toBeLessThan(0.3)
    expect(held.face.eyeSmile).toBeGreaterThan(0.6)
    expect(held.face.cheek).toBeGreaterThan(0.5)

    petted.advance(4, { pet: null })
    // The release fades with a 0.7 s time constant and snaps to rest once negligible.
    const released = petted.advance(12)
    expect(released.face.eyeSmile).toBe(0)
    expect(released.face.cheek).toBe(0)
  })

  it('moves exactly as before while nobody pets it', () => {
    const untouched = new NaturalMotion({ seed: 71 })
    const control = new NaturalMotion({ seed: 71 })
    for (let frame = 0; frame <= 10 * 60; frame++) {
      const time = frame / 60
      // The adapter reports the absent pet on every composition.
      untouched.advance(time, { pet: null })
      expect(untouched.advance(time)).toEqual(control.advance(time))
    }
  })

  it('keeps head variability independent of frame partition', () => {
    const deviations = [1 / 30, 1 / 60, 1 / 144].map((frameStep) => {
      const motion = new NaturalMotion({ seed: 21 })
      const axes: number[][] = [[], [], []]
      for (let frame = 0; frame * frameStep <= 10 * 60; frame++) {
        const { pose } = motion.advance(frame * frameStep)
        axes[0].push(pose.headX)
        axes[1].push(pose.headY)
        axes[2].push(pose.headZ)
      }
      return axes.map(standardDeviation)
    })
    for (const axis of [0, 1, 2]) {
      const values = deviations.map(deviation => deviation[axis])
      expect(Math.max(...values) / Math.min(...values)).toBeLessThan(1.05)
    }
  }, 20_000)
})

describe('inbox', () => {
  it('drops the orders it receives while it does not drive, refuses an idle order, and keeps a mood level until it drives', () => {
    const motion = new NaturalMotion({ seed: 41 })
    const control = new NaturalMotion({ seed: 41 })
    const reports: IdleReport[] = []
    motion.onIdleReports(batch => reports.push(...batch))
    motion.advance(0, { driving: false })
    control.advance(0, { driving: false })
    motion.impulse({ id: 'happy', emotion: Emotion.Happy, nominal: 0.9, intensity: 0.9, band: 'strong', escalation: false })
    motion.gesture('nod', 2)
    motion.addMood({ id: 'dose', valence: 0.6, arousal: 0.3, tension: 0 })
    motion.poke('head', 0.4, -0.6, true)
    motion.react('screen-change')
    motion.beat(0.5)
    motion.setMood({ valence: 0.5, arousal: 0, tension: 0 })
    motion.idle({ id: 'sway-0', kind: 'act', act: 'sway', seed: 1, requested: true })
    motion.advance(1, { heldEmotion: { emotion: 'happy', strength: 1 }, pet: { x: 0, y: -0.5 } })
    control.advance(1)
    expect(reports).toContainEqual(expect.objectContaining({ kind: 'refused', intentId: 'sway-0' }))

    // Driving again, she shows the host's hold and pet, and the mind's level, but none of the stale orders.
    control.setMood({ valence: 0.5, arousal: 0, tension: 0 })
    motion.advance(1, { driving: true })
    control.advance(1, { driving: true, heldEmotion: { emotion: 'happy', strength: 1 }, pet: { x: 0, y: -0.5 } })
    for (let frame = 1; frame <= 6 * 120; frame++)
      expect(motion.advance(1 + frame / 120)).toEqual(control.advance(1 + frame / 120))
    expect(motion.moodState.valence).toBeGreaterThan(0.4)
  })
})

describe('continuous cursor attention and touch', () => {
  function observed(seed: number) {
    const motion = new NaturalMotion({ seed })
    const events: NaturalMotionEvent[] = []
    motion.setObserver(event => events.push(event))
    motion.advance(0)
    return { motion, events }
  }

  function attentionEvents(events: NaturalMotionEvent[]): NaturalAttentionEvent[] {
    return events.filter((event): event is NaturalAttentionEvent => event.kind === 'attention')
  }

  it('(a) notices a moving near cursor before engaging it', () => {
    const { motion, events } = observed(41)
    for (let frame = 0; frame <= 120; frame++)
      motion.advance(frame / 120, { cursor: { x: 1, y: 0.1 * Math.sin(frame / 12) } })

    const attention = attentionEvents(events)
    expect(attention.map(event => event.phase)).toEqual(['notice', 'engage'])
    expect(attention[1].at - attention[0].at).toBeGreaterThanOrEqual(0.25)
    expect(attention[1].at - attention[0].at).toBeLessThanOrEqual(0.5 + 1 / 120)
  })

  it('(b) engages a far cursor for some seeds and ignores it for others', () => {
    let engaged = 0
    for (let seed = 0; seed < 50; seed++) {
      answerWith(seed)
      const { motion, events } = observed(seed)
      for (let frame = 0; frame <= 120; frame++)
        motion.advance(frame / 120, { cursor: { x: 9, y: 0.2 * Math.sin(frame / 12) } })
      engaged += Number(attentionEvents(events).some(event => event.phase === 'engage'))
    }
    expect(engaged).toBeGreaterThan(0)
    expect(engaged).toBeLessThan(50)
  })

  it('(c) melts into and out of a pet without a head jump or a camera fixation at onset', () => {
    const { motion, events } = observed(67)
    let previous = motion.advance(0)
    let largestStep = 0
    let nearestCamera = Number.POSITIVE_INFINITY
    for (let frame = 0; frame <= 6 * 120; frame++) {
      const time = frame / 120
      motion.advance(time, { cursor: { x: 1, y: 0.4 + 0.1 * Math.sin(time * 5) } })
      if (frame === 120)
        motion.advance(time, { pet: { x: 0.3, y: 0.2 } })
      if (frame === 3 * 120)
        motion.advance(time, { pet: null })
      const current = motion.advance(time)
      largestStep = Math.max(largestStep, maximumDelta(previous, current, [...headAxes]))
      if (time >= 1 && time <= 1.5)
        nearestCamera = Math.min(nearestCamera, Math.hypot(current.fixation.x, current.fixation.y))
      previous = current
    }
    expect(largestStep).toBeLessThan(0.02)
    expect(nearestCamera).toBeGreaterThan(0.05)
    expect(events.filter(event => event.kind === 'touch').map(event => event.touch)).toEqual(['pet-start', 'pet-end'])
  })

  it('(d) tucks monotonically as a hand descends from above and rests near the head', () => withPostureShiftsHeld(() => {
    const { motion } = observed(41)
    const baseline = new NaturalMotion({ seed: 41 })
    baseline.advance(0)
    let previousDifference = Number.POSITIVE_INFINITY
    let largestRise = Number.NEGATIVE_INFINITY
    let nearMaximum = Number.NEGATIVE_INFINITY
    for (let frame = 0; frame <= 4.6 * 120; frame++) {
      const time = frame / 120
      const y = Math.max(0.5, 1.6 - Math.max(0, time - 2))
      motion.advance(time, { cursor: { x: 0, y } })
      const difference = motion.advance(time).pose.headY - baseline.advance(time).pose.headY
      if (time >= 2) {
        largestRise = Math.max(largestRise, difference - previousDifference)
        previousDifference = difference
      }
      // The hand reaches r = 0.9 at 2.7 s; allow another 0.6 s for the head follower.
      if (time >= 3.3)
        nearMaximum = Math.max(nearMaximum, difference)
    }
    expect(largestRise).toBeLessThanOrEqual(1e-3)
    expect(nearMaximum).toBeLessThanOrEqual(0)
  }))

  it('(d2) pulls the head less at nine head widths than at three after engagement', () => {
    // The mind's stream decides engagement alike in both runs; its seed 7 also keeps
    // both non-near interest spans alive until the comparison.
    answerWith(7)
    const seed = 26
    const medium = observed(seed)
    const far = observed(seed)
    const baseline = new NaturalMotion({ seed })
    baseline.advance(0)
    for (let frame = 0; frame <= 240; frame++) {
      const time = frame / 120
      const y = 0.1 * Math.sin(time * 10)
      medium.motion.advance(time, { cursor: { x: 3, y } })
      far.motion.advance(time, { cursor: { x: 9, y } })
    }
    expect(attentionEvents(medium.events).map(event => event.phase)).toEqual(['notice', 'engage'])
    expect(attentionEvents(far.events).map(event => event.phase)).toEqual(['notice', 'engage'])
    const base = baseline.advance(2).pose.headX
    const mediumPull = medium.motion.advance(2).pose.headX - base
    const farPull = far.motion.advance(2).pose.headX - base
    expect(mediumPull).toBeGreaterThan(0)
    expect(farPull).toBeGreaterThan(0)
    expect(farPull).toBeLessThan(mediumPull)
  })

  it('(e) gives mirrored paths identical attention and opposite directional pull', () => {
    const right = observed(41)
    const left = observed(41)
    let rightSum = 0
    let leftSum = 0
    let count = 0
    let smallestHeadDifference = Number.POSITIVE_INFINITY
    for (let frame = 0; frame <= 4 * 120; frame++) {
      const time = frame / 120
      const x = 1 + 0.2 * Math.sin(time * 4)
      right.motion.advance(time, { cursor: { x, y: -0.1 } })
      left.motion.advance(time, { cursor: { x: -x, y: -0.1 } })
      const a = right.motion.advance(time)
      const b = left.motion.advance(time)
      const engagedAt = attentionEvents(right.events).find(event => event.phase === 'engage')?.at
      if (engagedAt !== undefined && time >= engagedAt + 0.3) {
        smallestHeadDifference = Math.min(smallestHeadDifference, a.pose.headX - b.pose.headX)
        rightSum += a.fixation.x
        leftSum += b.fixation.x
        count++
      }
    }
    expect(attentionEvents(right.events)).toEqual(attentionEvents(left.events))
    expect(count).toBeGreaterThan(0)
    expect(smallestHeadDifference).toBeGreaterThan(0)
    expect(rightSum / count).toBeGreaterThan(0)
    expect(leftSum / count).toBeLessThan(0)
  })

  it('(f) replays the same cursor input independently of rendering frame partition', () => {
    const samples = [30, 60, 144].map((rate) => {
      const { motion, events } = observed(41)
      // Input is a fixed 30 Hz path. Rendering may sample more often but must never
      // change the input event times or the fixed-grid motion they produce.
      const inputTimes = new Set(Array.from({ length: 121 }, (_, i) => i / 30))
      const times = [...new Set([...inputTimes, ...Array.from({ length: 4 * rate + 1 }, (_, i) => i / rate)])].sort((a, b) => a - b)
      const frames: Frame[] = []
      for (const time of times) {
        if (inputTimes.has(time))
          motion.advance(time, { cursor: { x: 1 + 0.3 * Math.sin(time * 4), y: 0.1 } })
        const frame = motion.advance(time)
        if (Number.isInteger(time))
          frames.push(frame)
      }
      return { frames, events }
    })
    for (const actual of samples.slice(1)) {
      expect(actual.events).toEqual(samples[0].events)
      for (const [index, frame] of actual.frames.entries()) {
        const expected = samples[0].frames[index]
        expect(maximumDelta(frame, expected)).toBeLessThan(1e-9)
        expect(Math.hypot(frame.fixation.x - expected.fixation.x, frame.fixation.y - expected.fixation.y)).toBeLessThan(1e-9)
        for (const key of Object.keys(frame.face) as (keyof Frame['face'])[])
          expect(Math.abs(frame.face[key] - expected.face[key])).toBeLessThan(1e-9)
        expect(Math.abs(frame.blink.blinkFactor - expected.blink.blinkFactor)).toBeLessThan(1e-9)
        for (const key of Object.keys(frame.breath) as (keyof Frame['breath'])[])
          expect(Math.abs(frame.breath[key] - expected.breath[key])).toBeLessThan(1e-9)
      }
    }
  })

  it('(g) silently switches to screen attention after a resting cursor releases', () => {
    const { motion, events } = observed(41)
    motion.advance(0, { cursor: { x: 1, y: 0 } })
    motion.advance(4)
    expect(attentionEvents(events).map(event => event.phase)).toEqual(['notice', 'engage', 'release'])
    motion.advance(4, { performance: { state: { ...idle, mode: 'watching', attention: 'screen' }, energy: 0.5 } })
    motion.advance(5)
    expect(attentionEvents(events).some(event => event.phase === 'dismiss')).toBe(false)
  })

  it('(h) dismisses cursor attention and looks aside within 0.4 s', () => {
    const { motion, events } = observed(41)
    motion.advance(0, { cursor: { x: 1, y: 1 } })
    motion.advance(0.6, { performance: { state: { ...idle, mode: 'talking', attention: 'aside' }, energy: 0.5 } })
    const point = motion.advance(1).fixation
    const dismissal = attentionEvents(events).find(event => event.phase === 'dismiss')
    expect(dismissal).toBeDefined()
    expect(dismissal!.at).toBeLessThan(1)
    expect(Math.abs(point.x)).toBeGreaterThan(0.4)
    expect(point.y).toBeLessThan(-0.05)
  })

  it('(i) lowers head pitch when poked at the top of the head', () => withPostureShiftsHeld(() => {
    // The poke's reaction overlay changes the shift rate only in the poked run, so shifts are held in both runs.
    const { motion, events } = observed(61)
    const baseline = new NaturalMotion({ seed: 61 })
    baseline.advance(0)
    motion.poke('head', 0, -1, true)
    motion.advance(2)
    let lowest = 0
    for (let frame = 241; frame <= 300; frame++) {
      const time = frame / 120
      lowest = Math.min(lowest, motion.advance(time).pose.headY - baseline.advance(time).pose.headY)
    }
    expect(lowest).toBeLessThan(-0.03)
    expect(events.filter(event => event.kind === 'touch')).toEqual([{ kind: 'touch', at: 2, touch: 'poke', region: 'head' }])
  }))

  it('(j) keeps sixty seconds of dismissed null cursor identical with no attention draws', () => {
    const create = random.createRandomStream
    let attentionDraws = 0
    const instrument = vi.spyOn(random, 'createRandomStream').mockImplementation((seed) => {
      const next = create(seed)
      return () => {
        if (seed === random.deriveSeed(41, 13))
          attentionDraws++
        return next()
      }
    })
    try {
      const { motion, events } = observed(41)
      const reference = new NaturalMotion({ seed: 41 })
      reference.advance(0)
      for (let frame = 0; frame <= 60 * 120; frame++) {
        const time = frame / 120
        motion.advance(time, { cursor: null, cursorDismissed: true })
        expect(motion.advance(time)).toEqual(reference.advance(time))
      }
      expect(events).toEqual([])
      expect(attentionDraws).toBe(0)
    }
    finally {
      instrument.mockRestore()
    }
  })

  it('(k) notices and engages a moving near cursor within 0.6 s of leaving screen attention', () => {
    const { motion, events } = observed(41)
    motion.advance(0, { performance: { state: { ...idle, mode: 'watching', attention: 'screen' }, energy: 0.5 } })
    for (let frame = 0; frame <= 312; frame++) {
      const time = frame / 120
      if (frame === 240)
        motion.advance(time, { performance: { state: { ...idle, mode: 'watching', attention: 'cursor' }, energy: 0.5 } })
      motion.advance(time, { cursor: { x: 1, y: 0.2 * Math.sin(time * 6) } })
    }
    const attention = attentionEvents(events)
    expect(attention.map(event => event.phase)).toEqual(['notice', 'engage'])
    expect(attention[0].at).toBeGreaterThanOrEqual(2)
    expect(attention[1].at).toBeLessThanOrEqual(2.6)
  })

  it('(l) releases before the real resolver switches a resting cursor to screen at three seconds', () => {
    const { motion, events } = observed(41)
    motion.advance(0, { performance: { state: { ...idle, mode: 'watching', attention: 'cursor' }, energy: 0.5 } })
    for (let frame = 0; frame <= 120; frame++)
      motion.advance(frame / 120, { cursor: { x: 1, y: frame / 600 } })
    motion.advance(4, { performance: { state: { ...idle, mode: 'watching', attention: 'screen' }, energy: 0.5 } })
    motion.advance(5)
    const attention = attentionEvents(events)
    expect(attention.map(event => event.phase)).toEqual(['notice', 'engage', 'release'])
    expect(attention[2].at).toBeLessThan(1 + 2.4)
  })

  it('(m) dismisses an in-flight notice and leaves its target within 150 ms', () => {
    const { motion, events } = observed(83)
    motion.advance(0, { cursor: { x: 1.5, y: 0 } })
    motion.advance(0.1)
    const notice = attentionEvents(events)[0]
    expect(notice.phase).toBe('notice')
    const switchAt = notice.at + 0.2
    motion.advance(switchAt, { performance: { state: { ...idle, mode: 'watching', attention: 'screen' }, energy: 0.5 } })
    const point = motion.advance(switchAt + 0.15).fixation
    expect(attentionEvents(events).map(event => event.phase)).toEqual(['notice', 'dismiss'])
    expect(Math.hypot(point.x - mapCursor({ x: 1.5, y: 0 }).eye.x, point.y)).toBeGreaterThan(0.3)
  })

  it.each(['release', 'dismiss'] as const)('(n) never renews pursuit on residual weight after %s over fifty seeds', (phase) => {
    const target = mapCursor({ x: 3, y: 0 }).eye
    let engagedSeeds = 0
    let checkedSteps = 0
    let nearest = Number.POSITIVE_INFINITY
    for (let seed = 0; seed < 50; seed++) {
      answerWith(seed)
      const { motion, events } = observed(seed)
      motion.advance(0, { cursor: { x: 3, y: 0 } })
      motion.advance(0.6)
      if (!attentionEvents(events).some(event => event.phase === 'engage'))
        continue
      engagedSeeds++
      if (phase === 'dismiss')
        motion.advance(0.6, { performance: { state: { ...idle, mode: 'watching', attention: 'screen' }, energy: 0.5 } })
      // Eight seconds includes the entire residual-weight decay to exact zero.
      for (let frame = 73; frame <= 8 * 120; frame++) {
        const time = frame / 120
        const { fixation } = motion.advance(time)
        const ended = attentionEvents(events).find(event => event.phase === phase)
        if (ended !== undefined && time >= ended.at + (phase === 'release' ? 0.39 : 0.15)) {
          nearest = Math.min(nearest, Math.hypot(fixation.x - target.x, fixation.y - target.y))
          checkedSteps++
        }
      }
      expect(attentionEvents(events).map(event => event.phase)).toEqual(['notice', 'engage', phase])
    }
    expect(engagedSeeds).toBeGreaterThanOrEqual(10)
    expect(checkedSteps).toBeGreaterThan(0)
    expect(nearest).toBeGreaterThan(0.3)
  }, 20_000)

  it('reports one grateful camera glance only after a pet longer than three active seconds', () => {
    const glance = vi.spyOn(NaturalGazeLayer.prototype, 'glance')
    try {
      for (const duration of [2, 4]) {
        const { motion, events } = observed(67)
        motion.advance(0, { pet: { x: 0.4, y: 0 } })
        motion.advance(duration, { pet: null })
        motion.advance(duration + 0.1)
        expect(events.filter(event => event.kind === 'touch').map(event => event.touch)).toEqual(['pet-start', 'pet-end'])
      }
      expect(glance).toHaveBeenCalledExactlyOnceWith({ source: 'pet-end', point: { x: 0, y: 0 }, hold: 1.2 }, expect.any(Number))
    }
    finally {
      glance.mockRestore()
    }
  })

  it.each([67, 41, 83].flatMap(seed => ['absent', 'moving', 'arriving'].map(cursor => ({ seed, cursor }))))('(T6-LONGPET) holds the camera for the full release glance with seed $seed and $cursor cursor', ({ seed, cursor }) => {
    const { motion, events } = observed(seed)
    motion.advance(0, { pet: { x: 0.4, y: 0 } })
    let cameraSamples = 0
    let resumedCursor = false
    for (let frame = 0; frame <= 6 * 120; frame++) {
      const time = frame / 120
      const offset = { x: 1.5, y: -0.1 + 0.1 * Math.sin(time * 6) }
      // The arriving case notices a cursor after the pet's release crosses 0.5,
      // while the grateful camera glance must still own gaze.
      if (cursor === 'moving' || (cursor === 'arriving' && time >= 4.7))
        motion.advance(time, { cursor: offset })
      if (frame === 4 * 120)
        motion.advance(time, { pet: null })
      const { fixation } = motion.advance(time)
      // Sample every grid step through end + 1.2 s, allowing the maximum
      // 90 ms saccade and one grid step before requiring camera fixation.
      if (frame >= 4 * 120 + 12 && frame <= 4 * 120 + 144) {
        expect(Math.hypot(fixation.x, fixation.y), `camera at ${time}s`).toBeLessThan(0.05)
        cameraSamples++
      }
      if (time >= 5.3) {
        const target = mapCursor(offset).eye
        resumedCursor ||= Math.hypot(fixation.x - target.x, fixation.y - target.y) < 0.05
      }
    }
    expect(cameraSamples).toBe(133)
    expect(events.filter(event => event.kind === 'touch').map(event => event.touch)).toEqual(['pet-start', 'pet-end'])
    if (cursor !== 'absent')
      expect(resumedCursor).toBe(true)
  })

  it.each([41, 67, 83].flatMap(seed => (['aside', 'screen', 'dismissed'] as const).map(dismiss => ({ seed, dismiss }))))('(T6-DISMISS) keeps $dismiss authoritative over the released pet with seed $seed', ({ seed, dismiss }) => {
    const { motion } = observed(seed)
    motion.advance(0, { pet: { x: 1, y: 0 } })
    let side = 0
    let checked = 0
    for (let frame = 0; frame <= 7 * 120; frame++) {
      const time = frame / 120
      motion.advance(time, { cursor: { x: 1.5, y: -0.1 + 0.1 * Math.sin(time * 6) }, cursorDismissed: dismiss === 'dismissed' && frame >= 516 })
      if (frame === 480)
        motion.advance(time, { pet: null })
      if (frame === 516 && dismiss !== 'dismissed')
        motion.advance(time, { performance: { state: { ...idle, mode: 'talking', attention: dismiss }, energy: 0.5 } })
      const { fixation } = motion.advance(time)
      // Dismiss at 4.3 s; by 4.45 s its eased saccade must have landed.
      if (frame >= 534) {
        if (dismiss === 'aside') {
          side ||= Math.sign(fixation.x)
          expect(side * fixation.x, `aside at ${time}s`).toBeGreaterThan(0.35)
        }
        else {
          // The released pet's fixed target is (0.1, -0.12). Screen and
          // disabled cursor attention must leave it for autonomous fixations.
          expect(Math.hypot(fixation.x - 0.1, fixation.y + 0.12), `pet target at ${time}s`).toBeGreaterThan(0.05)
          expect(fixation.x, `cursor at ${time}s`).toBeLessThan(0.35)
        }
        checked++
      }
    }
    expect(checked).toBe(307)
  })

  it.each([41, 67, 83].flatMap(seed => (['screen', 'dismissed'] as const).map(dismiss => ({ seed, dismiss }))))('(T6-DISMISS) never restores a cancelled pet tail after $dismiss with seed $seed', ({ seed, dismiss }) => {
    const { motion } = observed(seed)
    motion.advance(0, { pet: { x: 1, y: 0 } })
    for (let frame = 0; frame <= 534; frame++) {
      const time = frame / 120
      const offset = { x: 1.5, y: -0.1 + 0.1 * Math.sin(time * 6) }
      // Dismiss from 4.1 to 4.2 s, while the decaying pet level is still > 0.5.
      motion.advance(time, { cursor: offset, cursorDismissed: dismiss === 'dismissed' && frame >= 492 && frame < 504 })
      if (frame === 480)
        motion.advance(time, { pet: null })
      if (dismiss === 'screen' && (frame === 492 || frame === 504))
        motion.advance(time, { performance: { state: { ...idle, attention: frame === 492 ? 'screen' : 'cursor' }, energy: 0.5 } })
      const { fixation } = motion.advance(time)
      if (frame >= 522) {
        const target = mapCursor(offset).eye
        expect(Math.hypot(fixation.x - target.x, fixation.y - target.y), `resumed cursor at ${time}s`).toBeLessThan(0.05)
      }
    }
  })

  it('keeps observer attachment and detachment neutral for cursor and touch motion', () => {
    const { motion, events } = observed(41)
    const quiet = new NaturalMotion({ seed: 41 })
    quiet.advance(0)
    for (let frame = 0; frame <= 600; frame++) {
      const time = frame / 120
      for (const instance of [motion, quiet]) {
        instance.advance(time, { cursor: { x: 1, y: 0.2 * Math.sin(time * 5) } })
        instance.advance(time, { pet: time >= 1 && time < 3 ? { x: Math.sin(time), y: 0.5 } : null })
        if (frame === 480)
          instance.poke('body', 0.5, -1, true)
      }
      expect(motion.advance(time)).toEqual(quiet.advance(time))
    }
    expect(events.some(event => event.kind === 'attention')).toBe(true)
    expect(events.filter(event => event.kind === 'touch').map(event => event.touch)).toEqual(['pet-start', 'pet-end', 'poke'])
    const reported = events.length
    motion.setObserver(null)
    motion.poke('head', 0, 0, true)
    motion.advance(6)
    motion.advance(6, { pet: { x: 0, y: 0 } })
    motion.advance(7)
    expect(events).toHaveLength(reported)
  })

  it('nudges but does not glance on a poke during a pet', () => {
    const { motion, events } = observed(67)
    motion.advance(0, { pet: { x: 0.4, y: 0 } })
    for (let frame = 1; frame <= 240; frame++)
      motion.advance(frame / 120)
    motion.poke('head', 0.5, 0, true)
    motion.advance(2)
    motion.advance(2 + 2 / 120)

    expect(events.filter(event => event.kind === 'glance' && event.cause === 'poke')).toEqual([expect.objectContaining({ outcome: 'refused' })])
    expect(motion.bodyIntent().touch.poke?.seq).toBe(1)
    expect(Math.hypot(...motion.bodyIntent().head.impulse)).toBeGreaterThan(0)
  })

  it('engages a cursor noticed during an emotion glance once the glance has held', () => {
    const { motion, events } = observed(41)
    motion.impulse({ id: 'think', emotion: 'think', nominal: 0.6, intensity: 0.6, band: 'clear', escalation: false })
    motion.advance(0)
    let onCursorDuringHold = false
    let onCursorAfterHold = false
    for (let frame = 1; frame <= 4 * 120; frame++) {
      const time = frame / 120
      const offset = { x: 1, y: 0.1 * Math.sin(frame / 12) }
      motion.advance(time, { cursor: offset })
      const { fixation } = motion.advance(time)
      const glance = events.find(event => event.kind === 'glance' && event.cause === 'emotion')
      const target = mapCursor(offset).eye
      const onCursor = Math.hypot(fixation.x - target.x, fixation.y - target.y) < 0.05
      if (glance?.kind === 'glance' && time < glance.at + glance.hold!)
        onCursorDuringHold ||= onCursor
      else if (glance)
        onCursorAfterHold ||= onCursor
    }

    expect(events.filter(event => event.kind === 'glance').map(event => event.kind === 'glance' && [event.cause, event.outcome])).toEqual([['emotion', 'started'], ['cursor-notice', 'refused']])
    expect(attentionEvents(events).map(event => event.phase)).toContain('engage')
    expect(onCursorDuringHold).toBe(false)
    expect(onCursorAfterHold).toBe(true)
  })
})

describe('held Natural composition', () => {
  it('feeds held posture into the body follower without an impulse, mood dose, or gesture', () => {
    const motion = new NaturalMotion({ seed: 41 })
    const control = new NaturalMotion({ seed: 41 })
    const hold = new NaturalHoldLayer()
    control.advance(0)
    hold.set({ emotion: 'question', strength: 0.6 })

    motion.advance(0, { heldEmotion: { emotion: 'question', strength: 0.6 } })
    for (let frame = 1; frame < 480; frame++)
      hold.step(1 / 120)
    const actual = motion.advance(4)
    const baseline = control.advance(4)

    const roll = actual.pose.headZ - baseline.pose.headZ
    const body = (actual.pose.bodyZ ?? 0) - (baseline.pose.bodyZ ?? 0)
    expect(roll).toBeCloseTo(hold.posture()[2], 10)
    expect(Math.abs(body)).toBeGreaterThan(0.005)
    expect(Math.sign(body)).toBe(Math.sign(roll))
    expect(motion.moodState).toEqual({ valence: 0, arousal: 0, tension: 0 })
  })

  it.each(['clear', 'strong'] as const)('replaces impulse head and body with the %s gesture instead of doubling them', (band) => {
    const motion = new NaturalMotion({ seed: 41 })
    const control = new NaturalMotion({ seed: 41 })
    const settings = structuredClone(defaultExpressionPerformanceSettings)
    settings.naturalBands.headGain = 0
    settings.naturalBands.bodyGain = 0
    control.setPerformanceSettings(settings)
    const episode = { id: 'gesture', emotion: 'happy', band, nominal: 0.9, intensity: 0.9, escalation: false } as const

    motion.impulse(episode)
    motion.advance(0)
    control.impulse(episode)
    control.advance(0)

    for (let frame = 0; frame <= 1200; frame++)
      expect(motion.advance(frame / 120)).toEqual(control.advance(frame / 120))
  })

  it('adds the laugh face only with held emotions on, and opens the mouth only in silence', () => {
    const episode = { id: 'laugh', emotion: 'happy', band: 'strong', nominal: 0.9, intensity: 0.9, escalation: false, gesture: 'laugh' } as const
    const facePeaks = (heldEmotions: boolean, speaking: boolean, withEpisode: boolean) => {
      const motion = new NaturalMotion({ seed: 41 })
      motion.setPerformanceSettings({ ...defaultExpressionPerformanceSettings, heldEmotions })
      motion.advance(0, { voice: { speaking, speechActiveOrRecent: speaking, level: 0 } })
      motion.advance(0)
      if (withEpisode) {
        motion.impulse(episode)
        motion.advance(0)
      }
      const frames = Array.from({ length: 6 * 120 }, (_, i) => motion.advance((i + 1) / 120).face)
      return { smile: frames.map(face => face.eyeSmile), mouth: frames.map(face => face.silentMouthOpen) }
    }
    const peakDifference = (a: number[], b: number[]) => Math.max(...a.map((value, i) => value - b[i]))
    const scale = 0.9

    const silentOn = facePeaks(true, false, true)
    const silentOff = facePeaks(false, false, true)
    const control = facePeaks(true, false, false)
    // The impulse hints are the same either way; the gesture adds its own smile on top, bounded by 0.35 x scale.
    const smile = peakDifference(silentOn.smile, silentOff.smile)
    expect(smile).toBeGreaterThan(0.25)
    expect(smile).toBeLessThanOrEqual(0.35 * scale + 1e-9)
    const mouth = peakDifference(silentOn.mouth, control.mouth)
    expect(mouth).toBeGreaterThan(0.05)
    expect(mouth).toBeLessThanOrEqual(0.12 * scale + 1e-9)
    expect(peakDifference(silentOff.mouth, control.mouth)).toBeLessThanOrEqual(0)

    // While speech is active or recent, the gesture mouth term is exactly 0.
    const speech = facePeaks(true, true, true)
    expect(Math.max(...speech.mouth)).toBe(0)
    expect(peakDifference(speech.smile, facePeaks(false, true, true).smile)).toBeGreaterThan(0.25)
  })

  it.each([true, false])('ducks posture continuous motion under gesture clips only with held emotions on (%s)', (heldEmotions) => {
    const motion = new NaturalMotion({ seed: 41 })
    motion.setPerformanceSettings({ ...defaultExpressionPerformanceSettings, heldEmotions })
    const scales: number[] = []
    const original = NaturalPostureLayers.prototype.step
    const spy = vi.spyOn(NaturalPostureLayers.prototype, 'step').mockImplementation(function (this: NaturalPostureLayers, ...args) {
      scales.push(this.continuousScale)
      return original.apply(this, args)
    })
    try {
      motion.advance(0)
      motion.impulse({ id: 'duck', emotion: 'happy', band: 'strong', nominal: 0.9, intensity: 0.9, escalation: false, gesture: 'laugh' })
      motion.advance(0)
      for (let frame = 1; frame <= 600; frame++)
        motion.advance(frame / 120)
    }
    finally {
      spy.mockRestore()
    }
    expect(scales.length).toBeGreaterThan(0)
    if (heldEmotions)
      expect(Math.min(...scales)).toBeLessThan(1)
    else
      expect(Math.min(...scales)).toBe(1)
    expect(Math.max(...scales)).toBe(1)
  })

  it('applies the held breathing period to the actual controller waveform', () => {
    const motion = new NaturalMotion({ seed: 41 })
    const hold = new NaturalHoldLayer()
    const breath = new NaturalBreathLayer(random.createRandomStream(random.deriveSeed(41, 9)))
    breath.step(1 / 120)
    motion.advance(0, { heldEmotion: { emotion: 'sleepy', strength: 1 } })
    hold.set({ emotion: 'sleepy', strength: 1 })

    for (let frame = 1; frame <= 1200; frame++) {
      if (frame > 1) {
        hold.step(1 / 120)
        breath.periodScale = hold.modulation().breathPeriod
        breath.step(1 / 120)
      }
      const actual = motion.advance(frame / 120)

      expect(actual.breath.value).toBeCloseTo(breath.output.value, 10)
    }
  })

  it('applies held acceptance and size to speech nods observed in the composed head', () => {
    const voiced = new NaturalMotion({ seed: 41 })
    const quiet = new NaturalMotion({ seed: 41 })
    const hold = new NaturalHoldLayer()
    const emphasis = new NaturalSpeechEmphasis(random.createRandomStream(random.deriveSeed(41, 10)))
    emphasis.step(1 / 120, 0, 0.25)
    for (const motion of [voiced, quiet])
      motion.advance(0, { heldEmotion: { emotion: 'happy', strength: 1 } })
    hold.set({ emotion: 'happy', strength: 1 })
    let peak = 0

    for (let frame = 1; frame <= 3600; frame++) {
      const level = frame % 180 < 18 ? 0.8 : 0
      voiced.advance((frame - 1) / 120, { voice: { speaking: false, speechActiveOrRecent: false, level } })
      let expected = [0, 0, 0]
      if (frame > 1) {
        hold.step(1 / 120)
        const mod = hold.modulation()
        emphasis.sizeScale = mod.nodSize
        expected = emphasis.step(1 / 120, level, 0.25 + mod.nodAcceptance)
      }
      const actual = voiced.advance(frame / 120)
      const baseline = quiet.advance(frame / 120)

      for (const [index, axis] of headAxes.entries()) {
        const delta = actual.pose[axis] - baseline.pose[axis]
        expect(delta).toBeCloseTo(expected[index], 10)
        peak = Math.max(peak, Math.abs(delta))
      }
    }
    expect(peak).toBeGreaterThan(0.02)
  })

  it('returns the breath, blink and nod scales to neutral on the first step after held emotions turn off', () => {
    const settings = { ...defaultExpressionPerformanceSettings, mood: false }
    const held = new NaturalMotion({ seed: 41 })
    const control = new NaturalMotion({ seed: 41 })
    held.setPerformanceSettings(settings)
    control.setPerformanceSettings({ ...settings, heldEmotions: false })
    held.advance(0, { heldEmotion: { emotion: 'sleepy', strength: 1 } })
    control.advance(0)
    for (let frame = 1; frame <= 240; frame++) {
      held.advance(frame / 120)
      control.advance(frame / 120)
    }
    expect(held.bodyIntent().breath.period).not.toBe(control.bodyIntent().breath.period)
    expect(held.blinkIntervalScale).not.toBe(control.blinkIntervalScale)

    held.setPerformanceSettings({ ...settings, heldEmotions: false })
    let nods = 0
    for (let frame = 241; frame <= 240 + 20 * 120; frame++) {
      const voice = { speaking: true, speechActiveOrRecent: true, level: frame % 240 < 42 ? 0.9 : 0 }
      const heldIntent = (held.advance(frame / 120, { voice }), held.bodyIntent())
      const controlIntent = (control.advance(frame / 120, { voice }), control.bodyIntent())
      expect(heldIntent.breath.period).toBe(controlIntent.breath.period)
      expect(held.blinkIntervalScale).toBe(control.blinkIntervalScale)
      expect(heldIntent.voice.emphasis).toEqual(controlIntent.voice.emphasis)
      nods = heldIntent.voice.emphasis?.seq ?? 0
    }
    expect(nods).toBeGreaterThan(0)
  })

  it('changes blink timing and gaze destinations while sleepy', () => {
    const motion = new NaturalMotion({ seed: 19092026 })
    const control = new NaturalMotion({ seed: 19092026 })
    motion.advance(0, { heldEmotion: { emotion: 'sleepy', strength: 1 } })
    let actualBlinks = 0
    let controlBlinks = 0
    let actualCamera = 0
    let controlCamera = 0
    let actualDesk = 0
    let controlDesk = 0
    let previousActual = 1
    let previousControl = 1

    for (let frame = 0; frame <= 14400; frame++) {
      const actual = motion.advance(frame / 120)
      const baseline = control.advance(frame / 120)
      if (actual.blink.blinkFactor < 0.5 && previousActual >= 0.5)
        actualBlinks++
      if (baseline.blink.blinkFactor < 0.5 && previousControl >= 0.5)
        controlBlinks++
      actualCamera += Number(Math.hypot(actual.fixation.x, actual.fixation.y) < 0.06)
      controlCamera += Number(Math.hypot(baseline.fixation.x, baseline.fixation.y) < 0.06)
      actualDesk += Number(actual.fixation.y < -0.1)
      controlDesk += Number(baseline.fixation.y < -0.1)
      previousActual = actual.blink.blinkFactor
      previousControl = baseline.blink.blinkFactor
    }

    expect(actualBlinks).toBeLessThan(controlBlinks)
    expect(actualCamera).toBeLessThan(controlCamera)
    expect(actualDesk).toBeGreaterThan(controlDesk)
  })

  it('keeps sixty seconds of untouched output identical with no gesture draws', () => {
    const create = random.createRandomStream
    const draws = new Map<number, number>()
    const instrument = vi.spyOn(random, 'createRandomStream').mockImplementation((seed) => {
      const next = create(seed)
      return () => {
        draws.set(seed, (draws.get(seed) ?? 0) + 1)
        return next()
      }
    })
    try {
      const motion = new NaturalMotion({ seed: 19092026 })
      const legacy = new NaturalMotion({ seed: 19092026 })
      legacy.setPerformanceSettings({ ...defaultExpressionPerformanceSettings, heldEmotions: false })

      for (let frame = 0; frame <= 3600; frame++) {
        motion.advance(frame / 60, { heldEmotion: null })
        expect(motion.advance(frame / 60)).toEqual(legacy.advance(frame / 60))
      }

      expect(draws.get(random.deriveSeed(19092026, 12)) ?? 0).toBe(0)
    }
    finally {
      instrument.mockRestore()
    }
  })

  it('holds a readable clear happy face and recruits less body than strong', () => {
    const peaks: number[] = []
    for (const intensity of [0.6, 0.9]) {
      const motion = new NaturalMotion({ seed: 41 })
      const control = new NaturalMotion({ seed: 41 })
      motion.advance(0, { heldEmotion: { emotion: 'happy', strength: intensity } })
      motion.impulse({ id: 'happy', emotion: 'happy', intensity, nominal: intensity, band: intensity === 0.6 ? 'clear' : 'strong', escalation: false })
      motion.advance(0)
      let bodyPeak = 0
      const means = { browY: 0, eyeSmile: 0, mouthForm: 0 }
      let count = 0

      for (let frame = 0; frame <= 420; frame++) {
        const actual = motion.advance(frame / 120)
        const baseline = control.advance(frame / 120)
        bodyPeak = Math.max(bodyPeak, Math.hypot(...(['bodyX', 'bodyY', 'bodyZ'] as const).map(axis => (actual.pose[axis] ?? 0) - (baseline.pose[axis] ?? 0))))
        if (frame >= 60) {
          for (const key of ['browY', 'eyeSmile', 'mouthForm'] as const)
            means[key] += actual.face[key] - baseline.face[key]
          count++
        }
      }

      expect(means.browY / count).toBeGreaterThan(0.5 * 0.5 * intensity)
      expect(means.eyeSmile / count).toBeGreaterThan(0.5 * 1.6 * intensity)
      expect(means.mouthForm / count).toBeGreaterThan(0.5 * intensity)
      peaks.push(bodyPeak)
    }
    expect(peaks[0]).toBeGreaterThan(0)
    expect(peaks[0]).toBeLessThan(peaks[1])
  })

  it('releases with the exact 0.6 second decay without snapping the visible tail', () => {
    const motion = new NaturalMotion({ seed: 41 })
    motion.advance(0, { heldEmotion: { emotion: 'happy', strength: 0.6 } })
    const peak = motion.advance(4).face.eyeSmile

    motion.advance(4, { heldEmotion: null })

    const fourTaus = motion.advance(6.4).face.eyeSmile / peak
    const fiveTaus = motion.advance(7).face.eyeSmile / peak
    expect(fourTaus).toBeCloseTo(Math.exp(-4), 3)
    expect(fiveTaus).toBeCloseTo(Math.exp(-5), 3)
    expect(fiveTaus).toBeGreaterThan(0)
    expect(fiveTaus).toBeLessThan(0.01)
  })

  it('glides from happy to sad within the face step bound', () => {
    const motion = new NaturalMotion({ seed: 41 })
    const control = new NaturalMotion({ seed: 41 })
    motion.advance(0, { heldEmotion: { emotion: 'happy', strength: 1 } })
    control.advance(0, { heldEmotion: { emotion: 'happy', strength: 1 } })
    const before = motion.advance(4)

    motion.advance(4, { heldEmotion: { emotion: 'sad', strength: 1 } })

    expect(motion.advance(4)).toEqual(before)
    const next = motion.advance(4 + 2 / 120)
    const unchanged = control.advance(4 + 2 / 120)
    // Subtract the unchanged held path so independent face micro-motion does not masquerade as a switch jump.
    for (const key of ['browY', 'browAngle', 'browLY', 'browRY', 'browLAngle', 'browRAngle', 'eyeSmile', 'mouthForm', 'cheek'] as const)
      expect(Math.abs(next.face[key] - unchanged.face[key])).toBeLessThan(2 / 120 / 0.25 * 1.8)
    // Averaged over a second, so face micro-motion at one instant does not decide whether the glide reached sad.
    let mouthForm = 0
    for (let frame = 0; frame <= 120; frame++)
      mouthForm += motion.advance(6.5 + frame / 120).face.mouthForm / 121
    expect(mouthForm).toBeLessThan(-0.7)
  })

  it.each(['happy', 'question', 'surprised'] as const)('gives pet priority over actual overlapping %s channels', (emotion) => {
    const held = new NaturalMotion({ seed: 41 })
    const petted = new NaturalMotion({ seed: 41 })
    const petOnly = new NaturalMotion({ seed: 41 })
    held.advance(0, { heldEmotion: { emotion, strength: 1 } })
    petted.advance(0, { heldEmotion: { emotion, strength: 1 } })
    petted.advance(0, { pet: { x: 0, y: 0 } })
    petOnly.advance(0, { pet: { x: 0, y: 0 } })

    const a = held.advance(4).face
    const b = petted.advance(4).face
    const target = petOnly.advance(4).face

    // Eye openness is a multiplier plus a hint, not two unrelated priority channels.
    expect(Math.abs(b.eyeOpenMultiplier + b.eyeOpenHint - target.eyeOpenMultiplier)).toBeLessThan(0.02)
    expect(Math.abs(b.eyeSmile - target.eyeSmile)).toBeLessThan(0.001)
    expect(Math.abs(b.browLY - target.browLY)).toBeLessThan(0.02)
    expect(Math.abs(b.browRY - target.browRY)).toBeLessThan(0.02)
    if (emotion === 'happy')
      expect(Math.abs(b.eyeSmile - target.eyeSmile)).toBeLessThan(Math.abs(a.eyeSmile - target.eyeSmile))
  })

  it('attenuates same-emotion accents in the composed held smile without saturating it', () => {
    const accented = new NaturalMotion({ seed: 41 })
    const held = new NaturalMotion({ seed: 41 })
    const accentOnly = new NaturalMotion({ seed: 41 })
    for (const motion of [accented, held, accentOnly]) {
      motion.setPerformanceSettings({ ...defaultExpressionPerformanceSettings, mood: false })
      motion.advance(0)
    }
    accented.advance(0, { heldEmotion: { emotion: 'happy', strength: 1 } })
    held.advance(0, { heldEmotion: { emotion: 'happy', strength: 1 } })
    const episode = { id: 'accent', emotion: 'happy', intensity: 0.9, nominal: 0.9, band: 'clear', escalation: false, gesture: 'laugh' } as const

    accented.impulse(episode)
    accented.advance(4)
    accentOnly.impulse(episode)
    accentOnly.advance(4)

    const actual = accented.advance(4.5).face.eyeSmile
    const base = held.advance(4.5).face.eyeSmile
    const fullAccent = accentOnly.advance(4.5).face.eyeSmile
    // The laugh smile is a gesture term, not an accent hint, so the attenuation does not touch it.
    const hintsOnly = new NaturalMotion({ seed: 41 })
    hintsOnly.setPerformanceSettings({ ...defaultExpressionPerformanceSettings, mood: false, heldEmotions: false })
    hintsOnly.advance(0)
    hintsOnly.impulse(episode)
    hintsOnly.advance(4)
    const laughSmile = fullAccent - hintsOnly.advance(4.5).face.eyeSmile
    expect(laughSmile).toBeGreaterThan(0.1)
    expect(fullAccent - laughSmile).toBeGreaterThan(0.3)
    expect(actual - base).toBeCloseTo((fullAccent - laughSmile) * 0.5 + laughSmile, 6)
    expect(actual - laughSmile).toBeLessThan(2)
  })

  it('leaves a different-emotion accent unattenuated', () => {
    const accented = new NaturalMotion({ seed: 41 })
    const held = new NaturalMotion({ seed: 41 })
    const accentOnly = new NaturalMotion({ seed: 41 })
    accentOnly.advance(0)
    accented.advance(0, { heldEmotion: { emotion: 'sad', strength: 1 } })
    held.advance(0, { heldEmotion: { emotion: 'sad', strength: 1 } })
    const episode = { id: 'accent', emotion: 'happy', intensity: 0.9, nominal: 0.9, band: 'clear', escalation: false } as const

    accented.impulse(episode)
    accented.advance(4)
    accentOnly.impulse(episode)
    accentOnly.advance(4)

    expect(accented.advance(4.5).face.eyeSmile - held.advance(4.5).face.eyeSmile).toBe(accentOnly.advance(4.5).face.eyeSmile)
  })

  it('makes a strength-zero hold and episode identical to no emotion', () => {
    const motion = new NaturalMotion({ seed: 41 })
    const control = new NaturalMotion({ seed: 41 })
    motion.setEmotionStrengths({ happy: 0 })
    motion.advance(0, { heldEmotion: { emotion: 'happy', strength: 0.9 } })

    motion.impulse({ id: 'zero', emotion: 'happy', intensity: 0.9, nominal: 0.9, band: 'strong', escalation: false })
    motion.advance(0)

    for (let frame = 0; frame <= 1200; frame++)
      expect(motion.advance(frame / 120)).toEqual(control.advance(frame / 120))
    expect(motion.moodState).toEqual({ valence: 0, arousal: 0, tension: 0 })
  })

  it('ignores held targets and zero-strength policy when held emotions are disabled', () => {
    const motion = new NaturalMotion({ seed: 41 })
    const control = new NaturalMotion({ seed: 41 })
    for (const instance of [motion, control])
      instance.setPerformanceSettings({ ...defaultExpressionPerformanceSettings, heldEmotions: false })
    motion.setEmotionStrengths({ happy: 0 })
    motion.advance(0, { heldEmotion: { emotion: 'happy', strength: 1 } })
    const episode = { id: 'old', emotion: 'happy', intensity: 0.9, nominal: 0.9, band: 'strong', escalation: false } as const

    motion.impulse(episode)
    motion.advance(0)
    control.impulse(episode)
    control.advance(0)

    for (let frame = 0; frame <= 1200; frame++)
      expect(motion.advance(frame / 120)).toEqual(control.advance(frame / 120))
  })

  it('keeps repeated held setters and repeated suspension continuous in active time', () => {
    const repeated = new NaturalMotion({ seed: 41 })
    const control = new NaturalMotion({ seed: 41 })
    control.advance(0, { heldEmotion: { emotion: 'think', strength: 0.7 } })
    let pause = 0

    for (let frame = 0; frame <= 600; frame++) {
      const time = frame / 120
      repeated.advance(time + pause, { heldEmotion: { emotion: 'think', strength: 0.7 } })
      repeated.setEmotionStrengths({ think: 1 })
      repeated.setPerformanceSettings(defaultExpressionPerformanceSettings)
      if (frame > 0 && frame % 120 === 0) {
        const frozen = repeated.advance(time + pause)
        repeated.advance(time + pause)
        repeated.suspend(true)
        pause += 10
        expect(repeated.advance(time + pause)).toEqual(frozen)
        repeated.advance(time + pause)
        repeated.suspend(false)
      }
      const actual = repeated.advance(time + pause)
      const expected = control.advance(time)
      for (const [index, value] of Object.values(actual.face).entries())
        expect(value).toBeCloseTo(Object.values(expected.face)[index], 10)
      expect(maximumDelta(actual, expected)).toBeLessThan(1e-10)
    }
  })
})

describe('reacting overlay', () => {
  const energyOf = (motion: NaturalMotion): NaturalPerformanceEnergy => Reflect.get(motion, 'energy')

  /** Peak posture scales over 4 s after `act`, sampled on the 60 Hz grid. */
  function peaks(act: (motion: NaturalMotion) => void) {
    const motion = new NaturalMotion({ seed: 77 })
    motion.advance(0, { performance: { state: idle, energy: 0.5 } })
    act(motion)
    let amplitude = 0
    let shiftRate = 0
    for (let frame = 1; frame <= 4 * 60; frame++) {
      motion.advance(frame / 60)
      amplitude = Math.max(amplitude, energyOf(motion).amplitudeScale)
      shiftRate = Math.max(shiftRate, energyOf(motion).shiftRateScale)
    }
    return { amplitude, shiftRate }
  }

  const rest = peaks(() => {})

  it('leaves the preset scales alone for a strong emotion episode', () => {
    const strong = peaks((motion) => {
      motion.impulse({ id: 'strong', emotion: Emotion.Happy, nominal: 0.9, intensity: 0.9, band: 'strong', escalation: false })
      motion.advance(0)
    })
    expect(strong).toEqual(rest)
  })

  it('still applies the fixed x1.3 / x1.5 overlay for a poke', () => {
    const poked = peaks((motion) => {
      motion.poke('head', 0, 0, true)
      motion.advance(0)
    })
    expect(poked.amplitude).toBeGreaterThan(rest.amplitude + 0.2)
    expect(poked.amplitude).toBeLessThanOrEqual(rest.amplitude * 1.3)
    expect(poked.shiftRate).toBeGreaterThan(rest.shiftRate + 0.3)
    expect(poked.shiftRate).toBeLessThanOrEqual(rest.shiftRate * 1.5)
  })

  it('still applies the fixed overlay for a desktop reaction', () => {
    const woke = peaks((motion) => {
      motion.react('wake')
      motion.advance(0)
    })
    expect(woke.amplitude).toBeGreaterThan(rest.amplitude + 0.2)
    expect(woke.shiftRate).toBeGreaterThan(rest.shiftRate + 0.3)
  })
})

describe('eye compensation for the slow head only', () => {
  const frameDts = [1 / 120, 1 / 97] as const

  /** Zeroes the posture's continuous motion without touching its random draws, so seeded runs stay comparable. */
  function silenceContinuous(motion: NaturalMotion) {
    const posture = Reflect.get(motion, 'posture') as { continuous: { sd: number, value: number }[] }
    for (const process of posture.continuous) {
      process.sd = 0
      // The constructor already integrated one step; drop its residual so later steps see no wobble.
      process.value = 0
    }
  }

  function run(options: { silent: boolean, cursor: boolean, dt: number }) {
    const motion = new NaturalMotion({ seed: 7 })
    if (options.silent)
      silenceContinuous(motion)
    const frames: ReturnType<NaturalMotion['advance']>[] = []
    for (let i = 0; i <= 60 / options.dt; i++) {
      const time = i * options.dt
      if (options.cursor)
        motion.advance(time, { cursor: { x: 0.6 * Math.sin(time / 7), y: 0.3 } })
      frames.push(motion.advance(time))
    }
    return frames
  }

  it.each(frameDts)('matches gaze minus K times the applied head when the continuous motion is zero (dt %f)', (dt) => {
    for (const cursor of [false, true]) {
      let headTravel = 0
      for (const [i, frame] of run({ silent: true, cursor, dt }).entries()) {
        // The first grid snapshot was integrated by the constructor before the wobble was silenced.
        if (i * dt < 0.05)
          continue
        const expected = NaturalGazeLayer.eye(frame.fixation, { x: frame.pose.headX, y: frame.pose.headY })
        expect(Math.abs(frame.pose.eyeX - Math.max(-0.95, Math.min(0.95, expected.x)))).toBeLessThanOrEqual(1e-12)
        expect(Math.abs(frame.pose.eyeY - Math.max(-0.95, Math.min(0.95, expected.y)))).toBeLessThanOrEqual(1e-12)
        headTravel = Math.max(headTravel, Math.abs(frame.pose.headX))
      }
      // The cursor run must move the head through the bias path, not leave it at rest.
      if (cursor)
        expect(headTravel).toBeGreaterThan(0.02)
    }
  })

  it.each(frameDts)('leaves the eyes untouched by head wobble and counter-rotates shifts by K times the slow head delta (dt %f)', (dt) => {
    const wobbly = run({ silent: false, cursor: false, dt })
    const quiet = run({ silent: true, cursor: false, dt })
    let wobble = 0
    let shiftPairs = 0
    for (const [i, frame] of wobbly.entries()) {
      wobble = Math.max(wobble, Math.abs(frame.pose.headX - quiet[i].pose.headX))
      expect(Math.abs(frame.pose.eyeX - quiet[i].pose.eyeX)).toBeLessThanOrEqual(1e-12)
      expect(Math.abs(frame.pose.eyeY - quiet[i].pose.eyeY)).toBeLessThanOrEqual(1e-12)
      if (i === 0)
        continue
      const held = frame.fixation.x === wobbly[i - 1].fixation.x && frame.fixation.y === wobbly[i - 1].fixation.y
      const slowDelta = quiet[i].pose.headX - quiet[i - 1].pose.headX
      if (held && Math.abs(slowDelta) > 1e-4 && Math.abs(frame.pose.eyeX) < 0.9) {
        shiftPairs++
        expect(Math.abs(frame.pose.eyeX - wobbly[i - 1].pose.eyeX + 0.31 * slowDelta)).toBeLessThanOrEqual(1e-12)
      }
    }
    // The wobble must exist in the head and the shifts must move the slow pose, or the checks above are vacuous.
    expect(wobble).toBeGreaterThan(1e-3)
    expect(shiftPairs).toBeGreaterThan(50)
  })
})
