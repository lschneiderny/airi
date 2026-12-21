import type { Foot, LibraryBone, Quat, Vec3 } from '@proj-airi/motion-library'

import type { BodyCollider } from '../performance'

import { add, multiply, rotate, sub } from '@proj-airi/motion-library'

import { armTestCapsules, armTestSamples } from '../body-model'
import { colliderDistance } from '../performance'
import { conjugateQ } from './math'

/**
 * One hard volume of her body (`BodyModel.volumes`) on the library rig: the bone it moves with, where its centre sits
 * from that bone's rest joint and how it is turned at rest, both in the rig's rest axes and model units. `shape` holds
 * the collider's shape and size; its own centre and rotation are not read.
 */
export interface LibraryBodyVolume {
  readonly bone: LibraryBone
  readonly offset: Vec3
  readonly rotation: Quat
  readonly shape: BodyCollider
  /** The farthest point of the shape from its centre, so most samples skip the exact test. */
  readonly reach: number
}

/** The arm test's samples, as `armTestSamples` gives them, in library tuples. */
interface Sample {
  point: Vec3
  radius: number
}

/** Each volume posed on the solved rig: its centre and the rotation from the rig's axes into its own. */
interface PosedVolume {
  centre: Vec3
  inverse: Quat
  volume: LibraryBodyVolume
}

/**
 * The widest an arm opens past its pose to clear her body, radians. On AvatarSample A and an untuned VRM (2026-12-21) the
 * library's rests, travel, speech, wave and bow needed at most 8.4 degrees, at the narrow end of the style range. When
 * no opening up to this cap clears, the arm takes the one that overlaps least and the overlap left is reported.
 */
export const ARM_CLEARANCE_MAX = (12 * Math.PI) / 180
/** The opening is searched in steps this wide, then halved to this precision, radians. */
const SCAN_STEP = (1 * Math.PI) / 180
const PRECISION = (0.02 * Math.PI) / 180
/** The arm clears every volume by this share of a leg length, so the drawn arm reads clear of float error. */
const CLEARANCE_MARGIN = 0.0005
/** An opening the pose no longer needs eases back to what it needs within this long, seconds; a needed one applies at once. */
const RELEASE_SECONDS = 0.2

const normal = { x: 0, y: 0, z: 0 }
const local = { x: 0, y: 0, z: 0 }

function axisAngle(axis: Vec3, radians: number): Quat {
  const half = radians / 2
  const sin = Math.sin(half)
  return [axis[0] * sin, axis[1] * sin, axis[2] * sin, Math.cos(half)]
}

/** Deepest overlap of any sample with any posed volume, in model units; negative when every sample clears. */
function deepest(samples: readonly Sample[], volumes: readonly PosedVolume[]): number {
  let depth = -Infinity
  for (const { centre, inverse, volume } of volumes) {
    for (const { point, radius } of samples) {
      const offset = sub(point, centre)
      // Far samples cannot beat a depth already found.
      if (Math.hypot(offset[0], offset[1], offset[2]) - volume.reach - radius > -depth)
        continue
      const at = rotate(inverse, offset)
      local.x = at[0]
      local.y = at[1]
      local.z = at[2]
      depth = Math.max(depth, radius - colliderDistance(volume.shape, local, normal))
    }
  }
  return depth
}

function samplesFor(shoulder: Vec3, elbow: Vec3, wrist: Vec3): Sample[] {
  const v = (p: Vec3) => ({ x: p[0], y: p[1], z: p[2] })
  return armTestSamples(armTestCapsules(v(shoulder), v(elbow), v(wrist))).map(({ point, radius }) => ({ point: [point.x, point.y, point.z], radius }))
}

/**
 * Opens an arm outward, about her chest's forward axis at the shoulder, just far enough that the arm test clears her
 * body's hard volumes on the solved pose. The library's arms are authored on the reference body, so on a fuller body
 * they hang into her hips and clothing; weight shifts, turns and strides move her hips, thighs and coat under them. The
 * arm keeps its bend, swing, hand and timing and moves only as far as her body asks, whether it rests or acts: a gesture
 * that clears her body is left alone. Keep one per solver: an opening the pose stops needing eases back instead of
 * snapping.
 */
