import type { LibraryTrialCue, LibraryTrialFrame } from '@proj-airi/motion-driver-humanoid/library'
import type { Track, Vec3 } from '@proj-airi/motion-library'

import type { Speech } from './scene'

import { WARMUP_SECONDS } from './scene'

/** Seconds after a beat's stress before its hand counts as back at rest for the next beat on that hand. */
const BEAT_REST_SECONDS = 0.8

export interface SpeechFrame {
  time: number
  act: LibraryTrialFrame['act']
  rotations: LibraryTrialFrame['pose']['rotations']
  lead: number | null
  speaking: boolean
}

/**
 * Speech in a trial: the opening lead-in, and for each beat its stress, the moment its stroke played (its clock crossing
 * the track's stress), the offset between them, and when the hips, the ribs and the hand began their part, each as
 * milliseconds before the stroke: the first frame at which the bone had turned 30% of the way to its largest turn of the
 * beat. A beat carries its weight when the hips start first, the ribs next and the hand last; that is judged only for
 * beats with their whole preparation from a hand at rest, because a hand still returning from the last beat on its side
 * is already moving. Event accents are trial seconds and are moved to scene seconds here.
 */
export function summarizeSpeech(variant: Speech, library: { tracks: ReadonlyMap<string, Pick<Track, 'accents'>> }, frames: readonly SpeechFrame[], events: LibraryTrialFrame['events'], cues: readonly LibraryTrialCue[]) {
  const leadFrame = frames.find(frame => frame.lead !== null)
  const onset = frames.find(frame => frame.speaking)
  const stop = cues.find(cue => cue.kind === 'stop-speech')
  const round = (value: number) => Number(value.toFixed(4))
  const turn = (a: readonly number[] | undefined, b: readonly number[] | undefined) => {
    const p = a ?? [0, 0, 0, 1]
    const q = b ?? [0, 0, 0, 1]
    return 2 * Math.acos(Math.min(1, Math.abs(p[0]! * q[0]! + p[1]! * q[1]! + p[2]! * q[2]! + p[3]! * q[3]!)))
  }
  const scene = (time: number) => time - WARMUP_SECONDS
  const choices = events.flatMap(event => event.kind === 'beat-choice' ? [event] : [])
  const hands = (id: string) => id === 'beat-offer' ? ['left', 'right'] : [id.endsWith('left') ? 'left' : 'right']
  const beats = choices.map((event, index) => {
    // A stress that moves while its beat prepares carries the beat with it; the stroke answers to where it moved.
    let accent = event.accent
    for (const other of events) {
      if (other.kind === 'beat-retimed' && other.time >= event.time && other.from === accent)
        accent = other.accent
    }
    const track = library.tracks.get(event.chosen)!
    const strokeAt = track.accents![0]!
    const begin = frames.findIndex(frame => frame.time >= event.time - 1e-6)
    let stroke: number | null = null
    for (let i = Math.max(1, begin); i < frames.length; i++) {
      const act = frames[i]!.act
      const before = frames[i - 1]!.act
      if (act?.id !== event.chosen || act.time < strokeAt)
        continue
      const prior = before?.id === event.chosen ? before.time : null
      stroke = prior === null || prior >= strokeAt ? frames[i]!.time : frames[i - 1]!.time + (strokeAt - prior) / (act.time - prior) * (frames[i]!.time - frames[i - 1]!.time)
      break
    }
    const side = event.chosen.endsWith('left') ? 'left' : 'right'
    const lead = (bone: keyof SpeechFrame['rotations']) => {
      if (stroke === null || begin < 1)
        return null
      const base = frames[begin - 1]!.rotations[bone]
      const window = frames.filter(frame => frame.time >= frames[begin]!.time && frame.time <= stroke! + 0.1)
      const turns = window.map(frame => turn(base, frame.rotations[bone]))
      const peak = Math.max(...turns)
      const first = window[turns.findIndex(value => value >= 0.3 * peak)]
      return first ? Math.round((stroke - first.time) * 1000) : null
    }
    const hips = lead('hips')
    const ribs = lead('chest')
    const hand = lead(`${side}LowerArm`)
    const ordered = hips !== null && ribs !== null && hand !== null && hips > ribs && ribs > hand
    const previous = choices.slice(0, index).reverse().find(other => hands(other.chosen).some(name => hands(event.chosen).includes(name)))
    const fresh = event.skipped === 0 && (!previous || event.time - scene(previous.accent) >= BEAT_REST_SECONDS)
    return {
      accent: round(scene(event.accent)),
      strength: event.strength,
      chosen: event.chosen,
      skipped: round(event.skipped),
      stroke: stroke === null ? null : round(stroke),
      retimedTo: accent === event.accent ? null : round(scene(accent)),
      offset: stroke === null ? null : round(stroke - scene(accent)),
      hipsLeadMs: hips,
      ribsLeadMs: ribs,
      handLeadMs: hand,
      fresh,
      withdrawn: stroke === null && events.some(other => other.kind === 'beat-dropped' && other.accent === event.accent && other.time >= event.time),
      order: ordered ? 'hips, ribs, hand' : 'out of order',
    }
  })
  return {
    variant,
    lead: leadFrame ? round(leadFrame.lead!) : null,
    onset: onset ? round(onset.time) : null,
    beats,
    retimed: events.flatMap(event => event.kind === 'beat-retimed' ? [{ time: round(event.time), from: round(scene(event.from)), accent: round(scene(event.accent)), tempo: round(event.tempo) }] : []),
    dropped: events.flatMap(event => event.kind === 'beat-dropped' ? [{ time: round(event.time), accent: round(scene(event.accent)), reason: event.reason }] : []),
    afterStop: stop ? events.filter(event => event.kind === 'beat-choice' && event.time > stop.at - WARMUP_SECONDS).length : 0,
  }
}

