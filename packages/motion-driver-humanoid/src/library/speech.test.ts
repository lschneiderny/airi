import type { LibraryBone, MotionLibrary, Quat } from '@proj-airi/motion-library'

import type { LibraryEvent, LibraryIntent, LibraryPerformer, LibraryPerformerFrame, LibrarySpeech } from './performer'

import { IDENTITY, loadMotionLibrary } from '@proj-airi/motion-library'
import { beforeAll, describe, expect, it } from 'vitest'

import { createLibraryPerformer } from './performer'

let library: MotionLibrary

beforeAll(async () => {
  library = await loadMotionLibrary()
})

const DT = 1 / 60
const START = { x: 0, z: 0, yaw: 0, restPhase: 0 }

/** Stresses at absolute performer seconds, sent from `from` on as one speech seq. */
interface Delivery { from: number, seq: number, accents: { at: number, strength: number }[] }

function speechAt(time: number, deliveries: readonly Delivery[], until: number): LibrarySpeech | null {
  if (time > until)
    return null
  const current = deliveries.filter(delivery => delivery.from <= time + 1e-9).at(-1)
  if (!current)
    return null
  // Each seq's stresses are relative to the frame that first carries it, so they are measured from its delivery frame.
  const sent = Math.ceil(current.from / DT - 1e-9) * DT
  return { seq: current.seq, accents: current.accents.map(accent => ({ in: accent.at - sent, strength: accent.strength })) }
}

function run(seconds: number, deliveries: readonly Delivery[], options: { until?: number, onFrame?: (performer: LibraryPerformer, time: number) => Partial<LibraryIntent> } = {}) {
  const performer = createLibraryPerformer({ library, seed: 1, start: START })
  const frames: LibraryPerformerFrame[] = []
  for (let index = 1; index <= Math.round(seconds / DT); index++) {
    const time = index * DT
    const extra = options.onFrame?.(performer, time) ?? {}
    frames.push(performer.step(DT, { goal: null, act: null, look: null, speech: speechAt(time, deliveries, options.until ?? Infinity), ...extra }))
  }
  return frames
}

function events<K extends LibraryEvent['kind']>(frames: LibraryPerformerFrame[], kind: K): Extract<LibraryEvent, { kind: K }>[] {
  return frames.flatMap(frame => frame.events.filter((event): event is Extract<LibraryEvent, { kind: K }> => event.kind === kind))
}

/** The performer time at which each beat played its stroke, from the frames' act clock. */
function strokes(frames: LibraryPerformerFrame[]): number[] {
  const out: number[] = []
  for (let i = 1; i < frames.length; i++) {
    const act = frames[i]!.act
    const before = frames[i - 1]!.act
    if (!act?.id.startsWith('beat-'))
      continue
    const stroke = library.tracks.get(act.id)!.accents![0]!
    const prior = before?.id === act.id ? before.time : -Infinity
    if (prior < stroke && act.time >= stroke) {
      // Interpolate within the frame for the moment the clock crossed the stroke.
      const fraction = Number.isFinite(prior) ? (stroke - prior) / (act.time - prior) : 1
      out.push(frames[i - 1]!.time + fraction * DT)
    }
  }
  return out
}

function angle(a: Quat, b: Quat): number {
  return 2 * Math.acos(Math.min(1, Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]))) * 180 / Math.PI
}

const PHRASES = [
  { at: 1.2, strength: 0.8 },
  { at: 2.1, strength: 0.6 },
  { at: 3.3, strength: 0.95 },
]

