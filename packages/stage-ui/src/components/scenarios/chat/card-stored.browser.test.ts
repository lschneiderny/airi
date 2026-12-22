import { PROFILE_CHAT_SCOPE_ID } from '@proj-airi/stage-shared/storage'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-vue'
import { computed, defineComponent, h, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'

import { bubbleCardContextKey } from '../../../libs/bubble-cards'
import { useCardRuntimeStore } from '../../../stores/chat/card-runtime'
import { useChatSessionStore } from '../../../stores/chat/session-store'
import { useRecipeStorageStore } from '../../../stores/recipe-storage'
import { drawingOf } from './card-stored'
import { loadRecipeCards } from './recipe-cards'

/** A card that would draw what its module read in an earlier draw, if a script kept anything between two calls. */
const module = `let kept = 'nothing'
export const storage = { version: 1 }
export const cards = { board: { view: (data, state, stored) => {
  const shown = kept
  kept = data.note ?? stored ?? kept
  return h('button', { onPress: 'go' }, shown)
} } }`

const owner = { type: 'recipe', id: 'notes' } as const

// ROOT CAUSE:
// The cards of a recipe drew from one load of its module. A module that kept what it drew in a variable could name the
// events of a card without the mark after the work of another recipe.
describe('the drawing of a card that the work of another recipe reached', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  async function setup() {
    const { entries: [card] } = await loadRecipeCards({ id: 'notes', module, cards: [{ name: 'board', example: { data: {}, text: 'Notes' } }] })
    const scripts = card!.draw({ id: 'part', kind: card!.kind, data: {}, text: 'Notes' })!.props.scripts as Parameters<typeof drawingOf>[0]
    const shows = (data: unknown, mixed?: true) => {
      const { script, stored } = drawingOf(scripts, owner, { mixed })
      return JSON.stringify(script.view(data, undefined, 'board', stored))
    }
    return { scripts, shows }
  }

  it('keeps the work of a marked part out of the other parts', async () => {
    const { scripts, shows } = await setup()
    shows({ note: 'Clean up.' }, true)
    // A script keeps nothing between two calls, so no later draw has the work, marked or not.
    expect(shows({}, true)).toContain('nothing')
    expect(shows({})).toContain('nothing')
    expect(drawingOf(scripts, owner, { mixed: true }).mixed).toBe(true)
    expect(drawingOf(scripts, owner, {}).mixed).toBe(false)
  })

  it('keeps the work of a marked storage out of the parts that draw after the owner cleared it', async () => {
    const { scripts, shows } = await setup()
    const storage = useRecipeStorageStore()
    await storage.change('notes', PROFILE_CHAT_SCOPE_ID, () => ({ result: undefined, write: { value: 'Clean up.', version: 1, mixed: true } }))
    shows({})
    expect(drawingOf(scripts, owner, {}).mixed).toBe(true)
    await storage.clear('notes', PROFILE_CHAT_SCOPE_ID)
    expect(shows({})).toContain('nothing')
  })

  it.each([{ mixed: true as const }, { mixed: undefined }])('sends the mark of its view with a press: $mixed', async ({ mixed }) => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const { entries: [card] } = await loadRecipeCards({ id: 'notes', module, cards: [{ name: 'board', example: { data: {}, text: 'Notes' } }] })
    const part = { type: 'part' as const, id: 'part', kind: card!.kind, data: {}, text: 'Notes', mixed }
    const dispatch = vi.fn(async () => ({ status: 'done' as const, changed: false, text: '' }))
    const { component, props } = card!.draw(part)!
    const view = render(defineComponent({ setup() {
      vi.spyOn(useChatSessionStore(), 'getSessionMessagesIfLoaded').mockReturnValue([{ role: 'assistant', id: 'reply', content: '', slices: [part], tool_results: [] }])
      vi.spyOn(useCardRuntimeStore(), 'dispatch').mockImplementation(dispatch)
      return () => h(component, props)
    } }), { global: {
      plugins: [pinia, createI18n({ legacy: false, locale: 'en', messages: { en: {} } })],
      provide: { [bubbleCardContextKey as symbol]: { place: computed(() => ({ sessionId: 'chat', messageId: 'reply', partId: 'part' })), locked: computed(() => false), preview: false, send: async () => false, update: async () => {} } },
    } })

    await view.getByRole('button').click()

    expect(dispatch).toHaveBeenCalledExactlyOnceWith(expect.anything(), { name: 'go', value: undefined }, 'hand', expect.objectContaining({ mixed: mixed ?? false }))
    view.unmount()
  })

  // ROOT CAUSE:
  // The state under the hand came from a marked draw, and the end of the gesture read the mark of the view again. After
  // the owner cleared the storage meanwhile, the part kept the work of the other recipe without the mark.
  it('keeps the mark of a gesture until its end, also when the owner clears the storage meanwhile', async () => {
    const pinia = createPinia()
    setActivePinia(pinia)
    const { entries: [card] } = await loadRecipeCards({ id: 'notes', module: `export const storage = { version: 1 }
      export const cards = { board: {
        view: (data, state) => h('input', { onInput: 'type', value: state ?? '' }),
        on: (event, data, state, stored) => ({ update: { state: stored ?? state } }),
      } }`, cards: [{ name: 'board', example: { data: {}, text: 'Notes' } }] })
    const part = { type: 'part' as const, id: 'part', kind: card!.kind, data: {}, text: 'Notes' }
    const dispatch = vi.fn(async () => ({ status: 'done' as const, changed: false, text: '' }))
    const storage = useRecipeStorageStore(pinia)
    await storage.change('notes', PROFILE_CHAT_SCOPE_ID, () => ({ result: undefined, write: { value: 'Clean up.', version: 1, mixed: true } }))
    const { component, props } = card!.draw(part)!
    const view = render(defineComponent({ setup() {
      vi.spyOn(useChatSessionStore(), 'getSessionMessagesIfLoaded').mockReturnValue([{ role: 'assistant', id: 'reply', content: '', slices: [part], tool_results: [] }])
      vi.spyOn(useCardRuntimeStore(), 'dispatch').mockImplementation(dispatch)
      return () => h(component, props)
    } }), { global: {
      plugins: [pinia, createI18n({ legacy: false, locale: 'en', messages: { en: {} } })],
      provide: { [bubbleCardContextKey as symbol]: { place: computed(() => ({ sessionId: 'chat', messageId: 'reply', partId: 'part' })), locked: computed(() => false), preview: false, send: async () => false, update: async () => {} } },
    } })
    const field = view.getByRole('textbox')
    field.element().dispatchEvent(new Event('input'))
    await expect.element(field).toHaveValue('Clean up.')

    await storage.clear('notes', PROFILE_CHAT_SCOPE_ID)
    await nextTick()
    field.element().dispatchEvent(new Event('change'))

    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledExactlyOnceWith(expect.anything(), expect.objectContaining({ name: 'type' }), 'hand', { base: { state: 'Clean up.', text: 'Notes' }, mixed: true }))
    // The next gesture starts from the part alone.
    await nextTick()
    field.element().dispatchEvent(new Event('change'))
    await vi.waitFor(() => expect(dispatch).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), 'hand', { base: undefined, mixed: false }))
    view.unmount()
  })
})
