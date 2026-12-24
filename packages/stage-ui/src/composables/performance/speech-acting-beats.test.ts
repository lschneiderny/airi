import type { LibraryPerformerFrame, LibrarySpeech } from '@proj-airi/motion-driver-humanoid/library'

import { createLibraryPerformer } from '@proj-airi/motion-driver-humanoid/library'
import { beforeAll, describe, expect, it } from 'vitest'

import { loadMotionLibrary } from '../../../../motion-library/src'
import { SpeechActing } from './speech-acting'

const RATE = 16000
const LEAD_MS = 150

let library: Awaited<ReturnType<typeof loadMotionLibrary>>

beforeAll(async () => {
  library = await loadMotionLibrary()
})

/** Loud 160 ms syllables at `at` milliseconds, the first the loudest, in `ms` of quiet audio. */
function syllables(ms: number, at: number[]): Float32Array {
  const samples = new Float32Array(ms * RATE / 1000)
  at.forEach((start, index) => {
    for (let i = 0; i < 0.16 * RATE; i++)
      samples[start * RATE / 1000 + i] = (index ? 0.35 : 0.6) * Math.sin(2 * Math.PI * 220 * i / RATE)
  })
  return samples
}

/** Something the playback tells speech acting at `wallMs`. */
interface Step { wallMs: number, run: (acting: SpeechActing) => void }
/** A busy machine holds the playback clock for `ms` from `wallMs` on; it runs with the wall clock otherwise. */
interface Stall { wallMs: number, ms: number }

const NONE: Stall = { wallMs: 0, ms: 0 }

function playbackAt(wallMs: number, stall: Stall): number {
  return wallMs - Math.min(stall.ms, Math.max(0, wallMs - stall.wallMs))
}
/** The wall time at which the playback clock reaches `playbackMs`. */
function wallAt(playbackMs: number, stall: Stall): number {
  return playbackMs <= stall.wallMs ? playbackMs : playbackMs + stall.ms
}

/** The turn's first clip opens on a stress, which is scheduled for `LEAD_MS`. */
const opening: Step = {
  wallMs: 0,
  run: acting => expect(acting.ready('one', { samples: syllables(300, [0]), sampleRate: RATE, offsetMs: 0, playableAtMs: 0, first: true, opening: true })).toBe(LEAD_MS),
}
/** The next streamed block of the first clip, with a syllable of its own. */
function block(wallMs: number): Step {
  return { wallMs, run: acting => acting.ready('one', { samples: syllables(300, [150]), sampleRate: RATE, offsetMs: 300, playableAtMs: LEAD_MS + 300, first: false, opening: false }) }
}
/** A later sentence of a buffered turn that opens on a stress, scheduled for `atMs`. */
function sentence(wallMs: number, atMs = LEAD_MS + 900): Step {
  return { wallMs, run: acting => acting.ready(`at ${atMs}`, { samples: syllables(900, [0]), sampleRate: RATE, offsetMs: 0, playableAtMs: atMs, first: true, opening: false }) }
}
/** The first clip's opening sample is announced as audible, a few milliseconds after it became so. */
function started(wallMs: number): Step {
  return { wallMs, run: acting => acting.started('one', LEAD_MS) }
}

