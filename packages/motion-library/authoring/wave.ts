import type { Foot, LibraryBone } from '../src/format'
import type { AuthoredClip, KeyPose } from './clip'

import { mirrorClip, own } from './clip'
import { STANCE } from './stance'

const ARM: Foot = 'right'

/** The waving arm in its own terms: `lift` raises the upper arm from the side, `flex` bends the elbow up. */
function arm(shoulder: number, lift: number, forward: number, flex: number, twist: number, wrist: number): KeyPose {
  return {
    [`${ARM}Shoulder`]: own(ARM, 0, -forward * 0.15, shoulder),
    [`${ARM}UpperArm`]: own(ARM, 0, -forward, lift),
    [`${ARM}LowerArm`]: own(ARM, 0, 0, flex),
    [`${ARM}Hand`]: own(ARM, twist, 0, wrist),
  }
}

/** The trunk and head turn toward the person; `turn` is degrees toward the waving side. */
function attend(turn: number, lean: number, tilt: number): KeyPose {
  const toward = ARM === 'right' ? -1 : 1
  return {
    spine: [1 + lean * 0.4, toward * turn * 0.15, 0],
    chest: [1.5 + lean * 0.6, toward * turn * 0.25, -toward * tilt * 0.3],
    upperChest: [0, toward * turn * 0.15, 0],
    neck: [-1, toward * turn * 0.2, 0],
    head: [1.5 - lean * 0.5, toward * turn * 0.25, -toward * tilt],
  }
}

function rest(): KeyPose {
  const pose: KeyPose = {}
  for (const bone of ['spine', 'chest', 'upperChest', 'neck', 'head', `${ARM}Shoulder`, `${ARM}UpperArm`, `${ARM}LowerArm`, `${ARM}Hand`] as LibraryBone[])
    pose[bone] = STANCE[bone]
  return pose
}

/**
 * A directed wave: the head turns first, the shoulder dips in anticipation, the arm rises with the elbow leading and the
 * hand trailing, three waves from the elbow with the wrist following through, a short hold, and a settle back down.
 */
function waveClip(): AuthoredClip {
  const prepare = 0.5
  const beat = 11 / 30
  const stroke: [number, number] = [prepare, prepare + beat * 3]
  const hold: [number, number] = [stroke[1], stroke[1] + 7 / 30]
  const end = hold[1] + 23 / 30
  const waves = [0, 1, 2].flatMap((index) => {
    const at = prepare + index * beat
    return [
      { at: at + beat * 0.25, pose: { ...arm(9, 16, 30, 94, -72, 16), ...attend(14, 2, 4) } },
      { at: at + beat * 0.75, pose: { ...arm(9, 17, 30, 64, -70, -14), ...attend(14, 2, 3) } },
    ]
  })
  return {
    id: 'wave-right',
    kind: 'gesture',
    duration: end,
    loop: false,
    groups: ['torso', 'head', 'rightArm'],
    bones: ['spine', 'chest', 'upperChest', 'neck', 'head', 'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand'],
    keys: [
      { at: 0, pose: rest() },
      // The eyes and head find the person before the arm moves; the shoulder dips and draws back.
      { at: 0.14, pose: { ...arm(-8, -78, -6, 4, -10, -6), ...attend(8, -1, 0) } },
      { at: 0.36, pose: { ...arm(10, 8, 24, 72, -55, -10), ...attend(12, 1.5, 2) } },
      ...waves,
      { at: hold[0] + 0.06, pose: { ...arm(8, 15, 28, 80, -70, 4), ...attend(14, 2, 4) } },
      { at: hold[1], pose: { ...arm(7, 14, 28, 80, -68, 6), ...attend(13, 2, 4) } },
      // Recovery: the arm drops with the hand trailing, overshoots the side a little and settles.
      { at: hold[1] + 0.34, pose: { ...arm(-6, -76, 6, 18, -16, 12), ...attend(5, 0, 1) } },
      { at: hold[1] + 0.56, pose: { ...arm(-3, -75, -2, 4, -4, -8), ...attend(1, 0, 0) } },
      { at: end, pose: rest() },
    ],
    contacts: [],
    phases: { prepare: [0, prepare], stroke, hold, recover: [hold[1], end] },
    accents: [0, 1, 2].map(index => Math.round((prepare + index * beat + beat * 0.25) * 1000) / 1000),
    handTargets: [{ hand: ARM, start: 0.36, end: hold[1], direction: [-0.3426, 0.1713, 0.9237] }],
    exits: [0, hold[1], end],
  }
}

/** The wave with either hand. */
export function gestureClips(): AuthoredClip[] {
  const right = waveClip()
  return [right, mirrorClip(right, 'wave-left')]
}
