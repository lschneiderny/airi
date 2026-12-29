import type { PerfRecordingState, WindowHistoryState } from '../../../../shared/eventa'

import en from '@proj-airi/i18n/locales/en'

import { MotionPlugin } from '@vueuse/motion'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { render } from 'vitest-browser-vue'
import { defineComponent, nextTick, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import { createMemoryHistory, createRouter } from 'vue-router'

import Developer from './developer.vue'

import { perfTraceState, windowHistoryChanged } from '../../../../shared/eventa'

const invokeMocks = vi.hoisted(() => ({
  perfRecordingGet: vi.fn(),
  perfRecordingSetEnabled: vi.fn(),
  perfTraceGet: vi.fn(),
  windowHistoryGet: vi.fn(),
  windowHistoryMark: vi.fn(),
  windowHistoryMarkers: vi.fn(),
  other: vi.fn(async () => undefined),
  listeners: [] as Array<{ event: unknown, handler: (event: { body: unknown }) => void }>,
}))

vi.mock('@proj-airi/electron-vueuse', async importOriginal => ({
  ...await importOriginal<typeof import('@proj-airi/electron-vueuse')>(),
  useElectronEventaContext: () => ref({
    on: (event: unknown, handler: (event: { body: unknown }) => void) => {
      invokeMocks.listeners.push({ event, handler })
      return () => {}
    },
  }),
  useElectronEventaInvoke: (event: { receiveEvent?: { id?: string } }) => {
    if (event?.receiveEvent?.id === 'eventa:invoke:electron:perf-recording:get-receive')
      return invokeMocks.perfRecordingGet
    if (event?.receiveEvent?.id === 'eventa:invoke:electron:perf-recording:set-enabled-receive')
      return invokeMocks.perfRecordingSetEnabled
    if (event?.receiveEvent?.id === 'eventa:invoke:electron:perf-recording:trace-get-receive')
      return invokeMocks.perfTraceGet
    if (event?.receiveEvent?.id === 'eventa:invoke:electron:window-history:get-receive')
      return invokeMocks.windowHistoryGet
    if (event?.receiveEvent?.id === 'eventa:invoke:electron:window-history:mark-receive')
      return invokeMocks.windowHistoryMark
    if (event?.receiveEvent?.id === 'eventa:invoke:electron:window-history:markers-receive')
      return invokeMocks.windowHistoryMarkers
    return invokeMocks.other
  },
}))

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
// The copy is read from the en catalogue by key, so a wording edit cannot break the checks.
const copy = (key: string, params: Record<string, string> = {}) => i18n.global.t(`tamagotchi.settings.devtools.pages.performance-recording.${key}`, params)

const recording: PerfRecordingState = {
  enabled: true,
  active: true,
  sessionId: '2026-11-14T12-00-00-000Z-abc123',
  directory: '/tmp/airi-perf',
  buildMode: 'dev',
  source: 'default',
}

async function renderPage() {
  const pinia = createPinia()
  setActivePinia(pinia)
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:pathMatch(.*)*', component: defineComponent({ template: '<div />' }) }],
  })
  const screen = await render(Developer, {
    global: { plugins: [pinia, i18n, router, MotionPlugin] },
  })
  onTestFinished(() => screen.unmount())
  return screen
}

beforeEach(() => {
  invokeMocks.perfRecordingGet.mockReset()
  invokeMocks.perfRecordingSetEnabled.mockReset()
  invokeMocks.perfTraceGet.mockReset()
  invokeMocks.perfTraceGet.mockResolvedValue({ capturing: false, lastFile: null })
  invokeMocks.windowHistoryGet.mockReset().mockRejectedValue(new Error('not ready'))
  invokeMocks.windowHistoryMark.mockReset()
  invokeMocks.windowHistoryMarkers.mockReset()
  invokeMocks.listeners.length = 0
})

