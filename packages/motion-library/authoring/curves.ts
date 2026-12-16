import type { LibraryBone } from '../src/format'
import type { Vec3 } from '../src/math'
import type { AuthoredClip } from './clip'

import { vec3 } from '../src/math'

interface Point {
  at: number
  value: Vec3
}

function points(clip: AuthoredClip, bone: LibraryBone | 'root'): Point[] {
  const keyed = clip.keys
    .map(key => ({ at: key.at, value: bone === 'root' ? key.root : key.pose[bone] }))
    .filter((point): point is Point => point.value !== undefined)
    .sort((a, b) => a.at - b.at)
  if (!clip.loop || keyed.length === 0)
    return keyed
  // A loop repeats its keys a period before and after, so the curve and its slope meet at the seam.
  return [...keyed.map(point => ({ at: point.at - clip.duration, value: point.value })), ...keyed, ...keyed.map(point => ({ at: point.at + clip.duration, value: point.value }))]
}

/**
 * A bone's keyed angles at `time`: a cubic Hermite curve through the keys with Catmull-Rom slopes over uneven spacing.
 * The first and last keys ease in and out with zero slope; keys outside the clip only shape the slopes at its ends.
 * A bone with no key stays at zero. `root` reads the keyed hips position.
 */
export function evaluate(clip: AuthoredClip, bone: LibraryBone | 'root', time: number): Vec3 {
  const keyed = points(clip, bone)
  if (keyed.length === 0)
    return [0, 0, 0]
  if (time <= keyed[0]!.at)
    return keyed[0]!.value
  if (time >= keyed.at(-1)!.at)
    return keyed.at(-1)!.value
  const next = keyed.findIndex(point => point.at > time)
  const a = keyed[next - 1]!
  const b = keyed[next]!
  const span = b.at - a.at
  const slope = (index: number): Vec3 => {
    const before = keyed[index - 1]
    const after = keyed[index + 1]
    if (!before || !after)
      return [0, 0, 0]
    const width = after.at - before.at
    return vec3(axis => (after.value[axis] - before.value[axis]) / width)
  }
  const ma = slope(next - 1)
  const mb = slope(next)
  const t = (time - a.at) / span
  const t2 = t * t
  const t3 = t2 * t
  const h00 = 2 * t3 - 3 * t2 + 1
  const h10 = t3 - 2 * t2 + t
  const h01 = -2 * t3 + 3 * t2
  const h11 = t3 - t2
  return vec3(axis => h00 * a.value[axis] + h10 * span * ma[axis] + h01 * b.value[axis] + h11 * span * mb[axis])
}
