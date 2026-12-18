import type { MotionLibrary } from '@proj-airi/motion-library'

import type { LibraryActLabel } from '../acting'
import type { BodyActionRequest } from '../director'
import type { LibraryActRequest } from './performer'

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
