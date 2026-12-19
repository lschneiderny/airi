import type { NaturalMotionEvent } from './frame-types'
import type { IdleBehaviourKind, IdleStepInput, NaturalIdleDrive } from './idle-activities'
import type { IdleOrder, IdleReport } from './idle-schedule'

import { describe, expect, it } from 'vitest'

import { advanceBeatClock, BEAT_TIMEOUT_SECONDS, initialBeatClock } from './beat-clock'
import { NaturalGazeLayer } from './gaze'
import { IdleBehaviourReports, idleEnergyOffset, NaturalIdleActivities } from './idle-activities'
import { IDLE_SCRIPTED_KINDS, idleScriptPhaseCounts } from './idle-scripts'
import { NaturalMotion } from './natural-motion'
import { createRandomStream } from './random'

const dt = 1 / 120
const neutralDrive: NaturalIdleDrive = { energy: 0, valence: 0, tension: 0, sleepiness: 0, solitude: 0, rate: 1 }
const idleInput: IdleStepInput = { mode: 'idle', away: false, settled: false, traveling: false, blocked: false, interrupt: false, rouse: false, wake: false, placement: 0, screenPoint: { x: 0, y: -0.18 }, beatClock: initialBeatClock }
const idleState = { mode: 'idle', attention: 'camera', away: false } as const

let orders = 0
/** An act order as the mind sends it; `seed` draws the act's shape. */
function act(kind: IdleBehaviourKind, options: { seed?: number, requested?: boolean } = {}): IdleOrder {
  return { id: `order-${++orders}`, kind: 'act', act: kind, seed: options.seed ?? 7, requested: options.requested ?? false }
}

function layer(seed = 7, drive: NaturalIdleDrive | null = neutralDrive) {
  const idle = new NaturalIdleActivities(createRandomStream(seed))
  const gaze = new NaturalGazeLayer(createRandomStream(4))
  idle.setDrive(drive)
  const reports: IdleReport[] = []
  let at = 0
  let lastGaze = { x: 0, y: 0 }
  /** Steps until `until` seconds or until `stop` holds, and returns the time reached. */
  const run = (until: number, input: IdleStepInput = idleInput, stop?: () => boolean) => {
    while (at < until) {
      idle.step(at, dt, input, gaze)
      idle.drainReports(reports)
      lastGaze = gaze.step(dt)
      at += dt
      if (stop?.())
        break
    }
    return at
  }
  return { idle, gaze, run, reports, now: () => at, gazeNow: () => lastGaze }
}

/** Runs a controller for `seconds` at 60 fps and returns the idle events it reported. */
function observe(motion: NaturalMotion, from: number, seconds: number) {
  const events: Extract<NaturalMotionEvent, { kind: 'idle' }>[] = []
  motion.setObserver((event) => {
    if (event.kind === 'idle')
      events.push(event)
  })
  for (let frame = 1; frame <= seconds * 60; frame++)
    motion.advance(from + frame / 60)
  motion.setObserver(null)
  return events
}

interface Frame { age: number, head: [number, number, number], browY: number, mouthForm: number, mouthOpen: number, lidClose: number, blinkHold: boolean, carriedHead: [number, number, number], gaze: { x: number, y: number } }

/** Plays one ordered act to its end and samples the layer's output at each step. */
function perform(kind: IdleBehaviourKind, options: { seed?: number, drive?: NaturalIdleDrive, mode?: 'idle' | 'watching' } = {}) {
  const { idle, gaze, run, now, gazeNow } = layer(7, options.drive ?? neutralDrive)
  const input = { ...idleInput, mode: options.mode ?? 'idle' }
  idle.order(act(kind, { seed: options.seed ?? 7 }))
  run(dt, input)
  const record = idle.record!
  const claimedAtStart = gaze.claim?.source === 'idle-act'
  const frames: Frame[] = []
  run(record.end + 0.2, input, () => {
    const { head, browY, mouthForm, mouthOpen, lidClose, blinkHold, carriedHead } = idle.output
    frames.push({ age: now() - record.start, head: [...head], browY, mouthForm, mouthOpen, lidClose, blinkHold, carriedHead: [...carriedHead], gaze: gazeNow() })
    return false
  })
  return { record, frames, claimedAtStart }
}

