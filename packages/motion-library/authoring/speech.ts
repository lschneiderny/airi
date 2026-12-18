import type { Foot, LibraryBone } from '../src/format'
import type { Vec3 } from '../src/math'
import type { AuthoredClip, KeyPose } from './clip'

import { mirrorClip, own } from './clip'
import { STANCE } from './stance'

const TRUNK: LibraryBone[] = ['hips', 'spine', 'chest', 'upperChest', 'neck', 'head']
const ARM_BONES = (side: Foot): LibraryBone[] => [`${side}Shoulder`, `${side}UpperArm`, `${side}LowerArm`, `${side}Hand`]

function stanceOf(bones: readonly LibraryBone[]): KeyPose {
  const pose: KeyPose = {}
  for (const bone of bones)
    pose[bone] = STANCE[bone]
  return pose
}

/** The stance with `delta` added to `bone`, degrees. */
function fromStance(bone: LibraryBone, delta: Vec3): Vec3 {
  const [x, y, z] = STANCE[bone] ?? [0, 0, 0]
  return [x + delta[0], y + delta[1], z + delta[2]]
}

/**
 * A speaking arm as offsets from the hanging stance, as the touch reactions hold one: `swing` brings the upper arm
 * forward, `out` takes it from her side, `bend` brings the forearm up in front of her at the elbow, `wrist` cocks the
 * hand back (negative) or flicks it down (positive), and `palm` turns the palm (negative toward the listener, positive
 * up). Degrees.
 */
function arm(side: Foot, swing: number, out: number, bend: number, wrist: number, palm: number): KeyPose {
  return {
    [`${side}Shoulder`]: STANCE[`${side}Shoulder`] ?? [0, 0, 0],
    [`${side}UpperArm`]: fromStance(`${side}UpperArm`, own(side, -swing, 0, out)),
    [`${side}LowerArm`]: fromStance(`${side}LowerArm`, own(side, 0, -bend, 0)),
    [`${side}Hand`]: fromStance(`${side}Hand`, own(side, palm, -wrist, 0)),
  }
}

/**
 * The trunk carrying a beat toward `side`: `shift` turns and rolls the pelvis over that side's leg, `turn` brings the
 * ribs round after it, `lean` tips the chest toward the listener and `nod` drops the head on the stress. Degrees.
 */
function trunk(side: Foot, shift: number, turn: number, lean: number, nod: number): KeyPose {
  const toward = side === 'right' ? -1 : 1
  return {
    hips: [0, toward * shift * 0.8, -toward * shift * 0.6],
    // The ribs counter the pelvis's roll only as they come round, so they move after it.
    spine: [1 + lean * 0.3, toward * turn * 0.3, toward * turn * 0.2],
    chest: [1.5 + lean * 0.5, toward * turn * 0.45, toward * turn * 0.15],
    upperChest: [lean * 0.2, toward * turn * 0.25, 0],
    neck: [-1 + nod * 0.4, -toward * turn * 0.2, 0],
    head: [1.5 + nod * 0.6, -toward * turn * 0.3, toward * nod * 0.15],
  }
}

/**
 * One beat with one hand. Weight goes first: the pelvis turns and rolls over the gesturing side, the ribs follow a
 * tenth of a second later, and only then does the hand rise into its ready place in front of the chest, cocked back at
 * the wrist. On the stress the forearm drops and the hand flicks down while the chest leans in and the head dips, a
 * short rebound, a hold, and the hand falls home before the trunk settles. `size` scales the stroke; `ready` is how
 * long the preparation takes before the stress.
 */