describe('developer settings page: record performance', () => {
  it('turns recording off through main and shows the state main answered with', async () => {
    invokeMocks.perfRecordingGet.mockResolvedValue(recording)
    invokeMocks.perfRecordingSetEnabled.mockResolvedValue({ ...recording, enabled: false, active: false, sessionId: null, source: 'toggle' })
    const screen = await renderPage()

    const toggle = screen.getByRole('switch', { name: copy('title') })
    await expect.element(toggle).toBeChecked()
    await expect.element(toggle).toBeEnabled()
    await expect.element(screen.getByTestId('perf-recording-directory')).toHaveTextContent(copy('directory', { directory: recording.directory, buildMode: recording.buildMode }))

    await toggle.click()

    expect(invokeMocks.perfRecordingSetEnabled.mock.calls).toEqual([[{ enabled: false }]])
    await expect.element(toggle).not.toBeChecked()
  })

  it.each([
    ['a capture is running', { capturing: true, lastFile: null }, 'capturing'],
    ['a capture finished earlier', { capturing: false, lastFile: '/tmp/airi-perf/traces/a.json' }, 'last-file'],
  ])('shows the trace state on open when %s', async (_, traceState, key) => {
    invokeMocks.perfRecordingGet.mockResolvedValue(recording)
    invokeMocks.perfTraceGet.mockResolvedValue(traceState)
    const screen = await renderPage()

    await expect.element(screen.getByTestId('perf-trace-status')).toHaveTextContent(i18n.global.t(`tamagotchi.settings.devtools.pages.perf-trace.${key}`, { path: traceState.lastFile }))
  })

  it('keeps a trace state event that arrives before the on-open answer', async () => {
    invokeMocks.perfRecordingGet.mockResolvedValue(recording)
    let answer: (state: { capturing: boolean, lastFile: string | null }) => void = () => {}
    invokeMocks.perfTraceGet.mockReturnValue(new Promise((resolve) => {
      answer = resolve
    }))
    const screen = await renderPage()

    for (const listener of invokeMocks.listeners.filter(({ event }) => event === perfTraceState))
      listener.handler({ body: { capturing: true, lastFile: null } })
    answer({ capturing: false, lastFile: '/tmp/airi-perf/traces/old.json.gz' })
    await nextTick()

    await expect.element(screen.getByTestId('perf-trace-status')).toHaveTextContent(i18n.global.t('tamagotchi.settings.devtools.pages.perf-trace.capturing'))
  })

  it('locks the toggle and explains the override while AIRI_PERF_RECORD controls recording', async () => {
    invokeMocks.perfRecordingGet.mockResolvedValue({ ...recording, source: 'env' })
    const screen = await renderPage()

    const toggle = screen.getByRole('switch', { name: copy('title') })
    await expect.element(toggle).toBeChecked()
    await expect.element(toggle).toBeDisabled()
    await expect.element(screen.getByText(copy('env-controlled'))).toBeVisible()
    expect(screen.container.textContent).not.toContain(copy('description'))
  })
})

