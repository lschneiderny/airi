import type { DesktopActivitySnapshot } from '../performance-state'

import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'

import { useDesktopActivityStore } from './desktop-activity'

const hostSample: DesktopActivitySnapshot = {
  idleSeconds: 4,
  locked: true,
  suspendedAtMs: null,
  resumedAtMs: null,
  unlockedAtMs: null,
  systemAudioLevel: 0.6,
  screenChange: 0.3,
  sampledAtMs: 1_000,
}

describe('useDesktopActivityStore', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('applies a held input to the current sample at once and to every later host sample, and gives the host back on release', () => {
    const store = useDesktopActivityStore()
    store.setSnapshot(hostSample)

    store.holdInput({ idleSeconds: 120 })
    expect(store.snapshot).toMatchObject({ idleSeconds: 120, locked: false, screenChange: 0, systemAudioLevel: 0 })

    store.setSnapshot({ ...hostSample, idleSeconds: 2, sampledAtMs: 2_000 })
    expect(store.snapshot).toMatchObject({ idleSeconds: 120, locked: false, sampledAtMs: 2_000 })

    store.holdInput(null)
    store.setSnapshot({ ...hostSample, sampledAtMs: 3_000 })
    expect(store.snapshot).toEqual({ ...hostSample, sampledAtMs: 3_000 })
  })
})
