import type { LibraryBone, Track } from './format'
import type { Quat, Vec3 } from './math'

import { lerp3, slerp } from './math'

export interface TrackPose {
  /** The hips position in leg lengths, or `undefined` when the track leaves the hips to another writer. */
  root?: Vec3
  rotations: Partial<Record<LibraryBone, Quat>>
}

/** A looping track's last frame leads back into its first; any other track ends on its last frame. */
export function trackDuration(track: Pick<Track, 'fps' | 'frameCount' | 'loop'>): number {
  return (track.loop ? track.frameCount : track.frameCount - 1) / track.fps
}

/** The pose stored at frame `index`. */
export function trackFrame(track: Track, index: number): TrackPose {
  const rotations: Partial<Record<LibraryBone, Quat>> = {}
  track.bones.forEach((bone, slot) => {
    const values = track.rotations[slot]!
    rotations[bone] = [values[index * 4]!, values[index * 4 + 1]!, values[index * 4 + 2]!, values[index * 4 + 3]!]
  })
  const root: Vec3 | undefined = track.root.length > 0 ? [track.root[index * 3]!, track.root[index * 3 + 1]!, track.root[index * 3 + 2]!] : undefined
  return { root, rotations }
}

/**
 * The pose at `time` seconds, interpolated between frames. A looping track wraps; any other track holds its ends.
 * A looping track's root returns to its start, so a performer adds travel from the root's own deltas.
 */
export function sampleTrack(track: Track, time: number): TrackPose {
  const duration = trackDuration(track)
  const local = track.loop ? ((time % duration) + duration) % duration : Math.min(Math.max(time, 0), duration)
  const position = local * track.fps
  const before = Math.min(Math.floor(position), track.frameCount - 1)
  const after = track.loop ? (before + 1) % track.frameCount : Math.min(before + 1, track.frameCount - 1)
  const weight = position - Math.floor(position)
  const a = trackFrame(track, before)
  if (weight === 0 || after === before)
    return a
  const b = trackFrame(track, after)
  const rotations: Partial<Record<LibraryBone, Quat>> = {}
  for (const bone of track.bones)
    rotations[bone] = slerp(a.rotations[bone]!, b.rotations[bone]!, weight)
  return { root: a.root && b.root ? lerp3(a.root, b.root, weight) : undefined, rotations }
}