describe('developer settings page: mark window problem', () => {
  it('says when saved markers can be missing, also from an empty list, until another read is complete', async () => {
    const state: WindowHistoryState = { state: 'off', enabled: false, failure: null, unreported: [], lost: 0, choice: 'saved', startNotSaved: false, marker: null, markersRevision: 0, markerRemovals: 0 }
    const text = (key: string) => i18n.global.t(`tamagotchi.settings.devtools.pages.window-history.${key}`)
    invokeMocks.perfRecordingGet.mockResolvedValue(recording)
    invokeMocks.windowHistoryGet.mockResolvedValue(state)
    invokeMocks.windowHistoryMarkers.mockResolvedValue({ markers: [], total: 0, incomplete: true })
    const screen = await renderPage()
    const markers = screen.getByTestId('window-markers')
    await expect.element(markers).toHaveTextContent(text('marker.list.incomplete'))
    await expect.element(markers).not.toHaveTextContent(text('marker.list.empty'))

    const readable = { id: '0123456789abcdef-2', at: '2026-12-28T09:00:00.000Z', source: 'tray' } as const
    invokeMocks.windowHistoryMarkers.mockResolvedValue({ markers: [readable], total: 1, incomplete: true })
    await markers.getByRole('button', { name: text('action.try-again') }).click()
    await expect.element(markers.getByRole('listitem')).toHaveTextContent(readable.id)
    await expect.element(markers).toHaveTextContent(text('marker.list.incomplete'))

    invokeMocks.windowHistoryMarkers.mockResolvedValue({ markers: [readable], total: 1, incomplete: false })
    await markers.getByRole('button', { name: text('action.try-again') }).click()
    await expect.element(markers).not.toHaveTextContent(text('marker.list.incomplete'))
    await expect.element(markers.getByRole('listitem')).toHaveTextContent(readable.id)
  })

  it('shows no marker that is gone, although the list cannot be read again', async () => {
    const state: WindowHistoryState = { state: 'off', enabled: false, failure: null, unreported: [], lost: 0, choice: 'saved', startNotSaved: false, marker: null, markersRevision: 0, markerRemovals: 0 }
    const text = (key: string) => i18n.global.t(`tamagotchi.settings.devtools.pages.window-history.${key}`)
    invokeMocks.perfRecordingGet.mockResolvedValue(recording)
    invokeMocks.windowHistoryGet.mockResolvedValue(state)
    invokeMocks.windowHistoryMarkers.mockResolvedValue({ markers: [{ id: '0123456789abcdef-2', at: '2026-12-28T09:00:00.000Z', source: 'tray' }], total: 1, incomplete: false })
    const screen = await renderPage()
    const markers = screen.getByTestId('window-markers')
    await expect.element(markers.getByRole('listitem')).toHaveTextContent('0123456789abcdef-2')

    invokeMocks.windowHistoryMarkers.mockRejectedValue(new Error('main is busy'))
    for (const { handler } of invokeMocks.listeners.filter(({ event }) => event === windowHistoryChanged))
      handler({ body: { ...state, markersRevision: 1, markerRemovals: 1 } })
    await expect.element(markers).toHaveTextContent(text('marker.list.failed'))
    await expect.element(markers).not.toHaveTextContent('0123456789abcdef-2')
    await expect.element(markers).not.toHaveTextContent(text('marker.list.empty'))

    invokeMocks.windowHistoryMarkers.mockResolvedValue({ markers: [], total: 0, incomplete: false })
    await markers.getByRole('button', { name: text('action.try-again') }).click()
    await expect.element(markers).toHaveTextContent(text('marker.list.empty'))
  })

  it('marks while recording is off, then shows whether that worked and what is saved', async () => {
    const state: WindowHistoryState = { state: 'off', enabled: false, failure: null, unreported: [], lost: 0, choice: 'saved', startNotSaved: false, marker: null, markersRevision: 0, markerRemovals: 0 }
    const publish = (next: Partial<WindowHistoryState>) => {
      for (const { handler } of invokeMocks.listeners.filter(({ event }) => event === windowHistoryChanged))
        handler({ body: { ...state, ...next } })
    }
    const text = (key: string) => i18n.global.t(`tamagotchi.settings.devtools.pages.window-history.marker.${key}`, { time: '' }).trim()
    invokeMocks.perfRecordingGet.mockResolvedValue(recording)
    invokeMocks.windowHistoryGet.mockResolvedValue(state)
    invokeMocks.windowHistoryMarkers.mockResolvedValue({ markers: [], total: 0, incomplete: false })
    invokeMocks.windowHistoryMark.mockResolvedValue(undefined)
    const screen = await renderPage()
    const markers = screen.getByTestId('window-markers')
    await expect.element(markers).toHaveTextContent(text('list.empty'))

    await markers.getByRole('button', { name: text('button') }).click()
    expect(invokeMocks.windowHistoryMark).toHaveBeenCalledOnce()
    const marker = { at: '2026-12-28T09:00:00.000Z', source: 'developers' } as const
    invokeMocks.windowHistoryMarkers.mockResolvedValue({ markers: [{ ...marker, id: '0123456789abcdef-2' }], total: 1, incomplete: false })
    publish({ marker: { ...marker, state: 'saved' }, markersRevision: 1 })
    await expect.element(markers.getByRole('status')).toHaveTextContent(/saved/)
    await expect.element(markers.getByRole('listitem')).toHaveTextContent('0123456789abcdef-2')

    publish({ marker: { ...marker, state: 'failed' }, markersRevision: 1 })
    await expect.element(markers.getByRole('status')).toHaveTextContent(/could not save/)
    await expect.element(screen.getByRole('switch', { name: i18n.global.t('tamagotchi.settings.devtools.pages.window-history.title') })).not.toBeChecked()
  })
})
