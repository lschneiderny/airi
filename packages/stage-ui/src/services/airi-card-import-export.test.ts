import type { ccv3 } from '@proj-airi/ccc'
import type { CharacterProfile } from '@proj-airi/stage-shared/character-state'

import type { AiriCard, AiriExtension } from '../types/airiCard'

import JSZip from 'jszip'

import { exportToJSON } from '@proj-airi/ccc'
import { applyEvent, DEFAULT_CHARACTER_PROFILE, initialCharacterState } from '@proj-airi/stage-shared/character-state'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { characterStateContext } from '../stores/character-state'
import { DisplayModelFormat, useDisplayModelsStore } from '../stores/display-models'
import { exportAiriCardPackage, importAiriCardPackage } from './airi-card-import-export'

describe('airi card package import/export', () => {
  it('preserves all configured wake pronunciations while excluding local conflict ownership', async () => {
    setActivePinia(createPinia())
    const displayModelsStore = useDisplayModelsStore()
    const card = createCard()
    card.extensions.airi.defaultAvatarModelId = undefined
    card.extensions.airi.wakeWords = [{ text: 'AIRI', modelId: 'kws-vocabulary', pronunciations: [['a', 'ri'], ['ai', 'li']] }]
    const exported = await exportAiriCardPackage({ card, displayModelsStore })
    const imported = await importAiriCardPackage({ file: new File([exported], 'voice-card.zip'), displayModelsStore })
    expect(airiFrom(imported.card).wakeWords).toEqual(card.extensions.airi.wakeWords)
    expect(airiFrom(imported.card)).not.toHaveProperty('pronunciationOwners')
  })

  beforeEach(() => {
    setActivePinia(createPinia())
    vi.unstubAllGlobals()
  })

  it('exports shareable fields, sanitizes runtime state, and restores display models', async () => {
    const displayModelsStore = useDisplayModelsStore()
    const fetch = vi.fn(async () => new Response('preset-vrm-model'))
    vi.stubGlobal('fetch', fetch)
    vi.spyOn(displayModelsStore, 'getDisplayModel').mockResolvedValue({
      id: 'preset-vrm-1',
      format: DisplayModelFormat.VRM,
      type: 'url' as const,
      url: '/assets/avatar.vrm',
      name: 'AvatarSample_A',
      importedAt: 1,
    })
    mockAddDisplayModel(displayModelsStore, 'display-model-imported')

    const exported = await exportAiriCardPackage({ card: createCard(), displayModelsStore })
    const zip = await JSZip.loadAsync(await exported.arrayBuffer())
    const cardJson = await readJson<ccv3.CharacterCardV3>(zip, 'card.json')
    const imported = await importAiriCardPackage({ file: new File([exported], 'card.zip'), displayModelsStore })
    const airi = airiFrom(cardJson)

    expect(fetch).toHaveBeenCalledWith('/assets/avatar.vrm')
    expect(await readJson(zip, 'manifest.json')).toMatchObject({ format: 'airi-character-card', version: 1, resources: { displayModel: { path: 'models/body-model.vrm', format: DisplayModelFormat.VRM, name: 'AvatarSample_A.vrm' } } })
    expect(await zip.file('models/body-model.vrm')?.async('string')).toBe('preset-vrm-model')
    expect(cardJson.data).toMatchObject({ name: 'AIRI / Test Card', creator: '', tags: [], mes_example: '' })
    expect(airi.modules).toMatchObject({ consciousness: { provider: 'openai', model: 'gpt-4o' }, speech: { provider: 'elevenlabs', model: 'eleven', voice_id: 'alloy' } })
    expect(airi.contextWindow).toBe(42)
    expect(airiFrom(imported.card).contextWindow).toBe(42)
    expect(airi.temperature).toBe(0.3)
    expect(airiFrom(imported.card).temperature).toBe(0.3)
    expect(airi.modules).not.toHaveProperty('activeBackgroundId')
    expect(airi.modules.artistry).not.toHaveProperty('workflowId')
    expect(airi.agents).toEqual({})
    expect(displayModelsStore.addDisplayModel).toHaveBeenCalledWith(DisplayModelFormat.VRM, expect.objectContaining({ name: 'AvatarSample_A.vrm' }))
    expect(airiFrom(imported.card).avatarModels[0]).toMatchObject({ displayModelId: 'display-model-imported', type: 'vrm' })
    expect(airiFrom(imported.card).defaultAvatarModelId).toBe(airiFrom(imported.card).avatarModels[0].id)
  })

  it('keeps the selected Live2D control policy through package transfer', async () => {
    const displayModelsStore = useDisplayModelsStore()
    const card = createCard('local-live2d')
    card.extensions.airi.avatarModels = [{
      id: 'selected-avatar-model',
      displayModelId: 'local-live2d',
      type: 'live2d',
      config: { controls: {
        disabledExpressions: ['smile'],
        disabledMotions: ['motions/idle.motion3.json'],
      } },
    }]
    vi.spyOn(displayModelsStore, 'getDisplayModel').mockResolvedValue({
      id: 'local-live2d',
      format: DisplayModelFormat.Live2dZip,
      type: 'file',
      file: new File(['live2d-archive'], 'model.zip'),
      name: 'model.zip',
      importedAt: 1,
    })
    mockAddDisplayModel(displayModelsStore, 'imported-live2d')

    const exported = await exportAiriCardPackage({ card, displayModelsStore })
    const zip = await JSZip.loadAsync(await exported.arrayBuffer())
    expect(await readJson(zip, 'manifest.json')).toMatchObject({
      resources: { displayModel: { controls: {
        disabledExpressions: ['smile'],
        disabledMotions: ['motions/idle.motion3.json'],
      } } },
    })
    expect(airiFrom(await readJson<ccv3.CharacterCardV3>(zip, 'card.json')).avatarModels).toEqual([])

    const imported = await importAiriCardPackage({ file: new File([exported], 'card.zip'), displayModelsStore })
    expect(airiFrom(imported.card).avatarModels[0]).toMatchObject({
      displayModelId: 'imported-live2d',
      type: 'live2d',
      config: { controls: {
        disabledExpressions: ['smile'],
        disabledMotions: ['motions/idle.motion3.json'],
      } },
    })
    expect(airiFrom(imported.card).avatarModels[0].id).not.toBe('selected-avatar-model')
  })

  it('applies the share-field whitelist to externally edited package JSON', async () => {
    const displayModelsStore = useDisplayModelsStore()
    const source = exportToJSON(createCard('preset-live2d-1'))
    source.data.extensions.third_party = { token: 'do-not-import' }
    airiFrom(source).temperature = 2.5

    const imported = await importAiriCardPackage({
      file: await packageFile(source),
      displayModelsStore,
    })
    const airi = airiFrom(imported.card)

    expect(imported.card.data).toMatchObject({
      name: 'AIRI / Test Card',
      nickname: 'Tester',
      character_version: '1.2.3',
      description: 'Description',
      creator: '',
      tags: [],
      mes_example: '',
    })
    expect(imported.card.data.extensions).not.toHaveProperty('third_party')
    // A temperature outside 0 to 2 is dropped, so the imported card sends none.
    expect(airi).not.toHaveProperty('temperature')
    expect(airi.modules).not.toHaveProperty('activeBackgroundId')
    expect(airi.modules.artistry).not.toHaveProperty('workflowId')
    expect(airi.agents).toEqual({})
  })

  it('classifies invalid packages', async () => {
    const emptyZip = new JSZip()
    const invalidJsonZip = new JSZip()
    const displayModelsStore = useDisplayModelsStore()
    invalidJsonZip.file('manifest.json', '{')
    const cases = [
      [new File(['not zip'], 'card.zip'), { code: 'invalid-file', message: 'Invalid zip file' }],
      [new File([await emptyZip.generateAsync({ type: 'arraybuffer' })], 'empty.zip'), { code: 'missing-file' }],
      [new File([await invalidJsonZip.generateAsync({ type: 'arraybuffer' })], 'invalid-json.zip'), { cause: expect.any(SyntaxError), code: 'invalid-file' }],
      [await packageFile(exportToJSON(createCard()), { version: 2 }), { code: 'invalid-file' }],
    ] as const

    for (const [file, expected] of cases)
      await expect(importAiriCardPackage({ file, displayModelsStore })).rejects.toMatchObject(expected)
  })

  it('preserves Tachie archives and their compound extension', async () => {
    const displayModelsStore = useDisplayModelsStore()
    vi.spyOn(displayModelsStore, 'getDisplayModel').mockResolvedValue({
      id: 'tachie-model',
      format: DisplayModelFormat.TachieZip,
      type: 'file',
      file: new File(['tachie-model'], 'character.tachie.zip'),
      name: 'character.tachie.zip',
      importedAt: 1,
    })
    mockAddDisplayModel(displayModelsStore, 'imported-tachie')

    const exported = await exportAiriCardPackage({
      card: createCard('tachie-model'),
      displayModelsStore,
    })
    const zip = await JSZip.loadAsync(await exported.arrayBuffer())
    const imported = await importAiriCardPackage({
      file: new File([exported], 'card.zip'),
      displayModelsStore,
    })

    expect(await readJson(zip, 'manifest.json')).toMatchObject({
      resources: {
        displayModel: {
          path: 'models/body-model.tachie.zip',
          format: DisplayModelFormat.TachieZip,
          name: 'character.tachie.zip',
        },
      },
    })
    expect(await zip.file('models/body-model.tachie.zip')?.async('string')).toBe('tachie-model')
    expect(displayModelsStore.addDisplayModel).toHaveBeenCalledWith(
      DisplayModelFormat.TachieZip,
      expect.objectContaining({ name: 'character.tachie.zip' }),
    )
    expect(airiFrom(imported.card).avatarModels[0]).toMatchObject({ displayModelId: 'imported-tachie', type: 'tachie' })
    expect(airiFrom(imported.card).defaultAvatarModelId).toBe(airiFrom(imported.card).avatarModels[0].id)
  })

  it('round trips two memories without their original ownership', async () => {
    const displayModelsStore = useDisplayModelsStore()
    const card = createCard()
    card.extensions.airi.avatarModels = []
    const memories = [
      { description: 'Favorite game', body: 'Minecraft.' },
      { description: 'Favorite drink', body: 'Tea.' },
    ]
    const exported = await exportAiriCardPackage({ card, displayModelsStore, backup: { memories, characterState: null } })
    const zip = await JSZip.loadAsync(await exported.arrayBuffer())
    expect(await readJson(zip, 'manifest.json')).toMatchObject({ resources: { memories: { path: 'memories.json' } } })
    const imported = await importAiriCardPackage({ file: new File([exported], 'memories.zip'), displayModelsStore })
    expect(imported.memories).toEqual(memories)
  })

  it('imports a package without a memories resource with no memories', async () => {
    const imported = await importAiriCardPackage({
      file: await packageFile(exportToJSON(createCard()), { resources: {} }),
      displayModelsStore: useDisplayModelsStore(),
    })
    expect(imported.memories).toEqual([])
  })

  it('imports a package with only a display model resource', async () => {
    const displayModelsStore = useDisplayModelsStore()
    mockAddDisplayModel(displayModelsStore, 'model-only')
    const zip = await JSZip.loadAsync(await (await packageFile(exportToJSON(createCard()), {
      resources: { displayModel: { path: 'model.vrm', format: DisplayModelFormat.VRM, name: 'model.vrm' } },
    })).arrayBuffer())
    zip.file('model.vrm', 'model')
    const imported = await importAiriCardPackage({
      file: new File([await zip.generateAsync({ type: 'arraybuffer' })], 'model.zip'),
      displayModelsStore,
    })
    expect(imported.memories).toEqual([])
    expect(airiFrom(imported.card).avatarModels[0]).toMatchObject({ displayModelId: 'model-only', type: 'vrm' })
  })

  it('rejects malformed memories rather than importing unvalidated entries', async () => {
    const zip = await JSZip.loadAsync(await (await packageFile(exportToJSON(createCard()), {
      resources: { memories: { path: 'memories.json' } },
    })).arrayBuffer())
    zip.file('memories.json', JSON.stringify([{ description: 'Invalid', body: 42 }]))
    await expect(importAiriCardPackage({
      file: new File([await zip.generateAsync({ type: 'arraybuffer' })], 'invalid-memories.zip'),
      displayModelsStore: useDisplayModelsStore(),
    })).rejects.toMatchObject({ code: 'invalid-file', message: 'Invalid memories.json' })
  })

  it('round trips the character profile and the character state record', async () => {
    const displayModelsStore = useDisplayModelsStore()
    const profile: CharacterProfile = { resting: { valence: 0.4, energy: -0.2, tension: 0.3 }, startingStage: 'friendly' }
    const card = createCard()
    card.extensions.airi.avatarModels = []
    card.extensions.airi.modules.character = profile
    const context = characterStateContext(Date.now())
    const state = applyEvent(initialCharacterState('source-card', profile, context), {
      kind: 'significant-positive',
      id: 'moment-1',
      atMs: context.nowMs,
      reason: 'shared a good moment',
    }, profile, context)

    const exported = await exportAiriCardPackage({ card, displayModelsStore, backup: { memories: [], characterState: state } })
    const zip = await JSZip.loadAsync(await exported.arrayBuffer())
    expect(await readJson(zip, 'manifest.json')).toMatchObject({ resources: { characterState: { path: 'character-state.json' } } })
    expect(airiFrom(await readJson<ccv3.CharacterCardV3>(zip, 'card.json')).modules.character).toEqual(profile)

    const imported = await importAiriCardPackage({ file: new File([exported], 'state.zip'), displayModelsStore })
    expect(airiFrom(imported.card).modules.character).toEqual(profile)
    // The record keeps everything but its card id, which the store replaces with the new card's.
    expect({ ...imported.characterState, cardId: state.cardId }).toEqual(state)
    expect(imported.characterState?.mood.contributions.map(contribution => contribution.id)).toEqual(['moment-1'])
  })

  it('shares a card and its profile, walking baseline, pep and idle habits included, without its memories or state record', async () => {
    const displayModelsStore = useDisplayModelsStore()
    const profile: CharacterProfile = { resting: { valence: 0.2, energy: 0, tension: 0.2 }, startingStage: 'stranger', gait: { width: -0.6, sway: 0.6 }, pep: 0.65, habits: { families: { postures: 1.5 }, signature: ['hands-behind'] } }
    const card = createCard()
    card.extensions.airi.avatarModels = []
    card.extensions.airi.modules.character = profile
    const exported = await exportAiriCardPackage({ card, displayModelsStore })
    const zip = await JSZip.loadAsync(await exported.arrayBuffer())
    expect(zip.file('memories.json')).toBeNull()
    expect(zip.file('character-state.json')).toBeNull()

    const imported = await importAiriCardPackage({ file: new File([exported], 'share.zip'), displayModelsStore })
    expect(airiFrom(imported.card).modules.character).toEqual(profile)
    expect(imported.memories).toEqual([])
    expect(imported.characterState).toBeNull()
  })

  it('backs up a card with its memories and a state record whose pacing survives import', async () => {
    const displayModelsStore = useDisplayModelsStore()
    const card = createCard()
    card.extensions.airi.avatarModels = []
    const context = characterStateContext(Date.now())
    const pacing = { lastSpokenAtMs: context.nowMs - 60_000, unanswered: 2, awaitingSinceMs: context.nowMs - 30_000, damp: { depth: 0.5, sinceMs: context.nowMs - 30_000 }, lastOwnDayAtMs: context.nowMs - 3_600_000 }
    const state = { ...initialCharacterState('source-card', DEFAULT_CHARACTER_PROFILE, context), pacing }
    const memories = [{ description: 'Favorite drink', body: 'Tea.' }]
    const exported = await exportAiriCardPackage({ card, displayModelsStore, backup: { memories, characterState: state } })
    const zip = await JSZip.loadAsync(await exported.arrayBuffer())
    expect(zip.file('memories.json')).not.toBeNull()
    expect(zip.file('character-state.json')).not.toBeNull()

    const imported = await importAiriCardPackage({ file: new File([exported], 'backup.zip'), displayModelsStore })
    expect(imported.memories).toEqual(memories)
    expect(imported.characterState?.pacing).toEqual(pacing)
  })

  it('imports a package without a profile or state with the default profile and no state record', async () => {
    const card = createCard()
    card.extensions.airi.avatarModels = []
    const imported = await importAiriCardPackage({
      file: await packageFile(exportToJSON(card), { resources: {} }),
      displayModelsStore: useDisplayModelsStore(),
    })
    expect(airiFrom(imported.card).modules.character).toEqual(DEFAULT_CHARACTER_PROFILE)
    expect(imported.characterState).toBeNull()
  })

  it('replaces a profile with out-of-range values by the default profile', async () => {
    const source = exportToJSON(createCard())
    const airi = airiFrom(source)
    airi.avatarModels = []
    Object.assign(airi.modules, { character: { resting: { valence: 5, energy: 0, tension: -1 }, startingStage: 'intimate' } })
    const imported = await importAiriCardPackage({ file: await packageFile(source), displayModelsStore: useDisplayModelsStore() })
    expect(airiFrom(imported.card).modules.character).toEqual(DEFAULT_CHARACTER_PROFILE)
  })

  it('imports a card with a corrupted character state entry and no state record', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const card = createCard()
    card.extensions.airi.avatarModels = []
    const zip = await JSZip.loadAsync(await (await packageFile(exportToJSON(card), {
      resources: { characterState: { path: 'character-state.json' } },
    })).arrayBuffer())
    zip.file('character-state.json', '{"version": 1, "mood": ')
    const imported = await importAiriCardPackage({
      file: new File([await zip.generateAsync({ type: 'arraybuffer' })], 'corrupt-state.zip'),
      displayModelsStore: useDisplayModelsStore(),
    })
    expect(imported.card.data.name).toBe('AIRI / Test Card')
    expect(imported.characterState).toBeNull()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('character state'), expect.stringContaining('JSON'))
  })

  it('imports a malformed character state record as a fresh state from the imported profile', async () => {
    const profile: CharacterProfile = { resting: { valence: -0.3, energy: 0.2, tension: 0.4 }, startingStage: 'close' }
    const card = createCard()
    card.extensions.airi.avatarModels = []
    card.extensions.airi.modules.character = profile
    const zip = await JSZip.loadAsync(await (await packageFile(exportToJSON(card), {
      resources: { characterState: { path: 'character-state.json' } },
    })).arrayBuffer())
    zip.file('character-state.json', JSON.stringify({ version: 1, cardId: 42, mood: 'furious', relationship: { levels: 'high' } }))
    const imported = await importAiriCardPackage({
      file: new File([await zip.generateAsync({ type: 'arraybuffer' })], 'foreign-state.zip'),
      displayModelsStore: useDisplayModelsStore(),
    })
    expect(imported.characterState?.mood.contributions).toEqual([])
    expect(imported.characterState?.temperament.axes).toEqual(profile.resting)
    expect(imported.characterState?.relationship.stages.closeness).toBe('close')
  })
})

