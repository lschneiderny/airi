import type { CatalogEntry } from '@proj-airi/stage-shared/expression-performance'

import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import messages from '@proj-airi/i18n/locales'

import { NO_CAPABILITIES } from '@proj-airi/character-mind'
import { createFallbackOptions } from '@proj-airi/i18n'
import { STAGE_CONTRACT_EN_SHA256 } from '@proj-airi/stage-shared/stage-contract'
import { MMD_NATURAL_CAPABILITIES } from '@proj-airi/stage-ui-mmd/composables/mmd/natural/adapter'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'

import { usePerformanceRuntimeState } from '../features/performance/runtime-state'
import { useExpressionPerformanceSettings } from '../features/performance/settings'
import { naturalMind } from '../test/natural-mind'
import { toExposedExpressions } from './performance/stage-tools'
import { useStagePerformanceConductor } from './performance/use-stage-performance-conductor'
import { useStageActionsPrompt, useStageContractPrompt, useStageLiveStatePrompt } from './use-airi-runtime-prompt'

type Translate = (key: string, params?: Record<string, string>) => string

/** Echoes the key and its parameters, so a test can assert which keys a prompt used. */
const echoTranslate: Translate = (key, params) => params ? `${key}\n${Object.entries(params).map(([name, value]) => `[${name}]\n${value}`).join('\n')}` : key

const i18nMock = vi.hoisted(() => {
  const t: Translate = key => key
  return { t }
})

vi.mock('vue-i18n', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-i18n')>()
  return {
    ...actual,
    useI18n: () => ({ t: (key: string, params?: Record<string, string>) => i18nMock.t(key, params) }),
  }
})

function entry(id: string, kind: CatalogEntry['kind'], overrides: Partial<CatalogEntry> = {}): CatalogEntry {
  return { id: `${id}.exp3.json`, label: id, kind, group: null, confirmed: true, exposedToLlm: true, mappings: [], fileName: `${id}.exp3.json`, parameterIds: [`P-${id}`], ...overrides }
}

const catalog = [
  entry('anger', 'face'),
  entry('tear', 'effect'),
  entry('game', 'prop'),
  entry('hat', 'outfit'),
  entry('watermark', 'system'),
  entry('smile', 'face', { exposedToLlm: false }),
  entry('pout', 'face', { confirmed: false }),
]

/** Labels on the `- kind: a, b` lines of the expression list. */
function listedLabels(prompt: string) {
  const list = prompt.split('[list]\n')[1]?.split('\n\n')[0] ?? ''
  return new Set(list.split('\n').flatMap(line => line.replace(/^- \w+: /, '').split(', ')).filter(Boolean))
}

beforeEach(() => {
  setActivePinia(createPinia())
  i18nMock.t = echoTranslate
})

