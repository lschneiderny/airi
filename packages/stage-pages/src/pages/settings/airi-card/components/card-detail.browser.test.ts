import en from '@proj-airi/i18n/locales/en'

import { DEFAULT_CHARACTER_PROFILE, initialCharacterState } from '@proj-airi/stage-shared/character-state'
import { dialogLifecycleKey } from '@proj-airi/stage-ui/composables/dialog-lifecycle'
import { storage } from '@proj-airi/stage-ui/database/storage'
import { exportAiriCardPackage } from '@proj-airi/stage-ui/services/airi-card-import-export'
import { useBackgroundStore } from '@proj-airi/stage-ui/stores/background'
import { characterStateContext, useCharacterStateStore } from '@proj-airi/stage-ui/stores/character-state'
import { useDisplayModelsStore } from '@proj-airi/stage-ui/stores/display-models'
import { useAiriCardStore } from '@proj-airi/stage-ui/stores/modules/airi-card'
import { createPinia, disposePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from 'vitest-browser-vue'
import { defineComponent } from 'vue'
import { createI18n } from 'vue-i18n'

import CardDetail from './card-detail.vue'

import 'virtual:uno.css'

vi.mock('@proj-airi/stage-ui/services/airi-card-import-export', () => ({
  exportAiriCardPackage: vi.fn(async () => new Blob(['card'])),
}))
vi.mock('@proj-airi/stage-ui/composables/download', () => ({
  useDownload: () => ({ download: vi.fn() }),
}))

describe('card detail', () => {
  let pinia: ReturnType<typeof createPinia>

  beforeEach(async () => {
    await storage.clear('memory')
    vi.mocked(exportAiriCardPackage).mockClear()
    localStorage.clear()
    pinia = createPinia()
  })

  afterEach(async () => {
    cleanup()
    disposePinia(pinia)
    vi.unstubAllGlobals()
    localStorage.clear()
    await storage.clear('memory')
  })

  // The store calls `useI18n()` at its own setup, so the first call to
  // `useAiriCardStore` must happen while a component with the i18n plugin is
  // mounted. Mounting the detail on a placeholder id before the card exists
  // gives the store that context, and `rerender` then points it at the card.
  async function renderDetail(provide: Record<symbol, unknown> = {}) {
    const screen = await render(CardDetail, {
      props: { cardId: 'placeholder' },
      global: {
        provide,
        plugins: [pinia, createI18n({ legacy: false, locale: 'en', messages: { en } })],
      },
    })
    const cardId = await useAiriCardStore(pinia).addCard({ name: 'Luna', version: '1.0.0' }, 'scratch')
    await screen.rerender({ cardId })
    // The detail loads the display models on mount. The test must not end before it.
    await expect.poll(() => useDisplayModelsStore(pinia).displayModels.length).toBeGreaterThan(0)
    return { screen, cardId }
  }

  /** Puts one picture into the gallery of the card. */
  async function showPicture(screen: Awaited<ReturnType<typeof renderDetail>>['screen'], cardId: string): Promise<string> {
    const backgroundStore = useBackgroundStore(pinia)
    const backgroundId = 'bg-test'
    await expect.poll(() => backgroundStore.loading).toBe(false)
    backgroundStore.entries = new Map([[backgroundId, {
      id: backgroundId,
      type: 'journal',
      characterId: cardId,
      title: 'Test image',
      blob: new Blob(['image'], { type: 'image/png' }),
      createdAt: 0,
    }]])
    await screen.rerender({ cardId })

    await expect.element(screen.getByRole('img', { name: 'Test image' })).toBeVisible()
    return backgroundId
  }

  it('offers the model editor only for the active character', async () => {
    const { screen, cardId } = await renderDetail()
    const cards = useAiriCardStore(pinia)
    // The first card of a device without characters becomes active. Another card takes that place here.
    await cards.activateCard(await cards.addCard({ name: 'Iru', version: '1.0.0' }, 'scratch'))
    expect(cards.activeCardId).not.toBe(cardId)
    // The editor shows the model of the active character. Another character must not open it and change the chat.
    expect(screen.getByRole('button', { name: 'Edit model' }).elements()).toHaveLength(0)

    await cards.activateCard(cardId)
    await screen.getByRole('button', { name: 'Edit model' }).click()

    expect(screen.emitted('model')).toEqual([[cardId]])
  })

  it('backs up only the card own persisted memories and its character state from a fresh store', async () => {
    const global = {
      plugins: [pinia, createI18n({ legacy: false, locale: 'en', messages: { en } })],
    }
    const host = await render(defineComponent({
      setup() {
        useAiriCardStore()
        return () => null
      },
    }), { global })
    const cardId = await useAiriCardStore(pinia).addCard({ name: 'Luna', version: '1.0.0' }, 'scratch')
    host.unmount()
    const own = { description: 'Favorite game', body: 'Minecraft.' }
    await storage.setItemRaw('memory:own', { id: 'own', persona: cardId, updatedAt: 1, ...own })
    await storage.setItemRaw('memory:general', { id: 'general', updatedAt: 2, description: 'Shared', body: 'Do not export.' })
    // The leader owns the record; this window only asks for it.
    const characterState = initialCharacterState(cardId, DEFAULT_CHARACTER_PROFILE, characterStateContext(Date.now()))
    const exportRecord = vi.spyOn(useCharacterStateStore(pinia), 'exportRecord').mockResolvedValue(characterState)

    const screen = await render(CardDetail, {
      props: { cardId },
      global,
    })
    let timeout: ReturnType<typeof setTimeout> | undefined
    const exported = new Promise<Parameters<typeof exportAiriCardPackage>[0]>((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('Export did not start')), 5000)
      vi.mocked(exportAiriCardPackage).mockImplementationOnce(async (args) => {
        resolve(args)
        return new Blob(['card'])
      })
    })
    try {
      await screen.getByRole('button', { name: 'Back up', exact: true }).click()
      const args = await exported
      expect(args.backup?.memories).toEqual([own])
      expect(exportRecord).toHaveBeenCalledWith(cardId)
      expect(args.backup?.characterState).toEqual(characterState)
      expect(exportAiriCardPackage).toHaveBeenCalledTimes(1)
    }
    finally {
      clearTimeout(timeout)
    }
  })

  it('pins a background to the card', async () => {
    const { screen, cardId } = await renderDetail()
    const backgroundId = await showPicture(screen, cardId)
    await screen.getByRole('button', { name: 'Set as background' }).click()

    await expect.poll(() => useAiriCardStore(pinia).cards.get(cardId)?.extensions.airi.modules.activeBackgroundId).toBe(backgroundId)
    useBackgroundStore(pinia).entries = new Map()
  })

  it('reports the native delete confirmation only while it is open', async () => {
    const events: string[] = []
    const { screen, cardId } = await renderDetail({
      [dialogLifecycleKey as symbol]: {
        opened: (dialog: string) => {
          events.push(`${dialog} opened`)
          return () => events.push(`${dialog} closed`)
        },
      },
    })
    await showPicture(screen, cardId)
    vi.stubGlobal('confirm', () => {
      events.push('asked')
      return false
    })
    // The card itself has a delete button too, before the gallery.
    await screen.getByRole('button', { name: 'Delete', exact: true }).last().click()

    expect(events).toEqual(['delete-confirmation opened', 'asked', 'delete-confirmation closed'])
    useBackgroundStore(pinia).entries = new Map()
  })
})