describe('idle activity layer', () => {
  it('moves the Natural energy with the slow mood and the hour, and not at all without a drive', () => {
    expect(idleEnergyOffset(null)).toBe(0)
    expect(idleEnergyOffset(neutralDrive)).toBe(0)
    expect(idleEnergyOffset({ ...neutralDrive, energy: 1 })).toBeCloseTo(0.3)
    expect(idleEnergyOffset({ ...neutralDrive, sleepiness: 1 })).toBeCloseTo(-0.15)
  })

  it('stays inert without a drive and refuses every order', () => {
    const { idle, run, reports } = layer(7, null)
    const order = act('stretch', { requested: true })
    idle.order(order)
    run(600)
    expect(idle.seq).toBe(0)
    expect(idle.contributing).toBe(false)
    expect(idle.output.lidClose).toBe(0)
    expect(reports).toEqual([{ kind: 'refused', intentId: order.id, reason: 'off' }])
    expect(idle.view).toEqual({ drive: null, active: true, mode: 'idle', away: false, blocked: false, current: null, errand: null })
  })

  it('records the running behaviour with its timing and drawn parameters, and keeps it after it ends', () => {
    const { idle, run, now, reports } = layer()
    expect(idle.record).toBeNull()
    const order = act('look-around')
    idle.order(order)
    run(0.1)
    const record = idle.record!
    expect(record).toMatchObject({ seq: 1, kind: 'look-around', releasedAt: null })
    expect(record.end).toBeGreaterThan(record.start)
    expect(record.glances.length).toBeGreaterThanOrEqual(2)
    expect(record.glances[0].at).toBe(0)
    expect(idle.view?.current).toEqual({ seq: 1, kind: 'look-around' })
    run(30, idleInput, () => idle.behaviour === null)
    // A finished behaviour ends on its planned end, released without a fade.
    expect(idle.record).toMatchObject({ seq: 1, kind: 'look-around', releaseSeconds: 0 })
    expect(idle.record!.releasedAt).toBeCloseTo(record.end, 1)
    expect(now()).toBeLessThan(30)
    expect(reports).toEqual([
      { kind: 'started', intentId: order.id, seq: 1, act: 'look-around' },
      { kind: 'ended', seq: 1, act: 'look-around', how: 'finished' },
    ])
    expect(idle.view?.current).toBeNull()
  })

  it('draws an ordered act\'s shape from its seed alone, whatever the layer drew before', () => {
    const shape = (seed: number, cues: number) => {
      const { idle, run, now } = layer(3 + cues)
      for (let index = 0; index < cues; index++) {
        idle.cue('about-to-speak', null)
        run(now() + 0.1)
        idle.cue('let-go', null)
        run(now() + 4)
      }
      idle.order(act('look-around', { seed }))
      run(now() + 0.1)
      const { start, end, side, keys, glances } = idle.record!
      // The record's times are relative to the act's start, equal up to float rounding.
      const rounded = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (_key, item: unknown) => typeof item === 'number' ? Math.round(item * 1e9) / 1e9 : item))
      return rounded({ length: end - start, side, keys, glances })
    }
    expect(shape(21, 0)).toEqual(shape(21, 2))
    expect(shape(21, 0)).not.toEqual(shape(22, 0))
  })

  it('times a hand inspect to architecture 4e act 5, draws its hand, and holds the gaze for it with her own idle glance until the hand goes home', () => {
    const variants = new Set<number>()
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const { idle, gaze, run, now } = layer(7, { ...neutralDrive, body: true })
      idle.order(act('hand-inspect', { seed }))
      run(0.1)
      const record = idle.record!
      const length = record.end - record.start
      expect(record.kind).toBe('hand-inspect')
      expect(length).toBeGreaterThanOrEqual(3.2)
      expect(length).toBeLessThanOrEqual(4.4)
      variants.add(record.variant)
      // One glance, down and toward the hand's side (x is the viewer's right, her left; side 1 is her right hand).
      expect(record.glances).toHaveLength(1)
      const [look] = record.glances
      expect(look.at).toBeCloseTo(0.5, 9)
      expect(look.y).toBeLessThan(0)
      expect(Math.sign(look.x)).toBe(-record.side)
      expect(look.at + look.hold).toBeCloseTo(length - 1.1, 9)
      run(record.start + 0.6)
      expect(gaze.claim?.source).toBe('idle-act')
      run(record.end - 1)
      expect(gaze.claim).toBeNull()
      expect(now()).toBeLessThan(record.end)
    }
    expect([...variants].sort()).toEqual([0, 1])
  })

  it.each(IDLE_SCRIPTED_KINDS)('resolves a %s once from the order\'s seed: its variant and phases, an end at their sum, and its glances inside the act', (kind) => {
    const variants = new Set<number>()
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const { idle, run, reports } = layer(7, { ...neutralDrive, body: true })
      idle.order(act(kind, { seed }))
      run(0.1)
      const record = idle.record!
      expect(record.kind).toBe(kind)
      variants.add(record.variant)
      expect(record.phases).toHaveLength(idleScriptPhaseCounts(kind)[record.variant])
      expect(record.end - record.start).toBeCloseTo(record.phases.reduce((sum, seconds) => sum + seconds, 0), 9)
      // Phase boundaries, seconds after the start: every glance starts on one and ends on one, inside the act.
      const bounds = record.phases.reduce<number[]>((list, seconds) => [...list, list.at(-1)! + seconds], [0])
      for (const glance of record.glances) {
        expect(bounds.some(bound => Math.abs(bound - glance.at) < 1e-9)).toBe(true)
        expect(bounds.some(bound => Math.abs(bound - glance.at - glance.hold) < 1e-9)).toBe(true)
        expect(glance.at + glance.hold).toBeLessThan(record.end - record.start)
      }
      run(record.end + 0.1)
      expect(reports.filter(report => report.kind === 'ended' && report.seq === record.seq)).toHaveLength(1)
    }
    expect(variants.size).toBe(idleScriptPhaseCounts(kind).length)
  })

  it.each(['look-up', 'fly-follow'] as const)('lets the eyes lead %s on a head-only rig and leaves body choreography to the body host', (kind) => {
    const head = perform(kind)
    const body = perform(kind, { drive: { ...neutralDrive, body: true } })
    expect(body.frames.every(frame => frame.head.every(value => value === 0))).toBe(true)
    // The eyes are on their way at the start, before the head has moved a tenth of its way.
    expect(head.claimedAtStart).toBe(true)
    const peak = Math.max(...head.frames.map(frame => Math.hypot(...frame.head)))
    expect(peak).toBeGreaterThan(0.2)
    expect(Math.hypot(...head.frames.find(frame => frame.age >= 0.1)!.head)).toBeLessThan(0.1 * peak)
    expect(head.frames.at(-1)!.head).toEqual([0, 0, 0])
  })

  it('finds one fly, rests on it, pursues one irregular path across the screen with the head trailing, and looks back', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      const { record, frames } = perform('fly-follow', { seed })
      const [found, back] = record.glances
      const gone = found.hold
      const steps = frames.map((frame, index) => index === 0 ? 0 : Math.hypot(frame.gaze.x - frames[index - 1].gaze.x, frame.gaze.y - frames[index - 1].gaze.y))
      // The approach saccade lands on the fly and the eyes rest there for the catch before the pursuit starts.
      const landed = frames.findIndex((frame, index) => frame.age > 0.02 && steps[index] < 1e-9)
      const moving = steps.findIndex((step, index) => index > landed && step > 1e-9)
      expect(frames[moving].age - frames[landed].age).toBeGreaterThan(0.15)
      expect(frames[moving].age).toBeLessThan(0.5)
      // Then the eyes move a little every step until the fly is gone, with no jump.
      const pursuit = frames.filter((frame, index) => index >= moving && frame.age < gone)
      let stationary = 0
      for (let index = 1; index < pursuit.length; index++) {
        const step = Math.hypot(pursuit[index].gaze.x - pursuit[index - 1].gaze.x, pursuit[index].gaze.y - pursuit[index - 1].gaze.y)
        expect(step).toBeLessThan(0.02)
        if (step < 1e-6)
          stationary++
      }
      expect(stationary).toBeLessThan(0.02 * pursuit.length)
      // One crossing: the path moves one way across the screen while it rises and falls.
      const xs = pursuit.map(frame => frame.gaze.x)
      expect(Math.sign(xs[0])).toBe(-Math.sign(xs.at(-1)!))
      const ys = pursuit.map(frame => frame.gaze.y)
      expect(ys.some((y, index) => index > 1 && Math.sign(y - ys[index - 1]) !== Math.sign(ys[index - 1] - ys[index - 2]))).toBe(true)
      // The head waits out the catch, then follows the eyes to the other side.
      expect(frames.filter(frame => frame.age < frames[landed].age).every(frame => frame.head[0] === 0)).toBe(true)
      const heads = frames.map(frame => frame.head[0])
      expect(Math.max(...heads) * Math.min(...heads)).toBeLessThan(0)
      // Blinks wait while she follows it; once it is gone her eyes go back to where they were, and the head after them.
      expect(frames.filter(frame => frame.age < gone + 0.1).every(frame => frame.blinkHold)).toBe(true)
      expect(frames.filter(frame => frame.age >= gone + 0.14).some(frame => frame.blinkHold)).toBe(false)
      expect(back.at).toBeCloseTo(gone, 9)
      expect([back.x, back.y]).toEqual([0, 0])
      const returned = frames.find(frame => frame.age >= gone + 0.15)!
      expect(Math.hypot(returned.gaze.x, returned.gaze.y)).toBeLessThan(0.05)
      expect(Math.abs(returned.head[0])).toBeGreaterThan(0.5 * Math.abs(frames.find(frame => frame.age >= gone)!.head[0]))
      expect(record.phases.reduce((sum, seconds) => sum + seconds, 0)).toBeCloseTo(record.end - record.start, 6)
    }
  })

  it.each(['look-up', 'fly-follow'] as const)('drops the look back of %s when a higher glance took her eyes meanwhile', (kind) => {
    const { idle, gaze, run, now } = layer()
    idle.order(act(kind, { seed: 3 }))
    run(dt)
    const record = idle.record!
    const [, back] = record.glances
    run(record.start + 0.8)
    // A chat read takes the eyes and lets go before the act would look back.
    expect(gaze.glance({ source: 'chat-sent', point: { x: 0.3, y: -0.2 }, hold: 0.5 }, now())).not.toBeNull()
    run(record.start + back.at + 0.05)
    expect(gaze.claim?.source).not.toBe('idle-act')
  })

  it('looks up eyes first, then lifts the chin and lets a tilt develop, and the eyes come back before the head', () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const { record, frames } = perform('look-up', { seed })
      const [up, back] = record.glances
      expect(up.at).toBe(0)
      expect(up.y).toBeGreaterThanOrEqual(0.5)
      expect(Math.sign(up.x)).toBe(-record.side)
      // The eyes are up while the head has not started: the lead is long enough to see.
      const lifted = Math.max(...frames.map(frame => frame.head[1]))
      const eyesUp = frames.find(frame => frame.gaze.y > 0.45)!
      const chinStarts = frames.find(frame => frame.head[1] > 0.05 * lifted)!
      expect(chinStarts.age - eyesUp.age).toBeGreaterThan(0.15)
      // The brows lift with the eyes, before the chin.
      expect(eyesUp.browY).toBeGreaterThan(0)
      // The tilt peaks after the chin is up.
      const tilt = frames.reduce((best, frame) => Math.abs(frame.head[2]) > Math.abs(best.head[2]) ? frame : best)
      expect(tilt.age).toBeGreaterThan(frames.find(frame => frame.head[1] >= 0.99 * lifted)!.age)
      // The eyes go back to where she looked before; the head is still up as they arrive, then follows.
      expect(back.at).toBeCloseTo(up.hold, 9)
      expect([back.x, back.y]).toEqual([0, 0])
      const returned = frames.find(frame => frame.age >= back.at + 0.1)!
      expect(returned.gaze.y).toBeLessThan(0.05)
      expect(returned.head[1]).toBeGreaterThan(0.9 * lifted)
      // Blinks wait until the eyes come back, and the head turns with her look while the act plays.
      expect(frames.filter(frame => frame.age < back.at + 0.1).every(frame => frame.blinkHold)).toBe(true)
      // Alone, the act's whole head turns with its look.
      expect(frames.every(frame => frame.carriedHead.every((value, axis) => value === frame.head[axis]))).toBe(true)
      expect(frames.filter(frame => frame.age >= back.at + 0.14).some(frame => frame.blinkHold)).toBe(false)
      expect(frames.at(-1)!.head).toEqual([0, 0, 0])
      expect(record.phases.reduce((sum, seconds) => sum + seconds, 0)).toBeCloseTo(record.end - record.start, 6)
    }
  })

  it.each(['check-in', 'peer', 'look-up', 'fly-follow'] as const)('replays %s exactly from its seed and varies it across seeds', (kind) => {
    const trace = (seed: number) => perform(kind, { seed }).frames.map(frame => [...frame.head, frame.browY, frame.mouthForm, frame.mouthOpen, frame.lidClose])
    expect(trace(3)).toEqual(trace(3))
    const peaks = new Set<string>()
    const lengths = new Set<string>()
    for (let seed = 1; seed <= 8; seed++) {
      const { frames, record } = perform(kind, { seed })
      const peak = frames.reduce((best, frame) => Math.hypot(...frame.head) > Math.hypot(...best.head) ? frame : best)
      peaks.add(`${peak.age.toFixed(2)}:${Math.hypot(...peak.head).toFixed(3)}`)
      lengths.add((record.end - record.start).toFixed(2))
    }
    expect(peaks.size).toBeGreaterThanOrEqual(7)
    expect(lengths.size).toBeGreaterThanOrEqual(7)
  })

  it.each(['check-in', 'peer', 'look-up', 'fly-follow'] as const)('plays %s with a smaller head reach while the user works, with the same beats', (kind) => {
    for (const seed of [1, 2, 3, 4]) {
      const idle = perform(kind, { seed })
      const watching = perform(kind, { seed, mode: 'watching' })
      expect(watching.record.end).toBe(idle.record.end)
      expect(watching.record.glances).toEqual(idle.record.glances)
      const peak = (frames: Frame[]) => Math.max(...frames.map(frame => Math.hypot(...frame.head)))
      expect(peak(watching.frames)).toBeCloseTo(0.6 * peak(idle.frames), 6)
      const lids = (frames: Frame[]) => Math.max(...frames.map(frame => frame.lidClose))
      expect(lids(watching.frames)).toBeCloseTo(kind === 'check-in' ? 0.8 * lids(idle.frames) : 0, 6)
      // The same moments carry the beat: the deepest dip of a check-in, the peak of the rest.
      const beat = (frames: Frame[]) => kind === 'check-in'
        ? frames.reduce((best, frame) => frame.head[1] < best.head[1] ? frame : best).age
        : frames.reduce((best, frame) => Math.hypot(...frame.head) > Math.hypot(...best.head) ? frame : best).age
      expect(beat(watching.frames)).toBe(beat(idle.frames))
    }
  })

  it('dips in greeting and comes back up, and smiles with closed eyes only in a mood that smiles', () => {
    let closed = 0
    for (let seed = 1; seed <= 8; seed++) {
      for (const valence of [0.5, -0.5]) {
        const { frames, record } = perform('check-in', { seed, drive: { ...neutralDrive, valence } })
        const low = frames.reduce((best, frame) => frame.head[1] < best.head[1] ? frame : best)
        expect(low.head[1]).toBeLessThan(-0.1)
        // After the dip the head comes back above where it started while she holds the look.
        expect(frames.some(frame => frame.age > low.age && frame.age < record.end - record.start - 0.8 && frame.head[1] > 0)).toBe(true)
        const lids = Math.max(...frames.map(frame => frame.lidClose))
        if (valence < 0) {
          expect(lids).toBe(0)
          expect(Math.max(...frames.map(frame => frame.mouthForm))).toBe(0)
        }
        else if (lids === 1) {
          closed++
        }
      }
    }
    expect(closed).toBeGreaterThan(2)
    expect(closed).toBeLessThan(8)
  })

  it('takes a second, closer look partway through peering, curious or wary by mood, and leans back before the end', () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      for (const tension of [0, 1]) {
        const { frames, record } = perform('peer', { seed, drive: { ...neutralDrive, tension } })
        const settled = Math.abs(frames.find(frame => frame.age >= 1)!.head[0])
        const peak = frames.reduce((best, frame) => Math.abs(frame.head[0]) > Math.abs(best.head[0]) ? frame : best)
        expect(Math.abs(peak.head[0])).toBeGreaterThan(1.2 * settled)
        expect(peak.age).toBeLessThan(record.end - record.start - 1.2)
        const brow = peak.browY
        expect(tension === 0 ? brow > 0 : brow < 0).toBe(true)
      }
    }
  })

  it('draws a heel rock as a rock or a bounce on the heels, a bounce long enough for 0.3 s a raise', () => {
    const variants = new Set<number>()
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const { idle, run } = layer(7, { ...neutralDrive, body: true, valence: 0.5 })
      idle.order(act('heel-rock', { seed }))
      run(0.1)
      const record = idle.record!
      variants.add(record.variant)
      if (record.variant === 1)
        expect(record.end - record.start, `seed ${seed}`).toBeGreaterThanOrEqual(0.6 * record.count - 1e-9)
    }
    expect([...variants].sort()).toEqual([0, 1])
  })

  it('aims a scripted look toward the drawn side: her right shoulder is the viewer\'s left', () => {
    for (const seed of [1, 2, 3, 4]) {
      const { idle, run } = layer(7, { ...neutralDrive, body: true })
      idle.order(act('shoulder-look', { seed }))
      run(0.1)
      const record = idle.record!
      expect(record.glances).toHaveLength(1)
      expect(Math.sign(record.glances[0].x)).toBe(-record.side)
    }
  })

  it.each(['eye-rub', 'cheek-scratch', 'lip-tap', 'nape-scratch', 'head-rub'] as const)('holds the gaze ahead while the %s\'s hand is on her head', (kind) => {
    const { idle, run } = layer(7, { ...neutralDrive, body: true })
    idle.order(act(kind))
    run(0.1)
    const record = idle.record!
    // Every phase but the way home: behind the head that includes lifting the hand off it.
    expect(record.glances).toEqual([{ at: 0, x: 0, y: 0, hold: record.phases.slice(0, -1).reduce((sum, seconds) => sum + seconds, 0) }])
  })

  it('marks an interrupted behaviour as released before its end, with its fade', () => {
    const { idle, gaze, run, now, reports } = layer(7, { ...neutralDrive, body: true })
    idle.order(act('clasp-hands'))
    run(1)
    expect(idle.record).toMatchObject({ kind: 'clasp-hands', releasedAt: null })
    expect(idle.record!.end - idle.record!.start).toBeGreaterThanOrEqual(4)
    idle.step(now(), dt, { ...idleInput, interrupt: true }, gaze)
    idle.drainReports(reports)
    expect(idle.record).toMatchObject({ kind: 'clasp-hands', releasedAt: now(), releaseSeconds: 0.4 })
    expect(reports.at(-1)).toEqual({ kind: 'ended', seq: 1, act: 'clasp-hands', how: 'released' })
  })

  it.each([
    ['clasp-hold', (record: { phases: readonly number[] }) => record.phases[1]],
    ['hands-on-hips', (record: { phases: readonly number[] }) => record.phases[1]],
    ['hands-behind', (record: { phases: readonly number[] }) => record.phases[2]],
    ['contrapposto', (record: { start: number, end: number }) => record.end - record.start - 3],
  ] as const)('holds a %s for 20 to 120 s, drawn from the order\'s seed', (kind, holdOf) => {
    const hold = (seed: number) => {
      const { idle, run } = layer(7, { ...neutralDrive, body: true })
      idle.order(act(kind, { seed }))
      run(0.1)
      return holdOf(idle.record!)
    }
    const holds = [1, 2, 3, 4, 5, 6].map(hold)
    for (const hold of holds)
      expect(hold).toBeGreaterThanOrEqual(20)
    for (const hold of holds)
      expect(hold).toBeLessThanOrEqual(120)
    expect(new Set(holds).size).toBe(holds.length)
    expect(hold(1)).toBe(holds[0])
  })

  it.each([
    ['clasp-hold', 'settled'],
    ['clasp-hold', 'traveling'],
    ['clasp-hold', 'away'],
    ['contrapposto', 'settled'],
    ['contrapposto', 'traveling'],
    ['contrapposto', 'away'],
    ['hands-on-hips', 'settled'],
    ['hands-on-hips', 'traveling'],
    ['hands-on-hips', 'away'],
    ['hands-behind', 'settled'],
    ['hands-behind', 'traveling'],
    ['hands-behind', 'away'],
  ] as const)('ends a %s once %s, with one ended report, and never starts it again', (kind, flag) => {
    const { idle, run, now, reports } = layer(7, { ...neutralDrive, body: true })
    idle.order(act(kind))
    run(5)
    const ended = () => reports.filter(report => report.kind === 'ended')
    expect(idle.record).toMatchObject({ kind, releasedAt: null })
    run(now() + 10, { ...idleInput, [flag]: true })
    expect(ended()).toEqual([{ kind: 'ended', seq: 1, act: kind, how: 'released' }])
    run(now() + 130)
    expect(ended()).toHaveLength(1)
    expect(idle.record!.seq).toBe(1)
  })

  it('lets an ordinary act play on when she settles in', () => {
    const { idle, run, now, reports } = layer(7, { ...neutralDrive, body: true })
    idle.order(act('clasp-hands'))
    run(1)
    run(now() + 0.5, { ...idleInput, settled: true })
    expect(idle.record).toMatchObject({ kind: 'clasp-hands', releasedAt: null })
    expect(reports.filter(report => report.kind === 'ended')).toEqual([])
  })

  it.each([['a head-only host', neutralDrive], ['a rig that cannot clasp', { ...neutralDrive, body: true, unreachable: ['clasp-hold'] }]] as const)('refuses a held clasp on %s, even a requested one', (_, drive) => {
    const { idle, run, reports } = layer(7, drive)
    const requested = act('clasp-hold', { requested: true })
    idle.order(requested)
    run(1)
    expect(reports).toEqual([{ kind: 'refused', intentId: requested.id, reason: 'unposed' }])
  })

  it.each(['settled', 'traveling', 'away'] as const)('refuses a posture ordered while %s, even a requested one', (flag) => {
    const { idle, run, reports } = layer(7, { ...neutralDrive, body: true })
    const queued = act('clasp-hold')
    const requested = act('clasp-hold', { requested: true })
    idle.order(queued)
    idle.order(requested)
    run(1, { ...idleInput, [flag]: true })
    expect(reports).toEqual([
      { kind: 'refused', intentId: queued.id, reason: flag === 'away' ? 'away' : 'unposed' },
      { kind: 'refused', intentId: requested.id, reason: 'unposed' },
    ])
  })

  it.each(['look-around', 'check-in', 'peer', 'look-up', 'fly-follow'] as const)('%s yields at once to an interruption and fades out within 0.4 s', (kind) => {
    const { idle, gaze, run, now } = layer()
    idle.order(act(kind))
    run(30, idleInput, () => idle.behaviour !== null && idle.contributing && Math.hypot(...idle.output.head) > 0.05)
    expect(idle.behaviour).not.toBeNull()
    idle.step(now(), dt, { ...idleInput, interrupt: true }, gaze)
    expect(idle.behaviour).toBeNull()
    expect(idle.eyesOwned(now())).toBe(false)
    const startedAt = now()
    run(startedAt + 0.45)
    expect(idle.contributing).toBe(false)
    expect(idle.output.head).toEqual([0, 0, 0])
  })

  it('hands every channel back without a jump when an act runs its course', () => {
    for (const kind of ['stretch', 'yawn', 'look-around', 'check-in', 'peer', 'zone-out', 'nod-off', 'sway'] as const) {
      const { idle, run } = layer(7, neutralDrive)
      idle.order(act(kind))
      run(0.1)
      run(60, idleInput, () => idle.behaviour === null)
      expect(Math.max(...idle.output.head.map(Math.abs), ...idle.output.body.map(Math.abs), idle.output.lidClose, idle.output.mouthOpen), kind).toBeLessThan(0.02)
    }
  })

  it('refuses an order she is not free for: blocked, claimed by a mode, already in an act, or away for a waking act', () => {
    const blocked = layer()
    const first = act('look-around')
    blocked.idle.order(first)
    blocked.run(1, { ...idleInput, blocked: true })
    const talking = act('look-around')
    blocked.idle.order(talking)
    blocked.run(2, { ...idleInput, mode: 'talking' })
    expect(blocked.idle.seq).toBe(0)

    const busy = layer()
    busy.idle.order(act('zone-out'))
    busy.run(1)
    const second = act('check-in')
    busy.idle.order(second)
    busy.run(2)
    expect(busy.idle.behaviour).toBe('zone-out')

    const away = layer()
    const look = act('look-around')
    away.idle.order(look)
    away.run(1, { ...idleInput, away: true })
    expect(away.idle.seq).toBe(0)
    away.idle.order(act('sleep'))
    away.run(2, { ...idleInput, away: true })
    expect(away.idle.behaviour).toBe('sleep')

    const refusals = (reports: IdleReport[]) => reports.filter(report => report.kind === 'refused')
    expect(refusals(blocked.reports)).toEqual([{ kind: 'refused', intentId: first.id, reason: 'blocked' }, { kind: 'refused', intentId: talking.id, reason: 'mode' }])
    expect(refusals(busy.reports)).toEqual([{ kind: 'refused', intentId: second.id, reason: 'busy' }])
    expect(refusals(away.reports)).toEqual([{ kind: 'refused', intentId: look.id, reason: 'away' }])
  })

  it('ends an activity when she starts to talk', () => {
    const { idle, gaze, run, now } = layer()
    idle.order(act('zone-out'))
    run(1)
    idle.step(now(), dt, { ...idleInput, mode: 'talking' }, gaze)
    expect(idle.behaviour).toBeNull()
  })

  it('sleeps while the user is away and wakes when asked', () => {
    const { idle, run, now, reports } = layer()
    const away = { ...idleInput, away: true }
    idle.order(act('sleep'))
    run(8, away)
    expect(idle.behaviour).toBe('sleep')
    expect(idle.output.lidClose).toBeCloseTo(1, 5)
    expect(idle.output.head[1]).toBeLessThan(-0.3)
    expect(idle.output.breathPeriodScale).toBeGreaterThan(1.3)
    // Sleep lasts as long as the absence; a busy screen does not wake her.
    run(now() + 600, { ...away, interrupt: true })
    expect(idle.behaviour).toBe('sleep')
    // The user's return alone does not end it; the wake input does.
    run(now() + 1, idleInput)
    expect(idle.behaviour).toBe('sleep')
    const wokeAt = run(now() + dt, { ...idleInput, wake: true })
    expect(idle.behaviour).toBeNull()
    expect(reports.at(-1)).toEqual({ kind: 'ended', seq: 1, act: 'sleep', how: 'woken-on-request' })
    run(wokeAt + 1.7, { ...idleInput, blocked: true })
    expect(idle.output.lidClose).toBe(0)
  })

  it('wakes with a start when she is touched', () => {
    const { idle, gaze, run, now } = layer()
    const away = { ...idleInput, away: true }
    idle.order(act('sleep'))
    run(8, away)
    idle.step(now(), dt, { ...away, interrupt: true, rouse: true }, gaze)
    expect(idle.behaviour).toBeNull()
    run(now() + 0.4, { ...away, blocked: true })
    expect(idle.output.lidClose).toBe(0)
  })

  it('carries the intent that started a behaviour on its start and its end report', () => {
    const reports = new IdleBehaviourReports()
    expect(reports.read({ seq: 1, behaviour: 'yawn', intentId: 'order-1' })).toEqual([{ phase: 'start', behaviour: 'yawn', intentId: 'order-1' }])
    expect(reports.read({ seq: 2, behaviour: 'let-go', intentId: 'cue-1' })).toEqual([
      { phase: 'end', behaviour: 'yawn', intentId: 'order-1' },
      { phase: 'start', behaviour: 'let-go', intentId: 'cue-1' },
    ])
    expect(reports.read({ seq: 2, behaviour: null })).toEqual([{ phase: 'end', behaviour: 'let-go', intentId: 'cue-1' }])
  })

  it('records the order that started an act on its record and in the controller state', () => {
    const motion = new NaturalMotion({ seed: 41 })
    motion.advance(0, { performance: { state: idleState, energy: 0.5 } })
    motion.advance(0, { idleDrive: neutralDrive })
    const order = act('yawn', { requested: true })
    motion.idle(order)
    motion.advance(1)
    motion.advance(1.1)
    expect(motion.idleState).toMatchObject({ behaviour: 'yawn', intentId: order.id })
  })

  it('holds a look at the user before a reach-out and lets it go when she stays silent', () => {
    const { idle, gaze, run, now, reports } = layer()
    run(1)
    idle.cue('about-to-speak', 'cue-1')
    run(2)
    expect(idle.behaviour).toBe('about-to-speak')
    expect(idle.record?.intentId).toBe('cue-1')
    expect(idle.eyesOwned(now())).toBe(true)
    expect(idle.output.head[1]).toBeGreaterThan(0.04)
    // Thinking about her own turn does not end the hold.
    run(3, { ...idleInput, mode: 'thinking' })
    expect(idle.behaviour).toBe('about-to-speak')
    idle.cue('let-go', 'cue-2')
    run(now() + 0.8)
    expect(idle.behaviour).toBe('let-go')
    expect(idle.record?.intentId).toBe('cue-2')
    expect(idle.output.head[1]).toBeLessThan(0)
    run(now() + 3)
    expect(idle.behaviour).toBeNull()
    // A second let-go has no hold left to answer.
    idle.cue('let-go', null)
    idle.step(now(), dt, idleInput, gaze)
    expect(idle.behaviour).toBeNull()
    // A cue names the mind's cue intent, not an order.
    expect(reports.filter(report => report.kind === 'started')).toEqual([
      { kind: 'started', intentId: 'cue-1', seq: 1, act: 'about-to-speak' },
      { kind: 'started', intentId: 'cue-2', seq: 2, act: 'let-go' },
    ])
  })

  it('drops the hold when she speaks, and still lets go when the decision comes after the hold ran out', () => {
    const speaking = layer()
    speaking.idle.cue('about-to-speak', null)
    speaking.run(1)
    speaking.idle.step(speaking.now(), dt, { ...idleInput, mode: 'talking' }, speaking.gaze)
    expect(speaking.idle.behaviour).toBeNull()

    const slow = layer()
    slow.idle.cue('about-to-speak', null)
    slow.run(11)
    expect(slow.idle.behaviour).toBeNull()
    slow.idle.cue('let-go', null)
    slow.run(11.5)
    expect(slow.idle.behaviour).toBe('let-go')
  })

  it('lets a cue that arrives in the same step win over an ordered act', () => {
    const { idle, run, reports } = layer()
    const order = act('look-around')
    idle.cue('about-to-speak', null)
    idle.order(order)
    run(0.1)
    expect(idle.behaviour).toBe('about-to-speak')
    expect(reports).toContainEqual({ kind: 'refused', intentId: order.id, reason: 'busy' })
  })

  it('plays a requested behaviour at once in place of the running one, and refuses the request while she is busy', () => {
    const { idle, run, now } = layer()
    idle.order(act('zone-out', { requested: true }))
    run(0.1)
    expect(idle.behaviour).toBe('zone-out')
    idle.order(act('yawn', { requested: true }))
    run(now() + 0.1)
    expect(idle.behaviour).toBe('yawn')
    run(now() + 6)
    expect(idle.behaviour).not.toBe('yawn')

    const busy = layer()
    const order = act('yawn', { requested: true })
    busy.idle.order(order)
    busy.run(0.1, { ...idleInput, mode: 'talking' })
    expect(busy.idle.seq).toBe(0)
    // The request does not wait for her to be free.
    busy.run(0.2)
    expect(busy.idle.behaviour).toBeNull()
    expect(busy.reports).toEqual([{ kind: 'refused', intentId: order.id, reason: 'mode' }])
  })

  it('plays a requested sleep without the user away and wakes her after 24 s', () => {
    const { idle, run, reports } = layer()
    idle.order(act('sleep', { requested: true }))
    run(8)
    expect(idle.behaviour).toBe('sleep')
    expect(idle.output.lidClose).toBeCloseTo(1, 2)
    run(24.2)
    expect(idle.behaviour).toBeNull()
    expect(reports.at(-1)).toEqual({ kind: 'ended', seq: 1, act: 'sleep', how: 'woken' })
    run(27)
    expect(idle.output.lidClose).toBe(0)
  })

  it('nods slowly in her sleep, and leaves the nod to the doze of a body host', () => {
    const pitchAt = (seconds: number, drive: NaturalIdleDrive) => {
      const { idle, run } = layer(7, drive)
      idle.order(act('sleep', { requested: true }))
      run(seconds)
      return idle.output.head[1]
    }
    // Sampled at multiples of half the 6.5 s breath, where the breath adds nothing. She has settled by 6.5 s, the
    // first nod is most of the way down at 9.75 s, and her head is back by 19.5 s.
    for (const [drive, nods] of [[neutralDrive, true], [{ ...neutralDrive, body: true }, false]] as const) {
      const settled = pitchAt(6.5, drive)
      expect(settled - pitchAt(9.75, drive) > 0.08).toBe(nods)
      expect(pitchAt(19.5, drive)).toBeCloseTo(settled, 2)
    }
  })

  it('keeps a pastime for its ordered hold, and puts it away when she is spoken to', () => {
    const drive = { ...neutralDrive, errands: ['pastime'] as const }
    const held = layer(7, drive)
    const order: IdleOrder = { id: 'pastime-1', kind: 'errand', errand: 'pastime', pick: 0.25, holdSeconds: 120 }
    held.idle.order(order)
    held.run(1)
    expect(held.idle.errand).toMatchObject({ seq: 1, kind: 'pastime', start: 0, end: 120, pick: 0.25, endedAt: null })
    expect(held.idle.view?.errand).toEqual({ seq: 1, kind: 'pastime' })
    held.run(121)
    expect(held.idle.errand).toMatchObject({ outcome: 'done' })
    expect(held.idle.errand!.endedAt).toBeCloseTo(120, 1)
    expect(held.reports).toEqual([
      { kind: 'errand-started', intentId: 'pastime-1', seq: 1, errand: 'pastime' },
      { kind: 'errand-ended', seq: 1, errand: 'pastime', outcome: 'done' },
    ])

    const spoken = layer(7, drive)
    spoken.idle.order(order)
    spoken.run(10)
    spoken.run(10 + dt, { ...idleInput, mode: 'talking' })
    expect(spoken.idle.errand).toMatchObject({ outcome: 'interrupted' })
  })

  it('keeps a wander open past its hold, which is the stay its realiser keeps, until the realiser answers', () => {
    const wander = layer(7, { ...neutralDrive, body: true, errands: ['wander'] })
    wander.idle.order({ id: 'wander-1', kind: 'errand', errand: 'wander', pick: 0.9, holdSeconds: 60 })
    wander.run(1)
    expect(wander.idle.errand).toMatchObject({ seq: 1, kind: 'wander', end: Number.POSITIVE_INFINITY, holdSeconds: 60, endedAt: null })
    wander.run(120)
    expect(wander.idle.errand?.endedAt).toBeNull()
    wander.idle.answerErrand(1, 'done')
    wander.run(121)
    expect(wander.idle.errand).toMatchObject({ outcome: 'done' })
  })

  it('refuses an errand the drive does not list, or one she is not free for', () => {
    const unlisted = layer()
    unlisted.idle.order({ id: 'clip-1', kind: 'errand', errand: 'idle-clip', pick: 0, holdSeconds: null })
    unlisted.run(1)
    const busy = layer(7, { ...neutralDrive, body: true, errands: ['idle-clip'] })
    busy.idle.order(act('zone-out'))
    busy.run(1)
    busy.idle.order({ id: 'clip-2', kind: 'errand', errand: 'idle-clip', pick: 0, holdSeconds: null })
    busy.run(2)
    expect([unlisted.idle.errand, busy.idle.errand]).toEqual([null, null])
    expect(unlisted.reports).toEqual([{ kind: 'refused', intentId: 'clip-1', reason: 'unavailable' }])
    expect(busy.reports.at(-1)).toEqual({ kind: 'refused', intentId: 'clip-2', reason: 'unavailable' })
  })
})