describe('library speech beats', () => {
  it('lands each beat\'s stroke on its stress', () => {
    const frames = run(5, [{ from: 0.2, seq: 1, accents: PHRASES }])
    expect(events(frames, 'beat-choice').map(event => event.accent)).toEqual(PHRASES.map(phrase => expect.closeTo(phrase.at, 3)))
    expect(events(frames, 'beat-dropped')).toEqual([])
    const landed = strokes(frames)
    expect(landed).toHaveLength(3)
    landed.forEach((at, index) => expect(Math.abs(at - PHRASES[index]!.at)).toBeLessThanOrEqual(DT))
    // The strongest stress takes both hands.
    expect(events(frames, 'beat-choice').at(-1)!.chosen).toBe('beat-offer')
  })

  it('moves the weight before the hand: the hips lead the ribs, and the ribs the hand', () => {
    const frames = run(2.2, [{ from: 0.2, seq: 1, accents: [{ at: 1.2, strength: 0.7 }] }])
    const begin = frames.findIndex(frame => frame.act?.id.startsWith('beat-'))
    const side = frames[begin]!.act!.id.endsWith('left') ? 'left' : 'right'
    const at = (bone: LibraryBone) => {
      const base = frames[begin - 1]!.pose.rotations[bone] ?? IDENTITY
      const turns = frames.map(frame => angle(base, frame.pose.rotations[bone] ?? IDENTITY))
      const peak = Math.max(...turns.slice(begin))
      return frames[turns.findIndex((turn, index) => index >= begin && turn >= peak * 0.3)]!.time
    }
    const hips = at('hips')
    const chest = at('chest')
    const hand = at(`${side}LowerArm`)
    expect(hips).toBeLessThan(chest)
    expect(chest).toBeLessThan(hand)
    expect(hand).toBeLessThan(1.2)
  })

  it('retimes a preparing beat to a stress that moved, and drops one that went away', () => {
    const moved = run(2.5, [
      { from: 0.2, seq: 1, accents: [{ at: 1.2, strength: 0.7 }] },
      { from: 0.95, seq: 2, accents: [{ at: 1.32, strength: 0.7 }] },
    ])
    expect(events(moved, 'beat-retimed')).toHaveLength(1)
    expect(Math.abs(strokes(moved)[0]! - 1.32)).toBeLessThanOrEqual(DT)

    const gone = run(2.5, [
      { from: 0.2, seq: 1, accents: [{ at: 1.2, strength: 0.7 }] },
      { from: 0.95, seq: 2, accents: [] },
    ])
    expect(events(gone, 'beat-dropped').map(event => event.reason)).toEqual(['changed'])
    expect(strokes(gone)).toEqual([])
    // It eases out from where it was: no bone jumps.
    const weights = gone.filter(frame => frame.time > 0.95).map(frame => frame.act?.weight ?? 0)
    expect(weights.every((weight, index) => index === 0 || weight <= weights[index - 1]! + 1e-9)).toBe(true)
  })

  it('starts a beat partway for a stress with little warning, skips one with none, and skips a missed one', () => {
    const late = run(1.5, [{ from: 0.5, seq: 1, accents: [{ at: 0.65, strength: 0.7 }] }])
    const choice = events(late, 'beat-choice')
    expect(choice).toHaveLength(1)
    expect(choice[0]!.skipped).toBeGreaterThan(0)
    expect(Math.abs(strokes(late)[0]! - 0.65)).toBeLessThanOrEqual(DT)

    const none = run(1.5, [{ from: 0.5, seq: 1, accents: [{ at: 0.53, strength: 0.7 }] }])
    expect(events(none, 'beat-dropped').map(event => event.reason)).toEqual(['late'])
    expect(events(none, 'beat-choice')).toEqual([])

    const missed = run(1.5, [{ from: 0.5, seq: 1, accents: [{ at: 0.3, strength: 0.7 }, { at: 1.2, strength: 0.7 }] }])
    expect(events(missed, 'beat-choice').map(event => event.accent)).toEqual([expect.closeTo(1.2, 3)])
  })

  it('cancels from the current pose, and lets a finished turn\'s beat complete', () => {
    const cancelled = run(2.5, [{ from: 0.2, seq: 1, accents: PHRASES }], {
      onFrame: (performer, time) => {
        if (Math.abs(time - 1) < DT / 2)
          performer.cancelSpeech()
        return {}
      },
      until: 1,
    })
    expect(events(cancelled, 'beat-dropped').every(event => event.reason === 'cancelled')).toBe(true)
    expect(events(cancelled, 'beat-dropped')).toHaveLength(3)
    expect(strokes(cancelled)).toEqual([])
    expect(cancelled.at(-1)!.act).toBeNull()

    // Speech that ends after the first stroke: the later stresses get nothing and the first beat recovers in full.
    const ended = run(3, [{ from: 0.2, seq: 1, accents: PHRASES }], { until: 1.3 })
    expect(strokes(ended)).toHaveLength(1)
    expect(events(ended, 'beat-dropped')).toEqual([])
    expect(ended.at(-1)!.act).toBeNull()
  })

  it('eases a beat cancelled while it prepares out of where it is, never on into its stroke', () => {
    const ARMS: LibraryBone[] = ['leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand']
    const whole = run(1.6, [{ from: 0.2, seq: 1, accents: PHRASES }])
    const strokeAt = strokes(whole)[0]!
    const stroke = whole.find(frame => frame.time >= strokeAt)!.pose.rotations
    const fromStroke = (frame: LibraryPerformerFrame) => Math.max(...ARMS.map(bone => angle(frame.pose.rotations[bone] ?? IDENTITY, stroke[bone] ?? IDENTITY)))
    const cancelAt = strokeAt - 0.15
    const cancelled = run(1.6, [{ from: 0.2, seq: 1, accents: PHRASES }], {
      onFrame: (performer, time) => {
        if (Math.abs(time - cancelAt) < DT / 2)
          performer.cancelSpeech()
        return {}
      },
      until: cancelAt,
    })
    const atCancel = fromStroke(cancelled.find(frame => frame.time >= cancelAt)!)
    const after = cancelled.filter(frame => frame.time > cancelAt).map(fromStroke)
    // The arms, measured by the bone furthest from its stroke pose, come no closer to that pose than when speech stopped.
    expect(Math.min(...after)).toBeGreaterThanOrEqual(atCancel - 0.5)
  })

  it('only lowers the weight of a beat cancelled while it prepares partway', () => {
    // A stress 0.15 s after it is heard starts its beat partway, eased in; cancel before the ease is done.
    const take = (cancelAt: number) => run(1.2, [{ from: 0.5, seq: 1, accents: [{ at: 0.65, strength: 0.7 }] }], {
      onFrame: (performer, time) => {
        if (Math.abs(time - cancelAt) < DT / 2)
          performer.cancelSpeech()
        return {}
      },
      until: cancelAt,
    })
    for (const cancelAt of [0.55, 0.6]) {
      const frames = take(cancelAt)
      expect(events(frames, 'beat-choice')[0]!.skipped).toBeGreaterThan(0)
      const owned = frames.filter(frame => frame.time >= cancelAt).map(frame => 1 - Math.min(frame.pose.armRest!.left, frame.pose.armRest!.right))
      expect(owned[0]).toBeGreaterThan(0)
      owned.slice(1).forEach((weight, i) => expect(weight).toBeLessThanOrEqual(owned[i]! + 1e-9))
      expect(owned.at(-1)).toBe(0)
    }
  })

  it('eases out the beat it cancels and the one that beat took over from, each from where it is', () => {
    // The right hand's beat has just taken over from the left's, still recovering, when speech stops.
    const ARMS: LibraryBone[] = ['leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand']
    const cancelAt = 1.45
    const frames = run(1.9, [{ from: 0.2, seq: 1, accents: [{ at: 1.2, strength: 0.8 }, { at: 1.81, strength: 0.7 }] }], {
      onFrame: (performer, time) => {
        if (Math.abs(time - cancelAt) < DT / 2)
          performer.cancelSpeech()
        return {}
      },
      until: cancelAt,
    })
    expect(events(frames, 'beat-choice')).toHaveLength(2)
    const after = frames.filter(frame => frame.time >= cancelAt - 1e-9)
    for (const side of ['left', 'right'] as const) {
      const owned = after.map(frame => 1 - frame.pose.armRest![side])
      owned.slice(1).forEach((weight, i) => expect(weight).toBeLessThanOrEqual(owned[i]! + 1e-9))
    }
    // No arm bone jumps: the older beat is not cut off when the newer one starts to fade (it jumped 68 degrees).
    for (let i = 1; i < after.length; i++) {
      const step = Math.max(...ARMS.map(bone => angle(after[i]!.pose.rotations[bone] ?? IDENTITY, after[i - 1]!.pose.rotations[bone] ?? IDENTITY)))
      expect(step).toBeLessThan(10)
    }
  })

  it('turns her head into a walk from where a beat left it when the next beat takes over', () => {
    // A goal to her side leads her head round while the first beat holds it (issue 647).
    const goal = { x: 4, z: 0, urgency: 0.6 }
    const onWay = (_: LibraryPerformer, time: number) => time < 1 ? {} : { goal }
    const steps = (frames: LibraryPerformerFrame[]) => frames.slice(1).map((frame, i) => angle(frame.pose.rotations.head ?? IDENTITY, frames[i]!.pose.rotations.head ?? IDENTITY))
    const ordinary = Math.max(...steps(run(2.5, [], { onFrame: onWay })))
    const frames = run(2.5, [{ from: 1, seq: 1, accents: [{ at: 1.42, strength: 0.7 }, { at: 2.05, strength: 0.7 }] }], { onFrame: onWay })
    const next = events(frames, 'beat-choice')[1]!.time
    expect(frames.findLast(frame => frame.time < next)!.act!.weight).toBeGreaterThan(0.1)
    expect(Math.max(...steps(frames.filter(frame => Math.abs(frame.time - next) < 0.05)))).toBeLessThanOrEqual(ordinary)
  })

  it('asks for only the preparation a beat lacks, and none it cannot use', () => {
    const performer = createLibraryPerformer({ library, seed: 1, start: START })
    performer.step(DT, { goal: null, act: null })
    const full = performer.speechLead([{ in: 0.1, strength: 0.7 }], 0.15)
    expect(full).toBeCloseTo(0.4 - 0.1, 6)
    expect(performer.speechLead([{ in: 0.6, strength: 0.7 }], 0.15)).toBe(0)
    expect(performer.speechLead([{ in: 0.1, strength: 0.1 }], 0.15)).toBe(0)
    // A weak opening stress gets no beat, so the lead-in prepares the next stress that does, or none when it fits.
    expect(performer.speechLead([{ in: 0.05, strength: 0.1 }, { in: 0.15, strength: 0.7 }], 0.15)).toBeCloseTo(0.4 - 0.15, 6)
    expect(performer.speechLead([{ in: 0.05, strength: 0.1 }, { in: 0.6, strength: 0.7 }], 0.15)).toBe(0)
    // While a wave holds the arm, no beat could play, so speech waits for nothing.
    performer.step(DT, { goal: null, act: { seq: 1, kind: 'wave', target: [-2, 1.5, 3] } })
    performer.step(DT, { goal: null, act: { seq: 1, kind: 'wave', target: [-2, 1.5, 3] } })
    expect(performer.speechLead([{ in: 0.1, strength: 0.7 }], 0.15)).toBe(0)
  })

  it('replays the same beats from the same seed and stresses', () => {
    const a = run(4, [{ from: 0.2, seq: 1, accents: PHRASES }])
    const b = run(4, [{ from: 0.2, seq: 1, accents: PHRASES }])
    expect(a.map(frame => frame.pose.rotations)).toEqual(b.map(frame => frame.pose.rotations))
  })
})
