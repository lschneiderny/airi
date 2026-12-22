import type { Recipe, RecipeContent, RecipePermission } from '@proj-airi/core-agent'

import type { RecipeAcceptResult, RecipeAddResult, RecipeEditResult, RecipeGrant, RecipeGrantResult, RecipeRecord } from '../database/repos/recipes.repo'

import { errorMessageFrom } from '@moeru/std'
import { isStartableRecipe, usableRecipes } from '@proj-airi/core-agent'
import { useCrossWindowChannel } from '@proj-airi/stage-shared/composables'
import { isEqual } from 'es-toolkit'
import { nanoid } from 'nanoid'
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'

import { recipesRepo } from '../database/repos/recipes.repo'
import { useRecipeStorageStore } from './recipe-storage'

export type { RecipeAddResult, RecipeEditResult, RecipeGrant, RecipeGrantResult } from '../database/repos/recipes.repo'

/** The fields that the owner writes in the recipe editor. */
export type RecipeFields = RecipeContent

export type { DecisionAction, Recipe, RecipeCard, RecipePermission } from '@proj-airi/core-agent'

/**
 * Recipes the owner keeps: the owner's own and model proposals.
 * IndexedDB keeps the recipes. After each change, the other windows read them again.
 *
 * Use when:
 * - A run decides which recipes it can use, or Settings > Memory lists them.
 *
 * Expects:
 * - Only the owner approves a recipe. A model proposal stays unapproved until then.
 */
