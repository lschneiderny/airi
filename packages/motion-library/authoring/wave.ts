import type { Foot, LibraryBone } from '../src/format'
import type { AuthoredClip, Key, KeyPose } from './clip'

import { mirrorClip, own } from './clip'
import { STANCE } from './stance'

const ARM: Foot = 'right'

/**
 * The waving arm in its own terms: `lift` raises the upper arm from horizontal (negative keeps the elbow below the
 * shoulder), `forward` swings it ahead of her, `flex` bends the elbow up, `twist` turns the palm toward the person and
 * `wrist` bends the hand sideways.
 */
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

const WAVE_BONES: LibraryBone[] = ['spine', 'chest', 'upperChest', 'neck', 'head', `${ARM}Shoulder`, `${ARM}UpperArm`, `${ARM}LowerArm`, `${ARM}Hand`]

function rest(bones: readonly LibraryBone[]): KeyPose {
  const pose: KeyPose = {}
  for (const bone of bones)
    pose[bone] = STANCE[bone]
  return pose
}

/** One beat of a wave: the forearm swings out and back from the elbow, the hand trailing it by `lag` seconds. */
interface Beat {
  /** Seconds the beat lasts. */
  length: number
  /** Elbow flex at the outward and the inward end of the swing. */
  out: number
  in: number
  /** Wrist bend at the outward and inward end, reached `lag` seconds after the forearm. */
  wristOut: number
  wristIn: number
  /** Upper arm lift and forward swing during the beat. */
  lift: number
  forward: number
}

/**
 * Keys for a run of beats: the forearm turns at the quarter and three-quarter points of each beat; the hand bends the
 * other way `lag` seconds later, so the wrist follows through instead of moving with the forearm.
 */
function beatKeys(start: number, beats: readonly Beat[], lag: number, look: (index: number) => KeyPose, shoulder: number, twist: number): { keys: Key[], accents: number[], end: number } {
  const keys: Key[] = []
  const accents: number[] = []
  let at = start
  beats.forEach((beat, index) => {
    const outAt = at + beat.length * 0.25
    const inAt = at + beat.length * 0.75
    accents.push(Math.round(outAt * 1000) / 1000)
    keys.push({ at: outAt, pose: { ...look(index), [`${ARM}Shoulder`]: own(ARM, 0, -beat.forward * 0.15, shoulder), [`${ARM}UpperArm`]: own(ARM, 0, -beat.forward, beat.lift), [`${ARM}LowerArm`]: own(ARM, 0, 0, beat.out) } })
    keys.push({ at: outAt + lag, pose: { [`${ARM}Hand`]: own(ARM, twist, 0, beat.wristOut) } })
    keys.push({ at: inAt, pose: { [`${ARM}LowerArm`]: own(ARM, 0, 0, beat.in) } })
    keys.push({ at: inAt + lag, pose: { [`${ARM}Hand`]: own(ARM, twist - 4, 0, beat.wristIn) } })
    at += beat.length
  })
  return { keys, accents, end: at }
}

/**
 * A directed wave. The head turns first and the shoulder dips in anticipation; the arm rises with the elbow leading and
 * the elbow stays a little below the shoulder, so the forearm stands beside and ahead of the face rather than across
 * it. Three beats of different size and length swing from the elbow with the wrist trailing; the last is the smallest,
 * so the wave winds down instead of repeating. A short hold, then the arm drops with the hand trailing and settles.
 */
