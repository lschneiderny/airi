import type { ElectronMainEmitOptions } from '@moeru/eventa/adapters/electron/main'

import type { WindowReportFileReview, WindowReportPreview, WindowReportRequest, WindowReportSaved } from '../../../../shared/eventa'
import type { WindowRole } from '../../../../shared/window-history/recording'
import type { WindowHistoryRecorder } from './recorder'
import type { ReportSnapshot } from './report'

import { randomUUID } from 'node:crypto'
import { rename } from 'node:fs/promises'
import { dirname } from 'node:path'

import { millisecondsInSecond } from 'date-fns/constants'
import { BrowserWindow, dialog } from 'electron'
import { array, boolean, integer, maxValue, minValue, number, parse, pipe, regex, strictObject, string, union } from 'valibot'

import { parseWindowHistoryRecord, WINDOW_HISTORY_FORMAT, WINDOW_HISTORY_VERSION } from '../../../../shared/window-history/recording'
import { onWindowClosed } from '../../../libs/electron/on-window-closed'
import { requireMainFrameSender } from '../../../libs/electron/window-context'
import { windowIdentityOf } from '../../../windows/shared/identity'
import { buildWindowReport } from './report'
import { WindowReportFiles } from './report-files'
import { publishWhole } from './report-write'
import { markerEvent } from './storage'

/** The last millisecond whose ISO form has a year of four digits, as every time of the format. */
const LAST_TIME_MS = Date.UTC(9999, 11, 31, 23, 59, 59, 999)
const instantMs = pipe(number(), integer(), minValue(0), maxValue(LAST_TIME_MS))

const requestSchema = union([
  strictObject({ marker: pipe(string(), regex(/^[0-9a-f]{16}-[1-9]\d{0,15}$/)), minutes: pipe(number(), integer(), minValue(1), maxValue(9999)), utc: boolean() }),
  strictObject({ sinceMs: instantMs, untilMs: instantMs, utc: boolean() }),
])
const idSchema = strictObject({ id: string() })
const saveSchema = strictObject({ id: string(), files: array(string()) })
const decisionSchema = strictObject({ id: string(), approved: boolean() })

/** The windows whose page is always a place for Settings > Developers. The main window is one only for a time. */
const REPORT_ROLES: ReadonlySet<WindowRole> = new Set(['settings', 'workspace'])

/** How long a report waits for observations that are on their way to the disk. */
const SETTLE_MAX_MS = millisecondsInSecond

/** The name that the user sees first. It holds no date. */
const FILE_NAME = 'airi-window-report.json'

/**
 * The window whose page sent the request. Throws when that page is not one that shows the report. `mainMayAsk` decides
 * for the main window.
 */
export function reportWindowOf(options: Partial<ElectronMainEmitOptions> | undefined, mainMayAsk: (main: BrowserWindow) => boolean): BrowserWindow {
  const sender = requireMainFrameSender(options)
  const window = BrowserWindow.getAllWindows().find(open => open.webContents === sender)
  const mayAsk = (window: BrowserWindow): boolean => {
    const { role } = windowIdentityOf(window)
    return REPORT_ROLES.has(role) || (role === 'main' && mainMayAsk(window))
  }
  if (!window || !mayAsk(window))
    throw new Error('This window cannot use window reports.')
  return window
}

interface Report {
  owner: BrowserWindow
  /** Aborts when the report is gone, which ends its reading and its work on private files. */
  lifetime: AbortController
  ready: { id: string, json: string, files: WindowReportFiles } | null
  /** Stops following the page of the owner. */
  unfollow: () => void
}

/**
 * The one window report that the user reviews, from its request to its file.
 *
 * Main holds the exact text that it sent to the page, and a save names it by its ID, so the page can neither change the
 * content nor choose the file. It goes with its page, with the history, and with the next request, and its private files
 * go with it.
 */
export class WindowReports {
  #report: Report | null = null
  #saving: { id: string, done: Promise<WindowReportSaved> } | null = null
  /** The deletions of the history that have not ended. */
  #deletions = 0

  constructor(private readonly options: {
    directory: string
    recorder: Pick<WindowHistoryRecorder, 'current' | 'settled'>
    /** Runs when a report that `owner` got is gone although its page did not end it. It must not throw. */
    onRevoked: (owner: BrowserWindow, id: string) => void
  }) {}

