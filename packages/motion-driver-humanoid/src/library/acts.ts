import type { BodyGroup, MotionLibrary } from '@proj-airi/motion-library'

import type { LibraryActLabel } from '../acting'
import type { BodyActionRequest } from '../director'
import type { LibraryActRequest, LibraryPerformerFrame } from './performer'

import { libraryActClipId } from '../acting'
import { actDurationMs } from './matching'

/** A directed act as a host asks for it; the performer host numbers the request. */
export type LibraryActBody = LibraryActRequest extends infer R ? R extends unknown ? Omit<R, 'seq'> : never : never

/**
 * The director request for a library act, or null when the library has no track for it. A bow stops her as a full-body
 * action; a wave or nod is an upper gesture she can do while she walks. The duration is the act's longest track.
 */
export function libraryActRequest(library: MotionLibrary, label: LibraryActLabel, seq: number, source: BodyActionRequest['source']): BodyActionRequest | null {
  const durationMs = actDurationMs(library.tracks.values(), label)
  if (durationMs === null)
    return null
  const bow = label === 'bow'
  return { seq, clipId: libraryActClipId(label), kind: bow ? 'action' : 'gesture', layer: bow ? 'full' : 'upper', loop: false, durationMs, source }
}

/**
 * What a host's diagnostics show of the library's acting: the act that plays, its local time in seconds, how much of
 * its groups it owns (0 to 1) and those groups, and the last act cut short, by which act or by `cancel`, at performer
 * seconds, with a count of every such cut the reading has seen. A snapshot taken now and then still sees each
 * replacement, because the last one is kept until the next.
 */
export interface LibraryActReading {
  act: string | null
  actTime: number | null
  actWeight: number | null
  actGroups: readonly BodyGroup[] | null
  interrupted: { id: string, by: string, time: number } | null
  interruptions: number
}

/** A reading of a performer that has not acted yet. */
export function emptyActReading(): LibraryActReading {
  return { act: null, actTime: null, actWeight: null, actGroups: null, interrupted: null, interruptions: 0 }
}

/** Updates `reading` in place from one performer frame, keeping the last interruption across frames that have none. */
export function readLibraryActs(reading: LibraryActReading, frame: Pick<LibraryPerformerFrame, 'act' | 'events'>): void {
  reading.act = frame.act?.id ?? null
  reading.actTime = frame.act?.time ?? null
  reading.actWeight = frame.act?.weight ?? null
  reading.actGroups = frame.act?.groups ?? null
  for (const event of frame.events) {
    if (event.kind !== 'act-interrupted')
      continue
    reading.interrupted = { id: event.id, by: event.by, time: event.time }
    reading.interruptions++
  }
}
