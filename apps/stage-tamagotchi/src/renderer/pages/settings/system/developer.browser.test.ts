import type { InspectionView, PerfRecordingState, WindowHistoryState } from '../../../../shared/eventa'

import en from '@proj-airi/i18n/locales/en'

import { useSettingsAnalytics } from '@proj-airi/stage-ui/stores/settings'
import { MotionPlugin } from '@vueuse/motion'
import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { render } from 'vitest-browser-vue'
import { page, userEvent } from 'vitest/browser'
import { defineComponent, nextTick, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import { createMemoryHistory, createRouter } from 'vue-router'
import { Toaster } from 'vue-sonner'

import Developer from './developer.vue'

import { perfTraceState, windowHistoryChanged, windowInspectionChanged, windowReportRevoked } from '../../../../shared/eventa'

// The layout of the notification that outlives the page depends on both, in the order of `main.ts`.
import 'vue-sonner/style.css'
import 'uno.css'

const invokeMocks = vi.hoisted(() => ({
  perfRecordingGet: vi.fn(),
  perfRecordingSetEnabled: vi.fn(),
  perfTraceGet: vi.fn(),
  windowHistoryGet: vi.fn(),
  windowHistoryMark: vi.fn(),
  windowHistoryMarkers: vi.fn(),
  windowReportPreview: vi.fn(),
  windowReportSave: vi.fn(),
  windowReportDiscard: vi.fn(async () => undefined),
  windowReportChooseFile: vi.fn(),
  windowReportDecideFile: vi.fn(),
  windowInspectionGet: vi.fn(),
  windowInspectionStart: vi.fn(),
  windowInspectionRenew: vi.fn(),
  windowInspectionStop: vi.fn(),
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
    if (event?.receiveEvent?.id === 'eventa:invoke:electron:window-history:report-preview-receive')
      return invokeMocks.windowReportPreview
    if (event?.receiveEvent?.id === 'eventa:invoke:electron:window-history:report-save-receive')
      return invokeMocks.windowReportSave
    if (event?.receiveEvent?.id === 'eventa:invoke:electron:window-history:report-discard-receive')
      return invokeMocks.windowReportDiscard
    if (event?.receiveEvent?.id === 'eventa:invoke:electron:window-history:report-choose-file-receive')
      return invokeMocks.windowReportChooseFile
    if (event?.receiveEvent?.id === 'eventa:invoke:electron:window-history:report-decide-file-receive')
      return invokeMocks.windowReportDecideFile
    if (event?.receiveEvent?.id === 'eventa:invoke:electron:window-inspection:get-receive')
      return invokeMocks.windowInspectionGet
    if (event?.receiveEvent?.id === 'eventa:invoke:electron:window-inspection:start-receive')
      return invokeMocks.windowInspectionStart
    if (event?.receiveEvent?.id === 'eventa:invoke:electron:window-inspection:renew-receive')
      return invokeMocks.windowInspectionRenew
    if (event?.receiveEvent?.id === 'eventa:invoke:electron:window-inspection:stop-receive')
      return invokeMocks.windowInspectionStop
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

/** Leaves the page that {@link renderPage} opened. */
let closePage: () => void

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
  closePage = () => screen.unmount()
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
  invokeMocks.windowReportPreview.mockReset()
  invokeMocks.windowReportSave.mockReset()
  invokeMocks.windowReportDiscard.mockClear()
  invokeMocks.windowReportChooseFile.mockReset()
  invokeMocks.windowReportDecideFile.mockReset().mockResolvedValue(true)
  invokeMocks.windowInspectionGet.mockReset().mockResolvedValue({ expiresAtMs: null, ended: null, lockDetection: 'available', captureWindows: [], captureRequest: null, thisWindow: null })
  invokeMocks.windowInspectionStart.mockReset()
  invokeMocks.windowInspectionRenew.mockReset()
  invokeMocks.windowInspectionStop.mockReset()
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

describe('developer settings page: window report', () => {
  const state: WindowHistoryState = { state: 'off', enabled: false, failure: null, unreported: [], lost: 0, choice: 'saved', startNotSaved: false, marker: null, markersRevision: 0, markerRemovals: 0 }
  const marker = { id: '0123456789abcdef-7', at: '2026-12-20T10:00:05.000Z', source: 'tray' } as const
  /** As main writes it: a line for each event, and text that a page must not read as markup. */
  const json = '{"format":"airi-window-report","version":1,"times":"relative",\n"events":[\n{"type":"navigation","offsetMs":-4000,"note":"<b>&amp;</b>"}\n]\n}\n'
  const text = (key: string, count = 1) => i18n.global.t(`tamagotchi.settings.devtools.pages.window-history.report.${key}`, count)
  const numbered = (key: string, number: number) => i18n.global.t(`tamagotchi.settings.devtools.pages.window-history.report.files.${key}`, { number })

  async function openReport(name: RegExp) {
    invokeMocks.perfRecordingGet.mockResolvedValue(recording)
    invokeMocks.windowHistoryGet.mockResolvedValue(state)
    invokeMocks.windowHistoryMarkers.mockResolvedValue({ markers: [marker], total: 1, incomplete: false })
    const screen = await renderPage()
    await screen.getByRole('button', { name }).click()
    return page.getByTestId('window-report')
  }

  it('shows the exact report around a marker, and saves that one by its ID until it works', async () => {
    invokeMocks.windowReportPreview.mockResolvedValue({ status: 'ready', id: 'first', json, events: 1, incomplete: false })
    const report = await openReport(/^Report on the marker/)
    const save = report.getByRole('button', { name: text('save') })
    await expect.element(save).toBeDisabled()
    await report.getByRole('button', { name: text('preview') }).click()

    const content = report.getByRole('region', { name: text('content') })
    await expect.element(content).toBeVisible()
    expect(content.element().textContent).toBe(json)
    expect(invokeMocks.windowReportPreview.mock.calls).toEqual([[{ marker: marker.id, minutes: 5, utc: false }]])

    for (const result of ['cancelled', 'failed', 'saved'] as const) {
      invokeMocks.windowReportSave.mockResolvedValueOnce({ status: result, files: [] })
      await save.click()
      await expect.element(report).toHaveTextContent(text(`result.${result}`))
      expect(content.element().textContent).toBe(json)
    }
    expect(invokeMocks.windowReportSave.mock.calls).toEqual(Array.from({ length: 3 }, () => [{ id: 'first', files: [] }]))
  })

  it('drops a report that no longer fits the choice, and never shows a late answer', async () => {
    const late = Promise.withResolvers<unknown>()
    invokeMocks.windowReportPreview.mockReturnValueOnce(late.promise)
    // The row is the label of its button.
    const report = await openReport(new RegExp(`^${text('title')}`))
    const preview = report.getByRole('button', { name: text('preview') })
    await preview.click()
    await report.getByRole('switch').click()
    expect(invokeMocks.windowReportDiscard).toHaveBeenCalledOnce()
    late.resolve({ status: 'ready', id: 'late', json: 'late report', events: 1, incomplete: false })

    invokeMocks.windowReportPreview.mockResolvedValue({ status: 'ready', id: 'utc', json, events: 1, incomplete: true })
    await preview.click()
    await expect.element(report).toHaveTextContent(text('incomplete'))
    await expect.element(report).not.toHaveTextContent('late report')
    const [[first], [second]] = invokeMocks.windowReportPreview.mock.calls
    expect(first).toMatchObject({ utc: false })
    expect(second).toEqual({ ...first, utc: true })
    expect(first.untilMs - first.sinceMs).toBeGreaterThanOrEqual(3_600_000)

    // Main dropped it, for example because the history was cleared.
    invokeMocks.windowReportSave.mockResolvedValue({ status: 'gone', files: [] })
    await report.getByRole('button', { name: text('save') }).click()
    await expect.element(report).toHaveTextContent(text('refused.gone'))
    await expect.element(report.getByRole('region', { name: text('content') })).not.toBeInTheDocument()

    await report.getByRole('textbox', { name: text('from') }).fill('2999-01-01T00:00')
    await expect.element(report).toHaveTextContent(text('invalid-range'))
    await expect.element(preview).toBeDisabled()
  })

  /** A preview, with the dialog that adds private files to it. */
  async function openFiles() {
    invokeMocks.windowReportPreview.mockResolvedValue({ status: 'ready', id: 'report', json, events: 1, incomplete: false })
    const report = await openReport(/^Report on the marker/)
    await report.getByRole('button', { name: text('preview') }).click()
    const button = (key: string) => report.getByRole('button', { name: text(key), exact: true })
    return { report, button, content: report.getByRole('region', { name: text('files.content') }) }
  }

  it('shows a private file as text, and saves with it only after an approval', async () => {
    const log = '<img src=x onerror=alert(1)>\nsecond \u202E line'
    const { report, button, content } = await openFiles()
    await expect.element(button('save')).toBeEnabled()

    invokeMocks.windowReportChooseFile.mockResolvedValueOnce({ status: 'cancelled' })
    await button('files.add').click()
    await expect.element(button('save')).toBeEnabled()

    invokeMocks.windowReportChooseFile.mockResolvedValueOnce({ status: 'review', id: 'first', kind: 'log', bytes: new TextEncoder().encode(log), hidden: [] })
    await button('files.add').click()
    await expect.element(content).toBeVisible()
    expect(content.element().textContent).toBe('<img src=x onerror=alert(1)>\nsecond \\u{202E} line')
    await expect.element(button('save')).toBeDisabled()
    await button('files.reject').click()
    await expect.element(content).not.toBeInTheDocument()
    await expect.element(report).not.toHaveTextContent(text('files.approved'))
    await expect.element(button('save')).toBeEnabled()

    invokeMocks.windowReportChooseFile.mockResolvedValueOnce({ status: 'review', id: 'second', kind: 'trace', bytes: new TextEncoder().encode('{}\n'), hidden: [] })
    await button('files.add').click()
    await button('files.approve').click()
    await expect.element(report).toHaveTextContent(text('files.approved'))
    await expect.element(report.getByRole('listitem')).toHaveTextContent(numbered('label', 2))
    const remove = report.getByRole('button', { name: numbered('remove-label', 2), exact: true })
    await expect.element(remove).toBeEnabled()
    expect(invokeMocks.windowReportDecideFile.mock.calls).toEqual([[{ id: 'first', approved: false }], [{ id: 'second', approved: true }]])

    invokeMocks.windowReportSave.mockResolvedValueOnce({ status: 'saved', files: [{ id: 'second', status: 'failed' }] })
    await button('save').click()
    await expect.element(report).toHaveTextContent(text('result.partial'))
    await expect.element(report).toHaveTextContent(text('files.result.failed'))
    invokeMocks.windowReportSave.mockResolvedValueOnce({ status: 'saved', files: [{ id: 'second', status: 'saved', name: 'airi-window-report-trace.jsonl' }] })
    await button('save').click()
    await expect.element(report).toHaveTextContent('Saved as airi-window-report-trace.jsonl')
    await expect.element(report).toHaveTextContent(text('result.saved'))
    await expect.element(remove).not.toBeInTheDocument()
    expect(invokeMocks.windowReportSave.mock.calls).toEqual([[{ id: 'report', files: ['second'] }], [{ id: 'report', files: ['second'] }]])

    // The next preview starts without files.
    await button('preview').click()
    await expect.element(button('save')).toBeEnabled()
    await expect.element(report).not.toHaveTextContent('airi-window-report-trace.jsonl')
  })

  it('says what a save wrote, also when the user closes the report or leaves the page before it ends', async () => {
    const toasts = await render(Toaster)
    onTestFinished(() => toasts.unmount())
    const { report, button } = await openFiles()
    /** Approves this many files and starts to save them. Main then writes the first and drops the others. */
    async function startSave(count: number) {
      const written = Promise.withResolvers<unknown>()
      invokeMocks.windowReportSave.mockReturnValueOnce(written.promise)
      const files = Array.from({ length: count }, (_, index) => index === 0
        ? { id: 'file-1', status: 'saved', name: 'airi-window-report-log.txt' }
        : { id: `file-${index + 1}`, status: 'gone' })
      for (const { id } of files) {
        invokeMocks.windowReportChooseFile.mockResolvedValueOnce({ status: 'review', id, kind: 'log', bytes: new TextEncoder().encode('canary'), hidden: [] })
        await button('files.add').click()
        await button('files.approve').click()
      }
      await button('save').click()
      return {
        finish: () => written.resolve({ status: 'saved', files }),
        lines: files.map(({ name }, index) => `${numbered('label', index + 1)} (${text('files.kind.log')}): ${name ? `Saved as ${name}` : text('late.file-result.gone')}`),
      }
    }

    const first = await startSave(2)
    await userEvent.keyboard('{Escape}')
    await expect.element(report).not.toBeInTheDocument()
    first.finish()
    const section = page.getByTestId('window-history-section')
    await expect.element(section).toHaveTextContent(text('late.result.partial'))
    for (const line of first.lines)
      await expect.element(section).toHaveTextContent(line)
    await section.getByRole('button', { name: text('late.dismiss') }).click()
    await expect.element(section).not.toHaveTextContent(text('late.result.partial'))

    await section.getByRole('button', { name: /^Report on the marker/ }).click()
    await button('preview').click()
    // More results than fit in the window at once.
    const second = await startSave(12)
    const { innerWidth, innerHeight } = window
    onTestFinished(() => page.viewport(innerWidth, innerHeight))
    await page.viewport(innerWidth, 240)
    closePage()
    second.finish()
    const toast = page.getByRole('listitem').filter({ hasText: text('late.result.partial') })
    const results = toast.getByText(second.lines[0])
    await expect.element(results).toBeVisible()
    // eslint-disable-next-line unicorn/prefer-dom-node-text-content -- Only `innerText` has a line break where the page shows one.
    expect((results.element() as HTMLElement).innerText.split('\n')).toEqual(second.lines)
    await results.wheel({ delta: { y: 10_000 } })
    await expect.poll(() => {
      const { scrollTop, clientHeight, scrollHeight } = results.element()
      return scrollTop > 0 && scrollHeight - clientHeight - scrollTop < 1
    }).toBe(true)
    // The click fails while the button is outside the window.
    await toast.getByRole('button', { name: 'Close toast' }).click({ timeout: 3000 })
    await expect.element(toast).not.toBeInTheDocument()
  })

  it('shows nothing of a report and its private files after main revokes it', async () => {
    const { report, button, content } = await openFiles()
    invokeMocks.windowReportChooseFile.mockResolvedValueOnce({ status: 'review', id: 'first', kind: 'log', bytes: new TextEncoder().encode('canary'), hidden: [] })
    await button('files.add').click()
    await expect.element(content).toHaveTextContent('canary')
    for (const { handler } of invokeMocks.listeners.filter(({ event }) => event === windowReportRevoked))
      handler({ body: { id: 'report' } })
    await expect.element(report).toHaveTextContent(text('refused.gone'))
    await expect.element(report).not.toHaveTextContent('canary')
    await expect.element(button('files.approve')).not.toBeInTheDocument()
    await expect.element(button('save')).toBeDisabled()
  })

  it('lets the user approve an image only once it shows, with its hidden data', async () => {
    const { report, button } = await openFiles()
    const image = (id: string, bytes: Uint8Array, hidden: { type: string, text: string }[] = []) => ({ status: 'review', id, kind: 'image', bytes, hidden })
    invokeMocks.windowReportChooseFile.mockResolvedValueOnce(image('broken', new Uint8Array(8)))
    await button('files.add').click()
    await expect.element(report).toHaveTextContent(text('files.broken'))
    await expect.element(button('files.approve')).toBeDisabled()
    await button('files.reject').click()

    const canvas = new OffscreenCanvas(20, 10)
    canvas.getContext('2d')!.fillRect(0, 0, 20, 10)
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
    invokeMocks.windowReportChooseFile.mockResolvedValueOnce(image('good', bytes, [{ type: 'tEXt', text: 'Title\0Private window' }]))
    await button('files.add').click()
    await expect.element(button('files.approve')).toBeEnabled()
    const picture = report.getByRole('img', { name: text('files.content') }).element()
    expect(picture instanceof HTMLImageElement && [picture.naturalWidth, picture.naturalHeight]).toEqual([20, 10])
    expect(report.getByRole('region', { name: text('files.hidden-content') }).element().textContent).toBe('tEXt\nTitle\\u{0}Private window')

    invokeMocks.windowReportDecideFile.mockResolvedValueOnce(false)
    await button('files.approve').click()
    await expect.element(report).toHaveTextContent(text('refused.gone'))
    await expect.element(report).not.toHaveTextContent(text('files.approved'))
  })
})

describe('developer settings page: live inspection', () => {
  const off: InspectionView = { expiresAtMs: null, ended: null, lockDetection: 'available', captureWindows: [], captureRequest: null, thisWindow: null }
  const text = (key: string, params: Record<string, string> = {}) => i18n.global.t(`tamagotchi.settings.devtools.pages.window-inspection.${key}`, params)

  /** A main that has one session of `minutes`, and tells the page of each change. */
  function answerAsMain(minutes: number) {
    const publish = (state: InspectionView) => {
      for (const { handler } of invokeMocks.listeners.filter(({ event }) => event === windowInspectionChanged))
        handler({ body: state })
      return null
    }
    // Half a second more, so that a check just after the press reads the full minutes.
    const session = async () => publish({ ...off, expiresAtMs: Date.now() + minutes * 60_000 + 500 })
    invokeMocks.windowInspectionStart.mockImplementation(session)
    invokeMocks.windowInspectionRenew.mockImplementation(session)
    invokeMocks.windowInspectionStop.mockImplementation(async () => publish({ ...off, ended: 'stopped' }))
    return { publish, setMinutes: (next: number) => minutes = next }
  }

  it.each([true, false])('starts, counts down, renews and stops on the press of a button, with recording off and analytics consent %s', async (optedIn) => {
    invokeMocks.perfRecordingGet.mockResolvedValue(recording)
    const main = answerAsMain(10)
    const screen = await renderPage()
    const analytics = useSettingsAnalytics()
    onTestFinished(() => analytics.reset())
    await analytics.update({ optedIn })
    const saved = localStorage.getItem('settings/analytics')
    expect(saved).toContain(String(optedIn))
    const expectSameConsent = () => {
      expect(analytics.analyticsEnabled).toBe(optedIn)
      expect(localStorage.getItem('settings/analytics')).toBe(saved)
    }
    const section = screen.getByTestId('window-inspection-section')
    const button = (key: string) => section.getByRole('button', { name: text(key), exact: true })
    await expect.element(section.getByRole('status')).toHaveTextContent(text('state.off'))
    await expect.element(section).toHaveTextContent(text('trust'))
    await expect.element(section).not.toHaveTextContent(text('no-lock-detection'))

    // The text is no button, because a press starts a permission.
    await section.getByText(text('description')).click()
    expect(invokeMocks.windowInspectionStart).not.toHaveBeenCalled()
    await button('action.start').click()
    const countdown = section.getByRole('timer')
    await expect.element(countdown).toHaveTextContent(/\b(10:00|9:5\d)\b/)
    await expect.element(section.getByRole('status')).toHaveTextContent(text('state.on'))
    await expect.element(button('action.start')).not.toBeInTheDocument()
    await expect.element(countdown).toHaveTextContent(/\b9:5\d\b/)
    expectSameConsent()

    main.setMinutes(15)
    await button('action.renew').click()
    await expect.element(countdown).toHaveTextContent(/\b(15:00|14:5\d)\b/)
    expectSameConsent()
    await button('action.stop').click()
    await expect.element(countdown).not.toBeInTheDocument()
    await expect.element(button('action.start')).toBeEnabled()
    expectSameConsent()
    expect(invokeMocks.windowHistoryMark).not.toHaveBeenCalled()
    expect(invokeMocks.perfRecordingSetEnabled).not.toHaveBeenCalled()
  })

  it('says what stands in the way of a session, and what can keep one open', async () => {
    invokeMocks.perfRecordingGet.mockResolvedValue(recording)
    invokeMocks.windowInspectionGet.mockResolvedValue({ ...off, lockDetection: 'unavailable' })
    invokeMocks.windowInspectionStart.mockResolvedValue('profile-not-private')
    const screen = await renderPage()
    const section = screen.getByTestId('window-inspection-section')
    const button = (key: string) => section.getByRole('button', { name: text(key), exact: true })
    await expect.element(section).toHaveTextContent(text('no-lock-detection'))

    await button('action.start').click()
    await expect.element(section.getByRole('status').filter({ hasText: text('not-started') })).toHaveTextContent(text('refusal.profile-not-private'))
    await expect.element(section.getByRole('timer')).not.toBeInTheDocument()

    // Main refuses the page, for example because settings show elsewhere now. A session can be on all the same.
    invokeMocks.windowInspectionStart.mockRejectedValue(new Error('canary'))
    await button('action.start').click()
    await expect.element(section).toHaveTextContent(text('unreachable.title'))
    await expect.element(section).not.toHaveTextContent('canary')
    invokeMocks.windowInspectionStop.mockResolvedValue(undefined)
    await button('action.stop').click()
    expect(invokeMocks.windowInspectionStop).toHaveBeenCalledOnce()
    await expect.element(section).not.toHaveTextContent(text('unreachable.title'))
  })
})
