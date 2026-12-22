import type { BubbleCardOwner, BubblePart } from '../../../libs/bubble-cards'
import type { CardScript } from '../../../libs/bubble-cards/script'

import { storedFor } from '../../../libs/bubble-cards/card-storage'
import { useRecipeStorageStore } from '../../../stores/recipe-storage'
import { useRecipesStore } from '../../../stores/recipes'

/**
 * The storage that a card draws with: the storage of its recipe for the local user, as `script` reads
 * it. The card table chooses a card with it and the card draws with it, so both see the same value. The first call
 * starts the read, and the card draws again when the read ends. It also notes in `script` that the script gets the work
 * of another recipe, from the part or from the storage.
 */
export function storedOfCard(script: CardScript, owner: BubbleCardOwner, part: Pick<BubblePart, 'mixed'>): unknown {
  script.drewMixed ||= part.mixed === true
  if (owner.type !== 'recipe')
    return null
  // A preview of a change reads the storage of the recipe that the change replaces, as its cards will after approval.
  const recipeId = useRecipesStore().recipes.find(recipe => recipe.id === owner.id)?.replaces ?? owner.id
  const record = useRecipeStorageStore().recordOf(recipeId, 'local')
  script.drewMixed ||= record?.mixed === true
  return storedFor(script, record)
}
