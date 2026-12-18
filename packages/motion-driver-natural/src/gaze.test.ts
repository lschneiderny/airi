import type { GlanceOutcome, GlanceSource } from './gaze'
import type { RandomStream } from './random'

import { describe, expect, it, vi } from 'vitest'

import { GLANCE_PRIORITY, NaturalAttentionShifts, NaturalGazeLayer, TRAVEL_GLANCE_MAX_SECONDS, TRAVEL_PRIORITY } from './gaze'
import { NaturalPostureLayers } from './posture'
import { createRandomStream } from './random'

// Each Box-Muller draw from this stream is sqrt(-2 ln 0.75) cos(pi / 2), about 5e-17, so the drift,
// continuous, and energy processes stay at rest and head motion consists of shifts only.
const silent: RandomStream = () => 0.25
const dt = 1 / 120

/** First sample times at which speed rises above `threshold` after being at or below it. */
function onsets(path: number[][], threshold: number) {
  const times: number[] = []
  let moving = false
  for (let i = 1; i < path.length; i++) {
    const speed = Math.hypot(...path[i].map((value, axis) => value - path[i - 1][axis])) / dt
    if (speed > threshold && !moving)
      times.push(i * dt)
    moving = speed > threshold
  }
  return times
}

/** Steps `gaze` from `from` to `to` seconds and returns the samples. */
function sample(gaze: NaturalGazeLayer, from: number, to: number) {
  const points = []
  for (let i = Math.round(from / dt); i < Math.round(to / dt); i++)
    points.push(gaze.step(dt))
  return points
}

