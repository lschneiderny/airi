import type { Eventa, InvocableEventContext } from '@moeru/eventa'
import type { ElectronMainEmitOptions } from '@moeru/eventa/adapters/electron/main'

import type { StageHostMode, WindowHistoryErased, WindowHistoryState, WindowMarkerList } from '../../../../shared/eventa'
import type { createWindowHistoryConfig } from '../../../configs/window-history'
import type { RestartPreparation } from '../../electron/auto-updater'
import type { WindowHistoryRecorderOptions } from './recorder'
import type { WindowMarkerSource } from './storage'
import type { ExternalStageSource } from './windows'

import { join } from 'node:path'

import { useLogg } from '@guiiai/logg'
import { defineInvokeHandler } from '@moeru/eventa'
import { Mutex } from 'async-mutex'
import { app, BrowserWindow } from 'electron'
import { delay } from 'es-toolkit'

import { windowHistoryBeforeErase, windowHistoryChanged, windowHistoryClear, windowHistoryErase, windowHistoryGet, windowHistoryMark, windowHistoryMarkers, windowHistoryPageReport, windowHistoryRetry, windowHistorySetEnabled, windowReportChooseFile, windowReportDecideFile, windowReportDiscard, windowReportPreview, windowReportRevoked, windowReportSave } from '../../../../shared/eventa'
import { parsePageReport } from '../../../../shared/window-history/page-report'
import { createWindowBroadcast } from '../../../libs/electron/window-broadcast'
import { showsRoute } from '../../../windows/settings/open-settings'
import { WindowMarkers } from './markers'
import { reportingWindowOf } from './pages'
import { SHUTDOWN_MAX_MS, WindowHistoryRecorder } from './recorder'
import { reportWindowOf, WindowReports } from './reports'
import { WindowHistorySession } from './session'
import { isShown, WindowObservations } from './windows'

/** The page with "Delete all data". */
const DATA_ROUTE = '/settings/data'

type WindowHistoryConfig = Pick<ReturnType<typeof createWindowHistoryConfig>, 'get' | 'getDiagnostics' | 'store'>

interface WindowHistoryServiceOptions {
  config: WindowHistoryConfig
  /** The `window-history` folder of the profile. */
  directory: string
  createRecorder: (options: Pick<WindowHistoryRecorderOptions, 'directory' | 'onStatus' | 'onRemoved' | 'onCleared'>) => WindowHistoryRecorder
  /** Receives the latest state after a change, never inside the window event that caused it. */
  onChange: (state: WindowHistoryState) => void
  /** See {@link windowReportRevoked}. It must not throw. */
  onReportRevoked: (owner: BrowserWindow, id: string) => void
}

/**
 * Joins the recorder with the user's saved choice.
 *
 * Turning off never waits: the recorder stops in the call, whatever else is under way or fails. Turning on saves
 * the choice first, and nothing is observed before that worked. A start that then fails takes the choice back. The newest
 * call wins, so an earlier one that ends late changes neither.
 */
export class WindowHistoryService {
  readonly #recorder: WindowHistoryRecorder
  /** Writes of the choice run one at a time, in the order of the calls. */
  readonly #saves = new Mutex()
  /** What the file holds. `null` means that it could not be read. */
  #saved: boolean | null
  #savesUnderWay = 0
  /** What the newest save writes. */
  #saving = false
  /** The number of the newest call that turned recording on or off. */
  #newest = 0
  #startNotSaved = false
  /** The calls that turn recording on or off or delete the history: all of them, and the ones that have not ended. */
  #controls = { asked: 0, underWay: 0 }
  /** The newest marker of this app start that no clear has deleted. */
  #marker: WindowHistoryState['marker'] = null
  readonly #markers: WindowMarkers
  readonly reports: WindowReports
  #markersRevision = 0
  #markerRemovals = 0
  #announcing: NodeJS.Immediate | undefined

