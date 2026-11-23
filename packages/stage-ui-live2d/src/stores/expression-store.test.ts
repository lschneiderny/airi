import type { ExpressionRefusal, SlotCommand } from '@proj-airi/stage-shared/expression-performance'

import type { SpeechEvent } from '../composables/live2d/expression/slots'
import type { CreateItemInput } from './expression-catalog-persistence'
import type { NamedExpressionDefinition } from './expression-store'

import { defaultExpressionPerformanceSettings } from '@proj-airi/stage-shared/expression-performance'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MAX_MODEL_ITEMS, removeExpressionDocuments, removeItemsByAsset } from './expression-catalog-persistence'
import { resolve, useExpressionStore } from './expression-store'

const defs: NamedExpressionDefinition[] = ['smile', 'frown', 'glasses'].map((id, index) => ({
  id,
  name: id,
  fadeIn: 0,
  fadeOut: 1,
  parameters: [{ id: 'ParamMouthForm', value: index + 1, blend: 'Add' }],
}))

describe('curated expression catalog', () => {
  let storage: Map<string, string>
  beforeEach(() => {
    setActivePinia(createPinia())
    storage = new Map()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    })
    vi.spyOn(performance, 'now').mockReturnValue(0)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('offers the rig\'s animations as entries she can hold, and names the one that shows', () => {
    const store = useExpressionStore()
    const vtube = { Hotkeys: [
      { Action: 'TriggerAnimation', File: 'eat.motion3.json', Name: 'eat ct' },
      { Action: 'TriggerAnimation', File: 'sleep.motion3.json', Name: 'sleep' },
    ] }
    store.setMotionFiles(['eat.motion3.json', 'sleep.motion3.json'])
    store.registerDefinitions('a', defs, [], vtube)
    const [eat, sleep] = ['animation:eat.motion3.json', 'animation:sleep.motion3.json']
    expect(store.catalog.map(entry => entry.id)).toEqual(['smile', 'frown', 'glasses', eat, sleep])
    expect(store.animationTarget).toBeNull()
    // The user's tag is an ordinary override, and her own claim shows the animation.
    store.updateEntry(eat, { idleUse: 'activity' })
    expect(store.catalog.find(entry => entry.id === eat)?.idleUse).toBe('activity')
    expect(store.setIdleClaims([eat])).toEqual([eat])
    expect(store.animationTarget).toBe('eat.motion3.json')
    // The composer has no definition for it, so it writes nothing.
    expect(store.composer.parameterOffsets.size).toBe(0)
    // A switch the user turns on later takes the shared group, and the scene loops that one.
    store.toggle(sleep)
    store.setIdleClaims([])
    expect(store.animationTarget).toBe('sleep.motion3.json')
    store.toggle(sleep)
    expect(store.animationTarget).toBeNull()
    // The panel's commands reach it like any switch, and a saved resting look brings it back with the model.
    store.applySettingsCommand({ type: 'set-active', id: eat, active: true })
    store.saveDefaults()
    store.dispose()
    expect(store.catalog).toEqual([])
    store.registerDefinitions('a', defs, [], vtube)
    expect(store.animationTarget).toBe('eat.motion3.json')
    // A model that cannot play the files offers none.
    store.setMotionFiles([])
    expect(store.catalog.map(entry => entry.id)).toEqual(['smile', 'frown', 'glasses'])
    expect(store.animationTarget).toBeNull()
  })

  it('loads curated keepSeparate before deriving and rederives using retained model metadata', () => {
    const store = useExpressionStore()
    const duplicates: NamedExpressionDefinition[] = ['a', 'b'].map(id => ({
      id,
      name: id,
      parameters: [{ id: 'opaque', value: 1, blend: 'Add' }],
    }))
    storage.set('expression-catalog:a', JSON.stringify({ version: 1, overrides: [{ id: 'b', keepSeparate: true }] }))
    const refs = [{ File: 'a', Name: 'Puff Cheeks' }]
    const vtube = { Hotkeys: [{ Action: 'ToggleExpression', File: 'b', Name: '鼓脸' }] }
    const displayInfo = { Parameters: [{ Id: 'opaque', Name: '鼓脸' }] }
    store.registerDefinitions('a', duplicates, refs, vtube, displayInfo)
    expect(store.derived.every(entry => entry.duplicateOf === undefined)).toBe(true)
    expect(store.derived.map(entry => entry.area)).toEqual(['cheeks', 'cheeks'])
    store.updateEntry('b', { keepSeparate: false })
    expect(store.derived[0]).toMatchObject({ label: 'Puff Cheeks', labelSource: 'model', aliases: ['b'], area: 'cheeks' })
    expect(store.derived[1]).toMatchObject({ label: '鼓脸', labelSource: 'vtube', duplicateOf: 'a' })
    store.updateEntry('b', { keepSeparate: true })
    expect(store.derived.every(entry => entry.duplicateOf === undefined && entry.aliases === undefined)).toBe(true)
    expect(store.curated.overrides).toEqual([{ id: 'b', keepSeparate: true }])
    store.dispose()
    store.rederive()
    expect(store.derived).toEqual([])
  })

  it('fades expressions without a valid file fade over the slot default fade', () => {
    const store = useExpressionStore()
    store.setSlotSettings({ ...defaultExpressionPerformanceSettings.slots, fadeInSeconds: 2, fadeOutSeconds: 2 })
    store.registerDefinitions('a', [{ id: 'plain', name: 'plain', fadeOut: Number.NaN, parameters: [{ id: 'switch', value: 1, blend: 'Add' }] }])
    store.activate('plain')
    expect(store.composer.weightOf('plain', 1)).toBeCloseTo(0.5)
    store.deactivate('plain', 2)
    expect(store.composer.weightOf('plain', 3)).toBeCloseTo(0.5)
  })

  it('persists and reloads per model without leaking into a second model', () => {
    const store = useExpressionStore()
    store.registerDefinitions('a', defs)
    store.updateEntry('smile', { label: 'Joy', confirmed: true, exposedToLlm: true })
    expect(JSON.parse(storage.get('expression-catalog:a')!).overrides[0].label).toBe('Joy')
    store.registerDefinitions('b', defs)
    expect(store.catalog[0].label).toBe('smile')
    store.updateEntry('smile', { label: 'Other' })
    store.registerDefinitions('a', defs)
    expect(store.catalog[0].label).toBe('Joy')
    expect(store.autoEligibleEntries.map(entry => entry.id)).toEqual(['smile', 'frown'])
    // Derived exposure follows the kind: both faces are exposed, the outfit is not.
    expect(store.llmEligibleEntries.map(entry => entry.id)).toEqual(['smile', 'frown'])
    store.resetEntry('smile')
    expect(store.catalog[0].label).toBe('smile')
    expect(store.autoEligibleEntries.map(entry => entry.id)).toEqual(['smile', 'frown'])
    expect(store.llmEligibleEntries.map(entry => entry.id)).toEqual(['smile', 'frown'])
  })

  it('persists combo create, update and delete, canonicalizes aliases, and reloads combo defaults', () => {
    const store = useExpressionStore()
    const modelDefs = [...defs, { ...defs[0], id: 'smile-alias', name: 'smile-alias' }]
    const register = () => store.registerDefinitions('a', modelDefs, [{ File: 'smile', Name: 'Smile' }])
    register()
    store.applySettingsCommand({ type: 'create-combo', combo: { label: 'Happy look', members: [{ expressionId: 'smile-alias', strength: 0.7 }], emotion: 'happy' } })
    const created = store.catalog.find(entry => entry.kind === 'combo')!
    expect(() => structuredClone(store.settingsSnapshot)).not.toThrow()
    expect(created.id).toMatch(/^combo:/)
    expect(created).toMatchObject({ members: [{ expressionId: 'smile', strength: 0.7 }], mappings: [{ emotion: 'happy', weight: 1, minBand: 'clear' }], exposedToLlm: true })
    store.applySettingsCommand({ type: 'update-combo', id: created.id, patch: { label: 'New look', members: [{ expressionId: 'frown', strength: 0.4 }], area: 'eyes' } })
    store.activate(created.id)
    store.saveDefaults()
    register()
    expect(store.catalog.find(entry => entry.id === created.id)).toMatchObject({ label: 'New look', members: [{ expressionId: 'frown', strength: 0.4 }], area: 'eyes' })
    expect(store.restSet).toEqual([created.id])
    expect(store.settingsSnapshot.entries.find(entry => entry.id === created.id)?.active).toBe(true)
    const document = JSON.parse(storage.get('expression-catalog:a')!)
    expect(document.version).toBe(1)
    expect(document.combos).toHaveLength(1)
    store.updateEntry('smile', { label: 'Grin' })
    store.resetEntry('smile')
    expect(JSON.parse(storage.get('expression-catalog:a')!).combos).toEqual(document.combos)
    store.applySettingsCommand({ type: 'delete-combo', id: created.id })
    register()
    expect(store.catalog.some(entry => entry.id === created.id)).toBe(false)
    expect(store.restSet).toEqual([])
    expect(JSON.parse(storage.get('expression-rest:a')!).active).toEqual([])
  })

  it('persists an area given on combo creation and clears it with area null', () => {
    const store = useExpressionStore()
    store.registerDefinitions('a', defs)
    const derivedArea = store.catalog.find(entry => entry.id === 'smile')!.area
    store.applySettingsCommand({ type: 'create-combo', combo: { label: 'Eyes look', members: [{ expressionId: 'smile', strength: 1 }], area: derivedArea === 'eyes' ? 'mouth' : 'eyes' } })
    const created = store.catalog.find(entry => entry.kind === 'combo')!
    const stored = derivedArea === 'eyes' ? 'mouth' : 'eyes'
    expect(created.area).toBe(stored)
    expect(JSON.parse(storage.get('expression-catalog:a')!).combos[0].area).toBe(stored)
    store.applySettingsCommand({ type: 'update-combo', id: created.id, patch: { area: null } })
    expect(JSON.parse(storage.get('expression-catalog:a')!).combos[0]).not.toHaveProperty('area')
    expect(store.catalog.find(entry => entry.id === created.id)!.area).toBe(derivedArea)
  })

  it('clears an entry area override with area null and keeps it when a patch has no area', () => {
    const store = useExpressionStore()
    const register = () => store.registerDefinitions('a', defs)
    register()
    const derivedArea = store.catalog.find(entry => entry.id === 'smile')!.area
    const stored = derivedArea === 'eyes' ? 'mouth' : 'eyes'
    store.applySettingsCommand({ type: 'update-entry', id: 'smile', patch: { area: stored } })
    store.applySettingsCommand({ type: 'update-entry', id: 'smile', patch: { label: 'Grin' } })
    expect(JSON.parse(storage.get('expression-catalog:a')!).overrides[0]).toMatchObject({ label: 'Grin', area: stored })
    register()
    expect(store.catalog.find(entry => entry.id === 'smile')!.area).toBe(stored)
    store.applySettingsCommand({ type: 'update-entry', id: 'smile', patch: { area: null } })
    expect(JSON.parse(storage.get('expression-catalog:a')!).overrides[0]).not.toHaveProperty('area')
    expect(JSON.parse(storage.get('expression-catalog:a')!).overrides[0].label).toBe('Grin')
    register()
    expect(store.catalog.find(entry => entry.id === 'smile')!.area).toBe(derivedArea)
  })

  it('loads an overrides-only version-1 document', () => {
    storage.set('expression-catalog:a', JSON.stringify({ version: 1, overrides: [{ id: 'smile', label: 'Old saved label' }] }))
    const store = useExpressionStore()
    store.registerDefinitions('a', defs)
    expect(store.catalog[0].label).toBe('Old saved label')
    expect(store.settingsSnapshot.freeParameters).toEqual([])
  })

  it('rejects empty, nested, duplicate-alias and malformed combos without throwing or writing', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const store = useExpressionStore()
    store.registerDefinitions('a', [...defs, { ...defs[0], id: 'alias', name: 'alias' }], [{ File: 'smile', Name: 'Smile' }])
    for (const members of [[], [{ expressionId: 'combo:other', strength: 1 }], [{ expressionId: 'unknown', strength: 1 }], [{ expressionId: 'smile', strength: 1.5 }], [{ expressionId: 'smile', strength: 1 }, { expressionId: 'alias', strength: 1 }]]) {
      expect(() => store.applySettingsCommand({ type: 'create-combo', combo: { label: 'Invalid', members } })).not.toThrow()
    }
    expect(store.catalog.filter(entry => entry.kind === 'combo')).toEqual([])
    expect(storage.has('expression-catalog:a')).toBe(false)
    expect(warn).toHaveBeenCalledTimes(5)
  })

  it('keeps an outfit combo manual-only and ignores update-entry for combo ids', () => {
    const store = useExpressionStore()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    store.registerDefinitions('a', defs)
    store.applySettingsCommand({ type: 'create-combo', combo: { label: 'Outfit', members: [{ expressionId: 'glasses', strength: 1 }] } })
    const combo = store.catalog.at(-1)!
    expect(combo).toMatchObject({ kind: 'combo', slots: [], exposedToLlm: false })
    store.applySettingsCommand({ type: 'update-entry', id: combo.id, patch: { label: 'Ignored' } })
    expect(store.catalog.at(-1)?.label).toBe('Outfit')
    expect(warn).toHaveBeenCalledOnce()
  })

  const switches = [{ id: 'Param7', name: 'Earphones', min: -1, max: 2, default: 0.5 }]

  it('persists a custom Add delta and mapping updates across registration, ignoring update-entry', () => {
    const store = useExpressionStore()
    const register = () => store.registerDefinitions('a', defs, [], undefined, undefined, switches, switches)
    register()
    store.applySettingsCommand({ type: 'create-custom', custom: { label: 'Earphones', parameterId: 'Param7', target: 3 } })
    const custom = store.catalog.at(-1)!
    expect(custom).toMatchObject({ kind: 'unsorted', exposedToLlm: false })
    expect(store.definitions.at(-1)).toEqual({ id: custom.id, name: 'Earphones', parameters: [{ id: 'Param7', value: 1.5, blend: 'Add' }] })
    expect(store.settingsSnapshot.freeParameters).toEqual([])
    store.applySettingsCommand({ type: 'update-custom', id: custom.id, patch: { mappings: [{ emotion: 'happy', weight: 0.5 }], kind: 'prop', exposedToLlm: true } })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    store.applySettingsCommand({ type: 'update-entry', id: custom.id, patch: { mappings: [] } })
    expect(warn).toHaveBeenCalledOnce()
    register()
    expect(store.catalog.at(-1)).toMatchObject({ id: custom.id, kind: 'prop', mappings: [{ emotion: 'happy', weight: 0.5, minBand: 'clear' }] })
    expect(JSON.parse(storage.get('expression-catalog:a')!).customs[0]).toMatchObject({ delta: 1.5, mappings: [{ emotion: 'happy', weight: 0.5 }] })
    store.activate(custom.id, 0)
    let value = 0
    store.composer.compose(1.5, () => 0.5, (_, next) => {
      value = next
    }, () => [-1, 2])
    expect(value).toBe(2)
    store.applySettingsCommand({ type: 'update-custom', id: custom.id, patch: { target: -5 } })
    expect(store.definitions.at(-1)?.parameters[0].value).toBe(-1.5)
  })

  it('places a custom without a stored area in the section its kind belongs to, and lets a stored area win', () => {
    storage.set('expression-catalog:a', JSON.stringify({
      version: 1,
      overrides: [],
      customs: [
        { id: 'custom:Param7', label: 'Earphones', kind: 'outfit', parameterId: 'Param7', delta: 0.7, mappings: [], exposedToLlm: false },
        { id: 'custom:Param8', label: 'Visor', kind: 'outfit', area: 'props', parameterId: 'Param8', delta: 0.7, mappings: [], exposedToLlm: false },
      ],
    }))
    const store = useExpressionStore()
    const params = [{ id: 'Param7', min: -1, max: 1, default: 0 }, { id: 'Param8', min: -1, max: 1, default: 0 }]
    store.registerDefinitions('a', defs, [], undefined, undefined, params, [])
    const areaOf = (id: string) => store.settingsSnapshot.entries.find(entry => entry.id === id)?.area
    expect(areaOf('custom:Param7')).toBe('outfit-hair')
    expect(areaOf('custom:Param8')).toBe('props')
    expect(store.curated.customs?.[0].area).toBeUndefined()
  })

  it('clears a stored custom area with area null and keeps it when the patch has no area key', () => {
    storage.set('expression-catalog:a', JSON.stringify({
      version: 1,
      overrides: [],
      customs: [{ id: 'custom:Param7', label: 'Earphones', kind: 'outfit', area: 'props', parameterId: 'Param7', delta: 0.7, mappings: [], exposedToLlm: false }],
    }))
    const store = useExpressionStore()
    const params = [{ id: 'Param7', min: -1, max: 1, default: 0 }]
    const register = () => store.registerDefinitions('a', defs, [], undefined, undefined, params, [])
    const areaOf = () => store.settingsSnapshot.entries.find(entry => entry.id === 'custom:Param7')?.area
    register()
    store.applySettingsCommand({ type: 'update-custom', id: 'custom:Param7', patch: { label: 'Earphones big' } })
    expect(JSON.parse(storage.get('expression-catalog:a')!).customs[0].area).toBe('props')
    store.applySettingsCommand({ type: 'update-custom', id: 'custom:Param7', patch: { area: null } })
    expect(JSON.parse(storage.get('expression-catalog:a')!).customs[0]).not.toHaveProperty('area')
    register()
    expect(areaOf()).toBe('outfit-hair')
  })

  it('applies a valid persisted custom on a non-free model parameter but skips unknown parameter ids', () => {
    storage.set('expression-catalog:a', JSON.stringify({
      version: 1,
      overrides: [],
      customs: ['driven', 'missing'].map(parameterId => ({ id: `custom:${parameterId}`, label: parameterId, kind: 'prop', parameterId, delta: 0.7, mappings: [], exposedToLlm: true })),
    }))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const store = useExpressionStore()
    store.registerDefinitions('a', defs, [], undefined, undefined, [{ id: 'driven', min: -1, max: 1, default: 0 }], [])
    expect(store.settingsSnapshot.freeParameters).toEqual([])
    expect(store.catalog.some(entry => entry.id === 'custom:driven')).toBe(true)
    expect(store.catalog.some(entry => entry.id === 'custom:missing')).toBe(false)
    store.activate('custom:driven', 0)
    let value = 0
    store.composer.compose(1.5, () => 0, (_, next) => {
      value = next
    }, () => [-1, 1])
    expect(value).toBe(0.7)
    expect(warn).toHaveBeenCalledWith(expect.any(String), 'missing')
    expect(() => store.applySettingsCommand({ type: 'create-custom', custom: { label: 'Unknown', parameterId: 'missing', target: 1 } })).not.toThrow()
    expect(store.curated.customs).toHaveLength(2)
  })

  it('persists target updates for a custom expression on a non-free parameter', () => {
    storage.set('expression-catalog:a', JSON.stringify({
      version: 1,
      overrides: [],
      customs: [{ id: 'custom:driven', label: 'Driven', kind: 'prop', parameterId: 'driven', delta: 0.7, mappings: [], exposedToLlm: true }],
    }))
    const store = useExpressionStore()
    const register = () => store.registerDefinitions('a', defs, [], undefined, undefined, [{ id: 'driven', min: -0.5, max: 1, default: 0.25 }], [])
    register()
    expect(store.settingsSnapshot.freeParameters).toEqual([])
    store.applySettingsCommand({ type: 'update-custom', id: 'custom:driven', patch: { target: 1 } })
    expect(store.curated.customs?.[0].delta).toBe(0.75)
    expect(JSON.parse(storage.get('expression-catalog:a')!).customs[0].delta).toBe(0.75)
    register()
    expect(store.definitions.at(-1)?.parameters).toEqual([{ id: 'driven', value: 0.75, blend: 'Add' }])
    store.applySettingsCommand({ type: 'update-custom', id: 'custom:driven', patch: { target: -2 } })
    expect(JSON.parse(storage.get('expression-catalog:a')!).customs[0].delta).toBe(-0.75)
  })

  it('creates a custom expression using a non-free parameter range and default', () => {
    const store = useExpressionStore()
    store.registerDefinitions('a', defs, [], undefined, undefined, [{ id: 'driven', min: -0.5, max: 1, default: 0.25 }], [])
    store.applySettingsCommand({ type: 'create-custom', custom: { label: 'Driven', parameterId: 'driven', target: 2 } })
    expect(store.settingsSnapshot.freeParameters).toEqual([])
    expect(store.definitions.at(-1)?.parameters).toEqual([{ id: 'driven', value: 0.75, blend: 'Add' }])
    expect(JSON.parse(storage.get('expression-catalog:a')!).customs[0].delta).toBe(0.75)
  })

  it('deletes custom members and empty combos, clearing their saved and active claims', () => {
    const store = useExpressionStore()
    store.registerDefinitions('a', defs, [], undefined, undefined, switches, switches)
    store.applySettingsCommand({ type: 'create-custom', custom: { label: 'Earphones', parameterId: 'Param7', target: 1 } })
    const custom = store.catalog.at(-1)!
    store.applySettingsCommand({ type: 'create-combo', combo: { label: 'Only custom', members: [{ expressionId: custom.id, strength: 1 }] } })
    const emptyCombo = store.catalog.at(-1)!
    store.applySettingsCommand({ type: 'create-combo', combo: { label: 'Mixed', members: [{ expressionId: custom.id, strength: 1 }, { expressionId: 'smile', strength: 1 }] } })
    const mixed = store.catalog.at(-1)!
    store.activate(custom.id)
    store.activate(emptyCombo.id)
    store.saveDefaults()
    store.applySettingsCommand({ type: 'delete-custom', id: custom.id })
    expect(store.catalog.some(entry => entry.id === custom.id || entry.id === emptyCombo.id)).toBe(false)
    expect(store.catalog.find(entry => entry.id === mixed.id)?.members).toEqual([{ expressionId: 'smile', strength: 1 }])
    expect(store.manualActive).toEqual([])
    expect(store.restSet).toEqual([])
    expect(JSON.parse(storage.get('expression-catalog:a')!).customs).toEqual([])
    expect(JSON.parse(storage.get('expression-rest:a')!).active).toEqual([])
    expect(store.settingsSnapshot.freeParameters).toEqual(switches)
  })

  it('marks Overwrite definitions and combos with usable Overwrite members', () => {
    const store = useExpressionStore()
    store.registerDefinitions('a', [{ ...defs[0], parameters: [{ id: 'ParamMouthForm', value: 1, blend: 'Overwrite' }] }, defs[1]])
    store.applySettingsCommand({ type: 'create-combo', combo: { label: 'Overwrite', members: [{ expressionId: 'smile', strength: 0.7 }] } })
    expect(store.settingsSnapshot.entries.map(entry => entry.usesOverwrite)).toEqual([true, false, true])
  })

  it('fades other group members on manual activation and rest reset', () => {
    const store = useExpressionStore()
    store.registerDefinitions('a', defs)
    store.activate('smile')
    store.saveDefaults()
    store.activate('frown')
    expect(store.manualActive).toEqual(['frown'])
    expect(store.composer.weightOf('smile', 0.5)).toBeCloseTo(0.5)
    expect(store.composer.weightOf('smile', 1)).toBe(0)
    store.resetAll()
    expect(store.manualActive).toEqual(['smile'])
    expect(store.composer.weightOf('frown', 1)).toBe(0)
  })

  it('set-active true on a group member deactivates its siblings', () => {
    const store = useExpressionStore()
    store.registerDefinitions('a', defs)
    store.applySettingsCommand({ type: 'set-active', id: 'smile', active: true })
    store.applySettingsCommand({ type: 'set-active', id: 'frown', active: true })
    expect(store.manualActive).toEqual(['frown'])
    expect(store.composer.weightOf('smile', 1)).toBe(0)
  })

  it('set-active false removes only its own base claim, not a slot claim', () => {
    const store = useExpressionStore()
    store.registerDefinitions('a', defs)
    expect(store.activateFromSlot('face', { slot: 'face', expressionId: 'smile', holdSeconds: 1, until: 'hold' })).toBe(true)
    expect(store.settingsSnapshot.entries.find(entry => entry.id === 'smile')?.active).toBe(true)
    store.applySettingsCommand({ type: 'set-active', id: 'smile', active: false })
    expect(Object.values(store.leases).flatMap(lease => lease ? [lease.expressionId] : [])).toEqual(['smile'])
    expect(store.settingsSnapshot.entries.find(entry => entry.id === 'smile')?.active).toBe(true)
  })

  it('set-active false on a rest-set member suppresses it until resetAll', () => {
    const store = useExpressionStore()
    store.registerDefinitions('a', defs)
    store.activate('smile')
    store.saveDefaults()
    store.applySettingsCommand({ type: 'set-active', id: 'smile', active: false })
    expect(store.restSuppressed).toEqual(['smile'])
    expect(store.settingsSnapshot.entries.find(entry => entry.id === 'smile')?.active).toBe(false)
    store.resetAll()
    expect(store.restSuppressed).toEqual([])
    expect(store.settingsSnapshot.entries.find(entry => entry.id === 'smile')?.active).toBe(true)
  })

  it('set-active true on a slot-owned entry records manual intent', () => {
    const store = useExpressionStore()
    store.registerDefinitions('a', defs)
    expect(store.activateFromSlot('face', { slot: 'face', expressionId: 'smile', holdSeconds: 1, until: 'hold' })).toBe(true)
    store.applySettingsCommand({ type: 'set-active', id: 'smile', active: true })
    expect(store.manualActive).toEqual(['smile'])
  })

  it('skips a face slot that would displace an active outfit in a user-edited group', () => {
    const store = useExpressionStore()
    store.registerDefinitions('a', defs)
    store.updateEntry('glasses', { group: store.catalog[0].group })
    store.activate('glasses')
    expect(store.activateFromSlot('face', { slot: 'face', expressionId: 'smile', holdSeconds: 1, until: 'hold' })).toBe(false)
    expect(store.manualActive).toEqual(['glasses'])
    expect(store.composer.weightOf('glasses', 1)).toBe(1)
  })

  it('never displaces a saved rest member or a manually active same-kind member', () => {
    const store = useExpressionStore()
    store.registerDefinitions('a', defs)
    store.activate('smile')
    expect(store.activateFromSlot('face', { slot: 'face', expressionId: 'frown', holdSeconds: 1, until: 'hold' })).toBe(false)
    store.saveDefaults()
    expect(store.activateFromSlot('face', { slot: 'face', expressionId: 'frown', holdSeconds: 1, until: 'hold' })).toBe(false)
    expect(store.manualActive).toEqual(['smile'])
    store.deactivate('smile')
    expect(store.activateFromSlot('face', { slot: 'face', expressionId: 'smile', holdSeconds: 1, until: 'hold' })).toBe(true)
    // The user suppressed the rest entry, so only the slot owns it and a same-kind slot may replace it.
    expect(store.activateFromSlot('face', { slot: 'face', expressionId: 'frown', holdSeconds: 1, until: 'hold' })).toBe(true)
    expect(Object.values(store.leases).flatMap(lease => lease ? [lease.expressionId] : [])).toEqual(['frown'])
  })

  it('replaces only unprotected same-kind slot members', () => {
    const store = useExpressionStore()
    store.registerDefinitions('a', defs)
    expect(store.activateFromSlot('face', { slot: 'face', expressionId: 'smile', holdSeconds: 1, until: 'hold' })).toBe(true)
    expect(store.activateFromSlot('face', { slot: 'face', expressionId: 'frown', holdSeconds: 1, until: 'hold' })).toBe(true)
    expect(Object.values(store.leases).flatMap(lease => lease ? [lease.expressionId] : [])).toEqual(['frown'])
    expect(store.composer.weightOf('smile', 1)).toBe(0)
    expect(store.activateFromSlot('face', { slot: 'face', expressionId: 'glasses', holdSeconds: 1, until: 'hold' })).toBe(false)
  })

  it.each(['{broken', '{"version":1,"overrides":[{"id":"smile","kind":"invalid"}]}'])('discards invalid persisted data: %s', (raw) => {
    storage.set('expression-catalog:a', raw)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const store = useExpressionStore()
    store.registerDefinitions('a', defs)
    expect(store.curated.overrides).toEqual([])
    expect(warn).toHaveBeenCalled()
  })

  it('ignores unknown persisted ids and rejects unknown commands and malformed patches atomically', () => {
    storage.set('expression-catalog:a', JSON.stringify({ version: 1, overrides: [{ id: 'missing', label: 'Unknown' }] }))
    const store = useExpressionStore()
    store.registerDefinitions('a', defs)
    expect(store.catalog.map(entry => entry.label)).toEqual(['smile', 'frown', 'glasses'])
    expect(() => store.updateEntry('missing', { label: 'No' })).toThrow('Unknown expression')
    const patch: unknown = { kind: 'invalid' }
    expect(() => store.updateEntry('smile', patch as Parameters<typeof store.updateEntry>[1])).toThrow()
    expect(store.catalog[0].label).toBe('smile')
  })
})