/** A controller asleep while the user stays away, and the time it was left at. */
function asleep() {
  const motion = new NaturalMotion({ seed: 41 })
  motion.advance(0, { idleDrive: neutralDrive })
  motion.advance(0, { performance: { state: { ...idleState, away: true }, energy: 0.5 } })
  motion.idle(act('sleep'))
  motion.advance(0)
  for (let step = 0; step <= 45 * 60; step++)
    motion.advance(step / 60)
  expect(motion.idleState.behaviour).toBe('sleep')
  return { motion, at: 45 }
}

describe('idle activities in the controller', () => {
  it.each(['look-up', 'fly-follow'] as const)('keeps the eyes on %s while its own head turns, and holds blinks through its beat on a head-only rig', (kind) => {
    let blinksAfter = 0
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const motion = new NaturalMotion({ seed })
      motion.advance(0, { performance: { state: idleState, energy: 0.5 } })
      motion.advance(0, { idleDrive: neutralDrive })
      for (let frame = 1; frame <= 120; frame++)
        motion.advance(frame / 120)
      motion.idle(act(kind, { seed, requested: true }))
      const frames: { time: number, pose: ReturnType<NaturalMotion['advance']>, slow: number[] }[] = []
      for (let frame = 121; frame <= 12 * 120; frame++) {
        const pose = motion.advance(frame / 120)
        frames.push({ time: frame / 120, pose, slow: [...motion.bodyIntent().head.slow] })
      }
      const record = motion.bodyIntent().idle.behaviour!
      expect(record.kind).toBe(kind)
      const backAt = record.start + record.glances[1].at
      // Through the saccade back, which lands within 0.1 s.
      const beatEnd = backAt + 0.1
      const beat = frames.filter(({ time }) => time > record.start + 0.1 && time < beatEnd)
      // No blink while she looks; the one that fell due comes once she looks back.
      expect(Math.min(...beat.map(({ pose }) => pose.blink.blinkFactor))).toBeGreaterThan(0.999)
      if (frames.some(({ time, pose }) => time >= beatEnd && time < beatEnd + 0.5 && pose.blink.blinkFactor < 0.5))
        blinksAfter++
      // The eyes counter-rotate for her posture only: the act's own head adds to her look instead of pulling the eyes
      // back. Read on the 60 Hz grid, where the pose is the latest step's.
      let actHead = 0
      for (const { pose, slow } of beat.filter(({ time }, index) => index % 2 === 0 && time < backAt)) {
        expect(Math.abs(pose.pose.eyeX - (pose.fixation.x - 0.31 * slow[0]))).toBeLessThan(0.01)
        expect(Math.abs(pose.pose.eyeY - (pose.fixation.y - 0.4 * slow[1]))).toBeLessThan(0.01)
        actHead = Math.max(actHead, Math.hypot(pose.pose.headX - slow[0], pose.pose.headY - slow[1]))
      }
      expect(actHead).toBeGreaterThan(0.1)
    }
    expect(blinksAfter).toBeGreaterThan(0)
  })

  it('leaves the motion unchanged without a drive, and with a drive while nothing is ordered', () => {
    const plain = new NaturalMotion({ seed: 41 })
    const off = new NaturalMotion({ seed: 41 })
    const quiet = new NaturalMotion({ seed: 41 })
    off.advance(0, { idleDrive: null })
    quiet.advance(0, { idleDrive: neutralDrive })
    // Every controller takes its time origin from its first call.
    plain.advance(0)
    for (let frame = 1; frame <= 60 * 60; frame++) {
      const expected = plain.advance(frame / 60)
      expect(off.advance(frame / 60)).toEqual(expected)
      expect(quiet.advance(frame / 60)).toEqual(expected)
    }
  })

  it('hands the latest behaviour to the body intent and keeps it after it ends', () => {
    const motion = new NaturalMotion({ seed: 41 })
    motion.advance(0, { performance: { state: idleState, energy: 0.5 } })
    motion.advance(0)
    expect(motion.bodyIntent().idle).toEqual({ behaviour: null, errand: null, groovePhase: null })
    motion.advance(0, { idleDrive: { ...neutralDrive, body: true } })
    motion.idle(act('shoulder-roll', { requested: true }))
    motion.advance(1)
    motion.advance(1.1)
    expect(motion.bodyIntent().idle.behaviour).toMatchObject({ seq: 1, kind: 'shoulder-roll', releasedAt: null })
    for (let frame = 1; frame <= 125 * 60; frame++)
      motion.advance(1.1 + frame / 60)
    expect(motion.bodyIntent().idle.behaviour?.releasedAt).not.toBeNull()
  })

  it('reports each activity once as a start and an end, in order', () => {
    const motion = new NaturalMotion({ seed: 41 })
    motion.advance(0, { idleDrive: neutralDrive })
    motion.advance(0, { performance: { state: idleState, energy: 0.5 } })
    const kinds = ['look-around', 'check-in', 'stretch', 'peer', 'yawn', 'zone-out'] as const
    const events: Extract<NaturalMotionEvent, { kind: 'idle' }>[] = []
    for (const [index, kind] of kinds.entries()) {
      motion.idle(act(kind))
      motion.advance(index * 30)
      events.push(...observe(motion, index * 30, 30))
    }
    expect(events.map(event => `${event.phase}:${event.behaviour}`)).toEqual(kinds.flatMap(kind => [`start:${kind}`, `end:${kind}`]))
    expect(motion.idleState.seq).toBe(kinds.length)
  })

  it('reports to the mind what started and ended, and its view only when a field changed', () => {
    const motion = new NaturalMotion({ seed: 41 })
    const batches: (readonly IdleReport[])[] = []
    motion.onIdleReports(reports => batches.push(reports))
    motion.advance(0, { performance: { state: idleState, energy: 0.5 } })
    motion.advance(0, { idleDrive: neutralDrive })
    for (let frame = 1; frame <= 120; frame++) {
      // A host sends a fresh copy of the same drive every second.
      if (frame % 60 === 0)
        motion.advance(frame / 60, { idleDrive: { ...neutralDrive } })
      motion.advance(frame / 60)
    }
    // The controller's first grid step ran before the drive was set.
    expect(batches).toEqual([
      [{ kind: 'view', view: { drive: null, active: true, mode: 'idle', away: false, blocked: false, current: null, errand: null } }],
      [{ kind: 'view', view: { drive: neutralDrive, active: true, mode: 'idle', away: false, blocked: false, current: null, errand: null } }],
    ])

    const order = act('check-in')
    motion.idle(order)
    motion.advance(2)
    motion.advance(2 + 1 / 60)
    expect(batches.at(-1)).toEqual([
      { kind: 'started', intentId: order.id, seq: 1, act: 'check-in' },
      { kind: 'view', view: expect.objectContaining({ current: { seq: 1, kind: 'check-in' } }) },
    ])
    motion.advance(2.1, { idleDrive: { ...neutralDrive, energy: 0.5 } })
    motion.advance(2.1 + 1 / 60)
    expect(batches.at(-1)).toEqual([{ kind: 'view', view: expect.objectContaining({ drive: { ...neutralDrive, energy: 0.5 } }) }])
  })

  it('reports idle time stopping and resuming with the suspension, and refuses an order while suspended', () => {
    const motion = new NaturalMotion({ seed: 41 })
    const batches: (readonly IdleReport[])[] = []
    motion.advance(0, { idleDrive: neutralDrive })
    motion.advance(0, { performance: { state: idleState, energy: 0.5 } })
    motion.advance(0.1)
    motion.onIdleReports(reports => batches.push(reports))
    motion.advance(0.2)
    motion.suspend(true)
    motion.advance(0.3)
    motion.suspend(true)
    const order = act('yawn', { requested: true })
    motion.idle(order)
    motion.advance(0.4)
    motion.advance(0.5)
    motion.suspend(false)
    motion.advance(0.6)
    expect(batches).toEqual([
      [{ kind: 'view', view: expect.objectContaining({ active: false }) }],
      [{ kind: 'refused', intentId: order.id, reason: 'suspended' }],
      [{ kind: 'view', view: expect.objectContaining({ active: true }) }],
    ])
  })

  it('refuses a posture the mind orders in the same batch as the settle', () => {
    const motion = new NaturalMotion({ seed: 41 })
    const batches: (readonly IdleReport[])[] = []
    motion.advance(0, { idleDrive: { ...neutralDrive, body: true } })
    motion.advance(0, { performance: { state: idleState, energy: 0.5 } })
    motion.advance(0.1)
    const order = act('clasp-hold', { requested: true })
    // The mind routes the settle and the order from inside the report flush at the start of a frame.
    motion.onIdleReports((reports) => {
      batches.push(reports)
      if (batches.length === 1) {
        motion.settle(true)
        motion.idle(order)
      }
    })
    motion.advance(0.2, { idleDrive: { ...neutralDrive, body: true, energy: 0.5 } })
    motion.advance(0.3)
    motion.advance(0.4)
    expect(batches[0]).toEqual([{ kind: 'view', view: expect.objectContaining({ drive: expect.objectContaining({ energy: 0.5 }) }) }])
    expect(batches.flat()).toContainEqual({ kind: 'refused', intentId: order.id, reason: 'unposed' })
    expect(batches.flat().filter(report => report.kind === 'started')).toEqual([])
  })

  it('applies an idle order the mind sends at once for the view of a drive that resumes, before the next step', () => {
    const motion = new NaturalMotion({ seed: 41 })
    motion.advance(0, { idleDrive: neutralDrive })
    motion.advance(0, { performance: { state: idleState, energy: 0.5 } })
    motion.advance(0.1, { driving: false })
    const order = act('yawn', { requested: true })
    const reports: IdleReport[] = []
    motion.onIdleReports((batch) => {
      reports.push(...batch)
      if (batch.some(report => report.kind === 'view' && report.view.active))
        motion.idle(order)
    })
    motion.advance(0.2, { driving: true })
    motion.advance(0.21)
    expect(reports).toContainEqual(expect.objectContaining({ kind: 'started', intentId: order.id }))
  })

  it('closes her eyes while she sleeps and opens them when she is woken', () => {
    const { motion } = asleep()
    let frame = motion.advance(45)
    expect(frame.blink.blinkFactor).toBeLessThan(1e-6)
    expect(frame.pose.headY).toBeLessThan(-0.2)
    motion.advance(45, { performance: { state: idleState, energy: 0.5 } })
    motion.wake()
    motion.advance(45)
    let open = 0
    for (let step = 1; step <= 4 * 60; step++) {
      frame = motion.advance(45 + step / 60)
      open = Math.max(open, frame.blink.blinkFactor)
    }
    expect(motion.idleState.behaviour).not.toBe('sleep')
    expect(open).toBe(1)
  })

  it('wakes with a start on a desktop wake reaction while the user is still away', () => {
    const { motion, at } = asleep()
    motion.react('wake')
    motion.advance(at)
    motion.advance(at + 0.1)
    expect(motion.idleState.behaviour).not.toBe('sleep')
    expect(motion.bodyIntent().idle.behaviour).toMatchObject({ kind: 'sleep', releaseSeconds: 0.35 })
  })

  it('wakes gently on request while the user is still away, with her eyes on the camera as the lids open', () => {
    const { motion, at } = asleep()
    motion.wake()
    motion.advance(at)
    let frame = motion.advance(at + 0.1)
    expect(motion.idleState.behaviour).not.toBe('sleep')
    expect(motion.bodyIntent().idle.behaviour).toMatchObject({ kind: 'sleep', releaseSeconds: 1.6 })
    for (let step = 1; step <= 60; step++)
      frame = motion.advance(at + 0.1 + step / 60)
    expect(Math.hypot(frame.fixation.x, frame.fixation.y)).toBeLessThan(0.05)
  })

  it('ignores a wake request while she is awake', () => {
    const plain = new NaturalMotion({ seed: 41 })
    const woken = new NaturalMotion({ seed: 41 })
    for (const motion of [plain, woken]) {
      motion.advance(0, { idleDrive: neutralDrive })
      motion.advance(0, { performance: { state: idleState, energy: 0.5 } })
      motion.idle(act('zone-out', { seed: 3 }))
      motion.advance(0)
    }
    for (let frame = 1; frame <= 120 * 60; frame++) {
      if (frame % 600 === 0)
        woken.wake()
      expect(woken.advance(frame / 60)).toEqual(plain.advance(frame / 60))
    }
  })

  it('yawns with an open mouth in silence, and keeps the mouth with speech while she talks', () => {
    const peakMouth = (speaking: boolean) => {
      const motion = new NaturalMotion({ seed: 5 })
      motion.advance(0, { idleDrive: { ...neutralDrive, sleepiness: 1, energy: -1 } })
      motion.advance(0, { performance: { state: idleState, energy: 0.5 } })
      motion.advance(0, { voice: { speaking: false, speechActiveOrRecent: speaking, level: 0 } })
      motion.idle(act('yawn'))
      motion.advance(0)
      let peak = 0
      let yawned = false
      for (let step = 1; step <= 10 * 60; step++) {
        const frame = motion.advance(step / 60)
        if (motion.idleState.behaviour === 'yawn') {
          yawned = true
          peak = Math.max(peak, frame.face.silentMouthOpen)
        }
      }
      expect(yawned).toBe(true)
      return peak
    }
    expect(peakMouth(false)).toBeGreaterThan(0.6)
    expect(peakMouth(true)).toBe(0)
  })

  it('never snaps the head or the body: every behaviour starts, ends and yields within a bounded speed', () => {
    const kinds: IdleBehaviourKind[] = ['stretch', 'yawn', 'look-around', 'look-up', 'fly-follow', 'check-in', 'peer', 'zone-out', 'nod-off', 'sway', 'sleep', 'about-to-speak', 'let-go']
    const channels = ['headX', 'headY', 'headZ', 'bodyX', 'bodyY', 'bodyZ'] as const
    const hz = 120
    // Normalized units per second. The fastest intended move is the head jerk of a nod-off, about 4; a posture
    // amplitude that switched in one step measured 17 to 32.
    const limit = 6
    for (const kind of kinds) {
      for (const interruptAt of [null, 2]) {
        const motion = new NaturalMotion({ seed: 11 })
        motion.advance(0, { idleDrive: neutralDrive })
        motion.advance(0, { performance: { state: idleState, energy: 0.5 } })
        let previous = motion.advance(0)
        let fastest = 0
        for (let step = 1; step <= 44 * hz; step++) {
          const now = step / hz
          if (step === 20 * hz)
            motion.idle(act(kind, { seed: 11, requested: true }))
          if (interruptAt !== null && step === (20 + interruptAt) * hz)
            motion.advance(now, { performance: { state: { ...idleState, mode: 'talking' }, energy: 0.5 } })
          const frame = motion.advance(now)
          for (const channel of channels)
            fastest = Math.max(fastest, Math.abs((frame.pose[channel] ?? 0) - (previous.pose[channel] ?? 0)) * hz)
          previous = frame
        }
        expect(fastest, `${kind}${interruptAt === null ? '' : ' interrupted'}`).toBeLessThan(limit)
      }
    }
  })

  it('keeps every pose channel in range through half an hour of activities', () => {
    const kinds = ['stretch', 'yawn', 'look-around', 'check-in', 'peer', 'zone-out', 'nod-off', 'sway'] as const
    const motion = new NaturalMotion({ seed: 9 })
    motion.advance(0, { idleDrive: { ...neutralDrive, sleepiness: 0.8, energy: 0.4 } })
    motion.advance(0, { performance: { state: idleState, energy: 0.5 } })
    for (let step = 1; step <= 1800 * 30; step++) {
      // A new act every 25 s, each with its own seed; one still running refuses it.
      if (step % (25 * 30) === 0)
        motion.idle(act(kinds[(step / (25 * 30)) % kinds.length], { seed: step }))
      const { pose, blink } = motion.advance(step / 30)
      for (const value of Object.values(pose))
        expect(Math.abs(value ?? 0)).toBeLessThanOrEqual(1)
      expect(blink.blinkFactor).toBeGreaterThanOrEqual(0)
      expect(blink.blinkFactor).toBeLessThanOrEqual(1)
    }
    expect(motion.idleState.seq).toBeGreaterThan(30)
  }, 30_000)
})

