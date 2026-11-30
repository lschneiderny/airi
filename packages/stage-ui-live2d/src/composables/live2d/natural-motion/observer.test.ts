import type { NaturalMotionEvent, NaturalMotionObserver, NaturalMotionOptions } from '@proj-airi/motion-driver-natural/frame-types'

import { createHash } from 'node:crypto'

import { initialMindMoodState, moodEpisodeDose } from '@proj-airi/character-mind'
import { naturalEmotions } from '@proj-airi/motion-driver-natural/emotions'
import { NaturalMotion } from '@proj-airi/motion-driver-natural/natural-motion'
import { defaultExpressionPerformanceSettings } from '@proj-airi/stage-shared/expression-performance'
import { afterEach, describe, expect, it, vi } from 'vitest'

// SHA-256 per seed over frames rounded to four decimals (0.0001 resolution).
// Propagated +/-1 ULP Math sweeps change raw hashes but preserve these pins;
// six decimals still change idle pins. A 1% held-emotion amplitude change
// changes all emotion pins. Mac confirmation is pending.
const idleHashes = [
  '27003ffd1065f986a82cef80b2309b456fb7e5719e11ee32c8e94e2ba528d61a',
  'd3ba7a9d052f4a6a9a3bfbbc7b36dcc13e6a42c2ac271af5c0a45c29c66214d2',
  '88e38d2409f558cce05a7304a46f34f048eb1db1d8545eec38590da837c7dc55',
]
const emotionHashes = [
  'aabdbd2b759b21fa293a8cdd3b2f135d4fe7303ae582106cd552c0f1576035d7',
  '9f71eb2d012340d6cc563b2813e975c8b812091447a246d2b4558b9d855f62d5',
  '6292267891a3f36db7b6500e9b2850af7d8474a80bbb278d6b178a97010fcae6',
]

const rate = 120
const step = 1 / rate
/** Inputs applied before `advance(t)` of the frame they are keyed by. */
type Timeline = Record<number, (motion: NaturalMotion, t: number) => void>

const angry20 = { id: 'angry-20', emotion: 'angry', nominal: 0.9, intensity: 0.9, band: 'strong', escalation: false } as const
const happy40 = { id: 'happy-40', emotion: 'happy', nominal: 0.6, intensity: 0.6, band: 'clear', escalation: false } as const
/** The mood doses the character mind sends with the two episodes. */
const angryDose = moodEpisodeDose(initialMindMoodState, angry20, defaultExpressionPerformanceSettings, false, 20_000)
const happyDose = moodEpisodeDose(angryDose.mood, happy40, defaultExpressionPerformanceSettings, false, 40_000).dose!

/** Angry strong at 20 s, happy clear at 40 s (each an impulse, its mood dose, and a hold), release at 50 s. */
const emotionTimeline: Timeline = {
  [20 * rate]: (motion, t) => {
    // `drop` is what the character mind's emotionGesture chooses for this episode id.
    motion.impulse({ ...angry20, gesture: 'drop' })
    motion.advance(t)
    motion.addMood(angryDose.dose!)
    motion.advance(t)
    motion.advance(t, { heldEmotion: { emotion: 'angry', strength: 0.9 } })
  },
  [40 * rate]: (motion, t) => {
    motion.impulse({ ...happy40, gesture: 'laugh' })
    motion.advance(t)
    motion.addMood(happyDose)
    motion.advance(t)
    motion.advance(t, { heldEmotion: { emotion: 'happy', strength: 0.6 } })
  },
  [50 * rate]: (motion, t) => motion.advance(t, { heldEmotion: null }),
}

/** Simulates the desk fixture at 120 Hz from frame 0 to `seconds` inclusive and hashes every frame. */
function run(seed: number, seconds: number, timeline: Timeline, options: { observer?: NaturalMotionObserver, setup?: (motion: NaturalMotion) => void } & Pick<NaturalMotionOptions, 'emotionTable'> = {}) {
  const motion = new NaturalMotion({ seed, home: 'desk', emotionTable: options.emotionTable })
  options.setup?.(motion)
  if (options.observer)
    motion.setObserver(options.observer)
  const hash = createHash('sha256')
  for (let frame = 0; frame <= seconds * rate; frame++) {
    const t = frame / rate
    timeline[frame]?.(motion, t)
    const { pose, fixation, face, blink, breath } = motion.advance(t)
    hash.update(`${JSON.stringify({ pose, fixation, face, blink, breath }, (_key, value: unknown) => typeof value === 'number' ? Number(value.toFixed(4)) : value)}\n`)
  }
  return hash.digest('hex')
}

