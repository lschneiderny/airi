import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'

import type { Quat } from '../metrics'

import { HZ, multiply } from '@proj-airi/qa-tools/t2-3d/metrics/math'
import { describe, expect, it } from 'vitest'

import { moves, rotX, rotY, trace } from '../reports/test-runs'
import { readTalk } from './reading'

const DEG = Math.PI / 180
const SECONDS = 24
/** She talks from 2 s to 22 s: one stretch of 20 s. */
const TALK = [2, 22] as const
const rotZ = (a: number): Quat => [0, 0, Math.sin(a / 2), Math.cos(a / 2)]
const wave = (degrees: number, hz: number) => (t: number) => degrees * DEG * Math.sin(2 * Math.PI * hz * t)
const still = () => 0

interface Body {
  /** The hips' yaw and pitch, the chest's pitch and roll and the head's yaw on the chest, radians at a time. */
  readonly hips?: (t: number) => number
  readonly hipsPitch?: (t: number) => number
  readonly chestPitch?: (t: number) => number
  readonly chestRoll?: (t: number) => number
  readonly head?: (t: number) => number
  /** Each upper arm's angle about x, which carries the hand along an arc of one arm length. */
  readonly left?: (t: number) => number
  readonly right?: (t: number) => number
  /** Each shoulder's roll on the chest, which lifts the upper arm's joint and the arm that hangs from it. */
  readonly shoulders?: (t: number) => number
  readonly level?: (t: number) => number
}

function read(body: Body) {
  const chest = (t: number) => multiply(rotX(body.chestPitch?.(t) ?? 0), rotZ(body.chestRoll?.(t) ?? 0))
  const world = (bone: MotionTraceBone, t: number): Quat => {
    if (bone === 'hips')
      return multiply(rotY(body.hips?.(t) ?? 0), rotX(body.hipsPitch?.(t) ?? 0))
    if (bone === 'spine')
      return [0, 0, 0, 1]
    if (bone === 'neck' || bone === 'head')
      return multiply(chest(t), rotY(body.head?.(t) ?? 0))
    const arm = bone.startsWith('left') ? body.left : bone.startsWith('right') ? body.right : undefined
    if (bone.endsWith('Shoulder'))
      return multiply(chest(t), rotZ(body.shoulders?.(t) ?? 0))
    return arm ? multiply(chest(t), rotX(arm(t))) : chest(t)
  }
  const level = body.level ?? ((t: number) => t >= TALK[0] && t < TALK[1] ? 0.5 : 0)
  const input = trace({ seconds: SECONDS, scenario: 'talk', world })
  const reading = readTalk(input, Array.from({ length: input.trace.frames }, (_, frame) => level(frame / HZ)))
  if (!reading.values)
    throw new Error('the trace has no talk to read')
  return { seconds: reading.seconds, ...reading.values }
}

/** A stroke out at `first` and each 2 s after it, and back 1 s later: each way a minimum-jerk move over `seconds`. */
function strokes(first: number, seconds: (stroke: number) => number, radians = 0.4) {
  return moves(Array.from({ length: SECONDS / 2 }, (_, stroke) => [
    { start: first + 2 * stroke, duration: seconds(stroke), by: radians },
    { start: first + 2 * stroke + 1, duration: seconds(stroke), by: -radians },
  ]).flat())
}

