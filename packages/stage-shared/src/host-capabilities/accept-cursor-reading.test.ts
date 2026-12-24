import type { HostSignal, SignalStatus } from '.'

import { describe, expect, it } from 'vitest'

import { acceptCursorAndOrigin, acceptCursorReading, acceptOrigin } from '.'

describe('acceptCursorReading', () => {
  it.each([
    { cursor: { kind: 'live' }, accepted: true },
    { cursor: { kind: 'degraded', reason: 'linux-cursor-verifying' }, accepted: false },
    { cursor: { kind: 'unavailable', reason: 'wayland-cursor-unreported' }, accepted: false },
  ] satisfies Array<{ cursor: SignalStatus, accepted: boolean }>)(
    'accepts $cursor.kind: $accepted',
    ({ cursor, accepted }) => {
      expect(acceptCursorReading(cursor)).toBe(accepted)
    },
  )
})

describe('host reading helpers', () => {
  const cursors: Array<{ cursor: SignalStatus | null, cursorLive: boolean }> = [
    { cursor: { kind: 'live' }, cursorLive: true },
    { cursor: { kind: 'degraded', reason: 'linux-cursor-verifying' }, cursorLive: false },
    { cursor: { kind: 'unavailable', reason: 'wayland-cursor-unreported' }, cursorLive: false },
    { cursor: null, cursorLive: false },
  ]
  const origins: Array<{ origin: SignalStatus | null, originLive: boolean }> = [
    { origin: { kind: 'live' }, originLive: true },
    { origin: { kind: 'degraded', reason: 'linux-geometry-verifying' }, originLive: false },
    { origin: { kind: 'unavailable', reason: 'wayland-window-origin-hidden' }, originLive: false },
    { origin: null, originLive: false },
  ]

  it.each(origins.flatMap(origin => cursors.map(cursor => ({ ...origin, ...cursor }))))(
    'origin $origin.kind and cursor $cursor.kind',
    ({ origin, originLive, cursor, cursorLive }) => {
      const readings: Partial<Record<HostSignal, SignalStatus | null>> = { windowOrigin: origin, cursorScreenPoint: cursor }
      const status = (signal: HostSignal) => readings[signal] ?? null

      expect(acceptOrigin(origin)).toBe(originLive)
      expect(acceptCursorReading(cursor)).toBe(cursorLive)
      expect(acceptCursorAndOrigin(status)).toBe(originLive && cursorLive)
    },
  )
})
