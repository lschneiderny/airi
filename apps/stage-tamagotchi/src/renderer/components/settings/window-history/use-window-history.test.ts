import type { WindowHistoryState } from '../../../../shared/eventa'

import { createContext, defineInvoke, defineInvokeHandler } from '@moeru/eventa'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { effectScope, nextTick, shallowRef } from 'vue'

import { windowHistoryChanged, windowHistoryGet, windowHistoryMark, windowHistoryMarkers, windowHistorySetEnabled } from '../../../../shared/eventa'
import { useWindowHistory } from './use-window-history'
import { useWindowMarkers } from './use-window-markers'

const openContext = () => createContext()
const main = vi.hoisted(() => ({}) as { context: ReturnType<typeof openContext> })

vi.mock('@proj-airi/electron-vueuse', async importOriginal => ({
  ...await importOriginal<typeof import('@proj-airi/electron-vueuse')>(),
  useElectronEventaContext: () => shallowRef(main.context),
  useElectronEventaInvoke: (event: Parameters<typeof defineInvoke>[1]) => defineInvoke(main.context, event),
}))

const off: WindowHistoryState = { state: 'off', enabled: false, failure: null, unreported: [], lost: 0, choice: 'saved', startNotSaved: false, marker: null, markersRevision: 0, markerRemovals: 0 }
const starting: WindowHistoryState = { ...off, state: 'starting', enabled: true }

beforeEach(() => {
  main.context = openContext()
})

/** The controls in one window. */
function openControls() {
  const scope = effectScope()
  onTestFinished(() => scope.stop())
  return scope.run(() => useWindowHistory())!
}

it('sends a stop while a start is still under way, and shows in every window what main reports', async () => {
  const requests: boolean[] = []
  defineInvokeHandler(main.context, windowHistoryGet, () => off)
  defineInvokeHandler(main.context, windowHistorySetEnabled, async ({ enabled }) => {
    requests.push(enabled)
    main.context.emit(windowHistoryChanged, enabled ? starting : off)
    // Main answers a start only when it is stored.
    if (enabled)
      await new Promise(() => {})
  })
  const developers = openControls()
  const fullscreen = openControls()
  await vi.waitFor(() => expect(fullscreen.state.value).toEqual(off))

  void developers.run('start')
  await vi.waitFor(() => expect(fullscreen.state.value).toEqual(starting))
  await developers.run('stop')

  expect(requests).toEqual([true, false])
  expect(fullscreen.state.value).toEqual(off)
})

it('says that the state cannot be read, and recovers', async () => {
  let fails = true
  defineInvokeHandler(main.context, windowHistoryGet, () => {
    if (fails)
      throw new Error('not ready')
    return starting
  })
  const controls = openControls()
  await vi.waitFor(() => expect(controls.unreachable.value).toBe(true))
  expect(controls.state.value).toBeUndefined()

  fails = false
  await controls.run('reload')
  expect(controls.unreachable.value).toBe(false)
  expect(controls.state.value).toEqual(starting)
})

it('reads the markers again after a mark, and never shows those from before a clear', async () => {
  const slow = Promise.withResolvers<void>()
  const old = { markers: [{ id: '0123456789abcdef-2', at: '2026-12-28T09:00:00.000Z', source: 'tray' as const }], total: 1, incomplete: false }
  let answer = async () => ({ markers: [], total: 0, incomplete: false } as typeof old)
  defineInvokeHandler(main.context, windowHistoryGet, () => off)
  defineInvokeHandler(main.context, windowHistoryMarkers, () => answer())
  defineInvokeHandler(main.context, windowHistoryMark, () => main.context.emit(windowHistoryChanged, { ...off, markersRevision: 1 }))
  const scope = effectScope()
  onTestFinished(() => scope.stop())
  const { controls, markers } = scope.run(() => {
    const controls = useWindowHistory()
    return { controls, markers: useWindowMarkers(() => controls.state.value) }
  })!
  await vi.waitFor(() => expect(markers.list.value).toEqual({ markers: [], total: 0, incomplete: false }))

  answer = async () => old
  await controls.run('mark')
  await vi.waitFor(() => expect(markers.list.value).toEqual(old))

  const reading = vi.fn(() => slow.promise.then(() => old))
  answer = reading
  const slowRead = markers.load()
  await vi.waitFor(() => expect(reading).toHaveBeenCalled())
  answer = async () => ({ markers: [], total: 0, incomplete: false })
  main.context.emit(windowHistoryChanged, { ...off, markersRevision: 2 })
  await vi.waitFor(() => expect(markers.list.value).toEqual({ markers: [], total: 0, incomplete: false }))
  slow.resolve()
  await slowRead
  expect(markers.list.value).toEqual({ markers: [], total: 0, incomplete: false })
})

it.each([
  ['fails', () => Promise.reject(new Error('main is busy'))],
  ['is late', () => new Promise<never>(() => {})],
])('shows no removed marker when the read after the removal %s', async (_, read) => {
  const saved = { markers: [{ id: '0123456789abcdef-2', at: '2026-12-28T09:00:00.000Z', source: 'tray' as const }], total: 1, incomplete: false }
  let answer: () => Promise<typeof saved> = async () => saved
  defineInvokeHandler(main.context, windowHistoryMarkers, () => answer())
  const state = shallowRef(off)
  const scope = effectScope()
  onTestFinished(() => scope.stop())
  const markers = scope.run(() => useWindowMarkers(() => state.value))!
  await vi.waitFor(() => expect(markers.list.value).toEqual(saved))

  // A new marker removes nothing, so the old ones stay.
  answer = read
  state.value = { ...off, markersRevision: 1 }
  await nextTick()
  expect(markers.list.value).toEqual(saved)
  state.value = { ...off, markersRevision: 2, markerRemovals: 1 }
  await nextTick()
  expect(markers.list.value).toBeUndefined()
})
