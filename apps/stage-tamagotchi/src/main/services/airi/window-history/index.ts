import type { InvocableEventContext } from '@moeru/eventa'

import type { StageHostMode, WindowHistoryState, WindowHistoryStatus } from '../../../../shared/eventa'
import type { createWindowHistoryConfig } from '../../../configs/window-history'
import type { ExternalStageSource } from './windows'

import { join } from 'node:path'

import { useLogg } from '@guiiai/logg'
import { defineInvokeHandler } from '@moeru/eventa'
import { Mutex } from 'async-mutex'
import { app, BrowserWindow } from 'electron'

import { windowHistoryChanged, windowHistoryClear, windowHistoryErase, windowHistoryGet, windowHistoryRetry, windowHistorySetEnabled } from '../../../../shared/eventa'
import { createWindowBroadcast } from '../../../libs/electron/window-broadcast'
import { WindowHistoryRecorder } from './recorder'
import { WindowHistorySession } from './session'
import { WindowObservations } from './windows'

type WindowHistoryConfig = Pick<ReturnType<typeof createWindowHistoryConfig>, 'get' | 'getDiagnostics' | 'store'>

interface WindowHistoryServiceOptions {
  config: WindowHistoryConfig
  createRecorder: (onStatus: (status: WindowHistoryStatus) => void) => WindowHistoryRecorder
  /** Receives the latest state after a change, never inside the window event that caused it. */
  onChange: (state: WindowHistoryState) => void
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
  #announcing: NodeJS.Immediate | undefined

  constructor(private readonly options: WindowHistoryServiceOptions) {
    this.#saved = options.config.getDiagnostics()?.status === 'read-error' ? null : options.config.get()?.enabled ?? false
    this.#recorder = options.createRecorder(() => this.#announce())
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
    else if (!status.enabled && this.#startNotSaved)
      choice = 'start-not-saved'
    else if (!status.enabled && this.#saved !== false)
      choice = 'still-on'
    return { ...status, choice }
  }

  /** Never rejects. The state says what failed. */
  setEnabled(enabled: boolean): Promise<void> {
    this.#newest += 1
    this.#startNotSaved = false
    return enabled ? this.#turnOn(this.#newest) : this.#turnOff()
  }

  /** Deletes the history and keeps the choice. Never rejects. After a failure, recording is off. */
  async clear(): Promise<void> {
    await this.#recorder.clear().catch(() => {})
  }

  retry(): void {
    this.#recorder.retry()
  }

  /** Stops, saves that recording is off, and deletes the history. Each step runs although another one fails. */
  async erase(): Promise<void> {
    this.#newest += 1
    this.#startNotSaved = false
    const [deleted, saved] = await Promise.all([
      this.#recorder.purge().then(() => true, () => false),
      this.#save(false),
    ])
    const left = [deleted ? [] : 'the window history', saved ? [] : 'the setting that records it'].flat()
    if (left.length)
      throw new Error(`AIRI could not delete ${left.join(' and ')}.`)
  }

  async shutdown(): Promise<void> {
    await Promise.all([this.#recorder.shutdown(), this.#saves.runExclusive(() => {})])
    clearImmediate(this.#announcing)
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
export function setupWindowHistory<Extensions, EmitOptions extends { raw?: unknown }>(options: {
  context: InvocableEventContext<Extensions, EmitOptions>
  config: WindowHistoryConfig
  stageMode: StageHostMode
}) {
  const log = useLogg('window-history').useGlobalConfig()
  const session = new WindowHistorySession({ stageMode: options.stageMode })
  const windows = new WindowObservations(session)
  const reportUnsent = (): void => {
    log.warn('A window did not get the state of window history')
  }
  const broadcast = createWindowBroadcast(reportUnsent)
  const service = new WindowHistoryService({
    config: options.config,
    createRecorder: onStatus => new WindowHistoryRecorder({
      directory: join(app.getPath('userData'), 'window-history'),
      session,
      windows,
      onStatus,
    }),
    onChange: (state) => {
      try {
        broadcast(BrowserWindow.getAllWindows(), windowHistoryChanged, state)
      }
      catch {
        reportUnsent()
      }
    },
  })

  defineInvokeHandler(options.context, windowHistoryGet, () => service.state())
  defineInvokeHandler(options.context, windowHistorySetEnabled, ({ enabled }) => service.setEnabled(enabled === true))
  defineInvokeHandler(options.context, windowHistoryClear, () => service.clear())
  defineInvokeHandler(options.context, windowHistoryRetry, () => service.retry())
  defineInvokeHandler(options.context, windowHistoryErase, () => service.erase())

  return {
    restore: () => service.restore(),
    shutdown: () => service.shutdown(),
    /** Follows the Godot stage, whose windows AIRI does not own. */
    attachExternalStage: (stage: ExternalStageSource) => windows.attachExternalStage(stage),
  }
}
