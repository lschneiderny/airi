import type { MotionTraceEvent, MotionTraceV1 } from '@proj-airi/motion-driver-humanoid/motion-trace'

import * as v from 'valibot'

export const PerFrameSeriesSchema = v.object({
  columns: v.array(v.string()),
  rows: v.array(v.array(v.union([v.number(), v.string()]))),
})

export type PerFrameSeries = v.InferOutput<typeof PerFrameSeriesSchema>

type Foot = 'left' | 'right'

/** A summary whose per-frame series cannot place the feet. */
export class TimelineRefusal extends Error {}

/** One heel strike and what the feet did from it to the other foot's lift-off, on the scored clock. */
export interface SupportChange {
  /** Scored seconds of the strike. */
  t: number
  /** The same moment on the trace clock, for `lab:motion3d frames` and `clip` windows. */
  traceT: number
  foot: Foot
  /** Scored seconds of the other foot's next lift-off; null when the run ends first. */
  liftOff: number | null
  /** The striking foot's largest error from its own lift-off to the strike, model units. Null without per-foot columns. */
  landingError: { t: number, value: number } | null
  /** The largest error of either foot over the same swing. */
  landingMaxError: { t: number, value: number }
  /** Contact-point skate from the strike to the frame before the other foot's lift-off: peak per frame and total. */
  skateContact: { peak: number, peakAt: number, sum: number }
}

export interface SupportTimeline {
  scoredFrom: number
  /** Every event inside the window, its time moved onto the scored clock. */
  events: MotionTraceEvent[]
  supports: SupportChange[]
}

/**
 * Lays a run's trace events and its per-frame foot series on one clock: scored seconds, which start at zero after the
 * warm-up. Trace events carry the trace clock (warm-up included); `perFrameSeries` row `i` is scored frame `i`.
 */
export function supportTimeline(trace: Pick<MotionTraceV1, 'hz' | 'scoredFrom' | 'events'>, series: PerFrameSeries, window: { from: number, to: number }): SupportTimeline {
  const column = (name: string) => series.columns.indexOf(name)
  const value = (row: number, index: number) => {
    const cell = series.rows[row]?.[index]
    return typeof cell === 'number' ? cell : 0
  }
  const [error, errorL, errorR, skate] = ['feetMaxError', 'feetErrorL', 'feetErrorR', 'skateContact'].map(column)
  if (error < 0 || skate < 0)
    throw new TimelineRefusal('perFrameSeries needs the columns feetMaxError and skateContact')
  const frame = (scored: number) => Math.round(scored * trace.hz)
  const scored = trace.events.map(event => ({ ...event, t: event.t - trace.scoredFrom }))
  const gait = scored.flatMap(event => event.kind === 'gait' ? [event] : [])
  const peak = (from: number, to: number, index: number) => {
    let best = { t: from / trace.hz, value: 0 }
    for (let row = Math.max(0, from); row <= to && row < series.rows.length; row++) {
      if (value(row, index) > best.value)
        best = { t: row / trace.hz, value: value(row, index) }
    }
    return best
  }

  const supports: SupportChange[] = []
  for (const strike of gait) {
    if (strike.gait !== 'heelStrike' || strike.t < window.from || strike.t > window.to)
      continue
    const other: Foot = strike.foot === 'left' ? 'right' : 'left'
    const lift = gait.find(event => event.gait === 'liftOff' && event.foot === other && event.t > strike.t)
    const swing = gait.findLast(event => event.gait === 'liftOff' && event.foot === strike.foot && event.t < strike.t)
    const from = frame(swing?.t ?? strike.t)
    const own = strike.foot === 'left' ? errorL : errorR
    const contact = { peak: 0, peakAt: strike.t, sum: 0 }
    for (let row = frame(strike.t); row < (lift ? frame(lift.t) : series.rows.length) && row < series.rows.length; row++) {
      contact.sum += value(row, skate)
      if (value(row, skate) > contact.peak) {
        contact.peak = value(row, skate)
        contact.peakAt = row / trace.hz
      }
    }
    supports.push({
      t: strike.t,
      traceT: strike.t + trace.scoredFrom,
      foot: strike.foot,
      liftOff: lift?.t ?? null,
      landingError: own < 0 ? null : peak(from, frame(strike.t), own),
      landingMaxError: peak(from, frame(strike.t), error),
      skateContact: contact,
    })
  }
  return { scoredFrom: trace.scoredFrom, events: scored.filter(event => event.t >= window.from && event.t <= window.to), supports }
}