describe('useStageContractPrompt', () => {
  it('renders the English contract byte-for-byte', async () => {
    const { createI18n } = await vi.importActual<typeof import('vue-i18n')>('vue-i18n')
    const i18n = createI18n({
      legacy: false,
      locale: 'en',
      messages,
      ...createFallbackOptions(() => {}),
    })
    i18nMock.t = (key, params) => i18n.global.t(key, params ?? {})

    const prompt = useStageContractPrompt().value

    expect(prompt).toContain('<|ACT happy|>')
    expect(createHash('sha256').update(prompt).digest('hex')).toBe(STAGE_CONTRACT_EN_SHA256)
  })

  it('assembles the emotion and emoji rules without the shared closing', () => {
    const prompt = useStageContractPrompt().value

    expect(prompt).toContain('base.prompt.emotion')
    expect(prompt).toContain('base.prompt.emoji')
    expect(prompt).not.toContain('base.prompt.suffix')
  })

  it('keeps the nine original emotion lines byte-for-byte and appends the newer emotions', () => {
    expect(useStageContractPrompt().value).toContain([
      '- happy (Emotion for feeling Happy)',
      '- sad (Emotion for feeling Sad)',
      '- angry (Emotion for feeling Angry)',
      '- think (Emotion for feeling Think)',
      '- surprised (Emotion for feeling Surprise)',
      '- awkward (Emotion for feeling Awkward)',
      '- question (Emotion for feeling Question)',
      '- curious (Emotion for feeling Curious)',
      '- neutral (Emotion for feeling Idle)',
      '- love (Emotion for feeling Love)',
      '- flustered (Emotion for feeling Flustered)',
      '- sleepy (Emotion for feeling Sleepy)',
    ].join('\n'))
  })

  it('carries no live state, so it stays identical while the performance state changes', async () => {
    const prompt = useStageContractPrompt()
    const before = prompt.value

    usePerformanceRuntimeState().publish({ exposedActions: [], exposed: toExposedExpressions(catalog), active: [{ slot: 'face', label: 'anger' }], mood: null })
    await useExpressionPerformanceSettings().update({ stateFeedback: true })

    expect(prompt.value).toBe(before)
  })

  it('renders a key that the active locale lacks from English', async () => {
    const { createI18n } = await vi.importActual<typeof import('vue-i18n')>('vue-i18n')
    // The contract keys are the subject here. Every other key is irrelevant to this composable.
    const i18n = createI18n({
      legacy: false,
      locale: 'th',
      fallbackLocale: 'en',
      fallbackWarn: false,
      missingWarn: false,
      messages: {
        en: { base: { prompt: { emotion: 'en-emotion', emoji: 'en-emoji', response: 'en-response' } } },
        th: { base: { prompt: { emotion: 'th-emotion' } } },
      },
    })
    i18nMock.t = (key, params) => i18n.global.t(key, params ?? {})

    const prompt = useStageContractPrompt().value

    expect(prompt.startsWith('th-emotion\n\n')).toBe(true)
    expect(prompt.endsWith('\n\nen-emoji\n\nen-response')).toBe(true)
  })
})

