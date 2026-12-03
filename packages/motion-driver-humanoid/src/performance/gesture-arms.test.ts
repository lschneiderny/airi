import { describe, expect, it } from 'vitest'

import { DEG } from './channels'
import { ArmTrack, followerInverse } from './gesture-arms'

describe('armTrack', () => {
  it('starts a follow-on form unsettled, so its own settle waits for the arm to arrive', () => {
    const track = new ArmTrack('left', () => 0.4)
    const key = new Float64Array(26)
    key[2] = 40 * DEG
    track.reachForm(key, null, 0, 0.5)
    const settledKey = key.slice()
    settledKey[2] = 35 * DEG
    track.settleTo(settledKey, 1)
    expect(track.settled).toBe(true)
    const next = key.slice()
    next[3] = 20 * DEG
    track.followOn(next, 1.1, 0.5)
    expect(track.settled).toBe(false)
  })
})

describe('followerInverse', () => {
  it('inverts the follower at its clamped tension when the rest or doze K takes the tension out of [0, 1]', () => {
    for (const used of [0, 1]) {
      expect(followerInverse(3, -0.25, used)).toEqual(followerInverse(3, 0, used))
      expect(followerInverse(3, 1.2, used)).toEqual(followerInverse(3, 1, used))
    }
  })
})