  constructor(private readonly options: WindowHistoryServiceOptions) {
    this.#saved = options.config.getDiagnostics()?.status === 'read-error' ? null : options.config.get()?.enabled ?? false
    this.#markers = new WindowMarkers(options.directory)
    this.#recorder = options.createRecorder({
      directory: options.directory,
      onStatus: () => this.#announce(),
      onRemoved: (segment) => {
        if (this.#markers.remove(segment))
          this.#countRemoval()
      },
      onCleared: () => {
        if (this.#markers.removeAll())
          this.#countRemoval()
      },
    })
    this.reports = new WindowReports({ directory: options.directory, recorder: this.#recorder, onRevoked: options.onReportRevoked })
  }

  /** Observes the windows from this call on if the user chose so. Call it once, before any window exists. */
  restore(): void {
    void this.#recorder.open()
    if (this.#saved)
      void this.#recorder.start('app-start')
  }

  state(): WindowHistoryState {
    const status = this.#recorder.status()
    let choice: WindowHistoryState['choice'] = 'saved'
    if (this.#savesUnderWay)
      choice = this.#saving ? 'saving-on' : 'saving-off'
    else if (!status.enabled && this.#saved !== false)
      choice = 'still-on'
    return { ...status, choice, startNotSaved: this.#startNotSaved, marker: this.#marker, markersRevision: this.#markersRevision, markerRemovals: this.#markerRemovals }
  }

  /** Never rejects. The state says what failed. */
  setEnabled(enabled: boolean): Promise<void> {
    this.#newest += 1
    this.#startNotSaved = false
    return this.#control(enabled ? this.#turnOn(this.#newest) : this.#turnOff())
  }

  /** Deletes the history and keeps the choice. Never rejects. After a failure, recording is off. */
  async clear(): Promise<void> {
    this.#marker = null
    await this.reports.withhold(() => this.#control(this.#recorder.clear().catch(() => this.#markers.expectNew())))
    this.#reviseMarkers()
  }

  /** See {@link windowHistoryMarkers}. */
  markers(options?: { ifChanged: true }): Promise<WindowMarkerList | null> {
    return this.#markers.list(options)
  }

  retry(): void {
    this.#recorder.retry()
  }

  /**
   * Saves the state of the windows as they are in this call, also while recording is off, and changes no choice. Never
   * rejects: the answer and the state say whether the marker is stored.
   */
  async mark(source: WindowMarkerSource): Promise<boolean> {
    const { at, stored } = this.#recorder.mark(source)
    const marker = { at, source, state: 'saving' } as const
    this.#marker = marker
    this.#announce()
    const saved = await stored
    if (saved) {
      this.#markers.expectNew()
      this.#reviseMarkers()
    }
    // A newer marker or a clear has taken its place.
    if (this.#marker === marker) {
      this.#marker = { ...marker, state: saved ? 'saved' : 'failed' }
      this.#announce()
    }
    return saved
  }

  /** Stops, saves that recording is off, and deletes the history. Each step runs although another one fails. Never rejects. */
  async erase(): Promise<WindowHistoryErased> {
    this.#newest += 1
    this.#startNotSaved = false
    this.#marker = null
    const [historyDeleted, offSaved] = await this.reports.withhold(() => this.#control(Promise.all([
      this.#recorder.purge().then(() => true, () => {
        this.#markers.expectNew()
        return false
      }),
      this.#save(false),
    ])))
    this.#reviseMarkers()
    return { historyDeleted, offSaved }
  }

  /**
   * Ends the recording before the process ends without a quit, within the one second of a quit. The saved choice stays.
   * Never rejects.
   *
   * The process may not end while the user turns recording on or off or deletes the history, or when that happened since
   * this call. The end would cut the change short, or hide that it failed. If one is under way already, nothing is ended.
   */
  async suspend(): Promise<RestartPreparation> {
    if (this.#controls.underWay)
      return { mayRestart: () => false, undo: () => {} }

    const { asked } = this.#controls
    const call = this.#newest
    const { enabled } = this.#recorder.status()
    const suspended = this.#recorder.suspend()
    await Promise.race([suspended, delay(SHUTDOWN_MAX_MS)])

    const mayRestart = (): boolean => asked === this.#controls.asked
    const resume = (): void => {
      // A clear that failed leaves recording off, and a start would remove its warning. As at an app start, nobody is there
      // to repeat a start that fails, so the recorder has to go on trying.
      if (enabled && call === this.#newest && this.#recorder.status().failure?.during !== 'clear')
        void this.#recorder.start('app-start')
    }
    // A clear can still be under way, and its result decides.
    return { mayRestart, undo: () => mayRestart() ? resume() : void suspended.then(resume) }
  }

  async shutdown(): Promise<void> {
    await this.#recorder.shutdown()
    // Takes its turn only now, because the user can still turn recording off or delete the history until here.
    await this.#saves.runExclusive(() => {})
    clearImmediate(this.#announcing)
  }

  async #control<T>(change: Promise<T>): Promise<T> {
    this.#controls.asked += 1
    this.#controls.underWay += 1
    try {
      return await change
    }
    finally {
      this.#controls.underWay -= 1
    }
  }

  #reviseMarkers(): void {
    this.#markersRevision += 1
    this.#announce()
  }

  #countRemoval(): void {
    this.#markerRemovals += 1
    this.#reviseMarkers()
  }

  async #turnOn(call: number): Promise<void> {
    const saved = await this.#save(true)
    if (call !== this.#newest)
      return
    if (!saved) {
      this.#startNotSaved = true
      return
    }
    try {
      // It also resolves, without a recording, when a later call or the end of the app took it back.
      await this.#recorder.start('recording-enabled')
    }
    catch {
      if (call === this.#newest)
        await this.#save(false)
    }
  }

  async #turnOff(): Promise<void> {
    await Promise.all([this.#recorder.stop(), this.#save(false)])
  }

  /** Returns whether the file holds the choice now. */
  async #save(enabled: boolean): Promise<boolean> {
    const call = this.#newest
    this.#savesUnderWay += 1
    this.#saving = enabled
    this.#announce()
    try {
      return await this.#saves.runExclusive(async () => {
        // A later call took this start back. If saving "off" then failed, a written "on" would start the next recording.
        if (enabled && call !== this.#newest)
          return false
        if (this.#saved !== enabled) {
          await this.options.config.store({ enabled })
          this.#saved = enabled
        }
        return true
      })
    }
    catch {
      return false
    }
    finally {
      this.#savesUnderWay -= 1
      this.#announce()
    }
  }

  /** The recorder reports from inside window events, so the windows hear of it in the next turn, and once. */
  #announce(): void {
    this.#announcing ??= setImmediate(() => {
      // An expired segment that cannot be deleted is announced as a failure, and no read shows it any longer.
      if (this.#markers.removeExpired())
        this.#countRemoval()
      this.#announcing = undefined
      this.options.onChange(this.state())
    })
  }
}

