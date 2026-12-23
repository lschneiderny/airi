import { bootstrapClientStorage, getBootProfileId, profileDatabase, resetClientStorageForTesting } from '@proj-airi/stage-shared/storage'
import { createPinia, disposePinia } from 'pinia'
import { prefixStorage } from 'unstorage'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { recipeStorageRepo } from '../database/repos/recipe-storage.repo'
import { storage } from '../database/storage'
import { useRecipesStore } from './recipes'

const records = prefixStorage(storage, 'recipes')
const stores: ReturnType<typeof createPinia>[] = []

/** Each store stands for one window. */
function createStore() {
  const pinia = createPinia()
  stores.push(pinia)
  return useRecipesStore(pinia)
}

describe('recipes store', () => {
  beforeEach(async () => {
    await records.clear()
    localStorage.removeItem('recipes/custom')
  })

  afterEach(async () => {
    for (const pinia of stores.splice(0))
      disposePinia(pinia)
    localStorage.removeItem('recipes/custom')
    await records.clear()
  })

  // A model proposal waits for the owner. After one approval it runs without asking again.
  it('keeps a model proposal unusable until the owner approves and enables it', async () => {
    const recipes = createStore()
    const proposal = (await recipes.propose({ name: 'Game night', description: 'Starts a game.', instructions: 'Open the game.', keywords: ['想玩粥了'] }, 'model'))!
    expect(recipes.usable.some(recipe => recipe.id === proposal.id)).toBe(false)

    await recipes.approve(proposal.id)
    await recipes.setEnabled(proposal.id, true)

    expect(recipes.usable.some(recipe => recipe.id === proposal.id)).toBe(true)
  })

  it('approves the owner own recipes as they are added', async () => {
    const recipes = createStore()
    await recipes.add({ name: 'Music', description: 'Plays music.', instructions: 'Play music.', keywords: [], enabled: true })

    expect(recipes.usable.map(recipe => recipe.name)).toEqual(['Music'])
  })

  // Editing changes what a recipe does, never who wrote it or whether the owner approved it.
  it('edits a recipe and keeps its source, switch, and approval', async () => {
    const recipes = createStore()
    const proposal = (await recipes.propose({ name: 'Summaries', description: 'Recaps.', instructions: 'List goals.', keywords: [] }, 'model'))!

    await recipes.update(proposal.id, { name: 'Recap', description: 'When the owner asks.', instructions: 'List goals and decisions.', keywords: ['总结'] }, undefined)

    expect(recipes.recipes.find(recipe => recipe.id === proposal.id)).toEqual({
      id: proposal.id,
      name: 'Recap',
      description: 'When the owner asks.',
      instructions: 'List goals and decisions.',
      keywords: ['总结'],
      source: 'model',
      enabled: false,
      approved: false,
    })
  })

  // The editor stays open while the owner switches or approves the recipe, maybe in another window.
  it('keeps every field of changes that overlap, and never brings a removed recipe back', async () => {
    const chat = createStore()
    const settings = createStore()
    const proposal = (await chat.propose({ name: 'Summaries', description: 'Recaps.', instructions: 'List goals.', keywords: [] }, 'model'))!

    await Promise.all([
      settings.update(proposal.id, { name: 'Recap', description: 'When the owner asks.', instructions: 'List goals and decisions.', keywords: ['总结'] }, undefined),
      chat.approve(proposal.id),
      chat.setEnabled(proposal.id, true),
    ])

    await vi.waitFor(() => expect(settings.recipes.find(recipe => recipe.id === proposal.id)).toMatchObject({ name: 'Recap', approved: true, enabled: true }))

    await chat.remove(proposal.id)
    await settings.setEnabled(proposal.id, false)

    expect(await records.getItemRaw(proposal.id)).toEqual({ id: proposal.id, updatedAt: expect.any(Number), deleted: true })
  })

  it('keeps the recipes across restarts and shows a change in every window', async () => {
    const chat = createStore()
    const settings = createStore()
    await settings.add({ name: 'Music', description: 'Plays music.', instructions: 'Play music.', keywords: [], enabled: true })
    const music = settings.recipes[0]!

    await vi.waitFor(() => expect(chat.usable.map(recipe => recipe.id)).toEqual([music.id]))
    const restarted = createStore()
    await vi.waitFor(() => expect(restarted.recipes.map(recipe => recipe.id)).toEqual([music.id]))

    await settings.remove(music.id)

    await vi.waitFor(() => expect(chat.recipes).toEqual([]))
    // The removal stays as a tombstone.
    expect(await records.getItemRaw(music.id)).toEqual({ id: music.id, updatedAt: expect.any(Number), deleted: true })
  })

  // ROOT CAUSE:
  // The recipe went before the storage of its cards. When the storage could not be cleared, nothing named the recipe any
  // more, so its values stayed for good.
  it.each(['remove', 'discard'] as const)('keeps a recipe whose storage cannot be cleared, so a second %s takes both', async (action) => {
    const recipes = createStore()
    const { id } = (await recipes.propose({ name: 'Water', description: '', instructions: 'Drink.', keywords: [] }, 'model'))!
    await recipeStorageRepo.set(id, 'profile', { value: 'private', version: 1, updatedAt: 1 })
    const { recipe_state } = profileDatabase(getBootProfileId())
    const refuse = () => {
      throw new Error('The database refused the deletion')
    }
    recipe_state.hook('deleting', refuse)

    await expect(recipes[action](id)).rejects.toThrow('The database refused the deletion').finally(() => recipe_state.hook('deleting').unsubscribe(refuse))
    expect((await records.getItemRaw<object>(id))).not.toHaveProperty('deleted')
    expect(await recipeStorageRepo.get(id, 'profile')).toMatchObject({ value: 'private' })

    await recipes[action](id)
    expect(recipes.recipes).toEqual([])
    expect(await recipeStorageRepo.get(id, 'profile')).toBeUndefined()
  })

  it('moves the recipes from localStorage once, with their ids and order, before it is ready', async () => {
    const stored = [
      { id: 'user:b', name: 'Second added first', description: '', instructions: 'B.', keywords: [], source: 'user', enabled: true, approved: true },
      { id: 'model:a', name: 'Added later', description: '', instructions: 'A.', keywords: ['a'], source: 'model', enabled: false, approved: false },
    ]
    await resetClientStorageForTesting({ bootstrap: false })
    localStorage.setItem('recipes/custom', JSON.stringify(stored))
    await bootstrapClientStorage()

    const recipes = createStore()
    await recipes.ready()

    expect(recipes.recipes).toEqual(stored)
    // The record of the earlier layout stays after the move, so a repair can read it again.
    expect(localStorage.getItem('recipes/custom')).not.toBeNull()
  })
})
