import type { WindowReportPreview, WindowReportSaved } from '../../../../shared/eventa'

import { createContext, defineInvoke, defineInvokeHandler } from '@moeru/eventa'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { effectScope, shallowRef } from 'vue'

import { windowReportDiscard, windowReportPreview, windowReportRevoked, windowReportSave } from '../../../../shared/eventa'
import { useWindowReport } from './use-window-report'

const openContext = () => createContext()
const main = vi.hoisted(() => ({}) as { context: ReturnType<typeof openContext> })

vi.mock('@proj-airi/electron-vueuse', async importOriginal => ({
  ...await importOriginal<typeof import('@proj-airi/electron-vueuse')>(),
  useElectronEventaContext: () => shallowRef(main.context),
  useElectronEventaInvoke: (event: Parameters<typeof defineInvoke>[1]) => defineInvoke(main.context, event),
}))

const REQUEST = { sinceMs: 0, untilMs: 1, utc: false }
const LOG = { id: 'file-1', number: 1, kind: 'log' } as const
const TRACE = { id: 'file-3', number: 3, kind: 'trace' } as const
const LOG_COPY = { id: 'file-1', status: 'saved', name: 'airi-window-report-log.txt' } as const

const ready = (id: string): WindowReportPreview => ({ status: 'ready', id, json: '{}', events: 0, incomplete: false })
/** What main answers to the next save. */
let saved: PromiseWithResolvers<WindowReportSaved>

beforeEach(() => {
  main.context = openContext()
  saved = Promise.withResolvers()
  let previews = 0
  defineInvokeHandler(main.context, windowReportPreview, () => {
    previews += 1
    return ready(`report-${previews}`)
  })
  defineInvokeHandler(main.context, windowReportSave, () => saved.promise)
  defineInvokeHandler(main.context, windowReportDiscard, () => {})
})

function openReport() {
  const scope = effectScope()
  onTestFinished(() => scope.stop())
  return { ...scope.run(() => useWindowReport())!, leave: () => scope.stop() }
}

it.each<[string, (report: ReturnType<typeof openReport>) => unknown, string]>([
  ['closes the report', ({ reset }) => reset(), 'empty'],
  ['previews another one', ({ preview }) => preview(REQUEST), 'ready'],
  ['leaves the page', ({ leave }) => leave(), 'empty'],
])('keeps what a save wrote when the user %s before it ends, until the user dismisses it', async (_, change, state) => {
  const report = openReport()
  await report.preview(REQUEST)
  const saving = report.save([LOG, TRACE])
  await change(report)
  expect(report.lateOutcomes.value).toEqual([])
  saved.resolve({ status: 'saved', files: [LOG_COPY, { id: 'file-3', status: 'gone' }] })
  await saving

  expect(report.view.value.state).toBe(state)
  expect(report.lateOutcomes.value).toEqual([{
    status: 'saved',
    files: [{ number: 1, kind: 'log', copy: LOG_COPY }, { number: 3, kind: 'trace', copy: { id: 'file-3', status: 'gone' } }],
  }])
  report.dismiss(report.lateOutcomes.value[0]!)
  expect(report.lateOutcomes.value).toEqual([])
})

it('says after the user left a report that it was not saved, unless the user cancelled the save', async () => {
  const report = openReport()
  for (const status of ['cancelled', 'gone', 'failed', 'source'] as const) {
    saved = Promise.withResolvers()
    await report.preview(REQUEST)
    const saving = report.save([LOG])
    report.reset()
    saved.resolve({ status, files: [] })
    await saving
  }
  expect(report.lateOutcomes.value).toEqual(['gone', 'failed', 'source'].map(status => ({ status, files: [] })))
})

it('shows the result of a save only once while its report is open', async () => {
  const report = openReport()
  await report.preview(REQUEST)
  saved.resolve({ status: 'saved', files: [LOG_COPY] })
  await report.save([LOG])
  expect(report.view.value).toMatchObject({ state: 'ready', saved: 'saved', copies: [LOG_COPY] })
  report.reset()
  expect(report.lateOutcomes.value).toEqual([])
})

it('drops a report at once when main revokes it, and keeps what its saves wrote', async () => {
  const report = openReport()
  await report.preview(REQUEST)
  saved.resolve({ status: 'saved', files: [LOG_COPY] })
  await report.save([LOG])
  saved = Promise.withResolvers()
  const saving = report.save([TRACE])
  main.context.emit(windowReportRevoked, { id: 'report-0' })
  expect(report.view.value.state).toBe('ready')

  main.context.emit(windowReportRevoked, { id: 'report-1' })
  expect(report.view.value).toEqual({ state: 'refused', reason: 'gone' })
  const first = { status: 'saved', files: [{ number: 1, kind: 'log', copy: LOG_COPY }] }
  expect(report.lateOutcomes.value).toEqual([first])
  saved.resolve({ status: 'saved', files: [{ id: 'file-3', status: 'gone' }] })
  await saving
  expect(report.view.value.state).toBe('refused')
  expect(report.lateOutcomes.value).toEqual([first, { status: 'saved', files: [{ number: 3, kind: 'trace', copy: { id: 'file-3', status: 'gone' } }] }])
})

it('never shows a report that main revoked before the page got it', async () => {
  const report = openReport()
  defineInvokeHandler(main.context, windowReportPreview, () => {
    main.context.emit(windowReportRevoked, { id: 'report-1' })
    return ready('report-1')
  })
  await report.preview(REQUEST)
  expect(report.view.value).toEqual({ state: 'refused', reason: 'gone' })
})