function beatClip(id: string, side: Foot, options: { ready: number, size: number, palm: number }): AuthoredClip {
  const bones = [...TRUNK, ...ARM_BONES(side)]
  const rest = stanceOf(bones)
  const { ready, size, palm } = options
  const accent = ready
  const r = (fraction: number) => Math.round(ready * fraction * 1000) / 1000
  const hold: [number, number] = [accent + 0.1, accent + 0.1 + 0.22 * size]
  const end = Math.round((hold[1] + 0.55) * 30) / 30
  return {
    id,
    kind: 'gesture',
    duration: end,
    loop: false,
    groups: ['hips', 'torso', 'head', `${side}Arm`],
    bones,
    keys: [
      { at: 0, pose: rest },
      // The pelvis takes the weight first; the hand has not left the side.
      { at: r(0.3), pose: { ...trunk(side, 2.8 * size, 0.3 * size, 0, 0), ...stanceOf(ARM_BONES(side)) } },
      // The ribs follow the pelvis round; the arm starts up with the elbow leading.
      { at: r(0.62), pose: { ...trunk(side, 3.5 * size, 3 * size, 0.5, -0.5), ...arm(side, 12 * size, 4 * size, 35 * size, -4, palm * 0.4) } },
      // Ready: the hand cocked back in front of the chest, just before the stress.
      { at: r(0.88), pose: { ...trunk(side, 3.8 * size, 4 * size, 1, -1), ...arm(side, 26 * size, 8 * size, 85 * size, -18 * size, palm) } },
      // Stroke: the forearm drops and the hand flicks down as the chest leans in and the head dips.
      { at: accent, pose: { ...trunk(side, 3.2 * size, 4.5 * size, 3 * size, 3.5 * size), ...arm(side, 30 * size, 6 * size, 62 * size, 14 * size, palm) } },
      { at: accent + 0.1, pose: { ...trunk(side, 3 * size, 4 * size, 2 * size, 1.5 * size), ...arm(side, 29 * size, 6 * size, 68 * size, 5 * size, palm) } },
      { at: hold[1], pose: { ...trunk(side, 2.8 * size, 3.6 * size, 1.5 * size, 1 * size), ...arm(side, 27 * size, 6 * size, 66 * size, 3, palm) } },
      // Recovery: the hand falls home with the wrist trailing, then the trunk settles over both feet.
      { at: hold[1] + 0.26, pose: { ...trunk(side, 1.8 * size, 2 * size, 0.5, 0), ...arm(side, 8, 2, 22, 6, palm * 0.3) } },
      { at: end, pose: rest },
    ],
    contacts: [],
    phases: { prepare: [0, accent], stroke: [accent, hold[0]], hold, recover: [hold[1], end] },
    accents: [accent],
    exits: [0, hold[1], end],
  }
}

/**
 * Both hands offer the point: the pelvis settles back onto the heels, the chest opens and rises, the hands come up
 * apart with the palms turning up, and on the stress they press forward and down a little while the head nods.
 */
function offerClip(): AuthoredClip {
  const bones = [...TRUNK, ...ARM_BONES('left'), ...ARM_BONES('right')]
  const rest = stanceOf(bones)
  const ready = 0.42
  const both = (swing: number, out: number, bend: number, wrist: number, palm: number): KeyPose => ({
    ...arm('left', swing, out, bend, wrist, palm),
    ...arm('right', swing, out, bend, wrist, palm),
  })
  const body = (settle: number, open: number, nod: number): KeyPose => ({
    hips: [-settle, 0, 0],
    spine: [1 + settle * 0.4, 0, 0],
    chest: [1.5 - open, 0, 0],
    upperChest: [-open * 0.5, 0, 0],
    neck: [-1 + nod * 0.4, 0, 0],
    head: [1.5 + nod * 0.6, 0, 0],
  })
  const accent = ready
  const hold: [number, number] = [accent + 0.12, accent + 0.4]
  const end = Math.round((hold[1] + 0.6) * 30) / 30
  return {
    id: 'beat-offer',
    kind: 'gesture',
    duration: end,
    loop: false,
    groups: ['hips', 'torso', 'head', 'leftArm', 'rightArm'],
    bones,
    keys: [
      { at: 0, pose: rest },
      { at: 0.1, pose: { ...body(1.5, 0.5, 0), ...both(4, 2, 16, 0, 0) } },
      { at: 0.24, pose: { ...body(2.2, 2, -1), ...both(14, 10, 48, -4, 20) } },
      { at: 0.37, pose: { ...body(2.4, 2.8, -1.5), ...both(24, 16, 80, -10, 38) } },
      { at: accent, pose: { ...body(1.6, 2, 3), ...both(30, 18, 70, 8, 44) } },
      { at: accent + 0.12, pose: { ...body(1.4, 1.6, 1.5), ...both(29, 17, 74, 2, 42) } },
      { at: hold[1], pose: { ...body(1.2, 1.4, 1), ...both(27, 16, 72, 2, 40) } },
      { at: hold[1] + 0.3, pose: { ...body(0.5, 0.4, 0), ...both(6, 4, 20, 8, 12) } },
      { at: end, pose: rest },
    ],
    contacts: [],
    phases: { prepare: [0, accent], stroke: [accent, hold[0]], hold, recover: [hold[1], end] },
    accents: [accent],
    exits: [0, hold[1], end],
  }
}

/**
 * The speech beats: one hand on either side, a quick small one for a stress that arrives with little warning, and both
 * hands offering a strong point.
 */
export function speechClips(): AuthoredClip[] {
  const right = beatClip('beat-right', 'right', { ready: 0.4, size: 1, palm: -24 })
  const small = beatClip('beat-small-right', 'right', { ready: 0.22, size: 0.6, palm: -14 })
  return [right, mirrorClip(right, 'beat-left'), small, mirrorClip(small, 'beat-small-left'), offerClip()]
}
