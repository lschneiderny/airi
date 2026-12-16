import type { AuthoredClip, KeyPose } from './clip'

import { own } from './clip'
import { STANCE, TOE_OUT, WHOLE_BODY, withPose } from './stance'

/** One breath, seconds; the loop holds two breaths and one slow weight shift across and back. */
const BREATH = 3.2
const LOOP = BREATH * 2

/**
 * A key of the quiet stance. `shift` moves the hips toward her left in degrees of leg lean (negative leans right),
 * `breath` is 0 at the bottom of an exhale and 1 at the top of an inhale, and `look` turns the head toward her left.
 */
function quiet(shift: number, breath: number, look: number, tilt: number): KeyPose {
  const rise = breath * 1.2
  return withPose(STANCE, {
    hips: [0, shift * 0.4, -shift * 0.6],
    spine: [1, -shift * 0.2, shift * 0.4],
    chest: [1.5 - rise * 0.5, -shift * 0.1, shift * 0.2],
    upperChest: [-rise * 0.6, 0, 0],
    neck: [-1 + rise * 0.3, look * 0.4, -shift * 0.2],
    head: [1.5 + rise * 0.2, look * 0.6, tilt],
    leftUpperLeg: own('left', -2, 0, 1.5 - shift),
    rightUpperLeg: own('right', -2, 0, 1.5 + shift),
    leftFoot: own('left', 0, TOE_OUT),
    rightFoot: own('right', 0, TOE_OUT),
    leftShoulder: own('left', 0, 0, -4 + rise * 1.4),
    rightShoulder: own('right', 0, 0, -4 + rise * 1.4),
    leftUpperArm: own('left', -3 + shift * 0.5, 4, -73 - rise * 0.6),
    rightUpperArm: own('right', -3 - shift * 0.5, 4, -73 - rise * 0.6),
  })
}

/**
 * The idle loop: breathing that lifts the chest and shoulders, a slow shift of weight from foot to foot with the pelvis
 * dropping on the free side, and a head that drifts on its own rhythm.
 */
export function idleClip(): AuthoredClip {
  const step = LOOP / 8
  const shifts = [0, -1.2, -2.2, -1.4, 0, 1.4, 2.2, 1.2]
  const breaths = [0, 0.7, 1, 0.3, 0, 0.7, 1, 0.3]
  const keys = [
    quiet(0, 0, 0, 0),
    quiet(-1.2, 0.7, -2, -1),
    quiet(-2.2, 1, -3.5, -1.5),
    quiet(-1.4, 0.3, -1, -0.5),
    quiet(0, 0, 1.5, 0.5),
    quiet(1.4, 0.7, 3, 1.5),
    quiet(2.2, 1, 2, 1),
    quiet(1.2, 0.3, 0.5, 0),
  ]
  return {
    id: 'idle-breathe',
    kind: 'rest',
    duration: LOOP,
    loop: true,
    groups: ['hips', 'legs', 'torso', 'head', 'leftArm', 'rightArm'],
    bones: WHOLE_BODY,
    keys: keys.map((pose, index) => ({ at: index * step, pose, root: [shifts[index]! * 0.012, 1.134 - breaths[index]! * 0.002, 0] })),
    contacts: [
      { foot: 'left', start: 0, end: LOOP, pivots: [{ kind: 'flat', start: 0, end: LOOP }] },
      { foot: 'right', start: 0, end: LOOP, pivots: [{ kind: 'flat', start: 0, end: LOOP }] },
    ],
    exits: [0, LOOP / 2],
  }
}
