import { describe, expect, it } from 'vitest'

import { createLocomotion } from '../locomotion'
import { GAIT_STYLE_BOUNDS } from '../locomotion/style'
import { WALK_URGENCY } from '../types'
import { DEFAULT_ARM_REST_POSE } from './arms'
import { BODY_CHANNELS, channelIndex } from './channels'
import { writeGaitChannels, writeWalkHand } from './gait-channels'
import { HAND_SHAPES } from './hand-shapes'

const DEG = Math.PI / 180

function walkHand(handCurl: number) {
  const out = new Float64Array(BODY_CHANNELS.length)
  writeWalkHand(handCurl, 'right', out)
  return out
}

describe('writeGaitChannels', () => {
  it('carries a pelvis shift toward her right onto the channel\'s -X, in leg lengths', () => {
    const legLength = 10
    const gait = createLocomotion({
      traits: { legLength, footBaselineY: 0, hipToAnkleY: 10, bindAnkles: { left: { x: 1, y: 0, z: 0 }, right: { x: -1, y: 0, z: 0 } } },
      seed: 7,
    })
    const anchor = (x: number) => ({ position: { x, y: 0, z: 0 }, yaw: 0 })
    const idle = gait.step({ now: 0, goalX: null, urgency: WALK_URGENCY, arriveFacing: 0, enabled: false, idleSupport: 0, plantedFeet: { left: anchor(1), right: anchor(-1) } }, 0)
    const out = new Float64Array(BODY_CHANNELS.length).fill(1)
    writeGaitChannels({ ...idle, body: { ...idle.body, pelvisLateral: 0.5 } }, legLength, out)
    expect(out[channelIndex('pelvisX')]).toBeCloseTo(-0.05, 12)
    // The gait drives no hip pitch; a channel it does not drive is cleared, not left from the last tick.
    expect(out[channelIndex('hipsPitch')]).toBe(0)
  })

  it('carries the pitch of each of the five links from the trunk to the head onto its own channel', () => {
    const gait = createLocomotion({
      traits: { legLength: 10, footBaselineY: 0, hipToAnkleY: 10, bindAnkles: { left: { x: 1, y: 0, z: 0 }, right: { x: -1, y: 0, z: 0 } } },
      seed: 7,
    })
    const anchor = (x: number) => ({ position: { x, y: 0, z: 0 }, yaw: 0 })
    const idle = gait.step({ now: 0, goalX: null, urgency: WALK_URGENCY, arriveFacing: 0, enabled: false, idleSupport: 0, plantedFeet: { left: anchor(1), right: anchor(-1) } }, 0)
    const out = new Float64Array(BODY_CHANNELS.length)
    writeGaitChannels({ ...idle, body: { ...idle.body, spinePitch: 0.01, midPitch: 0.02, chestPitch: 0.03, neckPitch: 0.04, headPitch: 0.05 } }, 10, out)
    expect((['lowerPitch', 'midPitch', 'upperPitch', 'neckPitch', 'headPitch'] as const).map(channel => out[channelIndex(channel)])).toEqual([0.01, 0.02, 0.03, 0.04, 0.05])
  })
})

describe('writeWalkHand', () => {
  it('leaves the rest hand at a hand curl of 1', () => {
    expect(walkHand(1).every(v => v === 0)).toBe(true)
  })

  it('reaches the fist, thumb and opposition included, at the top of the walk\'s hand curl', () => {
    const out = walkHand(GAIT_STYLE_BOUNDS.handCurl[1])
    const { fist } = HAND_SHAPES
    const rest = DEFAULT_ARM_REST_POSE
    expect(out[channelIndex('rightMiddle1')]).toBeCloseTo(fist.fingers[1][1] * DEG - rest.fingerCurl[2][1], 9)
    expect(out[channelIndex('rightThumb2')]).toBeCloseTo(fist.thumb[2] * DEG - rest.fingerCurl[0][2], 9)
    expect(out[channelIndex('rightOpposition')]).toBeCloseTo(fist.opposition * DEG - rest.opposition, 9)
    expect(out[channelIndex('leftMiddle1')]).toBe(0)
  })

  it('opens toward the open hand at the bottom, halfway between in the hand\'s closing order', () => {
    const [least] = GAIT_STYLE_BOUNDS.handCurl
    const full = walkHand(least)
    const half = walkHand((1 + least) / 2)
    const spread = channelIndex('rightSpread')
    const middle = channelIndex('rightMiddle1')
    expect(full[spread]).toBeCloseTo(HAND_SHAPES.open.spread * DEG - HAND_SHAPES.relaxed.spread * DEG, 9)
    // An opening hand unrolls its fingers before it fans them; the middle joint moves with the hand.
    expect(half[middle]).toBeCloseTo(full[middle] / 2, 9)
    expect(half[spread]).toBeLessThan(full[spread] / 2)
  })
})
