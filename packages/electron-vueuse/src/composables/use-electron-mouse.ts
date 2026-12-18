import type { Position, UseMouseOptions } from '@vueuse/core'

import { defineInvoke } from '@moeru/eventa'
import { cursorScreenPoint, startLoopGetCursorScreenPoint } from '@proj-airi/electron-eventa'
import { useMouse } from '@vueuse/core'
import { ref } from 'vue'

import { getElectronEventaContext } from './use-electron-eventa-context'

let sharedEventTarget: EventTarget | undefined
// A new consumer needs the last position because a resting cursor may send no further samples.
let lastPosition: Position | undefined
const cursorAvailable = ref(false)
const cursorSampledAt = ref<number | null>(null)
let startedTracking = false

export function useElectronMouseEventTarget() {
  const context = getElectronEventaContext()

  if (!sharedEventTarget) {
    sharedEventTarget = new EventTarget()

    context.on(cursorScreenPoint, (event) => {
      cursorAvailable.value = event.body != null
      if (!event.body)
        return
      lastPosition = { x: event.body.x, y: event.body.y }
      cursorSampledAt.value = event.body.sampledAt
      const e = new MouseEvent('mousemove', { screenX: event.body.x, screenY: event.body.y })
      sharedEventTarget?.dispatchEvent(e)
    })
  }

  if (!startedTracking) {
    startedTracking = true
    void defineInvoke(context, startLoopGetCursorScreenPoint)()
  }

  return ref(sharedEventTarget)
}

export function useElectronMouse(options?: UseMouseOptions) {
  const eventTarget = useElectronMouseEventTarget()
  return useMouse({ ...options, initialValue: lastPosition ?? options?.initialValue, target: eventTarget, type: 'screen' })
}

/**
 * The latest cursor sample time in epoch milliseconds, or null before the first sample. Compare it with
 * `Date.now()` in the pointer handler to tell whether the source sampled the cursor after that event.
 */
export function useElectronCursorSampledAt() {
  useElectronMouseEventTarget()
  return cursorSampledAt
}

/** False until a trusted point arrives, and after a withheld reading. Coordinates stay cached. */
export function useElectronCursorAvailable() {
  useElectronMouseEventTarget()
  return cursorAvailable
}
