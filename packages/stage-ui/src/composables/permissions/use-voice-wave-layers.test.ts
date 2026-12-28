import type * as VueUse from '@vueuse/core'

import { afterEach, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'

import { useVoiceWaveLayers, VOICE_WAVE_LAYERS } from './use-voice-wave-layers'

const frames = vi.hoisted(() => {
  let nextId = 0
  const pending = new Map<number, FrameRequestCallback>()
  const frameSource: Partial<Window> = {
    requestAnimationFrame(callback) {
      pending.set(++nextId, callback)
      return nextId
    },
    cancelAnimationFrame: id => pending.delete(id),
  }
  return {
    pending,
    window: frameSource as Window,
    run(time: number) {
      const callbacks = [...pending.values()]
      pending.clear()
      callbacks.forEach(callback => callback(time))
    },
  }
})

// The real frame loop, on a frame source that the test drives.
vi.mock('@vueuse/core', async (importOriginal) => {
  const vueuse = await importOriginal<typeof VueUse>()
  return { ...vueuse, useRafFn: (callback: Parameters<typeof vueuse.useRafFn>[0]) => vueuse.useRafFn(callback, { window: frames.window }) }
})

let scope = effectScope()

afterEach(() => {
  scope.stop()
  scope = effectScope()
  frames.pending.clear()
})

it('caps stalled frames, subdivides spring steps, and freezes the phase while inactive', () => {
  const listening = ref(true)
  const onFrame = vi.fn<(seconds: number, steps: number) => void>()
  const { phasesRadians } = scope.run(() => useVoiceWaveLayers([1, 0, 0, 0], listening, onFrame))!
  frames.run(100)
  const initial = phasesRadians.value[0]
  frames.run(117)
  expect(onFrame).toHaveBeenLastCalledWith(0.017, 3)
  frames.run(1117)
  expect(onFrame).toHaveBeenLastCalledWith(0.05, 6)
  const phase = phasesRadians.value[0]
  expect(phase - initial).toBeCloseTo(VOICE_WAVE_LAYERS[0].radiansPerSecond * 0.067, 8)

  listening.value = false
  frames.run(1134)
  expect(onFrame).toHaveBeenCalledTimes(4)
  expect(phasesRadians.value[0]).toBe(phase)
})

it('stops the frame loop with its scope', () => {
  scope.run(() => useVoiceWaveLayers([0, 0, 0, 0], true))
  frames.run(100)
  expect(frames.pending.size).toBe(1)
  scope.stop()
  expect(frames.pending.size).toBe(0)
})
