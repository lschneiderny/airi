import type { DesktopActivitySnapshot } from '../performance-state'

import { defineStore } from 'pinia'
import { shallowRef } from 'vue'

/** Desktop input a QA run holds in place of the host's: seconds since the last input on an unlocked, quiet desktop. */
export interface HeldDesktopInput {
  idleSeconds: number
}

/**
 * Holds the latest desktop activity sample for the stage's performance resolver.
 *
 * The host writes it: Electron forwards samples from the main process. Until the
 * first sample, or in a renderer without a host such as a browser test or story,
 * `snapshot` stays `null` and the resolver treats every desktop signal as unknown. Runtime state only; it is neither persisted
 * nor replicated, because each renderer reads its own host's samples.
 *
 * `holdInput` lets a QA run (the dev-only motion QA bridge) fix the input part of every sample: the input idle time,
 * unlocked, no screen change and no system audio, while the host's other fields still arrive. `null` releases it, and
 * the next host sample is the host's own again.
 */
export const useDesktopActivityStore = defineStore('desktop-activity', () => {
  const snapshot = shallowRef<DesktopActivitySnapshot | null>(null)
  let held: HeldDesktopInput | null = null

  function setSnapshot(next: DesktopActivitySnapshot) {
    snapshot.value = held === null
      ? next
      : { ...next, idleSeconds: held.idleSeconds, locked: false, screenChange: 0, systemAudioLevel: 0 }
  }

  /** Holds the input of every sample from now on, applied to the current one at once; `null` releases it. */
  function holdInput(input: HeldDesktopInput | null) {
    held = input
    if (input !== null && snapshot.value !== null)
      setSnapshot({ ...snapshot.value, sampledAtMs: Date.now() })
  }

  function reset() {
    snapshot.value = null
  }

  return {
    snapshot,
    setSnapshot,
    holdInput,
    reset,
  }
})
