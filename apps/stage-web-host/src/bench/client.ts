import type { Ref } from 'vue'

import type { CoreReading } from '../core-meter'
import type { FrameReading } from '../frame-meter'
import type { BenchCommand, BenchHello, BenchLog, BenchReading, BenchResult, BenchSettings } from './protocol'

import { errorMessageFrom } from '@moeru/std'
import { shallowRef } from 'vue'

import { BENCH_NAME_PARAM, BENCH_TOKEN_PARAM, benchEvents, LOAD_TIMEOUT_MS, SETTLE_MS, STOCK_MODEL } from './protocol'

/** A run in progress. It collects errors from its start, and readings while `measuring` is set. */
interface Run {
  readings: BenchReading[]
  errors: string[]
  measuring: boolean
}

/** What the bench needs from the test page. */
export interface BenchPage {
  device: () => string
  settings: {
    driver: Ref<string>
    scale: Ref<number>
    shadow: Ref<boolean>
  }
  showZip: (name: string, zip: Blob) => void
  showStockModel: () => Promise<void>
  /** Drops a download the person started that has not ended, so it cannot replace the model during a run. */
  dropPendingLoads: () => void
  /** The drawn frame, or `null` when no model is on the page. */
  captureFrame: () => Promise<Blob | null | undefined>
}

function clientName(userAgent: string) {
  const named = new URLSearchParams(location.search).get(BENCH_NAME_PARAM)
  if (named)
    return named
  if (/iPhone|iPad/.test(userAgent))
    return 'iphone'
  if (/HeadlessChrome/.test(userAgent))
    return 'headless-chrome'
  if (/Chrome\//.test(userAgent))
    return 'chrome'
  if (/Safari\//.test(userAgent))
    return 'safari'
  return 'browser'
}

function toDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(reader.error ?? new Error('The frame could not be read.'))
    reader.readAsDataURL(blob)
  })
}

function wait(ms: number) {
  return new Promise<void>(resolve => setTimeout(resolve, ms))
}

/**
 * Connects the test page to the bench plugin of the dev server.
 *
 * The page announces itself, sends every reading and caught error, and runs the measurements the server asks for.
 * Call `reading` and `error` from the page; they also feed the run in progress. Call `dispose` when the page unmounts.
 *
 * Returns `null` outside the dev server, where the connection does not exist, and on a page whose address holds no
 * bench token, which the server would not list.
 */
export function connectBench(page: BenchPage) {
  const hot = import.meta.hot
  const token = new URLSearchParams(location.search).get(BENCH_TOKEN_PARAM)
  return hot && token ? connect(page, hot, token) : null
}