function waveClip(): AuthoredClip {
  const prepare = 0.46
  const beats: Beat[] = [
    { length: 0.36, out: 58, in: 96, wristOut: -18, wristIn: 14, lift: -14, forward: 36 },
    { length: 0.31, out: 66, in: 94, wristOut: -14, wristIn: 12, lift: -16, forward: 38 },
    { length: 0.4, out: 72, in: 88, wristOut: -9, wristIn: 8, lift: -19, forward: 40 },
  ]
  const run = beatKeys(prepare, beats, 0.06, index => attend(13 + index, 2, 4 - index), 6, -64)
  const stroke: [number, number] = [prepare, run.end]
  const hold: [number, number] = [stroke[1], stroke[1] + 0.2]
  const end = hold[1] + 0.8
  return {
    id: 'wave-right',
    kind: 'gesture',
    duration: Math.round(end * 30) / 30,
    loop: false,
    groups: ['torso', 'head', 'rightArm'],
    bones: WAVE_BONES,
    keys: [
      { at: 0, pose: rest(WAVE_BONES) },
      // The eyes and head find the person before the arm moves; the shoulder dips and draws back.
      { at: 0.14, pose: { ...arm(-8, -78, -4, 6, -12, -6), ...attend(8, -1, 0) } },
      { at: 0.34, pose: { ...arm(8, -22, 28, 74, -52, -12), ...attend(12, 1.5, 2) } },
      ...run.keys,
      { at: hold[0] + 0.08, pose: { ...arm(5, -20, 40, 82, -62, 2), ...attend(14, 2, 3) } },
      { at: hold[1], pose: { ...arm(4, -21, 39, 80, -60, 4), ...attend(13, 2, 3) } },
      // Recovery: the arm drops with the hand trailing, overshoots the side a little and settles.
      { at: hold[1] + 0.34, pose: { ...arm(-6, -76, 8, 20, -18, 12), ...attend(5, 0, 1) } },
      { at: hold[1] + 0.56, pose: { ...arm(-3, -75, -2, 4, -4, -8), ...attend(1, 0, 0) } },
      { at: Math.round(end * 30) / 30, pose: rest(WAVE_BONES) },
    ],
    contacts: [],
    phases: { prepare: [0, prepare], stroke, hold, recover: [hold[1], Math.round(end * 30) / 30] },
    accents: run.accents,
    handTargets: [{ hand: ARM, start: 0.34, end: hold[1], direction: [-0.4472, 0.1789, 0.8763] }],
    exits: [0, hold[1], Math.round(end * 30) / 30],
  }
}

/**
 * A small, quick wave from a low arm: the elbow stays near the side, the forearm comes up in front of the chest, and the
 * hand flicks twice from the wrist. It suits a walk and a passing hello; the trunk barely turns.
 */
function smallWaveClip(): AuthoredClip {
  const bones: LibraryBone[] = ['chest', 'neck', 'head', `${ARM}Shoulder`, `${ARM}UpperArm`, `${ARM}LowerArm`, `${ARM}Hand`]
  const prepare = 0.3
  const look = (turn: number): KeyPose => ({
    chest: [1.5, -turn * 0.2, 0],
    neck: [-1, -turn * 0.3, 0],
    head: [1.5, -turn * 0.4, -2],
  })
  const beats: Beat[] = [
    { length: 0.28, out: 70, in: 92, wristOut: -24, wristIn: 18, lift: -58, forward: 30 },
    { length: 0.32, out: 74, in: 88, wristOut: -16, wristIn: 10, lift: -59, forward: 31 },
  ]
  const run = beatKeys(prepare, beats, 0.05, index => look(10 - index * 2), 2, -72)
  const hold: [number, number] = [run.end, run.end + 0.12]
  const end = Math.round((hold[1] + 0.56) * 30) / 30
  return {
    id: 'wave-small-right',
    kind: 'gesture',
    duration: end,
    loop: false,
    groups: ['torso', 'head', 'rightArm'],
    bones,
    keys: [
      { at: 0, pose: rest(bones) },
      { at: 0.12, pose: { ...arm(-6, -76, 2, 10, -20, -4), ...look(5) } },
      { at: 0.26, pose: { ...arm(2, -60, 26, 72, -60, -14), ...look(9) } },
      ...run.keys,
      { at: hold[1], pose: { ...arm(1, -60, 30, 80, -66, 0), ...look(7) } },
      { at: hold[1] + 0.26, pose: { ...arm(-4, -74, 6, 20, -16, 10), ...look(2) } },
      { at: end, pose: rest(bones) },
    ],
    contacts: [],
    phases: { prepare: [0, prepare], stroke: [prepare, run.end], hold, recover: [hold[1], end] },
    accents: run.accents,
    handTargets: [{ hand: ARM, start: 0.26, end: hold[1], direction: [-0.2425, 0, 0.9701] }],
    exits: [0, hold[1], end],
  }
}

/** The waves with either hand. */
export function gestureClips(): AuthoredClip[] {
  const right = waveClip()
  const small = smallWaveClip()
  return [right, mirrorClip(right, 'wave-left'), small, mirrorClip(small, 'wave-small-left')]
}