/**
 * A layer that hears a metronome from `beatsFrom` seconds: each beat reaches it at its true time plus a seeded arrival
 * jitter of up to `jitterSeconds`, with the detector's exact interval. `bpm` may change with time; `silentFrom` stops
 * the beats.
 */
function grooveLayer(options: { bpm: (at: number) => number, beatsFrom?: number, silentFrom?: number, jitterSeconds?: number, seed?: number }) {
  const idle = new NaturalIdleActivities(createRandomStream(7))
  const gaze = new NaturalGazeLayer(createRandomStream(4))
  const jitter = createRandomStream(options.seed ?? 1)
  idle.setDrive(neutralDrive)
  let clock = initialBeatClock
  let at = 0
  const beats: number[] = []
  let nextBeat = options.beatsFrom ?? 0
  let arrival = nextBeat
  const head: { at: number, pitch: number, phase: number | null }[] = []
  const run = (until: number) => {
    while (at < until) {
      while (arrival <= at && nextBeat < (options.silentFrom ?? Number.POSITIVE_INFINITY)) {
        const interval = 60 / options.bpm(nextBeat)
        clock = advanceBeatClock(clock, { at, intervalSeconds: interval })
        beats.push(nextBeat)
        nextBeat += interval
        arrival = nextBeat + (options.jitterSeconds ?? 0) * (2 * jitter() - 1)
      }
      idle.step(at, dt, { ...idleInput, beatClock: clock }, gaze)
      gaze.step(dt)
      at += dt
      head.push({ at, pitch: idle.output.head[1], phase: idle.groovePhase })
    }
  }
  return { idle, run, beats, head, now: () => at }
}

