import en from '@proj-airi/i18n/locales/en'

import { exportToJSON } from '@proj-airi/ccc'
import { DEFAULT_CHARACTER_PROFILE, initialCharacterState } from '@proj-airi/stage-shared/character-state'
import { storage } from '@proj-airi/stage-ui/database/storage'
import { importAiriCardPackage } from '@proj-airi/stage-ui/services/airi-card-import-export'
import { characterStateContext, useCharacterStateStore } from '@proj-airi/stage-ui/stores/character-state'
import { useMemoryStore } from '@proj-airi/stage-ui/stores/memory'
import { useAiriCardStore } from '@proj-airi/stage-ui/stores/modules/airi-card'
import { createPinia, disposePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanup, render } from 'vitest-browser-vue'
import { userEvent } from 'vitest/browser'
import { createI18n } from 'vue-i18n'
import { createMemoryHistory, createRouter } from 'vue-router'
import { toast } from 'vue-sonner'

import AiriCards from './index.vue'

import 'virtual:uno.css'

vi.mock('@proj-airi/stage-ui/services/airi-card-import-export', async importOriginal => ({
  ...await importOriginal<typeof import('@proj-airi/stage-ui/services/airi-card-import-export')>(),
  importAiriCardPackage: vi.fn(),
}))
vi.mock('vue-sonner', async importOriginal => ({
  ...await importOriginal<typeof import('vue-sonner')>(),
  toast: vi.fn(),
}))

let pinia: ReturnType<typeof createPinia>

beforeEach(async () => {
  localStorage.clear()
  await storage.clear('memory')
  pinia = createPinia()
  let now = 1
  vi.spyOn(Date, 'now').mockImplementation(() => now++)
})

afterEach(async () => {
  cleanup()
  disposePinia(pinia)
  vi.restoreAllMocks()
  localStorage.clear()
  await storage.clear('memory')
})

it('restores imported memories and character state under the newly created card id', async () => {
  const memories = [{ description: 'First', body: 'Tea.' }, { description: 'Second', body: 'Minecraft.' }]
  const characterState = initialCharacterState('imported-card', DEFAULT_CHARACTER_PROFILE, characterStateContext(Date.now()))
  vi.mocked(importAiriCardPackage).mockResolvedValue({ card: exportToJSON({ name: 'Imported Luna', version: '1.0.0' }), memories, characterState })
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: AiriCards }] })
  await router.push('/')
  const screen = await render(AiriCards, {
    global: {
      plugins: [pinia, router, createI18n({ legacy: false, locale: 'en', messages: { en } })],
    },
  })
  const cards = useAiriCardStore(pinia)
  const memory = useMemoryStore(pinia)
  let newCardId = ''
  cards.$onAction(({ name, after }) => {
    if (name === 'addCard')
      after((id) => { newCardId = id })
  })
  const importedStates: unknown[][] = []
  useCharacterStateStore(pinia).$onAction(({ name, args }) => {
    if (name === 'importRecord')
      importedStates.push(args)
  })
  let timeout: ReturnType<typeof setTimeout> | undefined
  const imported = new Promise<void>((resolve, reject) => {
    timeout = setTimeout(() => reject(new Error('Import did not finish')), 5000)
    vi.mocked(toast).mockImplementationOnce(() => {
      resolve()
      return 'imported'
    })
  })
  try {
    // The upload button opens this input. The package reader is mocked, so the file content is not read.
    await userEvent.upload(screen.container.querySelector('input[type="file"]')!, new File(['zip'], 'card.zip'))
    await imported
    expect(cards.getCard(newCardId)?.name).toBe('Imported Luna')
    expect(memory.entries.map(({ description, body, persona }) => ({ description, body, persona }))).toEqual(memories.map(entry => ({ ...entry, persona: newCardId })))
    expect(importedStates).toEqual([[newCardId, characterState]])
  }
  finally {
    clearTimeout(timeout)
  }
})

it('gives a card imported without a model the model on the stage', async () => {
  vi.mocked(importAiriCardPackage).mockResolvedValue({ card: exportToJSON({ name: 'Imported Rin', version: '1.0.0' }), memories: [], characterState: null })
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: AiriCards }] })
  await router.push('/')
  const screen = await render(AiriCards, {
    global: {
      plugins: [pinia, router, createI18n({ legacy: false, locale: 'en', messages: { en } })],
    },
  })
  const cards = useAiriCardStore(pinia)
  cards.cards.set('default', cards.builtInCard)
  cards.activeCardId = 'default'
  cards.selectedAvatarModelId = 'default-live2d-avatar-model'
  let newCardId = ''
  cards.$onAction(({ name, after }) => {
    if (name === 'addCard')
      after((id) => { newCardId = id })
  })
  const imported = new Promise<void>((resolve) => {
    vi.mocked(toast).mockImplementationOnce(() => {
      resolve()
      return 'imported'
    })
  })

  await userEvent.upload(screen.container.querySelector('input[type="file"]')!, new File(['zip'], 'card.zip'))
  await imported

  const airi = cards.getCard(newCardId)?.extensions.airi
  expect(airi?.avatarModels.find(model => model.id === airi.defaultAvatarModelId)?.displayModelId).toBe('preset-live2d-1')
})
