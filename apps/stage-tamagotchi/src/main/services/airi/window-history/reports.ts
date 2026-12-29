import type { ElectronMainEmitOptions } from '@moeru/eventa/adapters/electron/main'

import type { WindowReportPreview, WindowReportRequest, WindowReportSaved } from '../../../../shared/eventa'
import type { WindowRole } from '../../../../shared/window-history/recording'
import type { WindowHistoryRecorder } from './recorder'
import type { ReportSnapshot } from './report'

import { randomUUID } from 'node:crypto'
import { rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

import { millisecondsInSecond } from 'date-fns/constants'
import { BrowserWindow, dialog } from 'electron'
import { boolean, integer, maxValue, minValue, number, parse, pipe, regex, strictObject, string, union } from 'valibot'

import { parseWindowHistoryRecord, WINDOW_HISTORY_FORMAT, WINDOW_HISTORY_VERSION } from '../../../../shared/window-history/recording'
import { onWindowClosed } from '../../../libs/electron/on-window-closed'
import { requireMainFrameSender } from '../../../libs/electron/window-context'
import { windowIdentityOf } from '../../../windows/shared/identity'
import { buildWindowReport } from './report'
import { markerEvent } from './storage'

/** The last millisecond whose ISO form has a year of four digits, as every time of the format. */
const LAST_TIME_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999)
const instantMs = pipe(number(), integer(), minValue(0), maxValue(LAST_TIME_MS))

const requestSchema = union([
  strictObject({ marker: pipe(string(), regex(/^[0-9a-f]{16}-[1-9]\d{0,15}$/)), minutes: pipe(number(), integer(), minValue(1), maxValue(9999)), utc: boolean() }),
  strictObject({ sinceMs: instantMs, untilMs: instantMs, utc: boolean() }),
])
const saveSchema = strictObject({ id: string() })

/** The windows that can show Settings > Developers. */
const REPORT_ROLES: ReadonlySet<WindowRole> = new Set(['settings', 'workspace'])

/** How long a report waits for observations that are on their way to the disk. */
const SETTLE_MAX_MS = millisecondsInSecond

/** The name that the user sees first. It holds no date. */
const FILE_NAME = 'airi-window-report.json'

/** The window whose page sent the request. Throws when that page is not one that shows the report. */
export function reportWindowOf(options?: Partial<ElectronMainEmitOptions>): BrowserWindow {
  const sender = requireMainFrameSender(options)
  const window = BrowserWindow.getAllWindows().find(open => open.webContents === sender)
  if (!window || !REPORT_ROLES.has(windowIdentityOf(window).role))
    throw new Error('This window cannot use window reports.')
  return window
}

interface Report {
  owner: BrowserWindow
  /** Ends the reading. The report itself is gone once `#report` holds another one. */
  reading: AbortController
  ready: { id: string, json: string } | null
  /** Stops following the page of the owner. */
  unfollow: () => void
}

/**
 * The one window report that the user reviews, from its request to its file.
 *
 * Main holds the exact text that it sent to the page, and a save names it by its ID, so the page can neither change the
 * content nor choose the file. It goes with its page, with the history, and with the next request.
 */
export class WindowReports {
  #report: Report | null = null
  #saving: { id: string, done: Promise<WindowReportSaved> } | null = null

  constructor(private readonly options: { directory: string, recorder: Pick<WindowHistoryRecorder, 'current' | 'settled' | 'status'> }) {}