function mockAddDisplayModel(store: ReturnType<typeof useDisplayModelsStore>, id = 'unused') {
  return vi.spyOn(store, 'addDisplayModel').mockImplementation(async (format, file) => ({
    id,
    format,
    type: 'file' as const,
    file,
    name: file.name,
    importedAt: 1,
  }))
}

function createCard(displayModelId = 'preset-vrm-1'): AiriCard {
  return {
    name: 'AIRI / Test Card',
    nickname: 'Tester',
    version: '1.2.3',
    description: 'Description',
    creator: 'Hidden creator',
    messageExample: [['{{user}}: hidden']],
    tags: ['hidden'],
    extensions: {
      airi: {
        contextWindow: 42,
        temperature: 0.3,
        avatarModels: [{ id: 'selected-avatar-model', displayModelId, type: displayModelId === 'tachie-model' ? 'tachie' : 'vrm', config: {} }],
        defaultAvatarModelId: 'selected-avatar-model',
        modules: {
          consciousness: { provider: 'openai', model: 'gpt-4o' },
          vision: { provider: 'ollama', model: 'llava' },
          speech: { provider: 'elevenlabs', model: 'eleven', voice_id: 'alloy', pitch: 1 },
          activeBackgroundId: 'background-secret',
          artistry: { provider: 'replicate', model: 'flux', workflowId: 'workflow-secret' },
        },
        agents: { minecraft: { prompt: 'secret', enabled: true } },
      },
    },
  }
}

async function packageFile(cardJson: ccv3.CharacterCardV3, manifestOverrides: Record<string, unknown> = {}) {
  const zip = new JSZip()
  zip.file('manifest.json', JSON.stringify({
    format: 'airi-character-card',
    version: 1,
    card: { path: 'card.json', spec: 'chara_card_v3' },
    ...manifestOverrides,
  }))
  zip.file('card.json', JSON.stringify(cardJson))
  return new File([await zip.generateAsync({ type: 'arraybuffer' })], 'card.zip')
}

async function readJson<T = Record<string, unknown>>(zip: JSZip, path: string): Promise<T> {
  return JSON.parse(await zip.file(path)!.async('string')) as T
}

function airiFrom(card: ccv3.CharacterCardV3): AiriExtension {
  return card.data.extensions.airi as AiriExtension
}
