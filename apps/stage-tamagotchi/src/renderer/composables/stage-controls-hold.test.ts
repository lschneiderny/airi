import type { ControlsHoldInput, ControlsHoldState } from './stage-controls-hold'

import { describe, expect, it } from 'vitest'

import { controlsApproachDip, controlsReleaseMs, createControlsHoldState, offersStopWalking, resolveControlsHold } from './stage-controls-hold'

const island = { x: 400, y: 520, width: 40, height: 208 }

function step(state: ControlsHoldState, input: Partial<ControlsHoldInput> & { nowMs: number }) {
  return resolveControlsHold(state, { cursor: null, island, engaged: false, ...input })
}

describe('resolveControlsHold', () => {
  // Issue 442: on KDE the pointer aimed at a walking Island ended its move where Stop walking had been, so the press
  // reached her canvas or the desktop.
  it('holds the Island once the cursor comes within the approach distance, before it reaches a button', () => {
    const outside = step(createControlsHoldState(), { nowMs: 0, cursor: { x: island.x - controlsApproachDip - 1, y: 577 } })
    expect(outside.held).toBe(false)

    const approaching = step(outside, { nowMs: 16, cursor: { x: island.x - controlsApproachDip, y: 577 } })
    expect(approaching.held).toBe(true)
  })

  it('keeps holding for the release time after the cursor leaves, then lets the Island follow her again', () => {
    let state = step(createControlsHoldState(), { nowMs: 0, cursor: { x: 420, y: 577 } })
    state = step(state, { nowMs: 100, cursor: { x: 420, y: 577 } })
    state = step(state, { nowMs: 116, cursor: { x: 1200, y: 577 } })
    state = step(state, { nowMs: 100 + controlsReleaseMs - 1, cursor: { x: 1200, y: 577 } })
    expect(state.held).toBe(true)

    state = step(state, { nowMs: 100 + controlsReleaseMs, cursor: { x: 1200, y: 577 } })
    expect(state.held).toBe(false)
  })

  it('holds an engaged Island without a cursor reading', () => {
    expect(step(createControlsHoldState(), { nowMs: 0, engaged: true }).held).toBe(true)
  })

  it('does not hold an Island that is not laid out', () => {
    expect(step(createControlsHoldState(), { nowMs: 0, cursor: { x: 0, y: 0 }, island: { x: 0, y: 0, width: 0, height: 0 } }).held).toBe(false)
  })
})

describe('offersStopWalking', () => {
  // Issue 442: the walk ended while the pointer rested on Stop walking, Chat slid under it, and the press opened the chat.
  it('keeps Stop walking under a held Island after the walk ends, and drops it once the Island is released', () => {
    expect(offersStopWalking(true, false, true)).toBe(true)
    expect(offersStopWalking(true, false, false)).toBe(false)
  })

  it('does not offer Stop walking on hover alone', () => {
    expect(offersStopWalking(false, false, true)).toBe(false)
  })
})