export function degrees(radians: number): number {
  return Number((radians * 180 / Math.PI).toFixed(2))
}

export function contactKey(pose: LibraryTrialFrame['pose']): string {
  return (['left', 'right'] as const).map(foot => pose.contacts[foot] ? `${pose.contacts[foot]!.pivot}${pose.contacts[foot]!.id}` : '-').join('/')
}

/**
 * For each look cue: when the eyes and then the head first turned 5 degrees toward it, the largest gaze toward it and
 * the angle it asked for, all from her heading; and, against the scene without its looks, how far the hips' route and
 * which feet were planted changed.
 */
export function summarizeAttention(list: readonly LibraryTrialCue[], frames: { time: number, attention: LibraryTrialFrame['attention'], root: Vec3, contacts: string }[], without: { root: Vec3, contacts: string }[] | null) {
  const looks = list.flatMap(cue => cue.kind === 'look' ? [cue] : []).map((cue) => {
    const start = cue.at - WARMUP_SECONDS
    const end = cue.until - WARMUP_SECONDS
    const span = frames.filter(frame => frame.time >= start && frame.time <= end)
    const sign = Math.sign(span.reduce((sum, frame) => sum + frame.attention.eyes.yaw + frame.attention.head.yaw, 0)) || 1
    const onset = (pick: (frame: typeof frames[number]) => number) => {
      const base = pick(span[0] ?? frames[0]!)
      const hit = span.find(frame => sign * (pick(frame) - base) > 5 * Math.PI / 180)
      return hit ? Number((hit.time - start).toFixed(3)) : null
    }
    const gaze = span.map(frame => sign * (frame.attention.eyes.yaw + frame.attention.head.yaw))
    return {
      at: Number(start.toFixed(3)),
      until: Number(end.toFixed(3)),
      eyesOnset: onset(frame => frame.attention.eyes.yaw),
      headOnset: onset(frame => frame.attention.head.yaw),
      peakGazeDeg: degrees(Math.max(0, ...gaze)),
      peakHeadDeg: degrees(Math.max(0, ...span.map(frame => sign * frame.attention.head.yaw))),
      returnedForStep: span.some(frame => frame.attention.returning),
    }
  })
  let routeDeviation = 0
  let footingChanges = 0
  if (without) {
    frames.forEach((frame, index) => {
      const other = without[index]
      if (!other)
        return
      routeDeviation = Math.max(routeDeviation, Math.hypot(frame.root[0] - other.root[0], frame.root[1] - other.root[1], frame.root[2] - other.root[2]))
      if (frame.contacts !== other.contacts)
        footingChanges += 1
    })
  }
  return { looks, routeDeviation: without ? routeDeviation : null, footingChanges: without ? footingChanges : null }
}