describe('natural gaze', () => {
  it.each(['absent', 'not-typing', 'typing'] as const)('isolates chat-stream selections when %s', (signal) => {
    const chatRandom = vi.fn(createRandomStream(14))
    const gaze = new NaturalGazeLayer(createRandomStream(4), chatRandom)
    if (signal !== 'absent')
      gaze.setChatTarget({ x: -0.6, y: -0.2 }, signal === 'typing')
    for (let i = 0; i < 10_000; i++)
      gaze.beginAttentionShift(0)
    if (signal === 'typing')
      expect(chatRandom).toHaveBeenCalled()
    else
      expect(chatRandom).not.toHaveBeenCalled()
  })

  it('uses zero gaze-stream draws for chat branch, jitter, and fixation hold', () => {
    const random = vi.fn(createRandomStream(4))
    const gaze = new NaturalGazeLayer(random, createRandomStream(14))
    gaze.setChatTarget({ x: -0.6, y: -0.2 }, true)
    let chatFixations = 0
    for (let i = 0; i < 10_000; i++) {
      random.mockClear()
      gaze.beginAttentionShift(0)
      if (gaze.onChat) {
        expect(random).not.toHaveBeenCalled()
        chatFixations++
      }
    }
    expect(chatFixations).toBeGreaterThan(3000)
    expect(chatFixations).toBeLessThan(4000)
  })

  it('abandons an active chat fixation immediately when the chat target disappears', () => {
    const gaze = new NaturalGazeLayer(createRandomStream(4), createRandomStream(14))
    gaze.setChatTarget({ x: -0.6, y: -0.2 }, true)
    for (let i = 0; i < 100 && !gaze.onChat; i++)
      gaze.beginAttentionShift(0)
    expect(gaze.onChat).toBe(true)
    gaze.setChatTarget(null, false)
    expect(gaze.onChat).toBe(false)
    expect(gaze.step(0.1).x).toBeGreaterThan(-0.3)
  })

  it.each([-1, 0, 1])('keeps seeded placement peripheral side-share inward at %s', (inward) => {
    const gaze = new NaturalGazeLayer(createRandomStream(42))
    gaze.setInward(inward)
    gaze.cameraFixationProbability = 0
    gaze.targetWeights = { desk: 0, peripheral: 1, peripheralUp: 0 }
    let preferred = 0
    for (let i = 0; i < 20_000; i++) {
      gaze.beginAttentionShift(i * 0.1)
      const point = gaze.step(0.1)
      preferred += Number(inward < 0 ? point.x < 0 : point.x > 0)
    }
    const share = preferred / 20_000
    expect(share).toBeGreaterThanOrEqual(inward === 0 ? 0.48 : 0.63)
    expect(share).toBeLessThanOrEqual(inward === 0 ? 0.52 : 0.67)
  })

  it.each([false, true])('centers seeded desk fixations at the placement screen point only when active=%s', (active) => {
    const gaze = new NaturalGazeLayer(createRandomStream(42))
    gaze.setInward(1)
    gaze.setScreenPointActive(active)
    gaze.cameraFixationProbability = 0
    gaze.targetWeights = { desk: 1, peripheral: 0, peripheralUp: 0 }
    let sum = 0
    for (let i = 0; i < 20_000; i++) {
      gaze.beginAttentionShift(i * 0.1)
      sum += gaze.step(0.1).x
    }
    expect(Math.abs(sum / 20_000 - (active ? 0.3 : 0))).toBeLessThanOrEqual(0.01)
    expect(gaze.screenPoint()).toEqual({ x: 0.3, y: -0.18 })
    gaze.setInward(0)
    expect(gaze.screenPoint()).toEqual({ x: 0, y: -0.18 })
  })

  it('leads about 30% of posture shifts by 30-80 ms', () => {
    const posture = new NaturalPostureLayers([0, 0, 0], { drift: silent, continuous: silent, gain: silent, shift: createRandomStream(1), regime: silent })
    const gaze = new NaturalGazeLayer(createRandomStream(2))
    const attention = new NaturalAttentionShifts(createRandomStream(3))
    const head: number[][] = [[0, 0, 0]]
    const eyes: number[][] = [[0, 0]]
    for (let i = 0; i < 10 * 60 * 120; i++) {
      attention.update(posture, gaze, i * dt, dt)
      head.push(posture.step(dt))
      const point = gaze.step(dt)
      eyes.push([point.x, point.y])
    }
    // Min-jerk paths start at zero velocity, so low thresholds place each onset
    // within a few milliseconds of the true start; one grid step covers sampling.
    const headOnsets = onsets(head, 1e-3)
    const gazeOnsets = onsets(eyes, 1e-2)
    const leads = headOnsets.map(time => time - Math.max(-1, ...gazeOnsets.filter(onset => onset <= time)))
    const led = leads.filter(lead => lead >= 0.03 - dt && lead <= 0.08 + 2 * dt).length
    const early = leads.filter(lead => lead >= 0 && lead < 0.03 - dt).length
    expect(headOnsets.length).toBeGreaterThan(200)
    expect(led / headOnsets.length).toBeGreaterThan(0.2)
    expect(led / headOnsets.length).toBeLessThan(0.45)
    // Head onsets just after an unrelated fixation saccade are coincidences, never the coordinated lead.
    expect(early / headOnsets.length).toBeLessThan(0.05)
  })

  /** Whether `point` lies at the aside fixation on `side`, within the target jitter. */
  function isAside(point: { x: number, y: number }, side: number) {
    return Math.abs(point.x - side * 0.55) < 0.1 && Math.abs(point.y + 0.15) < 0.1
  }

  it('holds aside attention off camera even when a hold makes camera fixation certain', () => {
    const gaze = new NaturalGazeLayer(createRandomStream(5))
    // The largest camera fixation a held emotion can produce.
    gaze.cameraFixationProbability = 1
    gaze.setAside(true, 0)
    const before = gaze.saccadeCount
    // The first saccade lasts at most 90 ms.
    const settled = sample(gaze, 0, 60).slice(12)
    const side = Math.sign(settled[0].x)

    expect(settled.every(point => isAside(point, side))).toBe(true)
    // Autonomous fixations keep moving around the aside point instead of freezing.
    expect(gaze.saccadeCount - before).toBeGreaterThan(20)
  })

  it('draws the aside side from the gaze stream, so both sides occur', () => {
    const sides = new Set<number>()
    for (let seed = 1; seed <= 20; seed++) {
      const gaze = new NaturalGazeLayer(createRandomStream(seed))
      gaze.setAside(true, 0)
      sides.add(Math.sign(sample(gaze, 0, 0.5).at(-1)!.x))
    }

    expect([...sides].sort()).toEqual([-1, 1])
  })

  it('plays an emotion glance during aside attention and then returns to the aside fixation', () => {
    const gaze = new NaturalGazeLayer(createRandomStream(5))
    gaze.setAside(true, 0)
    const side = Math.sign(sample(gaze, 0, 1).at(-1)!.x)
    // The thinking glance of the Natural recipes, held for the clear band's 1.2 s.
    gaze.glance({ source: 'emotion', point: { x: 0.3, y: 0.25 }, hold: 1.2 }, 1)
    const glancing = sample(gaze, 1, 1.6).at(-1)!
    // The glance ends at 1 + saccade + 1.2 s; the next fixation is drawn there.
    const returned = sample(gaze, 1.6, 2.6).at(-1)!

    expect(glancing.x).toBeCloseTo(0.3, 6)
    expect(glancing.y).toBeCloseTo(0.25, 6)
    expect(isAside(returned, side)).toBe(true)
  })

  it('keeps the aside side when attention lapses briefly, as between speech clips of one cue', () => {
    for (let seed = 1; seed <= 20; seed++) {
      const gaze = new NaturalGazeLayer(createRandomStream(seed))
      gaze.setAside(true, 0)
      const side = Math.sign(sample(gaze, 0, 1).at(-1)!.x)
      gaze.setAside(false, 1)
      sample(gaze, 1, 2.5)
      gaze.setAside(true, 2.5)

      expect(Math.sign(sample(gaze, 2.5, 3).at(-1)!.x)).toBe(side)
    }
  })

  it('returns to the camera when aside attention ends', () => {
    const gaze = new NaturalGazeLayer(createRandomStream(5))
    gaze.setAside(true, 0)
    sample(gaze, 0, 2)
    gaze.setAside(false, 2)
    // The camera saccade takes at most 90 ms and the next fixation is drawn at least 180 ms later.
    const released = sample(gaze, 2, 2.2).at(-1)!

    expect(Math.hypot(released.x, released.y)).toBeLessThan(0.1)
  })

  it('limits pursuit speed during a 4 eye-units/s cursor sweep outside saccades', () => {
    const gaze = new NaturalGazeLayer(silent)
    gaze.setCursorTarget({ x: 0, y: 0 }, 1)
    gaze.orient(0)
    let previous = { x: 0, y: 0 }
    let count = gaze.saccadeCount
    let lastSaccadeAt = 0
    let measured = 0
    let maxSpeed = 0
    for (let i = 1; i <= 2 / dt; i++) {
      const at = i * dt
      gaze.setCursorTarget({ x: 4 * at, y: 0 }, 1)
      const point = gaze.step(dt)
      if (gaze.saccadeCount !== count) {
        lastSaccadeAt = at
        count = gaze.saccadeCount
      }
      // Every saccade lasts <= 90 ms. Exclude the landing interval too.
      if (at - lastSaccadeAt > 0.090 + dt) {
        maxSpeed = Math.max(maxSpeed, Math.hypot(point.x - previous.x, point.y - previous.y) / dt)
        measured++
      }
      previous = point
    }
    expect(measured).toBeGreaterThan(10)
    expect(gaze.saccadeCount).toBeGreaterThan(5)
    expect(maxSpeed).toBeLessThanOrEqual(1.5 + 1e-9)
  })

  it('keeps up with a steady 2 eye-units/s cursor sweep through catch-ups', () => {
    // ROOT CAUSE:
    //
    // Catch-up saccades aimed where the cursor was at launch and landed with zero
    // pursuit velocity, so the eyes stalled behind a fast sweep (mean error 0.148).
    const gaze = new NaturalGazeLayer(silent)
    gaze.setCursorTarget({ x: -0.6, y: 0 }, 1)
    gaze.orient(0)
    sample(gaze, 0, 0.2)
    let error = 0
    let measured = 0
    for (let i = 1; i <= 0.6 / dt; i++) {
      const x = -0.6 + 2 * i * dt
      gaze.setCursorTarget({ x, y: 0 }, 1)
      const point = gaze.step(dt)
      if (i * dt > 0.15) {
        error += Math.abs(point.x - x)
        measured++
      }
    }

    expect(error / measured).toBeLessThan(0.08)
  })

  it('makes exactly one catch-up saccade for a 0.5-unit target step', () => {
    const gaze = new NaturalGazeLayer(silent)
    gaze.setCursorTarget({ x: 0, y: 0 }, 1)
    gaze.orient(0)
    sample(gaze, 0, 0.1)
    const count = gaze.saccadeCount
    gaze.setCursorTarget({ x: 0.5, y: 0 }, 1)
    const point = sample(gaze, 0.1, 0.9).at(-1)!

    expect(gaze.saccadeCount).toBe(count + 1)
    expect(gaze.saccadeSize).toBeGreaterThan(0.1)
    expect(Math.hypot(point.x - 0.5, point.y)).toBeLessThan(0.01)
  })

  it('absorbs a 0.05-unit target step by pursuit within one second without a saccade', () => {
    // This stream draws holds > 3 s, isolating pursuit from autonomous fixation timing.
    const gaze = new NaturalGazeLayer(() => 0.9)
    gaze.setCursorTarget({ x: 0, y: 0 }, 1)
    gaze.orient(0)
    sample(gaze, 0, 0.1)
    const count = gaze.saccadeCount
    gaze.setCursorTarget({ x: 0.05, y: 0 }, 1)
    const point = sample(gaze, 0.1, 1.1).at(-1)!

    expect(gaze.saccadeCount).toBe(count)
    expect(Math.hypot(point.x - 0.05, point.y)).toBeLessThan(0.01)
  })

  it.each([{ weight: 1, share: 0.8 }, { weight: 0.3, share: 0.24 }])('scales cursor fixation draws by weight $weight', ({ weight, share }) => {
    const gaze = new NaturalGazeLayer(createRandomStream(42))
    gaze.setCursorTarget({ x: 0.6, y: 0.4 }, weight)
    let cursorDraws = 0
    for (let i = 0; i < 4000; i++) {
      gaze.beginAttentionShift(i * 0.1)
      cursorDraws += Number(gaze.onCursor)
      gaze.step(0.1)
    }
    expect(cursorDraws / 4000).toBeGreaterThan(share - 0.04)
    expect(cursorDraws / 4000).toBeLessThan(share + 0.04)
  })

  it('disengages in place without a camera saccade over the next 250 ms', () => {
    const gaze = new NaturalGazeLayer(silent)
    gaze.setCursorTarget({ x: 0.6, y: 0.3 }, 1)
    gaze.orient(0)
    const frozen = sample(gaze, 0, 0.1).at(-1)!
    const count = gaze.saccadeCount
    gaze.setCursorTarget({ x: 0.6, y: 0.3 }, 0)
    gaze.disengage(0.1)

    expect(gaze.onCursor).toBe(false)
    gaze.setCursorTarget({ x: -0.6, y: -0.3 }, 0)
    const held = sample(gaze, 0.1, 0.35)
    expect(held.every(point => point.x === frozen.x && point.y === frozen.y)).toBe(true)
    expect(held.every(point => Math.hypot(point.x, point.y) > 0.05)).toBe(true)
    expect(gaze.saccadeCount).toBe(count)
    sample(gaze, 0.35, 0.4 + dt)
    expect(gaze.saccadeCount).toBe(count + 1)
    expect(gaze.onCursor).toBe(false)
  })

  it.each([0.025, 0.1])('dismisses the cursor during a saccade or pursuit at %s seconds', (at) => {
    const gaze = new NaturalGazeLayer(silent)
    const cursor = { x: 0.6, y: 0.3 }
    gaze.setCursorTarget(cursor, 1)
    gaze.orient(0)
    sample(gaze, 0, at)
    const count = gaze.saccadeCount
    gaze.dismiss(at)
    expect(gaze.onCursor).toBe(false)
    expect(gaze.saccadeCount).toBe(count + 1)
    const point = sample(gaze, at, at + 0.15).at(-1)!
    expect(Math.hypot(point.x - cursor.x, point.y - cursor.y)).toBeGreaterThan(0.1)
    gaze.dismiss(at + 0.15)
    expect(gaze.saccadeCount).toBe(count + 1)
  })

  it('never draws the cursor in 2000 fixations after its weight becomes zero', () => {
    const gaze = new NaturalGazeLayer(createRandomStream(42))
    gaze.setCursorTarget({ x: 0.6, y: 0.3 }, 1)
    gaze.orient(0)
    sample(gaze, 0, 0.1)
    gaze.setCursorTarget({ x: 0.6, y: 0.3 }, 0)
    for (let i = 0; i < 2000; i++) {
      // Five seconds exceeds every hold plus the longest saccade.
      gaze.step(5.1)
      expect(gaze.onCursor).toBe(false)
    }
  })

  it.each([null, { x: 0.6, y: 0.3 }])('keeps no-cursor outputs and random draws unchanged at zero weight with target %j', (target) => {
    let draws = 0
    const random = createRandomStream(91)
    const gaze = new NaturalGazeLayer(() => {
      draws++
      return random()
    })
    let referenceDraws = 0
    const referenceRandom = createRandomStream(91)
    const reference = new NaturalGazeLayer(() => {
      referenceDraws++
      return referenceRandom()
    })
    gaze.setCursorTarget(target, 0)
    for (let i = 0; i < 60 / dt; i++) {
      expect(gaze.step(dt)).toEqual(reference.step(dt))
      expect(gaze.saccadeCount).toBe(reference.saccadeCount)
    }
    expect(draws).toBe(referenceDraws)
  })

  it('holds fixed saccade endpoints even when the cursor moves mid-flight', () => {
    const gaze = new NaturalGazeLayer(silent)
    gaze.setCursorTarget({ x: 0.6, y: 0 }, 1)
    gaze.orient(0)
    const reference = new NaturalGazeLayer(silent)
    reference.setCursorTarget({ x: 0.6, y: 0 }, 1)
    reference.orient(0)
    gaze.step(dt)
    reference.step(dt)
    gaze.setCursorTarget({ x: -0.6, y: 0.5 }, 1)
    for (let i = 0; i < 4; i++)
      expect(gaze.step(dt)).toEqual(reference.step(dt))
  })

  it('overrides cursor pursuit until cleared and saccades once per override change', () => {
    const gaze = new NaturalGazeLayer(silent)
    gaze.setCursorTarget({ x: 0.6, y: 0.3 }, 1)
    gaze.orient(0)
    sample(gaze, 0, 0.1)
    const count = gaze.saccadeCount
    const override = { x: -0.4, y: -0.3 }
    gaze.setOverride(override, 0.1)
    gaze.setOverride({ ...override }, 0.1)
    expect(gaze.saccadeCount).toBe(count + 1)
    expect(gaze.onCursor).toBe(false)
    expect(sample(gaze, 0.1, 0.25).at(-1)!).toEqual(override)
    for (let i = 0; i < 20; i++) {
      gaze.beginAttentionShift(0.25 + i * 0.1)
      expect(gaze.onCursor).toBe(false)
      const point = gaze.step(0.1)
      expect(point.x).toBeCloseTo(override.x, 12)
      expect(point.y).toBeCloseTo(override.y, 12)
    }
    const beforeClear = gaze.saccadeCount
    gaze.setOverride(null, 2.25)
    expect(gaze.saccadeCount).toBe(beforeClear + 1)
    expect(gaze.onCursor).toBe(true)
  })
})

