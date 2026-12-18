import { createPinia, setActivePinia } from 'pinia'
import { describe, expect, it, vi } from 'vitest'

import { useVRMMotionSettings, useVRMMotionStatus } from './vrm-motion'

/** A window's status store, with the retries its stage receives. */
function openWindow() {
  setActivePinia(createPinia())
  const store = useVRMMotionStatus()
  const retries = vi.fn()
  store.onRetry(retries)
  return { store, retries }
}

describe('vrm motion status', () => {
  it('delivers a Retry once to the stage in the same window and once to a stage in another window', async () => {
    const stage = openWindow()
    const settings = openWindow()

    stage.store.retry('same-window')
    settings.store.retry('other-window')
    // A last Retry marks the end: a duplicate of either earlier one would arrive before it.
    settings.store.retry('marker')
    await vi.waitFor(() => expect(stage.retries).toHaveBeenLastCalledWith('marker'))

    expect(stage.retries.mock.calls).toEqual([['same-window'], ['other-window'], ['marker']])
  })
})

describe('vrm motion settings', () => {
  it('keeps a clamped Natural style per model and returns it to the calibrated default', async () => {
    setActivePinia(createPinia())
    const settings = useVRMMotionSettings()
    expect(settings.styleFor('model-a')).toEqual({ energy: 0, armCarry: 0 })
    expect(await settings.setStyle('model-a', { energy: -0.5, armCarry: 9 })).toBe(true)
    expect(settings.styleFor('model-a')).toEqual({ energy: -0.5, armCarry: 6 })
    expect(settings.styleFor('model-b')).toEqual({ energy: 0, armCarry: 0 })
    expect(await settings.setStyle('model-a', null)).toBe(true)
    expect(settings.document.libraryStyles).toEqual({})
  })
})