describe('speech-bound expression slots', () => {
  let storage: Map<string, string>
  beforeEach(() => {
    setActivePinia(createPinia())
    storage = new Map()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    })
    vi.spyOn(performance, 'now').mockReturnValue(0)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function slotStore() {
    const store = useExpressionStore()
    store.registerDefinitions('a', defs)
    store.updateEntry('glasses', { kind: 'effect' })
    return store
  }

  const face = (expressionId: string | null, turnId?: string, until: 'speech' | 'hold' = 'speech', holdSeconds = 1.2) =>
    ({ slot: 'face' as const, expressionId, holdSeconds, until, turnId })

  it('reports protected manual groups once per entry with no label and leaves the manual owner shown', () => {
    const store = slotStore()
    store.updateEntry('smile', { label: 'Manual face' })
    store.updateEntry('frown', { label: 'Requested face' })
    store.activate('smile', 0)
    expect(store.applySlots([face('frown'), face('frown')], 0)).toEqual([{ entryId: 'frown', reason: 'masked-by-manual' }])
    expect(store.leases.face).toBeNull()
    expect(store.composer.weightOf('smile', 1)).toBe(1)
  })

  it('reports a protected slot of another kind without calling it a manual or clip mask', () => {
    const store = slotStore()
    store.updateEntry('glasses', { group: store.catalog.find(entry => entry.id === 'smile')!.group })
    store.applySlots([{ ...face('glasses'), slot: 'effect' }], 0)
    expect(store.applySlots([face('smile')], 1)).toEqual([{ entryId: 'smile', reason: 'masked-by-expression' }])
    expect(store.leases.effect?.expressionId).toBe('glasses')
    expect(store.leases.face).toBeNull()
  })

  it('reports missing assets and entries with no slots once, and reports nothing for a shown entry or clear', () => {
    const store = slotStore()
    store.updateEntry('glasses', { kind: 'outfit' })
    expect(store.applySlots([face('missing'), face('missing'), face('glasses')], 0)).toEqual([
      { entryId: 'missing', reason: 'missing-asset' },
      { entryId: 'glasses', reason: 'missing-asset' },
    ])
    expect(store.applySlots([face('smile')], 1)).toEqual([])
    expect(store.composer.weightOf('smile', 2)).toBe(1)
    expect(store.applySlots([face(null)], 3)).toEqual([])
  })

  it('keeps a speech face through the turn and releases it half of its hold after the speech ends', () => {
    const store = slotStore()
    store.applySlots([face('smile', 'A')], 0)
    store.onSpeech('clip-start', 'A', 0.1)
    store.tickLeases(8)
    expect(Object.values(store.leases).flatMap(lease => lease ? [lease.expressionId] : [])).toEqual(['smile'])
    store.onSpeech('clip-end', 'A', 9.8)
    store.onSpeech('turn-end', 'A', 10)
    store.tickLeases(10.39)
    expect(Object.values(store.leases).flatMap(lease => lease ? [lease.expressionId] : [])).toEqual(['smile'])
    store.tickLeases(10.41)
    expect(Object.values(store.leases).flatMap(lease => lease ? [lease.expressionId] : [])).toEqual([])
    expect(store.composer.weightOf('smile', 13)).toBe(0)
  })

  it('releases a muted lease after the hold and ignores speech while muted', () => {
    const store = slotStore()
    store.setMuted(true)
    store.applySlots([face('smile', 'A')], 0)
    store.tickLeases(1.1)
    expect(Object.values(store.leases).flatMap(lease => lease ? [lease.expressionId] : [])).toEqual(['smile'])
    store.tickLeases(1.2)
    expect(Object.values(store.leases).flatMap(lease => lease ? [lease.expressionId] : [])).toEqual([])
  })

  it('does not release a fresh unstarted lease on an unrelated clip end and is idempotent on turn end', () => {
    const store = slotStore()
    store.applySlots([face('smile', 'A')], 0)
    store.onSpeech('clip-end', 'A', 2)
    expect(Object.values(store.leases).flatMap(lease => lease ? [lease.expressionId] : [])).toEqual(['smile'])
    store.onSpeech('clip-start', 'A', 2.1)
    store.onSpeech('turn-end', 'A', 3)
    store.onSpeech('turn-end', 'A', 3.1)
    store.onSpeech('turn-end', 'A', 3.2)
    expect(store.leases.face?.turnEndedAt).toBe(3)
    store.tickLeases(3.61)
    expect(Object.values(store.leases).flatMap(lease => lease ? [lease.expressionId] : [])).toEqual([])
  })

  it('releases immediately on clip-stopped', () => {
    const store = slotStore()
    store.applySlots([face('smile', 'A')], 0)
    store.onSpeech('clip-start', 'A', 0.1)
    store.onSpeech('clip-stopped', 'A', 0.2)
    expect(store.leases.face).toBeNull()
    expect(Object.values(store.leases).flatMap(lease => lease ? [lease.expressionId] : [])).toEqual([])
  })

  it('isolates two interleaved turns in both directions', () => {
    const store = slotStore()
    const effect = { slot: 'effect' as const, expressionId: 'glasses', holdSeconds: 1.2, until: 'speech' as const, turnId: 'B' }
    store.applySlots([face('smile', 'A'), effect], 0)
    store.onSpeech('clip-start', 'A', 0.1)
    store.onSpeech('clip-start', 'B', 0.2)
    store.onSpeech('turn-end', 'A', 2)
    store.onSpeech('clip-stopped', 'A', 2.1)
    store.tickLeases(5)
    expect(store.leases.face).toBeNull()
    expect(store.leases.effect?.expressionId).toBe('glasses')
    store.applySlots([face('smile', 'A')], 5)
    store.onSpeech('clip-start', 'A', 5.1)
    store.onSpeech('turn-end', 'B', 6)
    store.onSpeech('clip-stopped', 'B', 6.1)
    expect(store.leases.effect).toBeNull()
    expect(store.leases.face?.expressionId).toBe('smile')
  })

  it('leaves leases without a turn id to the hold rule', () => {
    const store = slotStore()
    store.applySlots([face('smile')], 0)
    store.onSpeech('clip-stopped', 'A', 0.1)
    expect(store.leases.face).not.toBeNull()
    store.tickLeases(1.2)
    expect(store.leases.face).toBeNull()
  })

  it('keeps a rest-set expression active after its slot lease releases', () => {
    const store = slotStore()
    store.activate('smile')
    store.saveDefaults()
    store.applySlots([face('smile', undefined, 'hold')], 0)
    store.tickLeases(2)
    expect(store.leases.face).toBeNull()
    expect(store.manualActive).toEqual(['smile'])
    expect(store.composer.weightOf('smile', 5)).toBe(1)
  })

  it('keeps a manually toggled expression active after release', () => {
    const store = slotStore()
    store.applySlots([face('smile', undefined, 'hold')], 0)
    store.activate('smile')
    store.tickLeases(2)
    expect(store.composer.weightOf('smile', 5)).toBe(1)
  })

  const snapshotActive = (store: ReturnType<typeof slotStore>, id: string) =>
    store.settingsSnapshot.entries.find(entry => entry.id === id)?.active

  it('deactivates a suppressed rest member on release so the render and the snapshot agree', () => {
    const store = slotStore()
    store.activate('smile')
    store.saveDefaults()
    store.toggle('smile')
    store.applySlots([face('smile', undefined, 'hold')], 0)
    store.tickLeases(2)
    expect(store.leases.face).toBeNull()
    expect(store.composer.weightOf('smile', 3)).toBe(0)
    expect(snapshotActive(store, 'smile')).toBe(false)
    store.applySlots([face('frown', undefined, 'hold')], 2)
    expect(Object.values(store.leases).flatMap(lease => lease ? [lease.expressionId] : [])).toEqual(['frown'])
    expect(store.composer.weightOf('frown', 3)).toBe(1)
    expect(store.composer.weightOf('smile', 3)).toBe(0)
    expect(snapshotActive(store, 'frown')).toBe(true)
    expect(snapshotActive(store, 'smile')).toBe(false)
  })

  it('keeps an unsuppressed rest member active after release and protects its group', () => {
    const store = slotStore()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    store.activate('smile')
    store.saveDefaults()
    store.applySlots([face('smile', undefined, 'hold')], 0)
    store.tickLeases(2)
    expect(store.composer.weightOf('smile', 3)).toBe(1)
    expect(snapshotActive(store, 'smile')).toBe(true)
    store.applySlots([face('frown', undefined, 'hold')], 2)
    expect(store.leases.face).toBeNull()
    expect(Object.values(store.leases).flatMap(lease => lease ? [lease.expressionId] : [])).toEqual([])
    expect(store.composer.weightOf('frown', 3)).toBe(0)
    expect(warn).toHaveBeenCalledWith('[expression-store] Slot activation skipped for protected group:', 'frown')
  })

  it('clears the rest suppression on reset and on save defaults', () => {
    const store = slotStore()
    store.activate('smile')
    store.saveDefaults()
    store.toggle('smile')
    expect(store.restSuppressed).toEqual(['smile'])
    store.resetAll()
    expect(store.restSuppressed).toEqual([])
    expect(snapshotActive(store, 'smile')).toBe(true)
    store.toggle('smile')
    expect(store.restSuppressed).toEqual(['smile'])
    store.saveDefaults()
    expect(store.restSuppressed).toEqual([])
    expect(store.restSet).toEqual([])
  })

  it('fades the old member when a lease replaces another in a pick-one group', () => {
    const store = slotStore()
    store.applySlots([face('smile', 'A')], 0)
    store.applySlots([face('frown', 'A')], 2)
    expect(Object.values(store.leases).flatMap(lease => lease ? [lease.expressionId] : [])).toEqual(['frown'])
    expect(store.leases.face?.expressionId).toBe('frown')
    expect(store.composer.weightOf('smile', 2.5)).toBeCloseTo(0.5)
    expect(store.composer.weightOf('smile', 3)).toBe(0)
  })

  it('releases on a null command and drops a replacement that would displace a protected member', () => {
    const store = slotStore()
    store.applySlots([face('smile', 'A')], 0)
    store.applySlots([face(null)], 1)
    expect(store.leases.face).toBeNull()
    store.activate('frown')
    store.applySlots([face('smile', 'A')], 2)
    expect(store.leases.face).toBeNull()
    expect(store.manualActive).toEqual(['frown'])
  })

  it('drops malformed input without touching state', () => {
    const store = slotStore()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    store.applySlots([face('smile', 'A')], Number.NaN)
    store.applySlots([face('missing', 'A'), face('smile', 'A', 'speech', Number.NaN), face('glasses', 'A')], 0)
    const bogusCommand: unknown = { slot: 'bogus', expressionId: 'smile', holdSeconds: 1, until: 'hold' }
    store.applySlots([bogusCommand as SlotCommand], 0)
    expect(store.leases).toEqual({ face: null, effect: null, prop: null })
    expect(Object.values(store.leases).flatMap(lease => lease ? [lease.expressionId] : [])).toEqual([])
    store.applySlots([face('smile', 'A')], 0)
    store.tickLeases(Number.NaN)
    store.onSpeech('turn-end', 'A', Number.NaN)
    const bogusEvent: unknown = 'bogus'
    store.onSpeech(bogusEvent as SpeechEvent, 'A', 1)
    expect(store.leases.face?.turnEndedAt).toBeNull()
    expect(warn).toHaveBeenCalled()
  })

  it('discards leases on model switch, reset and dispose', () => {
    const store = slotStore()
    store.applySlots([face('smile', 'A')], 0)
    store.registerDefinitions('b', defs)
    expect(store.leases.face).toBeNull()
    store.applySlots([face('smile', 'A')], 0)
    store.dispose()
    expect(store.leases).toEqual({ face: null, effect: null, prop: null })
    store.onSpeech('turn-end', 'A', 1)
    store.tickLeases(2)
    expect(Object.values(store.leases).flatMap(lease => lease ? [lease.expressionId] : [])).toEqual([])
  })
})

