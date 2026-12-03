import type { MMDStageFrame } from '@proj-airi/stage-ui-mmd/composables/mmd/stage-performer'

import { MMD_NATURAL_CAPABILITIES, MMDNaturalAdapter } from '@proj-airi/stage-ui-mmd/composables/mmd/natural/adapter'
import { describe, expect, it, vi } from 'vitest'

import { Motion3dCueDriver } from './cues'
import { Motion3dStage } from './stage'

/** The body half the director reads: she stands at rest, with no gait and no clip. */
const restingBody: MMDStageFrame['body'] = { directorWorld: { restX: null, locomotionMode: 'idle', clipOwnsRoot: false }, setLocomotionGoal: () => {} }

/** The attend input a director loaded now reads on its frame at `directorMs`; the attend window outlives a model load. */
function directorAttend(stage: Motion3dStage, directorMs: number) {
  const update = vi.spyOn(stage.performer.load(), 'update')
  stage.performer.direct({ directorMs, body: restingBody, performance: { mode: 'idle' }, slots: {}, idleMotionName: '', isRegistered: () => false, actionRequest: null, actionFeedback: null, dragging: false })
  return update.mock.lastCall?.[0].interaction.attend
}

/** The run's stage on a fresh adapter, with the cue player that feeds it; `at` moves the motion clock. */
function run(music = false) {
  let seconds = 0
  const natural = new MMDNaturalAdapter('qa-1')
  const stage = new Motion3dStage({ seed: 1, music, natural, clock: () => seconds })
  const cues = new Motion3dCueDriver(stage, 2, () => {})
  return {
    natural,
    stage,
    cues,
    at(t: number) {
      seconds = t
      return t
    },
  }
}

describe('motion3dStage', () => {
  it('declares the MMD performer before the first frame and adds music only for a music scenario', () => {
    const heard = run(true).stage.mind
    expect([heard.state.seq, heard.state.music.playing]).toEqual([2, true])
    const silent = run().stage.mind
    expect([silent.state.seq, silent.state.music.playing]).toEqual([1, false])
    expect(heard.state.performer).toBe(MMD_NATURAL_CAPABILITIES)
    expect(silent.state.performer).toBe(MMD_NATURAL_CAPABILITIES)
  })

  it('answers poke cues through the mind: its surprise dedupe reaches Natural, the dose follows, and the director attends', () => {
    const { natural, stage, cues, at } = run()
    const poke = vi.spyOn(natural, 'poke')
    const addMood = vi.spyOn(natural.natural, 'addMood')
    for (const t of [10, 11.5, 12.5])
      cues.apply({ at: t, kind: 'touch', touch: 'poke', region: 'head', x: 0.3, y: -0.2 }, at(t))
    // Within 2 s of the poke that surprised her, a poke only flinches.
    expect(poke.mock.calls).toEqual([
      ['head', { x: 0.3, y: -0.2 }, true],
      ['head', { x: 0.3, y: -0.2 }, false],
      ['head', { x: 0.3, y: -0.2 }, true],
    ])
    expect(addMood).toHaveBeenCalled()
    expect(addMood.mock.invocationCallOrder[0]).toBeGreaterThan(poke.mock.invocationCallOrder[0])
    const attend = directorAttend(stage, 20_000)
    expect(attend?.touchSeq).toBe(3)
    expect(attend?.untilMs).toBeGreaterThan(20_000)
  })

  it('hands Natural the pet hand only while the mind grants the pet', () => {
    const granted = run()
    const setPet = vi.spyOn(granted.natural, 'setPet')
    granted.cues.apply({ at: 1, kind: 'touch', touch: 'pet-start', region: 'head', x: 0.4, y: 0.2 }, granted.at(1))
    granted.cues.apply({ at: 5, kind: 'touch', touch: 'pet-end', region: 'head', x: 0, y: 0 }, granted.at(5))
    expect(setPet.mock.calls).toEqual([[{ x: 0.4, y: 0.2 }], [null]])

    // With touch reactions off the mind grants no pet, so no hand reaches Natural.
    const refused = run()
    const refusedPet = vi.spyOn(refused.natural, 'setPet')
    refused.stage.mind.receive({ kind: 'behavior', idleActivities: true, touchReactions: false, chatAttention: true })
    refused.cues.apply({ at: 1, kind: 'touch', touch: 'pet-start', region: 'head', x: 0.4, y: 0.2 }, refused.at(1))
    expect(refusedPet).not.toHaveBeenCalled()
  })

  it('answers an emotion cue through the mind: its episode with the gesture it chose, then its dose, and nothing for a repeat', () => {
    const { natural, cues, at } = run()
    const impulse = vi.spyOn(natural, 'impulse')
    const addMood = vi.spyOn(natural.natural, 'addMood')
    cues.apply({ at: 10, kind: 'emotion', emotion: 'happy', band: 'clear' }, at(10))
    expect(impulse).toHaveBeenCalledOnce()
    const episode = impulse.mock.calls[0][0]
    expect(episode).toMatchObject({ emotion: 'happy', band: 'clear', escalation: false, gesture: 'laugh' })
    // The mind jitters the band's nominal 0.6 into the episode's intensity.
    expect(episode.nominal).toBeCloseTo(0.6, 1)
    expect(addMood).toHaveBeenCalledOnce()
    expect(addMood.mock.invocationCallOrder[0]).toBeGreaterThan(impulse.mock.invocationCallOrder[0])
    // The same emotion a second later neither starts nor escalates an episode.
    cues.apply({ at: 11, kind: 'emotion', emotion: 'happy', band: 'clear' }, at(11))
    expect(impulse).toHaveBeenCalledOnce()
  })

  it('starts Natural from the mind\'s mood and holds the emotion the mind decides, as the app\'s MMD scene does', () => {
    let seconds = 0
    const natural = new MMDNaturalAdapter('qa-1')
    const setMood = vi.spyOn(natural, 'setMood')
    const stage = new Motion3dStage({ seed: 1, music: false, natural, clock: () => seconds })
    expect(setMood).toHaveBeenCalledOnce()
    const cues = new Motion3dCueDriver(stage, 2, () => {})
    const advance = vi.spyOn(natural, 'advance')
    seconds = 10
    cues.apply({ at: 10, kind: 'emotion', emotion: 'happy', band: 'clear' }, seconds)
    const input = { performance: cues.performance, energy: 0.5, pep: 0, voice: cues.voice, cursor: null, chat: null, placement: null, emotionStrengths: {}, traveling: false }
    stage.performer.advanceNatural(1 / 60, input, 10.5)
    expect(advance.mock.lastCall?.[1].heldEmotion).toMatchObject({ emotion: 'happy' })
  })

  it('answers gesture and chat-unfold cues through the mind', () => {
    const { natural, stage, cues, at } = run()
    const gesture = vi.spyOn(natural.natural, 'gesture')
    const chatRead = vi.spyOn(natural.natural, 'chatRead')
    cues.apply({ at: 1, kind: 'gesture', gesture: 'nod', count: 2 }, at(1))
    cues.apply({ at: 2, kind: 'chat', target: { x: 1, y: -0.5 }, unfold: true }, at(2))
    expect(gesture).toHaveBeenCalledExactlyOnceWith('nod', 2)
    expect(chatRead).toHaveBeenCalledExactlyOnceWith({ cue: 'unfold', words: 0 })
    expect(directorAttend(stage, 3000)).toMatchObject({ chatSeq: 1, chatOpenSeq: 1, untilMs: null })
  })
})
