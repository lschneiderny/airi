import type { PlacementRect } from '@proj-airi/stage-shared/stage-placement'

import type { ChatAttentionTarget } from '../../shared/eventa'

/**
 * Horizontal overlap in DIP below which a chat beside her home does not cover it. The magnet snaps a chat flush against
 * her home rectangle and can let it go there a few DIP over the edge, and her rectangle at home is an estimate within a
 * few DIP; neither is a chat she would walk into.
 */
export const CHAT_HOME_OVERLAP_DIP = 16

/**
 * Whether the open chat covers her home: a free chat whose screen rectangle overlaps her rectangle at home
 * (`StageCharacterPlacement.homeBounds`, on the home display), so the walk home would take her into it. The director
 * holds its automatic walk home while this is true. An attached chat follows its anchor and never counts. Both
 * rectangles are in screen DIP; the chat must reach more than `CHAT_HOME_OVERLAP_DIP` across her.
 *
 * @example
 * chatCoversHome({ visible: true, attached: false, bounds: { x: 447, y: 420, width: 520, height: 640 } }, { x: 502, y: 513, width: 372, height: 558 })
 * // => true
 */
export function chatCoversHome(chat: ChatAttentionTarget, home: PlacementRect | null | undefined): boolean {
  const bounds = chat.bounds
  if (!chat.visible || chat.attached || !bounds || !home)
    return false
  const across = Math.min(bounds.x + bounds.width, home.x + home.width) - Math.max(bounds.x, home.x)
  return across > CHAT_HOME_OVERLAP_DIP && bounds.y < home.y + home.height && bounds.y + bounds.height > home.y
}
