import type { MotionTraceEvent } from '@proj-airi/motion-driver-humanoid/motion-trace'

import { expect, it } from 'vitest'

import { supportTimeline, TimelineRefusal } from './timeline'

const columns = ['t_ms', 'mode', 'feetMaxError', 'skateContact', 'feetErrorL', 'feetErrorR']

it('measures a landing and its contact skate on the scored clock', () => {
  // Ten frames at 10 Hz after a 2 s warm-up: the right foot lifts at scored 0.1, lands at 0.4, the left lifts at 0.7.
  const events: MotionTraceEvent[] = [
    { t: 2.1, kind: 'gait', gait: 'liftOff', foot: 'right' },
    { t: 2.3, kind: 'goal', x: 1, urgency: 0.6 },
    { t: 2.4, kind: 'gait', gait: 'heelStrike', foot: 'right' },
    { t: 2.7, kind: 'gait', gait: 'liftOff', foot: 'left' },
  ]
  const error = [0, 0, 0.01, 0.05, 0.08, 0, 0, 0, 0, 0]
  const skate = [0, 0, 0, 0, 0, 0.06, 0.02, 0.5, 0, 0]
  const rows = error.map((e, i) => [i * 100, 'walking', e, skate[i], i === 3 ? 0.09 : 0, e])
  const timeline = supportTimeline({ hz: 10, scoredFrom: 2, events }, { columns, rows }, { from: 0, to: 1 })

  expect(timeline.events.map(event => event.t)).toEqual([0.1, 0.3, 0.4, 0.7].map(t => expect.closeTo(t, 9)))
  expect(timeline.supports).toEqual([{
    t: expect.closeTo(0.4, 9),
    traceT: 2.4,
    foot: 'right',
    liftOff: expect.closeTo(0.7, 9),
    // The landing foot's own error, not the other foot's larger one.
    landingError: { t: 0.4, value: 0.08 },
    landingMaxError: { t: 0.4, value: 0.08 },
    // Skate stops at the frame before the other foot lifts.
    skateContact: { peak: 0.06, peakAt: 0.5, sum: expect.closeTo(0.08, 9) },
  }])
})

it('refuses a series without the foot columns', () => {
  expect(() => supportTimeline({ hz: 60, scoredFrom: 0, events: [] }, { columns: ['t_ms'], rows: [] }, { from: 0, to: 1 })).toThrow(TimelineRefusal)
})