describe('gaze arbiter', () => {
  const requested = (Object.keys(GLANCE_PRIORITY) as GlanceSource[]).filter(source => source !== 'cursor-notice')
  const pairs = requested.flatMap(first => requested.filter(second => GLANCE_PRIORITY[first] !== GLANCE_PRIORITY[second]).map(second => ({ first, second })))
  const left = { x: -0.3, y: 0 }
  const right = { x: 0.3, y: 0 }

  function arbiter() {
    const outcomes: GlanceOutcome[] = []
    const gaze = new NaturalGazeLayer(createRandomStream(3), createRandomStream(14), outcome => outcomes.push(outcome))
    return { gaze, outcomes }
  }

  it.each(pairs)('starts the higher and refuses the lower of $first then $second', ({ first, second }) => {
    const { gaze, outcomes } = arbiter()
    const firstEnd = gaze.glance({ source: first, point: left, hold: 1 }, 0)
    const secondEnd = gaze.glance({ source: second, point: right, hold: 1 }, 0.5)
    const higher = GLANCE_PRIORITY[second] > GLANCE_PRIORITY[first]

    expect(firstEnd).not.toBeNull()
    expect(secondEnd === null).toBe(!higher)
    expect(gaze.claim).toEqual({ source: higher ? second : first, until: higher ? secondEnd : firstEnd })
    expect(outcomes.map(outcome => [outcome.source, outcome.outcome])).toEqual([[first, 'started'], [second, higher ? 'started' : 'refused']])
  })

  it('keeps the running hold and its end when it refuses a lower request', () => {
    const { gaze } = arbiter()
    const end = gaze.glance({ source: 'poke', point: left, hold: 1 }, 0)!
    expect(gaze.glance({ source: 'idle-act', point: right, hold: 3 }, 0.2)).toBeNull()
    const points = sample(gaze, 0, end - dt)

    expect(points.at(-1)!.x).toBeCloseTo(left.x, 6)
    expect(gaze.claim).toEqual({ source: 'poke', until: end })
  })

  it.each(requested)('lets a later %s replace one of its own priority', (source) => {
    const { gaze } = arbiter()
    gaze.glance({ source, point: left, hold: 2 }, 0)
    const same = requested.find(other => other !== source && GLANCE_PRIORITY[other] === GLANCE_PRIORITY[source]) ?? source
    const end = gaze.glance({ source: same, point: right, hold: 1 }, 0.5)

    expect(end).not.toBeNull()
    expect(gaze.claim).toEqual({ source: same, until: end })
  })

  it('releases the claim when the hold ends, and an owner ends only its own claim', () => {
    const { gaze } = arbiter()
    const end = gaze.glance({ source: 'idle-act', point: left, hold: 1 }, 0)!
    gaze.endHold(0.2, new Set(['emotion']))
    expect(gaze.claim?.source).toBe('idle-act')
    sample(gaze, 0, end + dt)
    expect(gaze.claim).toBeNull()

    gaze.glance({ source: 'idle-act', point: left, hold: 1 }, end + dt)
    gaze.endHold(end + 2 * dt, new Set(['idle-act']))
    expect(gaze.claim).toBeNull()
  })

  it.each(requested)('refuses %s while an override holds, except the pet-end glance', (source) => {
    const { gaze, outcomes } = arbiter()
    gaze.setOverride({ x: 0.1, y: 0.2 }, 0)
    const end = gaze.glance({ source, point: left, hold: 1 }, 0.5)

    expect(end === null).toBe(source !== 'pet-end')
    expect(outcomes.at(-1)).toMatchObject({ source, outcome: source === 'pet-end' ? 'started' : 'refused' })
  })

  it('skips the cursor notice while a higher glance holds and starts it over an idle act', () => {
    const { gaze, outcomes } = arbiter()
    gaze.setCursorTarget({ x: 0.4, y: 0.1 }, 1)
    gaze.glance({ source: 'screen-change', point: left, hold: 1 }, 0)

    expect(gaze.orient(0.2)).toBe(false)
    expect(gaze.onCursor).toBe(false)

    const { gaze: idle } = arbiter()
    idle.setCursorTarget({ x: 0.4, y: 0.1 }, 1)
    idle.glance({ source: 'idle-act', point: left, hold: 1 }, 0)

    expect(idle.orient(0.2)).toBe(true)
    expect(idle.onCursor).toBe(true)
    expect(idle.claim?.source).toBe('cursor-notice')
    expect(outcomes.map(outcome => [outcome.source, outcome.outcome])).toEqual([['screen-change', 'started'], ['cursor-notice', 'refused']])
  })

  describe('while she walks', () => {
    const below = requested.filter(source => GLANCE_PRIORITY[source] < TRAVEL_PRIORITY)
    const above = requested.filter(source => GLANCE_PRIORITY[source] >= TRAVEL_PRIORITY)

    it('ranks travel below the touch, wake, and chat classes and above the model cues', () => {
      expect(above.sort()).toEqual(['chat-sent', 'chat-unfold', 'desktop-wake', 'pet-end', 'poke', 'sleep-wake', 'voice-cue'])
    })

    it.each(below)('refuses %s and reports it', (source) => {
      const { gaze, outcomes } = arbiter()
      gaze.setTravel(true, 0)
      const saccades = gaze.saccadeCount

      expect(gaze.glance({ source, point: left, hold: 1 }, 0.2)).toBeNull()
      expect(gaze.saccadeCount).toBe(saccades)
      expect(gaze.claim).toBeNull()
      expect(outcomes).toEqual([{ at: 0.2, source, outcome: 'refused', point: left, hold: 1 }])
    })

    it('refuses the cursor notice', () => {
      const { gaze, outcomes } = arbiter()
      gaze.setCursorTarget({ x: 0.4, y: 0.1 }, 1)
      gaze.setTravel(true, 0)

      expect(gaze.orient(0.2)).toBe(false)
      expect(gaze.onCursor).toBe(false)
      expect(outcomes.map(outcome => [outcome.source, outcome.outcome])).toEqual([['cursor-notice', 'refused']])
    })

    it.each(above)('starts %s with its hold capped at the travel maximum', (source) => {
      const { gaze, outcomes } = arbiter()
      gaze.setTravel(true, 0)
      const end = gaze.glance({ source, point: left, hold: 3 }, 0.2)!

      expect(end - 0.2).toBeGreaterThan(TRAVEL_GLANCE_MAX_SECONDS)
      expect(end - 0.2).toBeLessThanOrEqual(TRAVEL_GLANCE_MAX_SECONDS + 0.09)
      expect(gaze.claim).toEqual({ source, until: end })
      expect(outcomes).toEqual([{ at: 0.2, source, outcome: 'started', point: left, hold: TRAVEL_GLANCE_MAX_SECONDS }])
    })

    it('keeps a shorter hold as asked', () => {
      const { gaze, outcomes } = arbiter()
      gaze.setTravel(true, 0)
      gaze.glance({ source: 'poke', point: left, hold: 0.9 }, 0)

      expect(outcomes.at(-1)?.hold).toBe(0.9)
    })

    it('ends a lower claim when the walk starts, and the next fixation is drawn then', () => {
      const { gaze } = arbiter()
      gaze.glance({ source: 'idle-act', point: left, hold: 3 }, 0)
      sample(gaze, 0, 0.5)
      const saccades = gaze.saccadeCount
      gaze.setTravel(true, 0.5)

      expect(gaze.claim).toBeNull()
      sample(gaze, 0.5, 0.5 + 2 * dt)
      expect(gaze.saccadeCount).toBe(saccades + 1)
    })

    it('keeps a higher claim when the walk starts, capped from then', () => {
      const { gaze } = arbiter()
      gaze.glance({ source: 'chat-sent', point: left, hold: 3 }, 0)
      gaze.setTravel(true, 0.5)

      expect(gaze.claim).toEqual({ source: 'chat-sent', until: 0.5 + TRAVEL_GLANCE_MAX_SECONDS })
      const points = sample(gaze, 0, 0.5 + TRAVEL_GLANCE_MAX_SECONDS - dt)
      expect(points.at(-1)!.x).toBeCloseTo(left.x, 6)
      sample(gaze, 0.5 + TRAVEL_GLANCE_MAX_SECONDS - dt, 0.5 + TRAVEL_GLANCE_MAX_SECONDS + dt)
      expect(gaze.claim).toBeNull()
    })

    it('keeps a higher claim that ends before the cap unchanged', () => {
      const { gaze } = arbiter()
      const end = gaze.glance({ source: 'poke', point: left, hold: 0.9 }, 0)!
      gaze.setTravel(true, 0.5)

      expect(gaze.claim).toEqual({ source: 'poke', until: end })
    })

    it('admits every source again with its own hold once the walk ends', () => {
      const { gaze, outcomes } = arbiter()
      gaze.setTravel(true, 0)
      gaze.setTravel(false, 0.5)
      gaze.glance({ source: 'idle-act', point: left, hold: 3 }, 0.6)

      expect(outcomes).toEqual([{ at: 0.6, source: 'idle-act', outcome: 'started', point: left, hold: 3 }])
    })

    it('reports held only while a claim at or above travel holds', () => {
      const { gaze } = arbiter()
      expect(gaze.held).toBe(false)
      const lower = gaze.glance({ source: 'emotion', point: left, hold: 1 }, 0)!
      expect(gaze.held).toBe(false)
      sample(gaze, 0, lower + dt)

      gaze.setTravel(true, lower + dt)
      const end = gaze.glance({ source: 'poke', point: right, hold: 0.9 }, lower + dt)!
      expect(gaze.held).toBe(true)
      sample(gaze, lower + dt, end - dt)
      expect(gaze.held).toBe(true)
      sample(gaze, end - dt, end + dt)
      expect(gaze.held).toBe(false)
    })

    it('never draws the cursor as an autonomous fixation', () => {
      const { gaze } = arbiter()
      gaze.setCursorTarget({ x: 0.4, y: 0.1 }, 1)
      gaze.setTravel(true, 0)
      for (let i = 0; i < 2_000; i++) {
        gaze.beginAttentionShift(i)
        expect(gaze.onCursor).toBe(false)
      }
    })
  })

  describe('while a walk that guards her attention carries her', () => {
    it.each(requested)('starts %s with its hold capped at the travel maximum', (source) => {
      const { gaze, outcomes } = arbiter()
      gaze.setTravel(true, 0, true)
      const end = gaze.glance({ source, point: left, hold: 3 }, 0.2)!

      expect(end - 0.2).toBeLessThanOrEqual(TRAVEL_GLANCE_MAX_SECONDS + 0.09)
      expect(outcomes).toEqual([{ at: 0.2, source, outcome: 'started', point: left, hold: TRAVEL_GLANCE_MAX_SECONDS }])
    })

    it('glances at a noticed cursor and returns to the way within the travel maximum', () => {
      const { gaze } = arbiter()
      gaze.setCursorTarget({ x: 0.4, y: 0.1 }, 1)
      gaze.setTravel(true, 0, true)

      expect(gaze.orient(0.2)).toBe(true)
      expect(gaze.onCursor).toBe(true)
      const until = gaze.claim!.until
      expect(until - 0.2).toBeLessThanOrEqual(TRAVEL_GLANCE_MAX_SECONDS + 0.09)
      sample(gaze, 0, until + dt)
      expect(gaze.onCursor).toBe(false)
      expect(gaze.claim).toBeNull()
    })

    it('lets a moving cursor glance end on time, catch-up saccades included', () => {
      const { gaze } = arbiter()
      gaze.setCursorTarget({ x: 0.4, y: 0.1 }, 1)
      gaze.setTravel(true, 0, true)
      gaze.orient(0)
      const until = gaze.claim!.until
      // The cursor jumps away every 0.3 s, so the eyes keep catching up with it.
      for (let t = 0; t < until + dt; t += 0.3) {
        gaze.setCursorTarget({ x: 0.4 + (Math.round(t / 0.3) % 2 ? 0.5 : -0.5), y: 0.1 }, 1)
        sample(gaze, t, Math.min(t + 0.3, until + dt))
      }

      expect(gaze.onCursor).toBe(false)
    })

    it('caps an autonomous look at the cursor that the walk finds running', () => {
      // Find a cursor look that, left alone, would still hold past the travel cap; an identical twin stands still.
      const shifts = (gaze: NaturalGazeLayer, count: number) => {
        gaze.setCursorTarget({ x: 0.4, y: 0.1 }, 1)
        for (let i = 1; i <= count; i++)
          gaze.beginAttentionShift(i)
      }
      let count = 0
      let still: NaturalGazeLayer
      do {
        count++
        still = arbiter().gaze
        shifts(still, count)
        const saccades = still.saccadeCount
        sample(still, 0, count + TRAVEL_GLANCE_MAX_SECONDS + dt)
        if (still.onCursor && still.saccadeCount === saccades)
          break
      } while (count < 200)
      expect(still.onCursor).toBe(true)
      const { gaze } = arbiter()
      shifts(gaze, count)
      gaze.setTravel(true, count, true)
      sample(gaze, 0, count + TRAVEL_GLANCE_MAX_SECONDS + dt)

      expect(gaze.onCursor).toBe(false)
    })

    it('keeps a lower claim when the walk starts, capped from then', () => {
      const { gaze } = arbiter()
      gaze.glance({ source: 'idle-act', point: left, hold: 3 }, 0)
      gaze.setTravel(true, 0.5, true)

      expect(gaze.claim).toEqual({ source: 'idle-act', until: 0.5 + TRAVEL_GLANCE_MAX_SECONDS })
    })

    it('refuses the lower classes again once the walk stops guarding her attention', () => {
      const { gaze } = arbiter()
      gaze.setTravel(true, 0, true)
      gaze.setTravel(true, 0.1)

      expect(gaze.glance({ source: 'idle-act', point: left, hold: 1 }, 0.2)).toBeNull()
    })
  })
})
