import type { ReversalReading } from './reversal'

import { ARRIVE_TOLERANCE } from '@proj-airi/motion-driver-humanoid/library'
import { MAX_ROOT_SPEED } from '@proj-airi/motion-library'

import { strideTowardOldGoal } from './reversal'
import { HZ } from './scene'

/** A planted pivot of the final body further than this from its anchor, across or up, fails the trial. Leg lengths. */
export const CONTACT_LIMIT = 0.01
/** A leg falling this far short of its anchor fails the trial. Leg lengths. */
export const REACH_LIMIT = 0.01
/** The app's `SPEECH_LEAD_LIMIT_MS`, seconds. */
export const SPEECH_LEAD_LIMIT = 0.15

export interface TrialCheck {
  name: string
  value: number
  limit: number
  pass: boolean
}

/** The parts of a trial's summary that its checks read. */
export interface TrialSummary {
  bodies: readonly {
    format: string
    contact: { maxDrift: number, maxHeight: number }
    maxReachError: number
    root: { maxSpeed: number }
    arrivalError: number
    acting: { frames: number, frontMargin: number, profileMargin: number }
    viewer: { frames: number, faceMargin: number }
  }[]
  attention: { looks: readonly { eyesOnset: number | null, headOnset: number | null }[], routeDeviation: number | null, footingChanges: number | null }
  speech: { lead: number | null, beats: readonly { withdrawn: boolean, offset: number | null, fresh: boolean, order: string }[], afterStop: number } | null
  reversal: { frame: number, delivered: number | null, bodies: readonly (ReversalReading & { format: string })[] } | null
}

/**
 * The trial's pass limits, in order: each body's contact, reach, root speed, arrival and arm clearance, then the
 * glances, the speech beats and the reversal when the scene has them. A check passes on its unrounded value, which it
 * reports rounded to four places.
 */
export function judgeTrial(summary: TrialSummary): TrialCheck[] {
  return [
    ...summary.bodies.flatMap(body => [
      { name: `${body.format} contact drift`, value: body.contact.maxDrift, limit: CONTACT_LIMIT },
      { name: `${body.format} contact height`, value: body.contact.maxHeight, limit: CONTACT_LIMIT },
      { name: `${body.format} reach error`, value: body.maxReachError, limit: REACH_LIMIT },
      { name: `${body.format} root speed`, value: body.root.maxSpeed, limit: MAX_ROOT_SPEED },
      { name: `${body.format} arrival error`, value: body.arrivalError, limit: ARRIVE_TOLERANCE },
      // A raised forearm and hand stay outside the head's silhouette, front on and in profile; leg lengths of margin.
      ...(body.acting.frames > 0
        ? [
            { name: `${body.format} forearm inside head front on`, value: Math.max(0, -body.acting.frontMargin), limit: 0 },
            { name: `${body.format} forearm inside head in profile`, value: Math.max(0, -body.acting.profileMargin), limit: 0 },
          ]
        : []),
      // The person she waves to sees her face: the waving forearm and hand stay outside it along their line of sight.
      ...(body.viewer.frames > 0 ? [{ name: `${body.format} waving hand over the face seen by the person waved to`, value: Math.max(0, -body.viewer.faceMargin), limit: 0 }] : []),
    ]),
    ...(summary.attention.routeDeviation !== null
      ? [
          { name: 'route changed by a glance', value: summary.attention.routeDeviation, limit: 1e-9 },
          { name: 'footing changed by a glance', value: summary.attention.footingChanges ?? 0, limit: 0 },
          { name: 'head turned before the eyes', value: summary.attention.looks.filter(look => look.eyesOnset === null || (look.headOnset !== null && look.headOnset <= look.eyesOnset)).length, limit: 0 },
        ]
      : []),
    ...(summary.speech
      ? [
          { name: 'speech lead-in over the limit', value: Math.max(0, (summary.speech.lead ?? 0) - SPEECH_LEAD_LIMIT), limit: 1e-9 },
          { name: 'beat stroke off its stress', value: Math.max(0, ...summary.speech.beats.map(beat => beat.withdrawn ? 0 : Math.abs(beat.offset ?? Infinity))), limit: 1 / HZ },
          { name: 'beat from rest whose hand leads the hips or ribs', value: summary.speech.beats.filter(beat => beat.fresh && !beat.withdrawn && beat.order !== 'hips, ribs, hand').length, limit: 0 },
          { name: 'beat after speech stopped', value: summary.speech.afterStop, limit: 0 },
        ]
      : []),
    ...(summary.reversal
      ? [
          ...summary.reversal.bodies.map(reading => ({ name: `${reading.format} stride toward the discarded goal`, value: strideTowardOldGoal(reading) ? 1 : 0, limit: 0 })),
          { name: 'reversal delivered off its update', value: summary.reversal.delivered === null ? 1 : Math.abs(summary.reversal.delivered - summary.reversal.frame), limit: 0 },
        ]
      : []),
  ].map(check => ({ ...check, value: Number(check.value.toFixed(4)), pass: check.value <= check.limit }))
}