/** Times of the local minima of the head pitch within the sway's hold, where its envelope is 1. */
function bobLows(head: readonly { at: number, pitch: number }[], from: number, to: number) {
  const lows: number[] = []
  for (let i = 1; i + 1 < head.length; i++) {
    if (head[i].at > from && head[i].at < to && head[i].pitch < head[i - 1].pitch && head[i].pitch <= head[i + 1].pitch)
      lows.push(head[i].at)
  }
  return lows
}

describe('the groove on the beat', () => {
  it('plays a sway without beats exactly as before, and draws the same shape from its seed', () => {
    const plain = layer()
    plain.idle.order(act('sway', { seed: 21 }))
    // A clock that heard beats but never locked changes nothing.
    const unlocked = grooveLayer({ bpm: () => 120, beatsFrom: 0, silentFrom: 0.9 })
    unlocked.idle.order(act('sway', { seed: 21 }))
    while (unlocked.now() < 14) {
      plain.run(plain.now() + dt)
      unlocked.run(unlocked.now() + dt)
      expect([...unlocked.idle.output.head, ...unlocked.idle.output.body]).toEqual([...plain.idle.output.head, ...plain.idle.output.body])
    }
    expect(unlocked.idle.grooveLock).toBeNull()
    expect(unlocked.head.every(sample => sample.phase === null)).toBe(true)
    // The draws are pinned to the values of the code before the beat clock: the sway's stream did not move.
    expect(plain.idle.record).toMatchObject({ kind: 'sway', start: 0, end: 11.57623247615993, side: -1, period: 1.869970418792218, tone: 0.5 })
  })

  it.each([
    [60, () => 2],
    [120, () => 4],
    // At 180 BPM a 2 s period sits between 4 beats (1.33 s) and 8 (2.67 s); the smaller count takes the tie.
    [180, (period: number) => period > 2 ? 8 : 4],
  ])('binds a sway started on a locked clock at %i BPM with the beats per cycle nearest its period', (bpm, expected) => {
    const periods: number[] = []
    for (let seed = 1; seed <= 24; seed++) {
      const { idle, run } = grooveLayer({ bpm: () => bpm })
      run(5)
      idle.order(act('sway', { seed }))
      run(5.1)
      const period = idle.record!.period
      periods.push(period)
      expect(idle.grooveLock, `seed ${seed}`).toMatchObject({ seq: 1, beatSeconds: expect.closeTo(60 / bpm, 6), beatsPerCycle: expected(period) })
    }
    expect(Math.min(...periods)).toBeLessThan(1.8)
    expect(Math.max(...periods)).toBeGreaterThan(2.2)
  })

  it.each([90, 120, 150])('lowers the head on the beat every half cycle at %i BPM, within 30 ms', (bpm) => {
    const { idle, run, beats, head } = grooveLayer({ bpm: () => bpm, jitterSeconds: 0.02, seed: bpm })
    run(5)
    idle.order(act('sway', { seed: 5, requested: true }))
    run(5 + dt)
    const { beatsPerCycle } = idle.grooveLock!
    const record = idle.record!
    run(record.end)
    const lows = bobLows(head, record.start + 1.5, record.end - 1.5)
    expect(lows.length).toBeGreaterThan(3)
    const errors = lows.map(low => Math.min(...beats.map(beat => Math.abs(beat - low))))
    expect(Math.max(...errors)).toBeLessThan(0.03)
    const spacing = lows.slice(1).map((low, i) => (low - lows[i]) / (60 / bpm))
    expect(spacing.every(beatsApart => Math.abs(beatsApart - beatsPerCycle / 2) < 0.1)).toBe(true)
  })

  it('never binds a sway that started before the clock locked', () => {
    const { idle, run, head } = grooveLayer({ bpm: () => 120, beatsFrom: 1 })
    idle.order(act('sway', { seed: 21 }))
    run(20)
    expect(idle.grooveLock).toBeNull()
    expect(head.every(sample => sample.phase === null)).toBe(true)
  })

  it('keeps its rate without a step when the beats stop mid-sway', () => {
    const { idle, run, head } = grooveLayer({ bpm: () => 120, silentFrom: 8, jitterSeconds: 0.02 })
    run(5)
    idle.order(act('sway', { seed: 21, requested: true }))
    run(20)
    const phases = head.filter(sample => sample.phase !== null).map(sample => sample.phase!)
    const steps = phases.slice(1).map((phase, i) => phase - phases[i])
    // Four beats per cycle at 0.5 s: π radians per second.
    const rate = Math.PI * dt
    const locked = head.findIndex(sample => sample.at > 8 + BEAT_TIMEOUT_SECONDS) - head.findIndex(sample => sample.phase !== null)
    expect(steps.slice(locked).every(step => Math.abs(step - steps.at(-1)!) < 1e-12)).toBe(true)
    expect(Math.max(...steps.map(step => Math.abs(step - rate)))).toBeLessThan(0.1 * rate)
  })
})
