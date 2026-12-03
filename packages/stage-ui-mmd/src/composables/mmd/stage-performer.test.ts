import type { IdleErrandRecord } from '@proj-airi/motion-driver-natural/idle-errands'

import type { MMDStageFrame } from './stage-performer'

import { describe, expect, it, vi } from 'vitest'

import { MMDNaturalAdapter } from './natural/adapter'
import { MMDStagePerformer } from './stage-performer'

/** The body half the director reads: she stands at rest, with no gait and no clip. */
function restingBody() {
  const setLocomotionGoal = vi.fn()
  const body: MMDStageFrame['body'] = { directorWorld: { restX: null, locomotionMode: 'idle', clipOwnsRoot: false }, setLocomotionGoal }
  return { body, setLocomotionGoal }
}

function frame(directorMs: number, body: MMDStageFrame['body'], overrides: Partial<MMDStageFrame> = {}): MMDStageFrame {
  return { directorMs, body, performance: { mode: 'idle' }, slots: {}, idleMotionName: '', isRegistered: () => false, actionRequest: null, actionFeedback: null, dragging: false, ...overrides }
}

function errand(seq: number): IdleErrandRecord {
  return { seq, kind: 'idle-clip', start: 0, end: Number.POSITIVE_INFINITY, holdSeconds: null, pick: 0.5, endedAt: null, outcome: null }
}