export function createArmClearance(volumes: readonly LibraryBodyVolume[], legLength: number) {
  /** Each side's applied opening, and the opening and time its release started from. */
  const held: Record<Foot, { opening: number, from: number, since: number }> = { left: { opening: 0, from: 0, since: 0 }, right: { opening: 0, from: 0, since: 0 } }
  const margin = CLEARANCE_MARGIN * legLength

  /**
   * `joints` are the solved joint positions and `world` the solved world rotations, both in the rig's axes, and
   * `forward` her chest's forward axis. Turns the upper arm, forearm and hand of `world` in place and returns each side's
   * opening, radians, and the overlap left where no opening up to the cap cleared, model units.
   */
  function clear(joints: Readonly<Partial<Record<LibraryBone, Vec3>>>, world: Partial<Record<LibraryBone, Quat>>, forward: Vec3, dt: number): Record<Foot, { opening: number, residual: number }> {
    const posed: PosedVolume[] = []
    for (const volume of volumes) {
      const at = joints[volume.bone]
      const turn = world[volume.bone]
      if (!at || !turn)
        continue
      const rotation = multiply(turn, volume.rotation)
      posed.push({ centre: add(at, rotate(turn, volume.offset)), inverse: conjugateQ(rotation), volume })
    }
    const result = { left: { opening: 0, residual: 0 }, right: { opening: 0, residual: 0 } }
    for (const side of ['left', 'right'] as const) {
      const shoulder = joints[`${side}UpperArm`]
      const elbow = joints[`${side}LowerArm`]
      const wrist = joints[`${side}Hand`]
      if (!shoulder || !elbow || !wrist) {
        held[side] = { opening: 0, from: 0, since: 0 }
        continue
      }
      const sign = side === 'left' ? 1 : -1
      const depthAt = (radians: number) => {
        const turn = axisAngle(forward, sign * radians)
        const e = add(shoulder, rotate(turn, sub(elbow, shoulder)))
        const w = add(shoulder, rotate(turn, sub(wrist, shoulder)))
        return deepest(samplesFor(shoulder, e, w), posed) + margin
      }
      let needed = 0
      let residual = 0
      let depth = depthAt(0)
      if (depth > 0) {
        // The first step that clears, then halve back toward the last that did not. Without one, the least overlap.
        let low = 0
        let high = 0
        let least = 0
        let leastDepth = depth
        while (depth > 0 && high < ARM_CLEARANCE_MAX) {
          low = high
          high = Math.min(ARM_CLEARANCE_MAX, high + SCAN_STEP)
          depth = depthAt(high)
          if (depth < leastDepth) {
            least = high
            leastDepth = depth
          }
        }
        if (depth > 0) {
          needed = least
          residual = leastDepth - margin
        }
        else {
          while (high - low > PRECISION) {
            const mid = (low + high) / 2
            if (depthAt(mid) > 0)
              low = mid
            else
              high = mid
          }
          needed = high
        }
      }
      const hold = held[side]
      let opening = needed
      let blocked = false
      if (needed < hold.opening) {
        hold.since += dt
        const u = Math.min(1, hold.since / RELEASE_SECONDS)
        opening = Math.max(needed, hold.from * (1 - u * u * (3 - 2 * u)))
        // An arm easing back must not pass through another volume on the way; it takes the opening the pose needs.
        if (opening > needed) {
          blocked = depthAt(opening) > 0
          if (blocked)
            opening = needed
          else
            residual = 0
        }
      }
      // When no scanned opening clears, the held one is kept while it still does: a clear gap can lie between steps.
      if (residual > 0 && hold.opening > 0 && opening !== hold.opening && depthAt(hold.opening) <= 0) {
        opening = hold.opening
        residual = 0
        blocked = true
      }
      if (blocked || opening >= hold.opening) {
        hold.from = opening
        hold.since = 0
      }
      hold.opening = opening
      result[side] = { opening, residual: Math.max(0, residual) }
      if (opening <= 0)
        continue
      const turn = axisAngle(forward, sign * opening)
      for (const bone of [`${side}UpperArm`, `${side}LowerArm`, `${side}Hand`] as const) {
        if (world[bone])
          world[bone] = multiply(turn, world[bone]!)
      }
    }
    return result
  }

  return { clear }
}