describe('expression claims', () => {
  let storage: Map<string, string>
  const claimDefs: NamedExpressionDefinition[] = ['hairA', 'hairB', 'blush', 'smirk', 'sparkle', 'prop'].map((id, index) => ({
    id,
    name: id,
    fadeIn: 1,
    fadeOut: 1,
    parameters: [{ id: index < 2 ? 'hair' : id, value: index + 1, blend: 'Add' }],
  }))
  const combo = (id: string, members: { expressionId: string, strength: number }[]) => ({
    id: `combo:${id}`,
    label: id,
    members,
    mappings: [],
    exposedToLlm: true,
  })
  const member = (expressionId: string, strength = 1) => ({ expressionId, strength })
  const document = {
    version: 1,
    overrides: claimDefs.map(def => ({
      id: def.id,
      kind: def.id === 'sparkle' ? 'effect' : def.id === 'prop' ? 'prop' : 'face',
      group: def.id.startsWith('hair') ? 'hair' : null,
    })),
    combos: [
      combo('hair', [member('hairB'), member('blush', 0.5)]),
      combo('face-effect', [member('smirk'), member('sparkle')]),
      combo('low', [member('blush', 0.4)]),
      combo('high', [member('blush', 0.7)]),
      combo('base', [member('hairA'), member('blush')]),
      combo('conflicting', [member('hairA'), member('hairB'), member('sparkle')]),
      combo('face-prop', [member('smirk'), member('prop')]),
    ],
  }
  const command = (expressionId: string | null, slot: SlotCommand['slot'] = 'face', turnId?: string): SlotCommand => ({
    expressionId,
    slot,
    turnId,
    holdSeconds: 2,
    until: turnId ? 'speech' : 'hold',
  })

  beforeEach(() => {
    setActivePinia(createPinia())
    storage = new Map([['expression-catalog:claims', JSON.stringify(document)]])
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    })
    vi.spyOn(performance, 'now').mockReturnValue(0)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function fixture() {
    const store = useExpressionStore()
    const setTargets = vi.spyOn(store.composer, 'setTargets')
    store.registerDefinitions('claims', claimDefs)
    return {
      store,
      setTargets,
      targets: () => setTargets.mock.calls.at(-1)![0],
      row: (id: string) => store.settingsSnapshot.entries.find(entry => entry.id === id)!,
    }
  }

  it('resolves purely without changing claims, entries or member order', () => {
    const { store } = fixture()
    const claims = [
      { expressionId: 'hairA', layer: 0, seq: 1 },
      { expressionId: 'combo:hair', layer: 1, seq: 2 },
    ]
    const before = JSON.stringify({ claims, catalog: store.catalog })
    const first = resolve(claims, store.catalog)
    expect(resolve(claims, store.catalog)).toEqual(first)
    expect(JSON.stringify({ claims, catalog: store.catalog })).toBe(before)
    expect(first.targets).toEqual([{ id: 'hairB', weight: 1 }, { id: 'blush', weight: 0.5 }])
    expect(first.masked.get('hairA')).toBe('combo:hair')
  })

  it('reconciles idempotently without restarting a fade', () => {
    const { store, setTargets } = fixture()
    store.activate('combo:low', 0)
    store.reconcile(0.5)
    expect(store.composer.weightOf('blush', 1)).toBeCloseTo(0.4)
    expect(setTargets).toHaveBeenCalledTimes(3)
  })

  it('never sends a combo id to the composer', () => {
    const { store, targets } = fixture()
    store.activate('combo:face-effect', 0)
    expect(targets()).toEqual([{ id: 'smirk', weight: 1 }, { id: 'sparkle', weight: 1 }])
    expect(store.composer.activeIds()).toEqual(['smirk', 'sparkle'])
  })

  it('takes the maximum shared strength and fades from 0.7 back to 0.4 on release', () => {
    const { store, targets, row } = fixture()
    store.activate('combo:low', 0)
    store.activate('combo:high', 1)
    expect(targets()).toEqual([{ id: 'blush', weight: 0.7 }])
    expect(row('blush').via).toEqual(['combo:high', 'combo:low'])
    expect(store.composer.weightOf('blush', 2)).toBeCloseTo(0.7)
    store.deactivate('combo:high', 2)
    expect(targets()).toEqual([{ id: 'blush', weight: 0.4 }])
    expect(store.composer.weightOf('blush', 2.5)).toBeCloseTo(0.55)
    expect(store.composer.weightOf('blush', 3)).toBeCloseTo(0.4)
  })

  it('slot combo restores rest member on release without changing suppression', () => {
    const { store, targets, row } = fixture()
    store.activate('hairA', 0)
    store.saveDefaults()
    store.applySlots([command('combo:hair')], 1)
    expect(row('hairA')).toMatchObject({ active: true, effective: false, overriddenBy: 'hair', isDefault: true })
    expect(store.manualActive).toEqual(['hairA'])
    expect(targets()).toEqual([{ id: 'hairB', weight: 1 }, { id: 'blush', weight: 0.5 }])
    store.releaseSlot('face', 2)
    expect(targets()).toEqual([{ id: 'hairA', weight: 1 }])
    expect(row('hairA')).toMatchObject({ effective: true, overriddenBy: null })
    expect(store.restSuppressed).toEqual([])
  })

  it('manual combo restores rest member when toggled off without changing suppression', () => {
    const { store, targets } = fixture()
    store.toggle('hairA')
    store.saveDefaults()
    store.toggle('combo:hair')
    expect(store.manualActive).toEqual(['hairA', 'combo:hair'])
    store.toggle('combo:hair')
    expect(targets()).toEqual([{ id: 'hairA', weight: 1 }])
    expect(store.restSuppressed).toEqual([])
  })

  it.each(['manual', 'slot'] as const)('deleting an active %s combo restores masked rest members and clears leases', (owner) => {
    const { store, targets, row } = fixture()
    store.activate('hairA', 0)
    store.saveDefaults()
    if (owner === 'manual')
      store.activate('combo:hair', 0)
    else
      store.applySlots([command('combo:hair')], 0)
    expect(row('hairA').effective).toBe(false)
    store.applySettingsCommand({ type: 'delete-combo', id: 'combo:hair' })
    expect(targets()).toEqual([{ id: 'hairA', weight: 1 }])
    expect(store.restSuppressed).toEqual([])
    expect(store.manualActive).toEqual(['hairA'])
    expect(store.leases).toEqual({ face: null, effect: null, prop: null })
  })

  it('manual plain toggle removes plain peers and suppresses a rest peer', () => {
    const { store, targets } = fixture()
    store.toggle('hairA')
    store.saveDefaults()
    store.toggle('hairB')
    expect(store.manualActive).toEqual(['hairB'])
    expect(store.restSuppressed).toEqual(['hairA'])
    expect(targets()).toEqual([{ id: 'hairB', weight: 1 }])
  })

  it('manual plain toggle masks only the conflicting member of a base combo', () => {
    const { store, targets, row } = fixture()
    store.toggle('combo:base')
    store.toggle('hairB')
    expect(store.manualActive).toEqual(['combo:base', 'hairB'])
    expect(targets()).toEqual([{ id: 'blush', weight: 1 }, { id: 'hairB', weight: 1 }])
    expect(row('hairA').overriddenBy).toBe('hairB')
    store.toggle('hairB')
    expect(targets()).toEqual([{ id: 'hairA', weight: 1 }, { id: 'blush', weight: 1 }])
  })

  it('refuses a plain slot conflict with any base member and keeps the previous lease', () => {
    const { store } = fixture()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    store.activate('combo:base', 0)
    store.applySlots([command('smirk')], 0)
    const previous = { ...store.leases.face! }
    store.applySlots([command('hairB')], 1)
    expect(store.leases.face).toEqual(previous)
    // The base member remains protected even while another base combo masks it.
    store.activate('combo:hair', 1)
    store.applySlots([command('hairA')], 1)
    expect(store.leases.face).toEqual(previous)
  })

  it('admits a combo slot conflict and masks instead of deleting the base member', () => {
    const { store, row } = fixture()
    store.activate('hairA', 0)
    store.applySlots([command('combo:hair')], 1)
    expect(store.leases.face?.expressionId).toBe('combo:hair')
    expect(store.manualActive).toEqual(['hairA'])
    expect(row('hairA').overriddenBy).toBe('hair')
  })

  it('gives later claims precedence within a layer and earlier members precedence inside a combo', () => {
    const { store, targets } = fixture()
    store.activate('combo:base', 0)
    store.activate('combo:hair', 0)
    expect(targets()).toEqual([{ id: 'blush', weight: 1 }, { id: 'hairB', weight: 1 }])
    store.activate('combo:base', 0)
    expect(targets()).toEqual([{ id: 'blush', weight: 1 }, { id: 'hairA', weight: 1 }])
    store.resetAll()
    store.activate('combo:conflicting', 0)
    expect(targets()).toEqual([{ id: 'hairA', weight: 1 }, { id: 'sparkle', weight: 1 }])
  })

  it('assigns newer claims a higher claim sequence and composer activationSequence', () => {
    const { store } = fixture()
    store.activate('smirk', 0)
    store.activate('blush', 0)
    expect(store.manualSeq.blush).toBeGreaterThan(store.manualSeq.smirk)
    // Overwrite makes the composer's activation order observable without reading private state.
    store.registerDefinitions('claims', claimDefs.map(def => ({
      ...def,
      parameters: def.id === 'smirk' || def.id === 'blush' ? [{ id: 'x', value: def.id === 'smirk' ? 3 : 7, blend: 'Overwrite' }] : def.parameters,
    })))
    store.activate('smirk', 0)
    store.activate('blush', 0)
    let value = 0
    store.composer.compose(1, () => 0, (_, next) => {
      value = next
    }, () => [-100, 100])
    expect(value).toBe(7)
    store.applySlots([command('sparkle', 'effect')], 1)
    expect(store.leases.effect!.claimSequence).toBeGreaterThan(store.manualSeq.blush)
  })

  it('switching off a masked entry removes its own claim permanently', () => {
    const { store, targets } = fixture()
    store.activate('hairA', 0)
    store.saveDefaults()
    store.applySlots([command('combo:hair')], 0)
    store.applySettingsCommand({ type: 'set-active', id: 'hairA', active: false })
    expect(store.manualActive).toEqual([])
    expect(store.restSuppressed).toEqual(['hairA'])
    store.releaseSlot('face', 1)
    expect(targets()).toEqual([])
  })

  it('toggling a masked own claim switches it off rather than reasserting it', () => {
    const { store, targets } = fixture()
    store.toggle('hairA')
    store.applySlots([command('combo:hair')], 0)
    store.toggle('hairA')
    store.releaseSlot('face', 1)
    expect(store.manualActive).toEqual([])
    expect(targets()).toEqual([])
  })

  it('holds what she picks up on her own above the user\'s switches and below a slot lease', () => {
    const { store, targets, row } = fixture()
    store.toggle('hairA')
    expect(store.setIdleClaims(['hairB', 'prop'])).toEqual(['hairB', 'prop'])
    // Her pick wins the choose-one group over the user's switch, which stays claimed underneath.
    expect(targets()).toEqual([{ id: 'hairB', weight: 1 }, { id: 'prop', weight: 1 }])
    expect(row('hairB')).toMatchObject({ active: true, effective: true })
    expect(row('hairA')).toMatchObject({ active: true, effective: false, overriddenBy: 'hairB' })
    expect(store.settingsSnapshot.supportsIdleUse).toBe(true)

    // An expression the model asks for still shows on top of hers.
    store.applySlots([command('combo:base')], 0)
    expect(row('hairB').effective).toBe(false)
    store.releaseSlot('face', 1)

    store.setIdleClaims([])
    expect(targets()).toEqual([{ id: 'hairA', weight: 1 }])
    expect(store.manualActive).toEqual(['hairA'])
  })

  it('puts her own things away when the user changes her look by hand, and never claims what the user switched on', () => {
    const { store, targets } = fixture()
    store.setIdleClaims(['prop', 'blush'])
    // The entry shows as on, so the switch takes it away instead of pinning it.
    store.applySettingsCommand({ type: 'toggle', id: 'prop' })
    expect(store.idleActive).toEqual([])
    expect(store.manualActive).toEqual([])
    expect(targets()).toEqual([])

    store.setIdleClaims(['prop'])
    store.applySettingsCommand({ type: 'set-active', id: 'blush', active: true })
    expect(store.idleActive).toEqual([])
    expect(store.manualActive).toEqual(['blush'])

    expect(store.setIdleClaims(['blush', 'missing'])).toEqual([])
    store.setIdleClaims(['prop'])
    store.resetAll()
    expect(store.idleActive).toEqual([])
  })

  it('switching on an entry releases a masking slot combo before reconciliation', () => {
    const { store, row, setTargets } = fixture()
    store.applySlots([command('combo:conflicting'), command('combo:conflicting', 'effect')], 0)
    const calls = setTargets.mock.calls.length
    store.applySettingsCommand({ type: 'set-active', id: 'hairB', active: true })
    expect(store.leases).toEqual({ face: null, effect: null, prop: null })
    expect(row('hairB').effective).toBe(true)
    expect(setTargets.mock.calls.length).toBe(calls + 1)
  })

  it('switching on an entry releases every stacked masking slot combo', () => {
    storage.set('expression-catalog:claims', JSON.stringify({
      ...document,
      combos: [...document.combos, combo('hair-effect', [member('hairB'), member('sparkle')])],
    }))
    const { store, row, targets, setTargets } = fixture()
    store.applySlots([command('combo:hair'), command('combo:hair-effect', 'effect')], 0)
    expect(store.leases.face?.expressionId).toBe('combo:hair')
    expect(store.leases.effect?.expressionId).toBe('combo:hair-effect')
    const calls = setTargets.mock.calls.length

    store.applySettingsCommand({ type: 'set-active', id: 'hairA', active: true })

    expect(row('hairA')).toMatchObject({ active: true, effective: true, overriddenBy: null })
    expect(store.leases).toEqual({ face: null, effect: null, prop: null })
    expect(targets()).toEqual([{ id: 'hairA', weight: 1 }])
    expect(setTargets.mock.calls.length).toBe(calls + 1)
  })

  it('toggling on a combo-only member adds an own claim that survives combo release', () => {
    const { store, targets, row } = fixture()
    store.activate('combo:face-effect', 0)
    expect(row('smirk')).toMatchObject({ active: false, effective: true, via: ['combo:face-effect'] })
    store.toggle('smirk')
    store.toggle('combo:face-effect')
    expect(store.manualActive).toEqual(['smirk'])
    expect(targets()).toEqual([{ id: 'smirk', weight: 1 }])
  })

  it('saves masked base claims in sequence order, excludes slots, and resets to identical targets', () => {
    const { store, targets } = fixture()
    store.activate('hairA', 0)
    store.activate('combo:hair', 0)
    store.applySlots([command('combo:face-effect'), command('combo:face-effect', 'effect')], 0)
    store.saveDefaults()
    expect(store.restSet).toEqual(['hairA', 'combo:hair'])
    store.releaseSlot('face', 0)
    const expected = targets()
    store.resetAll()
    expect(targets()).toEqual(expected)
    expect(store.manualActive).toEqual(['hairA', 'combo:hair'])
  })

  it('creates identical spanning leases and refreshes only the commanded slot', () => {
    const { store, setTargets } = fixture()
    store.applySlots([command('combo:face-effect'), command('combo:face-effect', 'effect')], 0)
    expect(store.leases.face).toEqual(store.leases.effect)
    const oldEffect = { ...store.leases.effect! }
    expect(setTargets).toHaveBeenCalledTimes(2)
    store.applySlots([command('combo:face-effect')], 1)
    expect(store.leases.effect).toEqual(oldEffect)
    expect(store.leases.face!.claimSequence).toBeGreaterThan(oldEffect.claimSequence)
    expect(store.leases.face!.activatedAt).toBe(1)
  })

  it.each(['release', 'replace', 'clear', 'clip-stopped', 'expiry'] as const)('releases every spanned slot atomically on %s', (action) => {
    const { store, setTargets } = fixture()
    store.applySlots([command('combo:face-effect', 'face', 'A'), command('combo:face-effect', 'effect', 'A')], 0)
    const calls = setTargets.mock.calls.length
    if (action === 'release')
      store.releaseSlot('effect', 1)
    else if (action === 'replace')
      store.applySlots([command('blush')], 1)
    else if (action === 'clear')
      store.applySlots([command(null, 'effect')], 1)
    else if (action === 'clip-stopped')
      store.onSpeech('clip-stopped', 'A', 1)
    else
      store.tickLeases(defaultExpressionPerformanceSettings.slots.unstartedExpiry + 2)
    expect(store.leases.effect).toBeNull()
    expect(store.leases.face?.expressionId ?? null).toBe(action === 'replace' ? 'blush' : null)
    expect(setTargets.mock.calls.length).toBe(calls + 1)
  })

  it('neutral clearing face also releases a face+prop combo prop lease', () => {
    const { store } = fixture()
    store.applySlots([command('combo:face-prop'), command('combo:face-prop', 'prop')], 0)
    store.applySlots([command(null), command(null, 'effect')], 1)
    expect(store.leases).toEqual({ face: null, effect: null, prop: null })
  })

  it('loads combo and alias ids from the merged catalog when registering definitions', () => {
    storage.set('expression-rest:claims', JSON.stringify({ version: 1, active: ['combo:hair', 'old-smirk', 'unknown'] }))
    const aliasDefs = [...claimDefs, { ...claimDefs[3], id: 'old-smirk', name: 'old-smirk' }]
    const { store, targets } = fixture()
    store.registerDefinitions('claims', aliasDefs, [{ File: 'smirk', Name: 'Smirk' }])
    expect(store.restSet).toEqual(['combo:hair', 'smirk'])
    expect(targets()).toEqual([{ id: 'hairB', weight: 1 }, { id: 'blush', weight: 0.5 }, { id: 'smirk', weight: 1 }])
  })

  it('restores defaults, shares strength by maximum and releases a spanning combo together', () => {
    const { store, targets, row } = fixture()
    store.activate('hairA', 0)
    store.saveDefaults()
    store.applySlots([command('combo:hair')], 1)
    expect(row('hairA').overriddenBy).toBe('hair')
    store.releaseSlot('face', 2)
    expect(targets()).toEqual([{ id: 'hairA', weight: 1 }])
    store.activate('combo:low', 3)
    store.activate('combo:high', 4)
    expect(targets().find(target => target.id === 'blush')?.weight).toBe(0.7)
    store.deactivate('combo:high', 5)
    expect(targets().find(target => target.id === 'blush')?.weight).toBe(0.4)
    store.applySlots([command('combo:face-effect'), command('combo:face-effect', 'effect')], 6)
    expect(store.leases.face).toEqual(store.leases.effect)
    store.applySlots([command(null)], 7)
    expect(store.leases.face).toBeNull()
    expect(store.leases.effect).toBeNull()
  })
})

