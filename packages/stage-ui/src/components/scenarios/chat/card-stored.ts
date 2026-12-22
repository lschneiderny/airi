import type { BubbleCardOwner, BubblePart } from '../../../libs/bubble-cards'
import type { CardScripts } from '../../../libs/bubble-cards/recipe-scripts'
import type { CardScript } from '../../../libs/bubble-cards/script'

import { PROFILE_CHAT_SCOPE_ID } from '@proj-airi/stage-shared/storage'

import { storedFor } from '../../../libs/bubble-cards/card-storage'
import { useRecipeStorageStore } from '../../../stores/recipe-storage'
import { useRecipesStore } from '../../../stores/recipes'

/**
 * What a card draws a part with: the storage of its recipe in the chat space of the profile as the script reads it, and
 * the load of its module, which is the `mixed` one when the part or the storage can hold the work of another recipe. The
 * card table chooses a card with it and the card draws with it, so both see the same value. The first call starts the
 * read of the storage, and the card draws again when the read ends.
 */
export function drawingOf(scripts: CardScripts, owner: BubbleCardOwner | undefined, part: Pick<BubblePart, 'mixed'>): { script: CardScript, mixed: boolean, stored: unknown } {
  // A preview of a change reads the storage of the recipe that the change replaces, as its cards will after approval.
  const record = owner?.type === 'recipe'
    ? useRecipeStorageStore().recordOf(useRecipesStore().recipes.find(recipe => recipe.id === owner.id)?.replaces ?? owner.id, PROFILE_CHAT_SCOPE_ID)
    : undefined
  const mixed = part.mixed === true || record?.mixed === true
  const script = mixed ? scripts.mixed : scripts.own
  return { script, mixed, stored: storedFor(script, record) }
}