/**
 * Creates window history for this app start and answers the controls of every window.
 *
 * Call it when the host capabilities are known and before any window exists, then call `restore`.
 */
export function setupWindowHistory<Extensions, EmitOptions extends ElectronMainEmitOptions>(options: {
  context: InvocableEventContext<Extensions, EmitOptions>
  config: WindowHistoryConfig
  stageMode: StageHostMode
  /** The window that shows the settings pages now, where the fullscreen mode puts them. */
  settingsShownIn: () => BrowserWindow | undefined
  /** The window of the stage while main allows its motion QA bridge, which deletes all data without the settings. */
  motionQaStage?: () => BrowserWindow | undefined
  /**
   * Ends what must not survive "Delete all data". Called when the deletion begins in a window, and again before the history
   * goes. Nothing waits before it in either call. It must not throw.
   */
  beforeErase: () => void
}) {
  const log = useLogg('window-history').useGlobalConfig()
  const session = new WindowHistorySession({ stageMode: options.stageMode })
  const windows = new WindowObservations(session)
  const reportUnsent = (): void => {
    log.warn('A window did not get a change of window history')
  }
  const broadcast = createWindowBroadcast(reportUnsent)
  const send = <T>(windows: BrowserWindow[], event: Eventa<T>, body: T): void => {
    try {
      broadcast(windows, event, body)
    }
    catch {
      reportUnsent()
    }
  }
  const service = new WindowHistoryService({
    config: options.config,
    directory: join(app.getPath('userData'), 'window-history'),
    createRecorder: recorder => new WindowHistoryRecorder({ ...recorder, session, windows }),
    onChange: state => send(BrowserWindow.getAllWindows(), windowHistoryChanged, state),
    onReportRevoked: (owner, id) => send([owner], windowReportRevoked, { id }),
  })

  defineInvokeHandler(options.context, windowHistoryGet, () => service.state())
  defineInvokeHandler(options.context, windowHistorySetEnabled, ({ enabled }) => service.setEnabled(enabled === true))
  defineInvokeHandler(options.context, windowHistoryClear, () => service.clear())
  defineInvokeHandler(options.context, windowHistoryMark, async () => {
    await service.mark('developers')
  })
  defineInvokeHandler(options.context, windowHistoryMarkers, options => service.markers(options ?? undefined))
  defineInvokeHandler(options.context, windowHistoryRetry, () => service.retry())

  /** Whether the user can confirm "Delete all data" in `window` now, or motion QA runs it there. */
  function mayDelete(window: BrowserWindow): boolean {
    if (options.motionQaStage?.() === window)
      return true
    return isShown(window) && options.settingsShownIn() === window && windows.destinationOf(window) === 'settings' && showsRoute(window, DATA_ROUTE) === true
  }
  /**
   * The documents where a deletion began that has not asked for the history yet. The window deletes its own data in
   * between, and the user can leave the page meanwhile, so such a document may finish from anywhere, once.
   */
  const deleting = new WeakSet<object>()
  /** Throws before a step of "Delete all data" has any effect, unless the page that asks for it may. */
  function requireDeletion(emitOptions: unknown, step: 'begin' | 'finish'): void {
    const window = reportingWindowOf(emitOptions)
    const document = window && windows.documentOf(window)
    const began = step === 'finish' && !!document && deleting.delete(document)
    const allowed = began || (window !== null && mayDelete(window))
    if (!allowed)
      throw new Error('Only Settings > Data can delete all data.')
    if (step === 'begin' && document)
      deleting.add(document)
  }
  defineInvokeHandler(options.context, windowHistoryBeforeErase, (_, emitOptions) => {
    requireDeletion(emitOptions, 'begin')
    options.beforeErase()
  })
  defineInvokeHandler(options.context, windowHistoryErase, (_, emitOptions) => {
    requireDeletion(emitOptions, 'finish')
    options.beforeErase()
    return service.erase()
  })

  options.context.on(windowHistoryPageReport, ({ body }, emitOptions) => {
    const window = reportingWindowOf(emitOptions)
    const report = parsePageReport(body)
    if (window && report)
      windows.receivePageReport(window, report)
  })
  /** The settings pages stay mounted in the main window behind another surface, so both main and the page have to say so. */
  const showsDevelopers = (window: BrowserWindow): boolean => options.settingsShownIn() === window && windows.destinationOf(window) === 'developers'
  defineInvokeHandler(options.context, windowReportPreview, (request, emitOptions) => service.reports.preview(request, reportWindowOf(emitOptions, showsDevelopers)))
  defineInvokeHandler(options.context, windowReportSave, (request, emitOptions) => service.reports.save(request, reportWindowOf(emitOptions, showsDevelopers)))
  defineInvokeHandler(options.context, windowReportChooseFile, (request, emitOptions) => service.reports.chooseFile(request, reportWindowOf(emitOptions, showsDevelopers)))
  defineInvokeHandler(options.context, windowReportDecideFile, (request, emitOptions) => service.reports.decideFile(request, reportWindowOf(emitOptions, showsDevelopers)))
  // Developers unmounts after its page left, and it can drop only its own report.
  defineInvokeHandler(options.context, windowReportDiscard, (_, emitOptions) => service.reports.discard(reportWindowOf(emitOptions, () => true)))

  return {
    restore: () => service.restore(),
    suspend: () => service.suspend(),
    shutdown: () => service.shutdown(),
    /** Marks a window problem from main, so that it works without any renderer. */
    markers: { mark: (source: WindowMarkerSource) => service.mark(source) },
    /** What a live inspection reads of the same facts, also while nothing is recorded. */
    inspected: {
      app: () => session.context(),
      windows: () => {
        const { windows: open, displays, externalStage } = windows.snapshot()
        return { windows: open, displays, externalStage }
      },
    },
    /** Whether settings show in `window`, on Developers or on one of the devtools pages that open from it. */
    showsDevelopers,
    /** The page that `window` shows, as it last reported, also while nothing is recorded. */
    destinationOf: (window: BrowserWindow) => windows.destinationOf(window),
    /** Follows the Godot stage, whose windows AIRI does not own. */
    attachExternalStage: (stage: ExternalStageSource) => windows.attachExternalStage(stage),
  }
}