describe('readTalk', () => {
  it('reads the head against the chest, in the band of its rate', () => {
    const slow = read({ head: wave(4, 1), chestRoll: wave(5, 1) })
    // The reading's filters pass 0.88 of a 1 Hz motion between 0.5 and 2 Hz, and 0.06 of it above 2 Hz.
    expect(slow.headTurnMid / (4 / Math.SQRT2)).toBeCloseTo(0.88, 1)
    expect(slow.headTurnFast).toBeLessThan(0.1 * slow.headTurnMid)
    // The chest's own roll carries the head and is not the head's.
    expect(slow.headTiltMid).toBeLessThan(0.05)
    expect(slow.headNodMid).toBeLessThan(0.05)
    const fast = read({ head: wave(1, 4) })
    expect(fast.headTurnFast / (1 / Math.SQRT2)).toBeCloseTo(0.78, 1)
    expect(fast.headTurnMid).toBeLessThan(0.1 * fast.headTurnFast)
    // A sine's mean speed is four times its size times its rate.
    expect(slow.headSpeed).toBeCloseTo(16, 0)
    expect(slow.headStill).toBeLessThan(0.15)
  })

  it('reads how much the head\'s vigour changes from second to second, and how much of it carries into the next', () => {
    // A 1 Hz turn of 2 degrees for 4 s, then of 6 degrees for 4 s: a second's mean speed is 8 or 24 degrees a second,
    // a deviation of 8 over a mean of 16, and three seconds of four are followed by one like them.
    const spells = read({ head: t => wave(Math.floor(t / 4) % 2 ? 6 : 2, 1)(t) })
    expect(spells.headVigourVariety).toBeCloseTo(0.5, 1)
    expect(spells.headVigourCarry).toBeCloseTo(0.5, 1)
    expect(read({ head: wave(4, 1) }).headVigourVariety).toBeLessThan(0.02)
  })

  it('reads only the stretches of talk', () => {
    const silent = read({ head: t => t < TALK[0] || t >= TALK[1] ? wave(8, 1)(t) : 0 })
    expect(silent.seconds).toBeCloseTo(20, 9)
    expect(silent.headSpeed).toBeLessThan(0.5)
    expect(silent.headStill).toBeGreaterThan(0.98)
  })

  it('tells the strokes two hands make together from the strokes each makes alone', () => {
    const together = read({ left: strokes(0, () => 0.4), right: strokes(0, () => 0.4) })
    expect(together.handsAlone).toBe(0)
    expect(together.handsTogether).toBeGreaterThan(0.95)
    const inTurn = read({ left: strokes(0, () => 0.4), right: strokes(0.5, () => 0.4) })
    expect(inTurn.handsAlone).toBe(1)
    expect(inTurn.handsTogether).toBeLessThan(0)
  })

  it('reads how much the strokes\' lengths vary', () => {
    const one = read({ left: strokes(0, () => 0.4), right: still })
    expect(one.strokeSecondsVariety).toBeLessThan(0.05)
    // Lengths of 0.4 s and 0.8 s in turn: a deviation of 0.2 s over a mean of 0.6 s.
    const two = read({ left: strokes(0, stroke => stroke % 2 ? 0.4 : 0.8), right: still })
    expect(two.strokeSecondsVariety).toBeCloseTo(1 / 3, 1)
  })

  it('reads how often, how far, how fast and how long the hands stroke, and how much of the time they are still', () => {
    // One hand strokes out or back each second of the 20 s of talk, 0.4 arm lengths in 0.4 s each time.
    const one = read({ left: strokes(0, () => 0.4), right: still })
    expect(one.strokeRate).toBeCloseTo(60, 0)
    expect(one.strokeTravel).toBeCloseTo(0.4, 1)
    expect(one.strokeSeconds).toBeCloseTo(0.4, 1)
    // A minimum-jerk move peaks at 1.875 times its mean speed; the reading's smoothing takes a little off.
    expect(one.strokeSpeed / 1.875).toBeCloseTo(1, 0)
    expect(one.strokeTravelVariety).toBeLessThan(0.05)
    // 0.4 arm lengths a second for one hand and none for the other, and both still for 0.6 s of each second.
    expect(one.handSpeed).toBeCloseTo(0.2, 1)
    expect(one.handsStill).toBeCloseTo(0.6, 1)
    // The arm swings about the chest's side axis: the hand goes up and forward, not to the side.
    expect(one.handUpMid + one.handForeMid).toBeGreaterThan(0.05)
    expect(one.handSideMid).toBeLessThan(0.001)
  })

  it('reads a hand that the shoulder carries, with an arm that does not move against the chest', () => {
    expect(read({ shoulders: still }).handSideMid).toBeLessThan(0.001)
    // The joint sits half an arm length up the shoulder, so a roll of 10 degrees takes it 0.087 arm lengths aside.
    expect(read({ shoulders: wave(10, 1) }).handSideMid / (0.087 / Math.SQRT2)).toBeCloseTo(0.88, 1)
  })

  it('reads the chest by rate and how far it carries the head', () => {
    const nodding = read({ chestPitch: wave(5, 1) })
    expect(nodding.trunkNodMid / (5 / Math.SQRT2)).toBeCloseTo(0.88, 1)
    expect(nodding.trunkTurnMid + nodding.trunkTiltMid).toBeLessThan(0.05)
    expect(nodding.trunkSpeed).toBeCloseTo(20, 0)
    // A nod carries the head forward and back over the hips, and not to the side.
    expect(nodding.headForeMid).toBeGreaterThan(1)
    expect(nodding.headSideMid).toBeLessThan(0.01 * nodding.headForeMid)
    expect(read({ chestRoll: wave(5, 1) }).headSideMid).toBeGreaterThan(1)
  })

  it('reads how far a part\'s vigour follows the loudness of speech', () => {
    // Loud and soft seconds in turn.
    const level = (t: number) => t >= TALK[0] && t < TALK[1] ? (Math.floor(t) % 2 ? 0.7 : 0.3) : 0
    expect(read({ head: t => Math.floor(t) % 2 ? wave(6, 1)(t) : wave(2, 1)(t), level }).headLoudness).toBeGreaterThan(0.9)
    expect(read({ head: t => Math.floor(t) % 2 ? wave(2, 1)(t) : wave(6, 1)(t), level }).headLoudness).toBeLessThan(-0.9)
    expect(Math.abs(read({ head: wave(4, 1), level }).headLoudness)).toBeLessThan(0.3)
  })

  it('reads the size, the variety, the length and the speed of the chest\'s nods and counts its tilts', () => {
    // A nod down and back each second, of 4, 6 and 8 degrees in turn: a deviation of 1.63 over a mean of 6.
    const nod = (t: number) => [4, 6, 8][Math.floor(t) % 3] * DEG * (1 - Math.cos(2 * Math.PI * t)) / 2
    const reading = read({ chestPitch: nod, chestRoll: wave(3, 0.5) })
    expect(reading.trunkNodSize).toBeCloseTo(6, 0)
    expect(reading.trunkNodVariety).toBeCloseTo(0.27, 1)
    // Each swing, down or back, takes half a second: 6 degrees in it is 12 degrees a second.
    expect(reading.trunkNodSeconds).toBeCloseTo(0.5, 1)
    expect(reading.trunkNodSpeed).toBeCloseTo(12, 0)
    // A 0.5 Hz roll of 3 degrees each way swings 6 degrees twice in each 2 s.
    expect(reading.trunkTiltSwings).toBeCloseTo(60, -1)
    expect(read({ chestPitch: wave(0.5, 1) }).trunkNodSize).toBeNaN()
  })

  it('reads the hips\' speed against the facing', () => {
    expect(read({ hips: wave(3, 0.5) }).hipsSpeed).toBeCloseTo(6, 0)
  })

  it('reads a slow nod of the chest and the hips in the slow band', () => {
    // A 0.25 Hz nod: the filters pass most of it between 0.1 and 0.5 Hz and little of it above.
    const slow = read({ chestPitch: wave(4, 0.25), hipsPitch: wave(2, 0.25) })
    expect(slow.trunkNodSlow / (4 / Math.SQRT2)).toBeGreaterThan(0.7)
    expect(slow.trunkNodMid).toBeLessThan(0.2 * slow.trunkNodSlow)
    expect(slow.hipsNodSlow / (2 / Math.SQRT2)).toBeGreaterThan(0.7)
    expect(slow.hipsNodMid).toBeLessThan(0.2 * slow.hipsNodSlow)
    expect(slow.hipsTiltSlow + slow.trunkTiltSlow).toBeLessThan(0.05)
    const quick = read({ hipsPitch: wave(2, 1) })
    expect(quick.hipsNodMid / (2 / Math.SQRT2)).toBeCloseTo(0.88, 1)
    expect(quick.hipsNodSlow).toBeLessThan(0.2 * quick.hipsNodMid)
  })

  it('reads how far the chest\'s motion is the hips\' own', () => {
    expect(read({ chestPitch: wave(4, 0.4), hipsPitch: wave(2, 0.4) }).hipsTrunkNod).toBeGreaterThan(0.95)
    expect(read({ chestPitch: wave(4, 0.4), hipsPitch: wave(-2, 0.4) }).hipsTrunkNod).toBeLessThan(-0.95)
    // Rates that share no cycle in a window: neither follows the other.
    expect(Math.abs(read({ chestPitch: wave(4, 0.4), hipsPitch: wave(2, 1.3) }).hipsTrunkNod)).toBeLessThan(0.3)
  })

  it('reads how far the head\'s and the chest\'s vigour rise and fall together', () => {
    // Lively and calm seconds in turn, for both or for each in the other's calm second.
    const lively = (odd: boolean, hz: number) => (t: number) => (Math.floor(t) % 2 === 1) === odd ? wave(6, hz)(t) : wave(2, hz)(t)
    expect(read({ head: lively(true, 1), chestPitch: lively(true, 1) }).headTrunkVigour).toBeGreaterThan(0.9)
    expect(read({ head: lively(true, 1), chestPitch: lively(false, 1) }).headTrunkVigour).toBeLessThan(-0.9)
    const spells = read({ chestPitch: t => wave(Math.floor(t / 4) % 2 ? 6 : 2, 1)(t) })
    expect(spells.trunkVigourVariety).toBeCloseTo(0.5, 1)
    expect(spells.trunkVigourCarry).toBeCloseTo(0.5, 1)
  })

  it('reads how much more a part moves after a voice onset', () => {
    // The level steps up each second, which Natural's detector hears as an onset.
    const level = (t: number) => t >= TALK[0] && t < TALK[1] ? (t % 1 < 0.6 ? 0.6 : 0.1) : 0
    const steady = read({ head: wave(4, 0.73), level })
    expect(steady.headOnsetResponse).toBeCloseTo(1, 1)
    const locked = read({ head: moves(Array.from({ length: SECONDS }, (_, second) => ({ start: second + 0.1, duration: 0.4, by: (second % 2 ? -4 : 4) * DEG }))), level })
    expect(locked.headOnsetResponse).toBeGreaterThan(2)
  })

  it('leaves out an onset whose stretch runs past the end of her talk', () => {
    // One onset a second, the last 0.3 s before the talk ends; the head moves only once she has stopped talking.
    const level = (t: number) => t >= TALK[0] && t < TALK[1] ? ((t + 0.3) % 1 < 0.6 ? 0.6 : 0.1) : 0
    const after = read({ head: t => t >= TALK[1] ? wave(20, 2)(t) : wave(1, 0.73)(t), level })
    expect(after.headOnsetResponse).toBeLessThan(1.5)
  })
})