function recorder() {
  const events: NaturalMotionEvent[] = []
  return { events, observer: (event: NaturalMotionEvent) => events.push(event) }
}

/** Mean of `browLY - browRY` over `[from, to]` s after `input` runs at `at` s. */
function browAsymmetry(seed: number, at: number, from: number, to: number, input: (motion: NaturalMotion, t: number) => void) {
  const { events, observer } = recorder()
  const motion = new NaturalMotion({ seed, home: 'desk' })
  motion.setObserver(observer)
  let sum = 0
  let count = 0
  for (let frame = 0; frame <= to * rate; frame++) {
    const t = frame / rate
    if (frame === at * rate)
      input(motion, t)
    const { face } = motion.advance(t)
    if (t >= from) {
      sum += face.browLY - face.browRY
      count++
    }
  }
  return { asymmetry: sum / count, events }
}

describe('natural motion observer', () => {
  it.each([1, 2, 3])('keeps interleaved null chat quantized hashes identical to idleHashes for seed %i', (seed) => {
    const timeline: Timeline = {}
    for (let second = 0; second <= 600; second++)
      timeline[second * rate] = (motion, t) => motion.advance(t, { chat: null })
    expect(run(seed, 600, timeline)).toBe(idleHashes[seed - 1])
  }, 30_000)

  it.each([1, 2, 3])('keeps interleaved null and centered placement quantized hashes identical to idleHashes for seed %i', (seed) => {
    const timeline: Timeline = {}
    for (let second = 0; second <= 600; second++)
      timeline[second * rate] = (motion, t) => motion.advance(t, { placement: second % 2 === 0 ? null : 0 })
    expect(run(seed, 600, timeline)).toBe(idleHashes[seed - 1])
  }, 30_000)

  it('reports eased placement yaw and exactly one zero event when disabled', () => {
    const { events, observer } = recorder()
    const motion = new NaturalMotion({ seed: 1, home: 'desk' })
    motion.setObserver(observer)
    motion.advance(0)
    motion.advance(1, { placement: 1 })
    for (let frame = rate + 1; frame < 30 * rate; frame++)
      motion.advance(frame / rate)
    const placement = events.filter(event => event.kind === 'placement')
    expect(placement.length).toBeGreaterThan(0)
    const last = placement.at(-1)!
    expect(last.yawBias).toBeGreaterThanOrEqual(0.095)
    expect(last.yawBias).toBeLessThanOrEqual(0.105)
    expect(last.inward).toBeCloseTo(last.yawBias / 0.1, 12)
    motion.advance(30, { placement: null })
    motion.advance(30 + step)
    const disabled = events.filter(event => event.kind === 'placement' && event.yawBias === 0)
    expect(disabled).toEqual([{ kind: 'placement', at: 30, inward: 0, yawBias: 0 }])
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each([1, 2, 3])('keeps 600 s of idle frame quantized hashes identical with and without an observer for seed %i', (seed) => {
    const { events, observer } = recorder()

    expect(run(seed, 600, {})).toBe(idleHashes[seed - 1])
    expect(run(seed, 600, {}, { observer })).toBe(idleHashes[seed - 1])
    expect(events).toEqual([])
  }, 30_000)

  it.each([1, 2, 3])('keeps the emotion timeline quantized hashes identical with and without an observer for seed %i', (seed) => {
    const { events, observer } = recorder()

    expect(run(seed, 60, emotionTimeline)).toBe(emotionHashes[seed - 1])
    expect(run(seed, 60, emotionTimeline, { observer })).toBe(emotionHashes[seed - 1])
    expect(events.map(event => event.kind)).toEqual(['impulse', 'gesture', 'glance', 'hold', 'impulse', 'gesture', 'glance', 'hold', 'hold'])
  })

  it('reports impulses, gestures, glances, and holds at the grid step that performs them', () => {
    const { events, observer } = recorder()
    run(1, 60, emotionTimeline, { observer })
    const side = expect.any(Number)

    expect(events).toEqual([
      { kind: 'impulse', at: expect.any(Number), emotion: 'angry', band: 'strong', intensity: 0.9, side },
      { kind: 'gesture', at: expect.any(Number), gesture: expect.stringMatching(/^(?:shake|drop)$/), side },
      { kind: 'glance', at: expect.any(Number), cause: 'emotion', outcome: 'started', point: expect.any(Object), hold: expect.any(Number) },
      { kind: 'hold', at: expect.any(Number), emotion: 'angry', strength: 0.9, side },
      { kind: 'impulse', at: expect.any(Number), emotion: 'happy', band: 'clear', intensity: 0.6, side },
      { kind: 'gesture', at: expect.any(Number), gesture: 'laugh', side },
      { kind: 'glance', at: expect.any(Number), cause: 'emotion', outcome: 'started', point: expect.any(Object), hold: expect.any(Number) },
      { kind: 'hold', at: expect.any(Number), emotion: 'happy', strength: 0.6, side },
      { kind: 'hold', at: expect.any(Number), emotion: null, strength: 0, side: null },
    ])
    expect(events.filter(event => event.kind !== 'glance').slice(0, 6).every(event => 'side' in event && (event.side === -1 || event.side === 1))).toBe(true)
    // Inputs before `advance(t)` start on the first grid step at or after `t`.
    for (const [index, input] of [20, 20, 20, 20, 40, 40, 40, 40, 50].entries()) {
      expect(events[index].at).toBeGreaterThanOrEqual(input - 1e-9)
      expect(events[index].at).toBeLessThan(input + step + 1e-9)
    }
  })

  it.each([1, 2, 3])('reports the hold side the face shows for seed %i', (seed) => {
    // Held think raises one brow by 0.4: side 1 raises the left brow.
    const { asymmetry, events } = browAsymmetry(seed, 1, 4, 6, (motion, t) => motion.advance(t, { heldEmotion: { emotion: 'think', strength: 1 } }))
    const hold = events.find(event => event.kind === 'hold')

    expect(hold?.kind === 'hold' && hold.side).toBe(Math.sign(asymmetry))
    expect(Math.abs(asymmetry)).toBeGreaterThan(0.2)
  })

  it.each([1, 2, 3])('reports the impulse side the face shows for seed %i', (seed) => {
    // A question impulse raises one brow by 0.25 x intensity: a negative side raises the left brow.
    const { asymmetry, events } = browAsymmetry(seed, 1, 1.3, 2, motion => motion.impulse({ id: 'question', emotion: 'question', nominal: 0.9, intensity: 0.9, band: 'clear', escalation: false }))
    const impulse = events.find(event => event.kind === 'impulse')

    expect(impulse?.kind === 'impulse' && impulse.side).toBe(-Math.sign(asymmetry))
    expect(Math.abs(asymmetry)).toBeGreaterThan(0.1)
  })

  it('keeps motion and later reports intact when the observer throws', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const observer = vi.fn(() => {
      throw new Error('observer fixture failure')
    })

    expect(run(1, 60, emotionTimeline, { observer })).toBe(emotionHashes[0])
    expect(observer).toHaveBeenCalledTimes(9)
    expect(error).toHaveBeenCalledTimes(9)
    expect(error).toHaveBeenCalledWith('[natural-motion] The observer failed:', 'observer fixture failure')
  })

  it('reports the current hold on attach and nothing after detach', () => {
    const { events, observer } = recorder()
    const timeline: Timeline = {
      ...emotionTimeline,
      [30 * rate]: motion => motion.setObserver(observer),
      [35 * rate]: motion => motion.setObserver(null),
    }

    expect(run(1, 60, timeline)).toBe(emotionHashes[0])
    expect(events).toEqual([{ kind: 'hold', at: expect.any(Number), emotion: 'angry', strength: 0.9, side: expect.any(Number) }])
    // Attaching does not advance time: the report comes from the next grid step, which starts within one step of 30 s.
    expect(Math.abs(events[0].at - 30)).toBeLessThanOrEqual(step + 1e-9)
  })

  it('reports impulses and their glances but no holds or gestures while held emotions are off', () => {
    const { events, observer } = recorder()
    const setup = (motion: NaturalMotion) => motion.setPerformanceSettings({ ...defaultExpressionPerformanceSettings, heldEmotions: false })
    run(1, 60, emotionTimeline, { observer, setup })

    expect(events.map(event => event.kind)).toEqual(['impulse', 'glance', 'impulse', 'glance'])
  })

  it('performs the injected recipe table', () => {
    const { events, observer } = recorder()
    const empty = Object.fromEntries(Object.keys(naturalEmotions).map(emotion => [emotion, { mood: [0, 0, 0] as const }])) as typeof naturalEmotions

    expect(run(1, 60, emotionTimeline, { emotionTable: naturalEmotions })).toBe(emotionHashes[0])
    // Without recipes no emotion performs anything, so the timeline replays idle motion with only the mind's mood doses.
    const dosesOnly: Timeline = {
      [20 * rate]: motion => motion.addMood(angryDose.dose!),
      [40 * rate]: motion => motion.addMood(happyDose),
    }
    expect(run(1, 60, emotionTimeline, { emotionTable: empty, observer })).toBe(run(1, 60, dosesOnly))
    expect(events).toEqual([])
  })
})