describe('mMDStagePerformer', () => {
  it('starts a Natural adapter attached later from the mind\'s settle and mood', () => {
    const performer = new MMDStagePerformer()
    performer.setSettled(true)
    performer.seedMood(() => ({ valence: 0.4, arousal: 0.2, tension: 0 }))
    const next = new MMDNaturalAdapter('model')
    const settle = vi.spyOn(next, 'settle')
    const setMood = vi.spyOn(next, 'setMood')
    performer.attachNatural(next)
    expect(settle).toHaveBeenCalledExactlyOnceWith(true)
    expect(setMood).toHaveBeenCalledExactlyOnceWith({ valence: 0.4, arousal: 0.2, tension: 0 })
  })

  it('hands Natural the held hand only while the mind grants the pet', () => {
    const performer = new MMDStagePerformer()
    const natural = new MMDNaturalAdapter('model')
    performer.attachNatural(natural)
    const setPet = vi.spyOn(natural, 'setPet')
    performer.holdPet({ x: 0.1, y: 0.2 })
    performer.reactToTouch({ id: 'pet', cause: 1, channel: 'posture', kind: 'touch-reaction', gesture: 'pet', phase: 'start' })
    performer.holdPet({ x: 0.3, y: 0.2 })
    performer.reactToTouch({ id: 'pet-end', cause: 2, channel: 'posture', kind: 'touch-reaction', gesture: 'pet', phase: 'end' })
    performer.holdPet({ x: 0.5, y: 0.2 })
    expect(setPet.mock.calls).toEqual([[{ x: 0.1, y: 0.2 }], [{ x: 0.3, y: 0.2 }], [null]])
  })

  it('waits for a fresh hand after the host withdraws the pet, so a later grant replays no stale hand', () => {
    const performer = new MMDStagePerformer()
    const natural = new MMDNaturalAdapter('model')
    performer.attachNatural(natural)
    const setPet = vi.spyOn(natural, 'setPet')
    performer.holdPet({ x: 0.1, y: 0.2 })
    performer.withdrawPet()
    performer.reactToTouch({ id: 'pet', cause: 1, channel: 'posture', kind: 'touch-reaction', gesture: 'pet', phase: 'start' })
    expect(setPet.mock.calls).toEqual([[null], [null]])
  })

  it('stamps the mind\'s refractories on the director clock of the next frame, for the director of a model loaded later', () => {
    const performer = new MMDStagePerformer()
    const { body } = restingBody()
    performer.setRefractory({ actionMs: 4000, danceMs: 0, gesture: null, moveToolMs: 1000, lookToolMs: 0 })
    const update = vi.spyOn(performer.load(), 'update')
    performer.direct(frame(30_000, body))
    expect(update.mock.lastCall?.[0].interaction.refractory).toMatchObject({ actionUntilMs: 34_000, moveToolUntilMs: 31_000 })
    const reloaded = vi.spyOn(performer.load(), 'update')
    performer.direct(frame(40_000, body))
    expect(reloaded.mock.lastCall?.[0].interaction.refractory).toMatchObject({ actionUntilMs: 34_000, moveToolUntilMs: 31_000 })
  })

  it('advances Natural with the emotion the mind holds on the conductor\'s clock', () => {
    const performer = new MMDStagePerformer()
    const natural = new MMDNaturalAdapter('model')
    performer.attachNatural(natural)
    const advance = vi.spyOn(natural, 'advance')
    const input = { performance: { mode: 'idle', attention: 'camera', away: false }, energy: 0.5, pep: 0, voice: { speaking: false, speechActiveOrRecent: false, level: 0 }, cursor: null, chat: null, placement: null, emotionStrengths: {}, traveling: false } as const
    performer.applyHolds([{ emotion: 'happy', strength: 0.5, holdSeconds: 4, until: 'hold' }], 10)
    performer.advanceNatural(1 / 60, input, 11)
    performer.releaseHold(12)
    performer.advanceNatural(1 / 60, input, 12)
    expect(advance.mock.calls.map(([, given]) => given.heldEmotion)).toEqual([{ emotion: 'happy', strength: 0.5 }, null])
  })

  it('advances Natural with the manual toggle\'s preview over the mind\'s hold until the toggle ends', () => {
    const performer = new MMDStagePerformer()
    const natural = new MMDNaturalAdapter('model')
    performer.attachNatural(natural)
    const advance = vi.spyOn(natural, 'advance')
    const input = { performance: { mode: 'idle', attention: 'camera', away: false }, energy: 0.5, pep: 0, voice: { speaking: false, speechActiveOrRecent: false, level: 0 }, cursor: null, chat: null, placement: null, emotionStrengths: {}, traveling: false } as const
    performer.applyHolds([{ emotion: 'happy', strength: 0.5, holdSeconds: 4, until: 'hold' }], 10)
    performer.setManualHold({ emotion: 'sad', strength: 0.8 })
    performer.advanceNatural(1 / 60, input, 11)
    // A model load releases the mind's hold, not the user's toggle.
    performer.releaseHold(11)
    performer.advanceNatural(1 / 60, input, 11)
    performer.setManualHold(null)
    performer.advanceNatural(1 / 60, input, 12)
    expect(advance.mock.calls.map(([, given]) => given.heldEmotion)).toEqual([{ emotion: 'sad', strength: 0.8 }, { emotion: 'sad', strength: 0.8 }, null])
  })

  it('asks the host for an unasked clip once per errand and refuses the errand when the host plays none', () => {
    const realise = vi.fn<(errand: IdleErrandRecord) => number | null>(() => null)
    const performer = new MMDStagePerformer(realise)
    const natural = new MMDNaturalAdapter('model')
    performer.attachNatural(natural)
    const idleErrand = vi.spyOn(natural, 'idleErrand', 'get').mockReturnValue(errand(3))
    const answer = vi.spyOn(natural, 'answerIdleErrand').mockImplementation(() => {})
    const { body, setLocomotionGoal } = restingBody()
    performer.load()
    for (const ms of [1000, 1016]) {
      performer.direct(frame(ms, body))
      performer.answerErrands(ms)
    }
    expect(realise).toHaveBeenCalledOnce()
    expect(answer).toHaveBeenCalledExactlyOnceWith(3, 'refused')
    // The body takes the director's goal on every frame, here none.
    expect(setLocomotionGoal).toHaveBeenCalledTimes(2)
    idleErrand.mockRestore()
  })
})