  async preview(input: WindowReportRequest, owner: BrowserWindow): Promise<WindowReportPreview> {
    const request = parse(requestSchema, input)
    // Taken before anything waits, so that it is the state that the user saw.
    const current = this.#freeze()
    this.discard()
    const report: Report = { owner, reading: new AbortController(), ready: null, unfollow: this.#followPage(owner) }
    this.#report = report
    const { signal } = report.reading
    try {
      const waiting = await this.options.recorder.settled(SETTLE_MAX_MS)
      signal.throwIfAborted()
      const built = await buildWindowReport({ directory: this.options.directory, request, current, unreported: this.options.recorder.status().unreported, waiting, signal })
      signal.throwIfAborted()
      if (built.status !== 'ready') {
        this.discard()
        return built
      }
      const id = randomUUID()
      report.ready = { id, json: built.json }
      return { ...built, id }
    }
    catch (error) {
      if (signal.aborted)
        return { status: 'superseded' }
      this.discard()
      throw error
    }
  }

  /** Forgets the report, or only the one of `owner`. */
  discard(owner?: BrowserWindow): void {
    const report = this.#report
    if (!report || (owner && report.owner !== owner))
      return
    this.#report = null
    report.unfollow()
    report.reading.abort()
  }

  /** A second press while the dialog is open gets the result of the first one. */
  save(input: { id: string }, owner: BrowserWindow): Promise<WindowReportSaved> {
    const { id } = parse(saveSchema, input)
    if (!this.#held(id, owner))
      return Promise.resolve('gone')
    if (this.#saving?.id === id)
      return this.#saving.done
    const saving = { id, done: this.#save(id, owner).finally(() => {
      if (this.#saving === saving)
        this.#saving = null
    }) }
    this.#saving = saving
    return saving.done
  }

  async #save(id: string, owner: BrowserWindow): Promise<WindowReportSaved> {
    try {
      const { canceled, filePath } = await dialog.showSaveDialog(owner, {
        defaultPath: FILE_NAME,
        filters: [{ name: 'JSON', extensions: ['json'] }],
        properties: ['createDirectory', 'showOverwriteConfirmation'],
      })
      if (canceled || !filePath)
        return 'cancelled'
      // The history can have been deleted, or the page closed, while the dialog was open.
      const json = this.#held(id, owner)
      if (json === null)
        return 'gone'
      await replaceFile(filePath, json)
      return 'saved'
    }
    catch {
      // The error can name a path.
      return 'failed'
    }
  }

  #held(id: string, owner: BrowserWindow): string | null {
    return this.#report?.owner === owner && this.#report.ready?.id === id ? this.#report.ready.json : null
  }

  /** The current state in the shape of a marker, checked against the format as a saved one is. */
  #freeze(): ReportSnapshot {
    const observation = this.options.recorder.current()
    const { at, elapsedMs, context } = observation
    const header = parseWindowHistoryRecord({ format: WINDOW_HISTORY_FORMAT, version: WINDOW_HISTORY_VERSION, type: 'header', seq: 1, at, elapsedMs, segment: 1, startedBy: 'marker', ...context })
    const marker = parseWindowHistoryRecord({ ...markerEvent('developers', observation), seq: 2, at, elapsedMs })
    if (header?.type !== 'header' || marker?.type !== 'marker')
      throw new Error('The state of the windows does not match window history format 1.')
    return { header, marker }
  }

  /** A page that reloads, crashes or closes can no longer show what it asked for. */
  #followPage(owner: BrowserWindow): () => void {
    const { webContents } = owner
    const discard = (): void => this.discard(owner)
    const onNavigation = ({ isMainFrame, isSameDocument }: { isMainFrame: boolean, isSameDocument: boolean }): void => {
      if (isMainFrame && !isSameDocument)
        discard()
    }
    webContents.on('did-start-navigation', onNavigation)
    webContents.on('render-process-gone', discard)
    const offClosed = onWindowClosed(owner, discard)
    return () => {
      webContents.off('did-start-navigation', onNavigation)
      webContents.off('render-process-gone', discard)
      offClosed()
    }
  }
}

/** Writes the whole file or leaves what was there, so that a failed save never looks like a report. */
async function replaceFile(path: string, content: string): Promise<void> {
  const temporary = join(dirname(path), `.airi-window-report-${randomUUID()}.tmp`)
  try {
    await writeFile(temporary, content, { flag: 'wx', mode: 0o600, flush: true })
    await rename(temporary, path)
  }
  catch (error) {
    await rm(temporary, { force: true }).catch(() => {})
    throw error
  }
}
