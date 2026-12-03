import { describe, expect, it } from 'vitest'

import { DEG } from './channels'
import { ArmTrack } from './gesture-arms'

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
