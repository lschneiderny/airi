import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'

import { CardScript } from '../../../libs/bubble-cards/script'
import { useRecipeStorageStore } from '../../../stores/recipe-storage'
import { defineScriptCard } from './bubble-cards'

const module = `export const storage = { version: 1 }
export const cards = { board: { view: () => h('p', {}, 'Notes') } }`

// The end of a drag stores the state that the script of the view made. The script can keep what it drew before in a
// variable, so the view must know that the work of another recipe reached the script.
describe('a card script that drew the work of another recipe', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  async function setup() {
    const script = await CardScript.load(module, 'recipe-notes.js')
    const card = defineScriptCard({ kind: 'recipe/notes/board', owner: { type: 'recipe', id: 'notes' }, script, name: 'board' })
    return { script, draw: (mixed?: true) => card.draw({ id: 'part', kind: card.kind, data: {}, text: 'Notes', mixed }) }
  }

  it('notes a marked part, and keeps the note when it draws other parts', async () => {
    const { script, draw } = await setup()
    draw()
    expect(script.drewMixed).toBe(false)
    draw(true)
    draw()
    expect(script.drewMixed).toBe(true)
  })

  it('notes a marked storage of its recipe', async () => {
    const { script, draw } = await setup()
    await useRecipeStorageStore().write('notes', 'local', 'Clean up.', 1, true)
    draw()
    expect(script.drewMixed).toBe(true)
  })
})