/** The beats one turn starts and the wall times of its strokes: speech acting on the playback clock, the body on frames `frameMs` apart (cycled). */
function play(steps: Step[], frameMs: number[], stall: Stall, untilMs: number): { beats: number, landed: number[] } {
  const performer = createLibraryPerformer({ library, seed: 1, start: { x: 0, z: 0, yaw: 0, restPhase: 0 } })
  let wallMs = -5
  let toldMs = 0
  let speech: LibrarySpeech | null = null
  let seq = 0
  const acting = new SpeechActing({
    nowMs: () => playbackAt(toldMs, stall),
    allowanceMs: LEAD_MS,
    body: () => ({
      speechLead: performer.speechLead,
      speak: stresses => speech = stresses && { seq: ++seq, accents: stresses },
      cancelSpeech: performer.cancelSpeech,
    }),
  })
  const waiting = [...steps]
  const landed: number[] = []
  let beats = 0
  let before: LibraryPerformerFrame['act'] = null
  for (let index = 0; wallMs < untilMs; index++) {
    const step = frameMs[index % frameMs.length]!
    wallMs += step
    while (waiting[0] && waiting[0].wallMs <= wallMs) {
      const next = waiting.shift()!
      toldMs = next.wallMs
      next.run(acting)
    }
    const { act, events } = performer.step(step / 1000, { goal: null, act: null, speech })
    beats += events.filter(event => event.kind === 'beat-choice').length
    const stroke = act ? library.tracks.get(act.id)!.accents![0]! : Infinity
    if (act && before?.id === act.id && before.time < stroke && act.time >= stroke)
      landed.push(wallMs - step * (act.time - stroke) / (act.time - before.time))
    before = act
  }
  return { beats, landed }
}

const EVEN = [1000 / 60]
const UNEVEN = [11, 27, 17, 34, 9, 22]
const SLOW = [47, 50, 46, 49]
/** From -5 ms, frames at 0, 49, 89, 128 and 167 ms: a delivery at 1 ms is heard 48 ms late. */
const LATE = [5, 49, 40, 39, 39]

// Issue 645. The body hears a delivery on its next frame, so its clock trails the playback by up to a frame, and a busy
// machine holds the playback clock back against the frames.
describe('speech beats against the playback clock', () => {
  it.each<[string, Step[], number[], Stall]>([
    ['its start is announced after its stress sounded', [opening, started(151)], UNEVEN, NONE],
    ['its start is announced after the next sentence retimed it', [opening, sentence(12), started(154)], EVEN, NONE],
    ['it is heard almost a frame late and announced after its stress sounded', [{ ...opening, wallMs: 1 }, started(152)], LATE, NONE],
    ['a streamed block arrives just after its stress', [opening, block(155)], SLOW, NONE],
    ['a streamed block arrives just before its stress', [opening, block(149)], SLOW, NONE],
    ['the next sentence arrives just after its stress', [opening, sentence(152)], SLOW, NONE],
    ['a streamed block arrives after a stall', [opening, block(110), started(204)], EVEN, { wallMs: 50, ms: 50 }],
    ['the next sentence arrives after a stall', [opening, sentence(90), started(204)], UNEVEN, { wallMs: 40, ms: 50 }],
  ])('strokes the opening stress once, as it sounds, when %s', (_name, steps, frameMs, stall) => {
    const onsetMs = wallAt(LEAD_MS, stall)
    const { beats, landed } = play(steps, frameMs, stall, onsetMs + 60)
    expect(beats).toBe(1)
    expect(landed).toHaveLength(1)
    // The body may be a frame late, and its beat may miss the stress it heard of by 50 ms.
    expect(landed[0]! - onsetMs).toBeGreaterThanOrEqual(-50)
    expect(landed[0]! - onsetMs).toBeLessThanOrEqual(Math.max(...frameMs))
  })

  it.each<[string, Step[], number[], Stall, number]>([
    ['a stall moves it while its beat prepares', [opening, sentence(20), started(151), sentence(990, 1950)], EVEN, { wallMs: 640, ms: 350 }, 1050],
    ['a stall moves it by 700 ms just before its stroke', [opening, sentence(20, 1200), sentence(1190, 2400)], [10], { wallMs: 490, ms: 700 }, 1200],
    ['the next clip opens on another stress 90 ms after it', [opening, sentence(51, 1200), sentence(1203, 1290)], UNEVEN, NONE, 1200],
  ])('strokes a later stress once, where it sounds, when %s', (_name, steps, frameMs, stall, stressMs) => {
    const onsetMs = wallAt(stressMs, stall)
    const later = play(steps, frameMs, stall, onsetMs + 250).landed.filter(at => at > 500)
    expect(later).toHaveLength(1)
    expect(Math.abs(later[0]! - onsetMs)).toBeLessThanOrEqual(Math.max(...frameMs))
  })
})