describe('useStageLiveStatePrompt', () => {
  it('is empty while nothing is exposed and state feedback is off', () => {
    expect(useStageLiveStatePrompt().value).toBe('')
  })

  it('carries no stage contract', () => {
    usePerformanceRuntimeState().publish({ exposedActions: [], exposed: toExposedExpressions(catalog), active: [], mood: null })

    const prompt = useStageLiveStatePrompt().value

    expect(prompt).not.toContain('base.prompt.emotion')
    expect(prompt).not.toContain('base.prompt.emoji')
  })

  it('lists exactly the exposed expressions by kind and no outfit, system, or unexposed entry', () => {
    usePerformanceRuntimeState().publish({ exposedActions: [], exposed: toExposedExpressions(catalog), active: [], mood: null })

    const prompt = useStageLiveStatePrompt().value

    expect(listedLabels(prompt)).toEqual(new Set(['anger', 'pout', 'tear', 'game']))
    expect(prompt).toContain('- face: anger, pout\n- effect: tear\n- prop: game')
    expect(prompt).not.toMatch(/hat|watermark|smile|P-/)
  })

  it('lists a combo under its own group after prop and hides unsorted and duplicate entries', () => {
    const withCombos = [
      ...catalog,
      entry('smile-and-tear', 'combo', { fileName: '', parameterIds: [], slots: ['face', 'effect'] }),
      entry('expression19', 'unsorted'),
      entry('anger-copy', 'face', { duplicateOf: 'anger.exp3.json' }),
    ]
    usePerformanceRuntimeState().publish({ exposedActions: [], exposed: toExposedExpressions(withCombos), active: [], mood: null })

    const prompt = useStageLiveStatePrompt().value

    expect(prompt).toContain('- face: anger, pout\n- effect: tear\n- prop: game\n- combo: smile-and-tear')
    expect(prompt).not.toMatch(/expression19|anger-copy/)
  })

  it('exposed actions render in the actions prompt, not in the live-state block', () => {
    usePerformanceRuntimeState().publish({
      exposedActions: [{ label: 'wave', kind: 'gesture' }, { label: 'nod', kind: 'gesture' }, { label: 'moonwalk', kind: 'action' }, { label: 'twirl', kind: 'dance' }],
      exposed: [],
      active: [],
      mood: null,
    })

    expect(useStageActionsPrompt().value).toBe('base.prompt.actions-gestures\n[gestures]\nwave, nod\nbase.prompt.actions-actions\n[actions]\nmoonwalk, twirl')
    // Spark notify composes the same system prompt, which carries the actions segment, so its live state omits them.
    expect(useStageLiveStatePrompt().value).toBe('')
  })

  it('no actions, no line', () => {
    usePerformanceRuntimeState().publish({ exposedActions: [], exposed: toExposedExpressions(catalog), active: [], mood: null })

    expect(useStageActionsPrompt().value).toBe('')
    expect(useStageLiveStatePrompt().value).not.toContain('base.prompt.actions')
  })

  // NOTICE:
  // lab-tools cannot import stage-ui, so its `buildSystemPrompt({ exposedActions })` renders the actions section itself;
  // this test pins the fixture it compares against to the output of the stage-ui renderer.
  // Source: packages/lab-tools/src/model/exposed-actions.test.ts.
  // Removal condition: lab-tools can import the stage-ui renderer.
  it('keeps the pinned MMD Natural actions bytes and removes the segment under classic', async () => {
    const { createI18n } = await vi.importActual<typeof import('vue-i18n')>('vue-i18n')
    const i18n = createI18n({ legacy: false, locale: 'en', messages, ...createFallbackOptions(() => {}) })
    i18nMock.t = (key, params) => i18n.global.t(key, params ?? {})
    const pinned = JSON.parse(readFileSync(join(import.meta.dirname, '../../../lab-tools/fixtures/model/actions-prompt.json'), 'utf8')) as { exposedActions: { label: string, kind: 'gesture' | 'action' | 'dance' }[], text: string }

    const capabilities = ref(MMD_NATURAL_CAPABILITIES)
    const scope = effectScope()
    onTestFinished(() => scope.stop())
    scope.run(() => useStagePerformanceConductor({
      renderer: () => 'mmd',
      scene: () => undefined,
      capabilities: () => capabilities.value,
      expressionBackend: () => undefined,
      listActions: () => pinned.exposedActions.map(entry => ({ ...entry, exposed: true })),
      mind: naturalMind({ seed: 1 }),
      mood: () => null,
    }))
    const prompt = useStageActionsPrompt()
    expect(prompt.value).toBe(pinned.text)
    capabilities.value = NO_CAPABILITIES
    await nextTick()
    expect(prompt.value).toBe('')
    capabilities.value = MMD_NATURAL_CAPABILITIES
    await nextTick()
    expect(prompt.value).toBe(pinned.text)
  })

  it('renders each action sentence in English and omits the sentence whose list is empty', async () => {
    const { createI18n } = await vi.importActual<typeof import('vue-i18n')>('vue-i18n')
    const i18n = createI18n({ legacy: false, locale: 'en', messages, ...createFallbackOptions(() => {}) })
    i18nMock.t = (key, params) => i18n.global.t(key, params ?? {})
    const runtimeState = usePerformanceRuntimeState()
    const prompt = useStageActionsPrompt()

    runtimeState.publish({ exposedActions: [{ label: 'wave', kind: 'gesture' }], exposed: [], active: [], mood: null })
    expect(prompt.value).toContain('wave')
    expect(prompt.value).not.toContain('perform_action')

    runtimeState.publish({ exposedActions: [{ label: 'moonwalk', kind: 'action' }], exposed: [], active: [], mood: null })
    expect(prompt.value).toContain('perform_action')
    expect(prompt.value).toContain('moonwalk')
    expect(prompt.value).not.toContain('"action" set to')
  })

  it('reports active expressions only while state feedback is on, and never the numeric mood', async () => {
    const runtimeState = usePerformanceRuntimeState()
    runtimeState.publish({ exposedActions: [], exposed: toExposedExpressions(catalog), active: [{ slot: 'face', label: 'anger' }], mood: { valence: -0.2, arousal: 0.3, tension: 0.4 } })
    const prompt = useStageLiveStatePrompt()
    expect(prompt.value).not.toContain('base.prompt.expression-state')

    await useExpressionPerformanceSettings().update({ stateFeedback: true })

    expect(prompt.value).toContain('base.prompt.expression-state\n[active]\nface anger')
    expect(prompt.value).not.toMatch(/mood|valence|arousal/)
  })
})
