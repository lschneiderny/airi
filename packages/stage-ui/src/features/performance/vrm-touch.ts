import type { TouchReactionIntent, TouchReport } from '@proj-airi/character-mind'
import type { TouchRegion } from '@proj-airi/motion-driver-humanoid/library'
import type { VrmInteractionTarget } from '@proj-airi/stage-ui-three'

/** How a VRM answers a touch: the expression its own emote plays and the library region Natural reacts with, if any. */
export interface VrmTouchResponse {
  expression: 'happy' | 'surprised' | 'relaxed'
  region: TouchRegion | null
}

/**
 * The local response to a touched VRM bone, used where the character mind has no VRM performer: the classic window,
 * the animation mode, and a model still loading. A foot gets an expression and no body reaction.
 */
export function vrmLocalTouch(target: VrmInteractionTarget): VrmTouchResponse {
  if (target === 'head')
    return { expression: 'happy', region: 'head' }
  if (target === 'leftFoot' || target === 'rightFoot')
    return { expression: 'relaxed', region: null }
  return { expression: 'surprised', region: target.startsWith('left') ? 'left' : 'right' }
}

/**
 * The poke a touched VRM bone reports to the character mind, as the MMD and Live2D classifiers report theirs; null for a
 * foot, which the mind has no region for. The VRM collider knows the side, not the point, so a poke on an arm lands at
 * the middle of that side: x runs to the viewer's right, her left as she faces the viewer.
 */
export function vrmTouchReport(target: VrmInteractionTarget): TouchReport | null {
  if (target === 'head')
    return { gesture: 'poke', region: 'head', point: { x: 0, y: 0 } }
  if (target === 'leftFoot' || target === 'rightFoot')
    return null
  return { gesture: 'poke', region: 'body', point: { x: target.startsWith('left') ? 0.5 : -0.5, y: 0 } }
}

/**
 * How the VRM performs the mind's touch reaction: the same expression and library region as the local response to the
 * touched bone. The VRM classifier reports no pets, so a pet's end, which cleanup can still send, performs nothing.
 */
export function vrmTouchAnswer(intent: TouchReactionIntent): VrmTouchResponse | null {
  if (intent.gesture !== 'poke')
    return null
  if (intent.region === 'head')
    return { expression: 'happy', region: 'head' }
  return { expression: 'surprised', region: intent.point.x >= 0 ? 'left' : 'right' }
}
