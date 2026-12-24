import type { LibraryTrialCue, LibraryTrialFrame } from '@proj-airi/motion-driver-humanoid/library'
import type { Quat, Vec3 } from '@proj-airi/motion-library'

import type { SpeechFrame } from './summaries'

import { describe, expect, it } from 'vitest'

import { summarizeAttention, summarizeSpeech } from './summaries'

/** Scene seconds of 31 frames 0.1 s apart. */
const TIMES = Array.from({ length: 31 }, (_, index) => index / 10)

function within(time: number, [from, to]: readonly [number, number]): boolean {
  return time >= from - 1e-9 && time <= to + 1e-9
}

describe('summarizeAttention', () => {
  type AttentionFrame = Parameters<typeof summarizeAttention>[1][number]
  // A look from scene second 1 to 2. The eyes turn 30 degrees to her left at 1.2 s, the head 10 degrees at 1.5 s.
  const look: LibraryTrialCue = { at: 2, kind: 'look', target: [1, 1.5, -3], until: 3 }
  const radians = (degrees: number) => degrees * Math.PI / 180
  const frames: AttentionFrame[] = TIMES.map(time => ({
    time,
    attention: {
      eyes: { yaw: time >= 1.2 && time <= 2 ? radians(-30) : 0, pitch: 0 },
      head: { yaw: time >= 1.5 && time <= 2 ? radians(-10) : 0, pitch: 0 },
      looking: true,
      returning: within(time, [1.7, 1.7]),
      leading: false,
    },
    root: [time, 0.9, 0],
    contacts: 'flat1/-',
  }))

  it('times the eyes, then the head, turning toward a look and their largest turn', () => {
    expect(summarizeAttention([look], frames, null)).toEqual({
      looks: [{ at: 1, until: 2, eyesOnset: 0.2, headOnset: 0.5, peakGazeDeg: 40, peakHeadDeg: 10, returnedForStep: true }],
      routeDeviation: null,
      footingChanges: null,
    })
  })

  it('measures how far the route and the planted feet moved from the scene without its looks', () => {
    const without = frames.map((frame, index) => ({
      root: (index === 15 ? [frame.root[0], 0.9, 0.03] : frame.root) as Vec3,
      contacts: index === 16 || index === 17 ? 'heel2/-' : frame.contacts,
    }))
    const summary = summarizeAttention([look], frames, without)

    expect(summary.routeDeviation).toBeCloseTo(0.03, 9)
    expect(summary.footingChanges).toBe(2)
  })
})

describe('summarizeSpeech', () => {
  // Each beat track strokes at its first accent, seconds of the track's own clock.
  const library = { tracks: new Map([['beat-right', { accents: [0.45] }], ['beat-left', { accents: [0.7] }]]) }
  const turned = (radians: number): Quat => [0, Math.sin(radians / 2), 0, Math.cos(radians / 2)]
  // A half-radian turn held over a span of scene seconds.
  const hold = (from: number, to: number) => (time: number) => within(time, [from, to]) ? 0.5 : 0
  const turns: Record<'hips' | 'chest' | 'rightLowerArm' | 'leftLowerArm', (time: number) => number> = {
    // For the right beat the hips wind up over half a second, so their lead is read where they pass 30% of that turn.
    hips: time => within(time, [0.5, 1.2]) ? Math.min(0.5, time - 0.5) : hold(1.8, 2.4)(time),
    chest: time => hold(0.8, 1.2)(time) || hold(1.9, 2.4)(time),
    rightLowerArm: hold(0.9, 1.2),
    leftLowerArm: hold(1.6, 2.4),
  }
  // The right beat plays from 0.5 s to 1.2 s, the left one from 1.5 s to 2.4 s.
  const acts: { id: string, span: [number, number] }[] = [{ id: 'beat-right', span: [0.5, 1.2] }, { id: 'beat-left', span: [1.5, 2.4] }]
  const frames: SpeechFrame[] = TIMES.map((time) => {
    const act = acts.find(candidate => within(time, candidate.span))
    return {
      time,
      act: act ? { id: act.id, time: time - act.span[0], weight: 1, groups: [] } : null,
      rotations: Object.fromEntries(Object.entries(turns).map(([bone, radians]) => [bone, turned(radians(time))])),
      lead: within(time, [0.3, 0.3]) ? 0.12 : null,
      speaking: time >= 0.4 - 1e-9,
    }
  })
  // Event times are scene seconds; their accents are trial seconds, one warm-up second later.
  const events: LibraryTrialFrame['events'] = [
    { kind: 'beat-choice', time: 0.5, accent: 2, strength: 0.8, chosen: 'beat-right', skipped: 0, candidates: [] },
    { kind: 'beat-choice', time: 1.5, accent: 3, strength: 0.6, chosen: 'beat-left', skipped: 0, candidates: [] },
    { kind: 'beat-choice', time: 1.6, accent: 4, strength: 0.5, chosen: 'beat-right', skipped: 0, candidates: [] },
    { kind: 'beat-retimed', time: 1.7, id: 'beat-left', from: 3, accent: 3.2, tempo: 0.9 },
    { kind: 'beat-dropped', time: 1.9, accent: 4, reason: 'changed' },
  ]
  const cues: LibraryTrialCue[] = [{ at: 2.55, kind: 'stop-speech' }]

  it('reads each beat\'s stroke, the leads of the hips, ribs and hand, a moved stress and a withdrawn beat', () => {
    expect(summarizeSpeech('retimed', library, frames, events, cues)).toEqual({
      variant: 'retimed',
      lead: 0.12,
      onset: 0.4,
      beats: [
        // The stroke falls halfway between the frames at 0.9 s and 1 s.
        { accent: 1, strength: 0.8, chosen: 'beat-right', skipped: 0, stroke: 0.95, retimedTo: null, offset: -0.05, hipsLeadMs: 250, ribsLeadMs: 150, handLeadMs: 50, fresh: true, withdrawn: false, order: 'hips, ribs, hand' },
        { accent: 2, strength: 0.6, chosen: 'beat-left', skipped: 0, stroke: 2.2, retimedTo: 2.2, offset: 0, hipsLeadMs: 400, ribsLeadMs: 300, handLeadMs: 600, fresh: true, withdrawn: false, order: 'out of order' },
        // 0.6 s after the right hand's last stress, so that hand is not yet back at rest.
        { accent: 3, strength: 0.5, chosen: 'beat-right', skipped: 0, stroke: null, retimedTo: null, offset: null, hipsLeadMs: null, ribsLeadMs: null, handLeadMs: null, fresh: false, withdrawn: true, order: 'out of order' },
      ],
      retimed: [{ time: 1.7, from: 2, accent: 2.2, tempo: 0.9 }],
      dropped: [{ time: 1.9, accent: 3, reason: 'changed' }],
      afterStop: 1,
    })
  })
})
