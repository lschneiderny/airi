import type { PlacementRect } from '@proj-airi/stage-shared/stage-placement'

import { isInsidePaddedRect } from './stage-click-through'

/**
 * How close the host cursor must come to the Controls Island to hold it, in DIP.
 *
 * The Island rides on her top edge, so while she walks it moves at her walking speed (270 to 350 DIP/s measured on KDE
 * for MMD and VRM). A pointer aimed at a moving button ends its move where the button was. Holding the Island once the pointer
 * comes this close lets the last correction land on a still button. It is about two dock buttons wide.
 */
export const controlsApproachDip = 64

/** How long the Island stays held after the pointer leaves it and its approach area. */
export const controlsReleaseMs = 250

export interface ControlsHoldState {
  /** Whether the Island stays where it is instead of following her. */
  held: boolean
  /** When the pointer was last on or near the Island, on the caller's clock; `null` before that. */
  lastNearMs: number | null
}

export interface ControlsHoldInput {
  nowMs: number
  /** The host cursor in window DIP; `null` when unknown. */
  cursor: { x: number, y: number } | null
  /** The Island's rect in window DIP; `null` while it is not laid out. */
  island: PlacementRect | null
  /**
   * The Island holds the pointer by itself: the pointer is on it, a press started on it, or its menu or a dialog is
   * open. It holds without a cursor reading, for a host whose cursor is unknown.
   */
  engaged: boolean
}

export function createControlsHoldState(): ControlsHoldState {
  return { held: false, lastNearMs: null }
}

/**
 * Decides whether the Controls Island stays where it is this frame.
 *
 * Use when:
 * - The desktop stage page places the Island on her while she walks
 *
 * Returns:
 * - Held while the Island is engaged or the cursor is within {@link controlsApproachDip} of it, and for
 *   {@link controlsReleaseMs} after both end, so a pointer that wavers at the edge does not let it jump.
 */
export function resolveControlsHold(state: ControlsHoldState, input: ControlsHoldInput): ControlsHoldState {
  const islandShown = input.island !== null && input.island.width > 0 && input.island.height > 0
  const near = input.engaged || (islandShown && isInsidePaddedRect(input.cursor, input.island, controlsApproachDip))
  if (near)
    return { held: true, lastNearMs: input.nowMs }
  const held = state.lastNearMs !== null && input.nowMs - state.lastNearMs < controlsReleaseMs
  return held === state.held ? state : { ...state, held }
}

/**
 * Whether the Island offers Stop walking.
 *
 * It is offered while she walks or a goal waits for her. Once offered, it stays while the Island is held, so a walk
 * that ends under a resting pointer does not slide the next button under it and turn the press into another action.
 */
export function offersStopWalking(offered: boolean, walkingOrHeld: boolean, islandHeld: boolean): boolean {
  return walkingOrHeld || (offered && islandHeld)
}