  async preview(input: WindowReportRequest, owner: BrowserWindow): Promise<WindowReportPreview> {
    const request = parse(requestSchema, input)
    // It could read what is about to be deleted, and could still be saved after that.
    if (this.#deletions)
      return { status: 'superseded' }
    // Taken before anything waits, so that it is the state that the user saw.
    const current = this.#freeze()
    this.#revoke()
    const report: Report = { owner, lifetime: new AbortController(), ready: null, unfollow: this.#followPage(owner) }
    this.#report = report
    const { signal } = report.lifetime
    try {
      const settled = await this.options.recorder.settled(SETTLE_MAX_MS, signal)
      signal.throwIfAborted()
      const built = await buildWindowReport({ directory: this.options.directory, request, current, settled, signal })
      signal.throwIfAborted()
      if (built.status !== 'ready') {
        this.discard()
        return built
      }
      const id = randomUUID()
      report.ready = { id, json: built.json, files: new WindowReportFiles(owner, signal) }
      return { ...built, id }
    }
    catch (error) {
      if (signal.aborted)
        return { status: 'superseded' }
      this.discard()
      throw error
    }
  }

  /** Forgets the report and gives no other one until `deletion` has ended, whether or not it works. */
  async withhold<T>(deletion: () => Promise<T>): Promise<T> {
    this.#revoke()
    this.#deletions += 1
    try {
      return await deletion()
    }
    finally {
      this.#deletions -= 1
    }
  }

  /** Forgets the report, or only the one of `owner`. */
  discard(owner?: BrowserWindow): void {
    const report = this.#report
    if (!report || (owner && report.owner !== owner))
      return
    this.#report = null
    report.unfollow()
    report.lifetime.abort()
  }

  /** Forgets the report and tells its page, which still shows it. A page that waits for its report gets that as the answer. */
  #revoke(): void {
    const report = this.#report
    this.discard()
    if (report?.ready)
      this.options.onRevoked(report.owner, report.ready.id)
  }

  /** A second press while the dialog is open gets the result of the first one, with the files of the first one. */
  save(input: { id: string, files: string[] }, owner: BrowserWindow): Promise<WindowReportSaved> {
    const { id, files } = parse(saveSchema, input)
    const report = this.#held(id, owner)
    if (!report)
      return Promise.resolve({ status: 'gone', files: [] })
    if (this.#saving?.id === id)
      return this.#saving.done
    const saving = { id, done: this.#save(id, owner, report.files.select(files)).finally(() => {
      if (this.#saving === saving)
        this.#saving = null
    }) }
    this.#saving = saving
    return saving.done
  }

  async #save(id: string, owner: BrowserWindow, files: ReturnType<WindowReportFiles['select']>): Promise<WindowReportSaved> {
    try {
      const { canceled, filePath } = await dialog.showSaveDialog(owner, {
        defaultPath: FILE_NAME,
        filters: [{ name: 'JSON', extensions: ['json'] }],
        properties: ['createDirectory', 'showOverwriteConfirmation'],
      })
      if (canceled || !filePath)
        return { status: 'cancelled', files: [] }
      // The history can have been deleted, or the page closed, while the dialog was open.
      const report = this.#held(id, owner)
      if (!report)
        return { status: 'gone', files: [] }
      const folder = dirname(filePath)
      const status = await publishWhole<WindowReportSaved['status']>(folder, report.json, async (written) => {
        // The user confirmed in the dialog that a file there can go, but a source would take the only original with it.
        if (await report.files.isSource(filePath))
          return 'source'
        if (!this.#held(id, owner))
          return 'gone'
        await rename(written, filePath)
        return 'saved'
      })
      return { status, files: status === 'saved' ? await report.files.copyTo(folder, files) : [] }
    }
    catch {
      // The error can name a path.
      return { status: 'failed', files: [] }
    }
  }

  /** Lets the user choose a private file for the report. */
  chooseFile(input: { id: string }, owner: BrowserWindow): Promise<WindowReportFileReview> {
    const { id } = parse(idSchema, input)
    return this.#held(id, owner)?.files.choose() ?? Promise.resolve({ status: 'gone' })
  }

  /** `input.id` is the one of the file. */
  decideFile(input: { id: string, approved: boolean }, owner: BrowserWindow): boolean {
    const { id, approved } = parse(decisionSchema, input)
    const report = this.#report?.owner === owner ? this.#report.ready : null
    return report?.files.decide(id, approved) ?? !approved
  }

  #held(id: string, owner: BrowserWindow): Report['ready'] {
    return this.#report?.owner === owner && this.#report.ready?.id === id ? this.#report.ready : null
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