export const useRecipesStore = defineStore('recipes', () => {
  const records = ref<RecipeRecord[]>([])
  const { data: changed, post } = useCrossWindowChannel<string[]>('airi:recipes')
  let pendingLoad: Promise<void> = Promise.resolve()

  const recipes = computed(() => records.value.map(record => record.recipe))
  const usable = computed(() => usableRecipes(recipes.value))
  /**
   * The usable recipes that a conversation can start (see `isStartableRecipe`). The `/` menu, the code words of a
   * message, and the recipe tool read this list, and the host narrows it for each turn.
   */
  const startable = computed(() => usable.value.filter(isStartableRecipe))
  /**
   * The recipes that an answer of a decision can lead to: each one with steps or a decision. A change that waits is no
   * target, because an approval moves it into its recipe and its id goes.
   */
  const decisionTargets = computed(() => recipes.value.filter(recipe => !recipe.replaces && isStartableRecipe(recipe)))

  /** Reads the recipes again, after the reads that started before. */
  function load() {
    pendingLoad = pendingLoad.catch(() => {}).then(async () => {
      let live = await recipesRepo.list()
      // No two recipes share a name, also when a restored backup brought one (see `renameSharedNames`).
      if (await recipesRepo.renameSharedNames(live, Date.now()))
        live = await recipesRepo.list()
      // A new array gives the readers new lists of recipes, so keep the array when nothing changed.
      if (!isEqual(live, records.value))
        records.value = live
    })
    return pendingLoad
  }

  /**
   * Resolves after every read that started before the call, the first read included.
   * Until then, `recipes` is empty because nothing is read yet, not because the owner has no recipes.
   */
  function ready() {
    return pendingLoad.catch(() => {})
  }

  /** Reads the recipes again after a change, and tells the other windows. */
  async function publish(ids: string[]) {
    await load()
    post(ids)
  }

  /**
   * Adds a recipe at the end of the list. Resolves to the recipe as stored, or `undefined` when another recipe has its
   * name. See `recipesRepo.add`.
   */
  async function insert(recipe: Recipe, options?: { freeNames?: boolean }): Promise<Recipe | undefined> {
    const result = await recipesRepo.add([recipe], Date.now(), options)
    // A taken name changes nothing, and the read shows the page the recipe that has it.
    if (result === 'name-taken') {
      await load()
      return undefined
    }
    await publish([recipe.id])
    return result[0]
  }

  /**
   * Changes some fields of one recipe on its stored record, so a change never brings back an older value of another field.
   * Its place in the list stays. A removed recipe stays removed.
   */
  async function change(id: string, fields: Partial<Recipe>) {
    // A recipe that turns on starts a new turn of its cards, so the timers of an earlier turn leave.
    const turnsOn = fields.enabled === true && recipes.value.find(recipe => recipe.id === id)?.enabled === false
    if (await recipesRepo.change(id, turnsOn ? { ...fields, enabledId: nanoid() } : fields, Date.now()))
      await publish([id])
  }

  async function setEnabled(id: string, enabled: boolean) {
    await change(id, { enabled })
  }

  /** The owner's one-time authorization. Later uses need no prompt. */
  async function approve(id: string) {
    await change(id, { approved: true })
  }

  /** Adds an owner recipe. The owner wrote it, so it starts approved. */
  async function add(recipe: Omit<Recipe, 'id' | 'source' | 'approved'>): Promise<RecipeAddResult> {
    return await insert({ ...recipe, id: `user:${nanoid()}`, source: 'user', approved: true }) ? 'added' : 'name-taken'
  }

  /**
   * Stores a recipe that the owner did not write: a proposal of the model, or a recipe from a file. It waits
   * unapproved and disabled until the owner reviews it. A recipe from a file takes the next free name, for example
   * `Water 2`. A proposal keeps its name, and resolves to `undefined` when another recipe has it.
   */
  async function propose(recipe: RecipeFields, source: 'model' | 'imported') {
    return insert({ ...recipe, id: `${source}:${nanoid()}`, source, approved: false, enabled: false }, { freeNames: source === 'imported' })
  }

  /**
   * Changes what a recipe does with the fields that the owner changed. A field that `fields` leaves out keeps its stored
   * value. The source, the switch, and the approval stay. `shownModule` is the code that the page showed with the session
   * lanes in `fields`, and `grants` are the switches of capabilities that it showed. See `recipesRepo.edit`.
   */
  async function update(id: string, fields: Partial<Omit<RecipeFields, 'permissions'>> & Pick<Recipe, 'keepsSessionMode'>, shownModule: string | undefined, grants: readonly RecipeGrant[] = []): Promise<RecipeEditResult> {
    const result = await recipesRepo.edit(id, fields, shownModule, grants, Date.now())
    // A taken name changes nothing, and the read shows the page the recipe that has it.
    if (result === 'name-taken')
      await load()
    else if (result !== 'gone')
      await publish([id])
    return result
  }

  /**
   * Stores a change that the model proposes to a recipe, with only the fields that the change changes. It waits
   * unapproved until the owner decides. See `recipesRepo.proposeChange` for where it goes. Resolves to the record that
   * took it, `undefined` when the recipe is gone, or `name-taken` when another recipe has the new name.
   */
  async function proposeChange(targetId: string, fields: Partial<RecipeFields>): Promise<Recipe | undefined | 'name-taken'> {
    const record = await recipesRepo.proposeChange(targetId, fields, `model:${nanoid()}`, Date.now())
    if (record === 'name-taken') {
      await load()
      return record
    }
    if (!record)
      return undefined
    await publish([record.id])
    return record.recipe
  }

  /**
   * Approves a recipe that waits, and turns it on. A change of an approved recipe moves into that recipe. See
   * `recipesRepo.accept`. `shown` is what the owner saw. A record whose content differs from it stays, and the result
   * says `stale`. Every window and conversation that waits on the recipe hears the decision.
   */
  async function accept(id: string, shown: RecipeContent): Promise<RecipeAcceptResult> {
    const result = await recipesRepo.accept(id, shown, Date.now())
    const target = recipes.value.find(recipe => recipe.id === id)?.replaces
    await publish(target ? [id, target] : [id])
    if (result === 'accepted')
      announce(id, true)
    return result
  }

  /** The listeners of the decisions of the owner, in this window. Other windows hear them over the channel. */
  const deciders = new Set<(id: string, approved: boolean) => void>()
  const { data: decided, post: postDecision } = useCrossWindowChannel<{ id: string, approved: boolean }>('airi:recipe-decisions')
  watch(decided, (decision) => {
    if (decision)
      deciders.forEach(listener => listener(decision.id, decision.approved))
  })

  /** Tells every window that the owner approved or removed a recipe that waits, by its id. */
  function announce(id: string, approved: boolean) {
    deciders.forEach(listener => listener(id, approved))
    postDecision({ id, approved })
  }

  /**
   * Listens to the decisions of the owner on recipes that wait, from Settings or a card of any conversation. An approval
   * card that waits on the same recipe ends with the decision. Returns the function that stops it.
   */
  function onDecided(listener: (id: string, approved: boolean) => void) {
    deciders.add(listener)
    return () => deciders.delete(listener)
  }

  /**
   * Turns the asking of one capability off or on, from the answer "always allow" to a question or from the page of the
   * timers. The switch holds for the purpose that the owner saw, and the result says `stale` when the recipe declares
   * another purpose now. See `recipesRepo.grant`.
   */
  async function setPermissionAllowed(id: string, kind: RecipePermission['kind'], purpose: string, allowed: boolean): Promise<RecipeGrantResult> {
    const result = await recipesRepo.grant(id, [{ kind, purpose, allowed }], Date.now())
    // A switch for a purpose of before reads the recipe again, so the page shows the purpose of now.
    if (result === 'granted')
      await publish([id])
    else if (result === 'stale')
      await load()
    return result
  }

  /** Removes a recipe, with what its cards stored for every account. */
  async function remove(id: string) {
    await recipesRepo.remove([id], Date.now())
    await useRecipeStorageStore().removeRecipe(id)
    await publish([id])
    announce(id, false)
  }

  /**
   * Removes a recipe of the model that still waits for approval, when no call of the chat took it. A recipe that the
   * owner approved meanwhile stays, with what its cards stored. See `recipesRepo.discard`.
   */
  async function discard(id: string) {
    if (!await recipesRepo.discard(id, Date.now()))
      return
    await useRecipeStorageStore().removeRecipe(id)
    await publish([id])
    announce(id, false)
  }

  async function resetState() {
    await recipesRepo.clear()
    await useRecipeStorageStore().clearAll()
    await load()
    post([])
  }

  function reload() {
    void load().catch(error => console.warn('[recipes] Failed to read the recipes:', errorMessageFrom(error)))
  }
  watch(changed, reload)
  reload()

  return {
    recipes,
    usable,
    startable,
    decisionTargets,
    ready,
    load,
    setEnabled,
    approve,
    add,
    propose,
    proposeChange,
    accept,
    onDecided,
    update,
    setPermissionAllowed,
    remove,
    discard,
    resetState,
  }
})