describe('stage item entries', () => {
  let storage: Map<string, string>
  const placement = { x: 0, y: 0, rotation: 0, scale: 1, flipX: false, anchor: { x: 0.5, y: 0.5 }, layer: { kind: 'front' as const } }
  const itemInput = (assetId: string, label = assetId, kind: CreateItemInput['kind'] = 'prop'): CreateItemInput => ({ assetId, label, kind, mappings: [], placement })
  const stored = (modelId: string) => JSON.parse(storage.get(`expression-catalog:${modelId}`)!)
  const propLease = (expressionId: string): SlotCommand => ({ slot: 'prop', expressionId, holdSeconds: 10, until: 'hold' })

  beforeEach(() => {
    setActivePinia(createPinia())
    storage = new Map()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
      key: (index: number) => [...storage.keys()][index] ?? null,
      get length() {
        return storage.size
      },
    })
    vi.spyOn(performance, 'now').mockReturnValue(0)
  })
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function setup(modelId = 'a') {
    const store = useExpressionStore()
    store.registerDefinitions(modelId, defs)
    const refusals: ExpressionRefusal[] = []
    store.onItemRefusal(refusal => refusals.push(refusal))
    const create = (input: CreateItemInput) => store.applySettingsCommand({ type: 'create-item', item: input }) as string | undefined
    const shown = () => store.itemTargets.map(target => target.document.id)
    return { store, refusals, create, shown }
  }

  it('creates, updates, and deletes an item with LLM exposure off by default', () => {
    const { store, create } = setup()
    const id = create(itemInput('asset-hat', 'Hat'))!
    expect(id).toMatch(/^item:/)
    expect(stored('a').items).toEqual([{ id, assetId: 'asset-hat', label: 'Hat', kind: 'prop', mappings: [], exposedToLlm: false, placement, hides: [], link: 'none' }])
    store.applySettingsCommand({ type: 'update-item', id, patch: { label: 'Cap', placement: { ...placement, x: 12 } } })
    expect(stored('a').items[0]).toMatchObject({ label: 'Cap', placement: { x: 12 } })
    expect(store.settingsSnapshot.items).toEqual([{ document: stored('a').items[0], available: false, shown: false, state: null }])
    expect(() => structuredClone(store.settingsSnapshot)).not.toThrow()
    store.applySettingsCommand({ type: 'delete-item', id })
    expect(stored('a').items).toEqual([])
    expect(store.settingsSnapshot.items).toEqual([])
  })

  it('refuses an item past the per-model limit, an item without an asset id, and entry updates on an item id', () => {
    const { store, create } = setup()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ids = Array.from({ length: MAX_MODEL_ITEMS }, (_, index) => create(itemInput(`asset-${index}`)))
    expect(ids.every(id => id?.startsWith('item:'))).toBe(true)
    expect(create(itemInput('asset-extra'))).toBeUndefined()
    expect(warn.mock.calls.filter(([message]) => String(message).includes(`at most ${MAX_MODEL_ITEMS} items`))).toHaveLength(1)
    expect(stored('a').items).toHaveLength(MAX_MODEL_ITEMS)

    store.applySettingsCommand({ type: 'delete-item', id: ids[0]! })
    // A settings window may send anything; drop the asset id the type requires.
    const withoutAsset = itemInput('ignored')
    Reflect.deleteProperty(withoutAsset, 'assetId')
    expect(create(withoutAsset)).toBeUndefined()
    expect(stored('a').items).toHaveLength(MAX_MODEL_ITEMS - 1)

    const before = storage.get('expression-catalog:a')
    store.updateEntry(ids[1]!, { label: 'Renamed' })
    expect(storage.get('expression-catalog:a')).toBe(before)
    expect(warn).toHaveBeenCalledWith('[expression-store] Use the combo, custom, or item command:', ids[1])
  })

  it('refuses an item whose asset is missing and leases it once the asset is available', () => {
    const { store, create, shown } = setup()
    const id = create({ ...itemInput('asset-hat'), exposedToLlm: true })!
    expect(store.catalog.some(entry => entry.id === id)).toBe(false)
    expect(store.applySlots([propLease(id)], 0)).toEqual([{ entryId: id, reason: 'missing-asset' }])
    store.setAvailableItemAssets(new Set(['asset-hat']))
    expect(store.llmEligibleEntries.map(entry => entry.id)).toContain(id)
    expect(store.applySlots([propLease(id)], 1)).toEqual([])
    expect(store.leases.prop?.expressionId).toBe(id)
    expect(store.itemTargets).toEqual([{ document: expect.objectContaining({ id }), weight: 1 }])
    expect(shown()).toEqual([id])
  })

  it('shows an item she holds on her own and an item in the rest set, which survives a load before the library', () => {
    const { store, create, shown } = setup()
    const pastime = create({ ...itemInput('asset-book'), idleUse: 'activity' })!
    const worn = create(itemInput('asset-hat'))!
    store.setAvailableItemAssets(new Set(['asset-book', 'asset-hat']))
    expect(store.setIdleClaims([pastime])).toEqual([pastime])
    expect(shown()).toEqual([pastime])

    store.activate(worn)
    store.saveDefaults()
    store.registerDefinitions('a', defs)
    expect(store.restSet).toEqual([worn])
    expect(shown()).toEqual([worn])

    // The library may finish loading after the model: the rest set keeps the item until its asset is known.
    store.setAvailableItemAssets(new Set())
    store.registerDefinitions('a', defs)
    expect(store.restSet).toEqual([worn])
    expect(shown()).toEqual([])
    store.setAvailableItemAssets(new Set(['asset-hat']))
    expect(shown()).toEqual([worn])
    expect(store.settingsSnapshot.items?.find(item => item.document.id === worn)?.shown).toBe(true)
  })

  it('strips a deleted item from its combos and the rest set', () => {
    const { store, create } = setup()
    const id = create(itemInput('asset-hat'))!
    store.setAvailableItemAssets(new Set(['asset-hat']))
    store.applySettingsCommand({ type: 'create-combo', combo: { label: 'Party', members: [{ expressionId: 'smile', strength: 1 }, { expressionId: id, strength: 1 }] } })
    store.activate(id)
    store.saveDefaults()
    store.applySettingsCommand({ type: 'delete-item', id })
    expect(stored('a').combos[0].members).toEqual([{ expressionId: 'smile', strength: 1 }])
    expect(store.restSet).toEqual([])
    expect(JSON.parse(storage.get('expression-rest:a')!).active).toEqual([])
  })

  it('refuses a seventeenth shown item with item-limit, once per refusal, for switches and leases', () => {
    const { store, create, refusals, shown } = setup()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const images = Array.from({ length: 17 }, (_, index) => create({ ...itemInput(`asset-image-${index}`), exposedToLlm: true })!)
    store.setAvailableItemAssets(new Set(Array.from({ length: 17 }, (_, index) => `asset-image-${index}`)))
    for (const id of images.slice(0, 16))
      store.activate(id)
    expect(shown()).toHaveLength(16)
    store.activate(images[16])
    expect(shown()).toHaveLength(16)
    expect(refusals).toEqual([{ entryId: images[16], reason: 'item-limit' }])
    expect(store.applySlots([propLease(images[16])], 1)).toEqual([{ entryId: images[16], reason: 'item-limit' }])
    expect(refusals).toHaveLength(1)
    // A lease that replaces a shown item's lease shows no more items, so it passes.
    store.deactivate(images[15])
    store.applySlots([propLease(images[15])], 2)
    expect(store.applySlots([propLease(images[16])], 3)).toEqual([])
    expect(shown()).toContain(images[16])
    expect(warn.mock.calls.filter(([message]) => message === '[expression-store] Item refused:')).toHaveLength(1)
  })

  it('caps shown Live2D items at four, for switches and for her own claims, reporting each refusal once', () => {
    const { store, create, refusals, shown } = setup()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const models = Array.from({ length: 6 }, (_, index) => create({ ...itemInput(`asset-model-${index}`), idleUse: 'activity' })!)
    const assets = new Set(Array.from({ length: 6 }, (_, index) => `asset-model-${index}`))
    store.setAvailableItemAssets(assets, assets)
    for (const id of models.slice(0, 4))
      store.activate(id)
    store.activate(models[4])
    expect(shown()).toEqual(models.slice(0, 4))
    expect(refusals).toEqual([{ entryId: models[4], reason: 'item-limit' }])

    store.resetAll()
    expect(store.setIdleClaims(models)).toEqual(models.slice(0, 4))
    expect(store.setIdleClaims(models)).toEqual(models.slice(0, 4))
    expect(refusals.slice(1)).toEqual([{ entryId: models[4], reason: 'item-limit' }, { entryId: models[5], reason: 'item-limit' }])
  })

  it('reports a failed item as missing-asset once, however often the renderer repeats it', () => {
    const { store, create, refusals } = setup()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const id = create(itemInput('asset-hat'))!
    store.setAvailableItemAssets(new Set(['asset-hat']))
    store.activate(id)
    store.reportItemStates({ [id]: 'attached' })
    store.reportItemStates({ [id]: 'failed' })
    store.reportItemStates({ [id]: 'failed' })
    expect(refusals).toEqual([{ entryId: id, reason: 'missing-asset' }])
    expect(store.settingsSnapshot.items?.[0]).toMatchObject({ shown: true, state: 'failed' })
  })

  it('removes both expression documents of a model', () => {
    storage.set('expression-catalog:gone', '{}')
    storage.set('expression-rest:gone', '{}')
    storage.set('expression-catalog:kept', '{}')
    removeExpressionDocuments('gone')
    expect([...storage.keys()]).toEqual(['expression-catalog:kept'])
  })

  it('strips removed assets from the stored documents of every model and from the loaded model', () => {
    const { store, create, shown } = setup('a')
    const hat = create(itemInput('asset-hat'))!
    const book = create(itemInput('asset-book'))!
    store.setAvailableItemAssets(new Set(['asset-hat', 'asset-book']))
    store.applySettingsCommand({ type: 'create-combo', combo: { label: 'Hat only', members: [{ expressionId: hat, strength: 1 }] } })
    store.activate(hat)
    store.activate(book)
    store.saveDefaults()
    const unloaded = { version: 1, overrides: [], items: [{ ...itemInput('asset-hat'), id: 'item:b-hat', exposedToLlm: false }], combos: [{ id: 'combo:b', label: 'B', members: [{ expressionId: 'item:b-hat', strength: 1 }, { expressionId: 'smile', strength: 1 }], mappings: [], exposedToLlm: false }] }
    storage.set('expression-catalog:b', JSON.stringify(unloaded))
    storage.set('expression-rest:b', JSON.stringify({ version: 1, active: ['item:b-hat', 'smile'] }))

    store.removeItemAssets(['asset-hat'])

    expect(stored('a').items.map((item: { id: string }) => item.id)).toEqual([book])
    expect(stored('a').combos).toEqual([])
    expect(JSON.parse(storage.get('expression-rest:a')!).active).toEqual([book])
    expect(stored('b').items).toEqual([])
    expect(stored('b').combos[0].members).toEqual([{ expressionId: 'smile', strength: 1 }])
    expect(JSON.parse(storage.get('expression-rest:b')!).active).toEqual(['smile'])
    expect(store.manualActive).toEqual([book])
    expect(store.restSet).toEqual([book])
    expect(shown()).toEqual([book])
  })

  it('drops a combo that a removed asset leaves empty from every model\'s rest set', () => {
    const { store, create } = setup('a')
    const hat = create(itemInput('asset-hat'))!
    store.setAvailableItemAssets(new Set(['asset-hat']))
    store.applySettingsCommand({ type: 'create-combo', combo: { label: 'Hat only', members: [{ expressionId: hat, strength: 1 }] } })
    const combo = stored('a').combos[0].id as string
    store.activate(combo)
    store.saveDefaults()
    expect(store.restSet).toEqual([combo])
    const unloaded = { version: 1, overrides: [], items: [{ ...itemInput('asset-hat'), id: 'item:b-hat', exposedToLlm: false }], combos: [{ id: 'combo:b', label: 'B', members: [{ expressionId: 'item:b-hat', strength: 1 }], mappings: [], exposedToLlm: false }] }
    storage.set('expression-catalog:b', JSON.stringify(unloaded))
    storage.set('expression-rest:b', JSON.stringify({ version: 1, active: ['combo:b', 'smile'] }))

    store.removeItemAssets(['asset-hat'])

    expect(stored('a').combos).toEqual([])
    expect(store.restSet).toEqual([])
    expect(JSON.parse(storage.get('expression-rest:a')!).active).toEqual([])
    expect(stored('b').combos).toEqual([])
    expect(JSON.parse(storage.get('expression-rest:b')!).active).toEqual(['smile'])
  })

  it('prunes the loaded model in memory without writing back documents that were already swept', () => {
    const { store, create, shown } = setup('a')
    const hat = create(itemInput('asset-hat'))!
    store.setAvailableItemAssets(new Set(['asset-hat']))
    store.activate(hat)
    store.saveDefaults()
    storage.clear()

    store.removeItemAssets(['asset-hat'])

    expect([...storage.keys()]).toEqual([])
    expect(store.restSet).toEqual([])
    expect(shown()).toEqual([])
    expect(removeItemsByAsset(['asset-hat'])).toEqual(new Map())
  })

  it('publishes her model canvas in the panel snapshot only while the scene reports one', () => {
    const { store } = setup()
    expect(store.settingsSnapshot.canvas).toBeUndefined()

    store.setModelCanvas({ width: 2400, height: 3200 })
    expect(store.settingsSnapshot.canvas).toEqual({ width: 2400, height: 3200 })

    store.setModelCanvas({ width: 0, height: 0 })
    expect(store.settingsSnapshot.canvas).toBeUndefined()
    store.setModelCanvas({ width: 1200, height: 1600 })
    store.setModelCanvas(null)
    expect(store.settingsSnapshot.canvas).toBeUndefined()
  })

  it('withholds her canvas while no model is loaded, so the panel cannot offer Add to this model', () => {
    const { store } = setup()
    store.setModelCanvas({ width: 2400, height: 3200 })
    store.dispose()
    expect(store.settingsSnapshot.canvas).toBeUndefined()

    // The scene reports the canvas only when it changes, so the same model loading again shows it again.
    store.registerDefinitions('a', defs)
    expect(store.settingsSnapshot.canvas).toEqual({ width: 2400, height: 3200 })
  })
})