function connect(page: BenchPage, hot: NonNullable<ImportMeta['hot']>, token: string) {
  let run: Run | undefined
  /** Whether a run is in progress. The page locks its controls meanwhile, so the run measures what it loaded. */
  const busy = shallowRef(false)
  /** The start of the model that a run loaded. */
  const start = {
    /** Reading windows to leave out before `seen` may turn true. */
    windowsToSkip: 0,
    /** Whether the model has updated. */
    seen: false,
  }

  function reading(frame: FrameReading, core: CoreReading | undefined) {
    const entry: BenchReading = { atMs: Math.round(performance.now()), frame, core }
    if (start.windowsToSkip > 0)
      start.windowsToSkip -= 1
    else if (core?.updates)
      start.seen = true
    if (run?.measuring)
      run.readings.push(entry)
    hot.send(benchEvents.reading, entry)
  }

  function error(message: string) {
    run?.errors.push(message)
    hot.send(benchEvents.log, { atMs: Math.round(performance.now()), message } satisfies BenchLog)
  }

  function applySettings(settings: BenchSettings | undefined) {
    if (settings?.driver)
      page.settings.driver.value = settings.driver
    if (settings?.scale !== undefined)
      page.settings.scale.value = settings.scale
    if (settings?.shadow !== undefined)
      page.settings.shadow.value = settings.shadow
  }

  function currentSettings(): BenchResult['settings'] {
    return {
      driver: page.settings.driver.value === 'universal' ? 'universal' : 'natural',
      scale: page.settings.scale.value,
      shadow: page.settings.shadow.value,
    }
  }

  async function downloadModel(model: string, deadline: number) {
    try {
      const response = await fetch(`/__bench/models/${encodeURIComponent(model)}?${BENCH_TOKEN_PARAM}=${encodeURIComponent(token)}`, {
        signal: AbortSignal.timeout(Math.max(0, deadline - performance.now())),
      })
      if (!response.ok)
        throw new Error(`HTTP ${response.status}`)
      return await response.blob()
    }
    catch (cause) {
      throw new Error(`The model ${model} did not download: ${errorMessageFrom(cause) ?? 'unknown error'}`)
    }
  }

  /** Shows the model and returns once it has started and settled. The download and the start share one time limit. */
  async function loadModel(model: string, current: Run) {
    const deadline = performance.now() + LOAD_TIMEOUT_MS
    if (model === STOCK_MODEL)
      await page.showStockModel()
    else
      page.showZip(model, await downloadModel(model, deadline))

    // The reading window in progress still counts the updates of the model that the page showed before.
    start.windowsToSkip = 1
    start.seen = false
    while (!start.seen) {
      // A page that cannot draw reports it at once, so the run does not wait for the timeout.
      if (current.errors.length)
        throw new Error(`The model ${model} did not start: ${current.errors[0]}`)
      if (performance.now() > deadline)
        throw new Error(`The model ${model} did not start within ${LOAD_TIMEOUT_MS / 1000} s.`)
      await wait(250)
    }
    await wait(SETTLE_MS)
  }

  async function execute(command: BenchCommand): Promise<BenchResult> {
    // One run at a time: a second one would swap the model and the settings under the first.
    if (run)
      return { runId: command.runId, error: 'Another run is in progress on this page.', settings: currentSettings(), readings: [], errors: [] }

    const current: Run = { readings: [], errors: [], measuring: false }
    run = current
    busy.value = true
    page.dropPendingLoads()
    applySettings(command.settings)
    const settings = currentSettings()
    try {
      if (command.model)
        await loadModel(command.model, current)
      current.measuring = true
      await wait(command.seconds * 1000)
      current.measuring = false
      // A page that fails, stops drawing, or is hidden would otherwise return a run that reads as measured.
      if (current.errors.length)
        throw new Error(`The page reported an error during the run: ${current.errors[0]}`)
      if (!current.readings.length || current.readings.some(entry => !entry.core?.updates))
        throw new Error('The page did not draw a model for the whole measurement.')

      const frame = command.screenshot ? await page.captureFrame() : undefined
      if (command.screenshot && !frame)
        throw new Error('The page returned no frame for the screenshot.')
      return {
        runId: command.runId,
        error: null,
        settings,
        readings: current.readings,
        errors: current.errors,
        screenshot: frame ? await toDataUrl(frame) : undefined,
      }
    }
    catch (cause) {
      return { runId: command.runId, error: errorMessageFrom(cause) ?? 'The run failed.', settings, readings: current.readings, errors: current.errors }
    }
    finally {
      run = undefined
      busy.value = false
    }
  }

  function onCommand(command: BenchCommand) {
    void execute(command).then(result => hot.send(benchEvents.result, result))
  }
  hot.on(benchEvents.command, onCommand)

  hot.send(benchEvents.hello, {
    token,
    name: clientName(navigator.userAgent),
    userAgent: navigator.userAgent,
    device: page.device(),
    secure: window.isSecureContext,
  } satisfies BenchHello)

  return {
    busy,
    reading,
    error,
    /** Stops taking commands. A page that mounts again connects again. */
    dispose: () => hot.off(benchEvents.command, onCommand),
  }
}
