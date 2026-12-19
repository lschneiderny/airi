import type { MindStimulus } from '@proj-airi/character-mind'
import type { VrmInteractionTarget } from '@proj-airi/stage-ui-three'

import type { VoicePort } from '../../composables/performance/mind-voice'
import type { StagePerformanceScene } from '../../composables/performance/use-stage-performance-conductor'
import type { VrmTouchResponse } from './vrm-touch'

import { CharacterMind } from '@proj-airi/character-mind'
import { defaultExpressionPerformanceSettings } from '@proj-airi/stage-shared/expression-performance'
import { createPinia, setActivePinia } from 'pinia'
import { describe, expect, it, vi } from 'vitest'

import { StagePerformanceConductor } from '../../composables/performance/use-stage-performance-conductor'
import { VRM_STAGE_CAPABILITIES } from './renderer'
import { vrmLocalTouch, vrmTouchAnswer, vrmTouchReport } from './vrm-touch'

describe('vRM touch', () => {
  it('reports a poke to the mind once, outside the situation and its voice, and performs its answer on the touched side', () => {
    setActivePinia(createPinia())
    const mind = new CharacterMind({ seed: 7, clock: () => 10_000 })
    mind.receive({ kind: 'performer', capabilities: VRM_STAGE_CAPABILITIES })
    const stimuli: MindStimulus[] = []
    mind.onStep(step => stimuli.push(...step.stimuli))
    const scene = { setEmotion: vi.fn(), applySlots: vi.fn(() => []), applyHolds: vi.fn(), onSpeech: vi.fn(), setMuted: vi.fn(), reactToTouch: vi.fn(), attend: vi.fn(), natural: () => undefined } satisfies StagePerformanceScene
    const observeTouch = vi.fn<VoicePort['observeTouch']>(() => ({ sessionId: 's', eventId: 'touch-1', pet: null, pokeTimesMs: [10], lastCharacterLineAtMs: null, held: null }))
    const voice: VoicePort = { observeTouch, speak: async () => 'spoken', observeReturn: () => {}, cancel: () => {}, drop: () => {}, publishVoice: () => {}, connect: () => () => {} }
    const markMoment = vi.fn()
    const conductor = new StagePerformanceConductor({
      scene: () => scene,
      capabilities: () => VRM_STAGE_CAPABILITIES,
      settings: () => defaultExpressionPerformanceSettings,
      catalog: () => [],
      seed: 7,
      mind,
      markMoment,
      voice: () => voice,
      clock: () => 10,
    })

    conductor.touch(vrmTouchReport('rightLowerArm')!, { speaks: false })

    // Outside the situation, a VRM poke can neither speak nor count toward an MMD or Live2D poke burst.
    expect(observeTouch).not.toHaveBeenCalled()
    expect(stimuli.filter(stimulus => stimulus.kind === 'touch')).toMatchObject([{ voice: null }])
    expect(scene.reactToTouch).toHaveBeenCalledOnce()
    expect(vrmTouchAnswer(scene.reactToTouch.mock.calls[0]![0])).toEqual({ expression: 'surprised', region: 'right' })
    expect(scene.attend.mock.calls.map(([intent]) => intent)).toMatchObject([{ target: 'cursor', attendCause: 'touch' }])
    // VRM declares no face: its own expression shows the touch, and the mind marks no moment.
    expect(markMoment).not.toHaveBeenCalled()
  })

  it.each<[VrmInteractionTarget, VrmTouchResponse]>([
    ['head', { expression: 'happy', region: 'head' }],
    ['leftUpperArm', { expression: 'surprised', region: 'left' }],
    ['rightHand', { expression: 'surprised', region: 'right' }],
  ])('answers a poke on %s through the mind as it does locally', (target, expected) => {
    const report = vrmTouchReport(target)
    if (report?.gesture !== 'poke')
      throw new Error(`no poke report for ${target}`)
    expect(vrmTouchAnswer({ id: '1-touch-reaction', cause: 1, channel: 'posture', kind: 'touch-reaction', ...report, surprise: true })).toEqual(expected)
    expect(vrmLocalTouch(target)).toEqual(expected)
  })

  it('keeps a foot local: an expression, no body reaction and no report', () => {
    expect(vrmTouchReport('leftFoot')).toBeNull()
    expect(vrmLocalTouch('rightFoot')).toEqual({ expression: 'relaxed', region: null })
  })
})
