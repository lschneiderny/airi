import type { ElectronMainContextExtensions, ElectronMainEmitOptions } from '@moeru/eventa/adapters/electron/main'

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { chmod, mkdir, readdir, readFile, rename, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { UTCDate } from '@date-fns/utc'
import { createContext, defineInvoke } from '@moeru/eventa'
import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { format } from 'date-fns'
import { millisecondsInDay } from 'date-fns/constants'
import { app, BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { setupWindowHistory } from '.'
import { windowHistoryBeforeErase, windowHistoryClear, windowHistoryErase, windowHistoryGet, windowHistoryMark, windowHistoryMarkers, windowHistorySetEnabled } from '../../../../shared/eventa'
import { storedDataDeleteActivity } from '../../../../shared/eventa/stored-data'
import { BASELINE_LINE, HISTORY_LINES, LATER_LINES, MARKER_SEGMENT_LINES } from '../../../../shared/window-history/recording.fixtures'
import { createWindowHistoryConfig } from '../../../configs/window-history'
import { headerLine, runCommand, temporaryDirectory, writeSegment } from '../../../diagnostics/command.test-helper'
import { FakeBrowserWindow, messageFrom } from '../../../libs/electron/testing/electron-host'
import { registerWindowRole } from '../../../windows/shared/identity'
import { setupAutoUpdater } from '../../electron/auto-updater'
import { createFakeUpdater, update } from '../../electron/auto-updater.test-helper'
import { setupStoredData } from '../stored-data'
import { arriveAt } from './data-settings.test-helper'

vi.mock('electron', async () => (await import('../../../libs/electron/testing/electron-host')).createElectronHost())
vi.mock('../../electron/host-capabilities', () => ({
  getCurrentHostCapabilities: () => capabilitiesForHost('linux-x11'),
  onHostCapabilitiesChange: () => () => {},
}))
vi.mock('@ergosphere-it/electron/main', () => ({ activeBundle: { version: '2026.12.0', releaseId: 7 } }))

/** Holds or fails a change to a file of the history. */
const disk = vi.hoisted(() => ({
  beforeRename: undefined as Promise<void> | undefined,
  beforeRemove: undefined as Promise<void> | undefined,
}))
vi.mock('node:fs/promises', async (importOriginal) => {
  const files = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...files,
    rename: async (...args: Parameters<typeof files.rename>) => {
      await disk.beforeRename
      return files.rename(...args)
    },
    rm: async (...args: Parameters<typeof files.rm>) => {
      await disk.beforeRemove
      return files.rm(...args)
    },
  }
})

const published = vi.hoisted(() => [] as unknown[])
vi.mock('../../../libs/electron/window-broadcast', () => ({
  createWindowBroadcast: () => (_windows: unknown, _event: unknown, state: unknown) => published.push(state),
}))

let profile: string
let history: string
let settings: FakeBrowserWindow
/** The window that shows settings now, where the fullscreen mode puts them. */
let settingsShownIn: FakeBrowserWindow | undefined
/** The window whose motion QA bridge main allowed. */
let motionQaStage: FakeBrowserWindow | undefined
/** Ends a live inspection in the app. */
const beforeErase = vi.fn()
let running: Awaited<ReturnType<typeof startApp>>

/** Holds each save of the choice until it is resolved. */
let heldSaves: Promise<void> | undefined
/** Runs once, after the next save that worked. */
let afterSave: (() => Promise<void>) | undefined

/** One start of the app on the test profile, with the invokes that a settings window sends. */
function startApp() {
  const context = createContext<ElectronMainContextExtensions, ElectronMainEmitOptions>()
  const file = createWindowHistoryConfig()
  const config: typeof file = {
    ...file,
    store: async (value) => {
      await heldSaves
      await file.store(value)
      const next = afterSave
      afterSave = undefined
      await next?.()
    },
  }
  const service = setupWindowHistory({ context, config, stageMode: 'window', settingsShownIn: () => settingsShownIn as BrowserWindow | undefined, motionQaStage: () => motionQaStage as BrowserWindow | undefined, beforeErase })
  service.restore()
  const begin = defineInvoke(context, windowHistoryBeforeErase)
  const finish = defineInvoke(context, windowHistoryErase)
  return {
    context,
    service,
    get: defineInvoke(context, windowHistoryGet),
    setEnabled: defineInvoke(context, windowHistorySetEnabled),
    clear: defineInvoke(context, windowHistoryClear),
    /** The first and the last step of "Delete all data", as a page asks for them. */
    beginErase: (window = settings, frame?: unknown) => begin(undefined, messageFrom(window, frame)),
    finishErase: (window = settings, frame?: unknown) => finish(undefined, messageFrom(window, frame)),
    /** The last step while Settings > Data shows. */
    erase: () => {
      arriveAt(context, settings)
      return finish(undefined, messageFrom(settings))
    },
    mark: defineInvoke(context, windowHistoryMark),
    markers: defineInvoke(context, windowHistoryMarkers),
  }
}

async function restartApp(): Promise<void> {
  await running.service.shutdown()
  // The command orders sessions by their time.
  await new Promise(resolve => setTimeout(resolve, 2))
  running = startApp()
}

/** The profile refuses new files, so the choice cannot be saved. The history folder in it stays writable. */
const refuseSettings = () => chmod(profile, 0o500)
const acceptSettings = () => chmod(profile, 0o700)

const savedChoice = async (): Promise<unknown> => JSON.parse(await readFile(join(profile, 'window-history-options.json'), 'utf8'))

/** Every file of the history with its content. */
async function storedHistory(): Promise<[string, string][]> {
  const files = (await readdir(history)).toSorted()
  return Promise.all(files.map(async (file): Promise<[string, string]> => [file, await readFile(join(history, file), 'utf8')]))
}

async function recordedTypes(): Promise<string[]> {
  const { stdout } = await runCommand(['history', '--profile', profile, '--json'], { nowMs: Date.now() })
  const { entries }: { entries: { record: { type: string } }[] } = JSON.parse(stdout)
  return entries.map(({ record }) => record.type)
}

beforeEach(async () => {
  profile = await temporaryDirectory()
  history = join(profile, 'window-history')
  vi.mocked(app.getPath).mockReturnValue(profile)
  published.length = 0
  heldSaves = undefined
  afterSave = undefined
  settings = new FakeBrowserWindow()
  registerWindowRole(settings, 'settings')
  settingsShownIn = settings
  motionQaStage = undefined
  beforeErase.mockClear()
  running = startApp()
})

afterEach(async () => {
  disk.beforeRename = undefined
  disk.beforeRemove = undefined
  await acceptSettings()
  await chmod(history, 0o700).catch(() => {})
  await running.service.shutdown()
  for (const window of BrowserWindow.getAllWindows())
    window.close()
  await rm(profile, { recursive: true, force: true })
})

describe('window history choice', () => {
  it('records nothing before the user turns it on, then goes on after a restart until it is turned off', async () => {
    settings.focus()
    await restartApp()
    expect(await running.get()).toEqual({ state: 'off', enabled: false, failure: null, unreported: [], lost: 0, choice: 'saved', startNotSaved: false, marker: null, markersRevision: 0, markerRemovals: 0 })
    expect(await readdir(profile)).toEqual([])

    await running.setEnabled({ enabled: true })
    settings.hide()
    expect(await running.get()).toMatchObject({ state: 'recording', enabled: true, choice: 'saved' })
    await restartApp()
    // Observed in the call that restores the choice, so no window can open before.
    settings.show()
    await running.setEnabled({ enabled: false })
    settings.hide()
    await restartApp()
    settings.show()

    expect(await recordedTypes()).toEqual(['header', 'baseline', 'window-changed', 'recording-stopped', 'header', 'baseline', 'window-changed', 'recording-stopped'])
    expect(await running.get()).toMatchObject({ state: 'off', choice: 'saved' })
  })
  it('publishes each change to the windows, outside the event that caused it', async () => {
    const enabling = running.setEnabled({ enabled: true })
    await vi.waitFor(() => expect(published.at(-1)).toMatchObject({ enabled: true }))
    await enabling
    await running.setEnabled({ enabled: false })
    await vi.waitFor(() => expect(published.at(-1)).toEqual({ state: 'off', enabled: false, failure: null, unreported: [], lost: 0, choice: 'saved', startNotSaved: false, marker: null, markersRevision: 0, markerRemovals: 0 }))
  })

  // ROOT CAUSE:
  // Recording started before the choice was saved, and a failed save only stopped it. What it had stored by then stayed.
  it('stores nothing for a start whose choice cannot be saved, not even while it is being saved', async () => {
    await running.setEnabled({ enabled: true })
    await running.setEnabled({ enabled: false })
    const before = await storedHistory()
    const saves = Promise.withResolvers<void>()
    heldSaves = saves.promise
    await refuseSettings()

    const enabling = running.setEnabled({ enabled: true })
    settings.focus()
    await vi.waitFor(() => expect(published.at(-1)).toMatchObject({ state: 'off', enabled: false, choice: 'saving-on' }))
    settings.hide()
    expect(await storedHistory()).toEqual(before)
    saves.resolve()
    await enabling

    expect(await running.get()).toMatchObject({ state: 'off', enabled: false, failure: null, choice: 'saved', startNotSaved: true })
    await acceptSettings()
    await restartApp()
    settings.show()
    expect(await running.get()).toMatchObject({ state: 'off', choice: 'saved' })
    expect(await storedHistory()).toEqual(before)
  })

  it('takes the saved choice back when recording cannot start, and warns when that fails too', async () => {
    await writeFile(history, '')
    await running.setEnabled({ enabled: true })
    expect(await running.get()).toMatchObject({ state: 'off', enabled: false, failure: { during: 'start', reason: 'write-failed', retrying: false }, choice: 'saved' })
    expect(await savedChoice()).toEqual({ enabled: false })

    afterSave = refuseSettings
    await running.setEnabled({ enabled: true })
    expect(await running.get()).toMatchObject({ state: 'off', enabled: false, failure: { during: 'start' }, choice: 'still-on' })
    expect(await savedChoice()).toEqual({ enabled: true })
  })

  it('goes by the last of several quick changes', async () => {
    const saves = Promise.withResolvers<void>()
    heldSaves = saves.promise
    const changes = [true, false, true, false].map(enabled => running.setEnabled({ enabled }))
    saves.resolve()
    await Promise.all(changes)
    expect(await running.get()).toMatchObject({ state: 'off', enabled: false, choice: 'saved' })
    // A start that was taken back before its turn does not reach the file either.
    expect(await readdir(profile)).toEqual([])

    await Promise.all([true, false, true].map(enabled => running.setEnabled({ enabled })))
    expect(await running.get()).toMatchObject({ state: 'recording', choice: 'saved' })
    expect(await savedChoice()).toEqual({ enabled: true })
  })

  it('starts nothing after the end of the app, and keeps the choice for the next start', async () => {
    const saves = Promise.withResolvers<void>()
    heldSaves = saves.promise
    const enabling = running.setEnabled({ enabled: true })
    const ending = running.service.shutdown()
    saves.resolve()
    await Promise.all([enabling, ending])

    expect(await readdir(profile)).toEqual(['window-history-options.json'])
    expect(await savedChoice()).toEqual({ enabled: true })
  })

  it('stops at once although the choice cannot be saved, warns, and lets the user save it later', async () => {
    await running.setEnabled({ enabled: true })
    await refuseSettings()
    await running.setEnabled({ enabled: false })
    settings.focus()
    expect(await running.get()).toMatchObject({ state: 'off', enabled: false, choice: 'still-on' })
    expect(await recordedTypes()).toEqual(['header', 'baseline', 'recording-stopped'])
    expect(JSON.stringify(published)).not.toContain(profile)

    await acceptSettings()
    await running.setEnabled({ enabled: false })
    expect(await running.get()).toMatchObject({ choice: 'saved' })
    await restartApp()
    expect(await running.get()).toMatchObject({ enabled: false })
  })

  it('stops at once and says in every window that the choice is not saved yet', async () => {
    await running.setEnabled({ enabled: true })
    const saves = Promise.withResolvers<void>()
    heldSaves = saves.promise
    const stopping = running.setEnabled({ enabled: false })
    await vi.waitFor(() => expect(published.at(-1)).toMatchObject({ state: 'off', enabled: false, choice: 'saving-off' }))
    expect(await savedChoice()).toEqual({ enabled: true })

    saves.resolve()
    await stopping
    expect(await savedChoice()).toEqual({ enabled: false })
    await vi.waitFor(() => expect(published.at(-1)).toMatchObject({ state: 'off', choice: 'saved' }))
  })

  it('lets a stop win over a start whose choice is still being saved', async () => {
    const saves = Promise.withResolvers<void>()
    heldSaves = saves.promise
    const enabling = running.setEnabled({ enabled: true })
    await vi.waitFor(async () => expect(await running.get()).toMatchObject({ state: 'off', choice: 'saving-on' }))
    const stopping = running.setEnabled({ enabled: false })
    await vi.waitFor(async () => expect(await running.get()).toMatchObject({ state: 'off', enabled: false, choice: 'saving-off' }))
    saves.resolve()
    await Promise.all([enabling, stopping])

    expect(await savedChoice()).toEqual({ enabled: false })
    expect(await running.get()).toMatchObject({ enabled: false, choice: 'saved' })
  })

  it('stops a start and a clear that are still under way', async () => {
    await Promise.all([running.setEnabled({ enabled: true }), running.setEnabled({ enabled: false })])
    settings.focus()
    expect(await running.get()).toMatchObject({ state: 'off', enabled: false, choice: 'saved' })

    await running.setEnabled({ enabled: true })
    await Promise.all([running.clear(), running.setEnabled({ enabled: false })])
    expect(await running.get()).toMatchObject({ state: 'off', enabled: false, choice: 'saved' })
    expect(await savedChoice()).toEqual({ enabled: false })
  })

  // ROOT CAUSE:
  // The config wrote its default over an invalid file in the background, outside the order of the saves. That write
  // could land on a choice that the user had saved meanwhile.
  it('replaces an invalid choice only with what the user chooses', async () => {
    await writeFile(join(profile, 'window-history-options.json'), '{"enabled":"yes"}')
    await restartApp()
    expect(await running.get()).toMatchObject({ state: 'off', choice: 'saved' })
    await running.setEnabled({ enabled: true })

    expect((await readdir(profile)).toSorted()).toEqual(['window-history', 'window-history-options.json'])
    await restartApp()
    expect(await running.get()).toMatchObject({ enabled: true, choice: 'saved' })
  })

  it('says that a choice it cannot read may still be on', async () => {
    await mkdir(join(profile, 'window-history-options.json'))
    await restartApp()
    expect(await running.get()).toMatchObject({ enabled: false, choice: 'still-on' })
  })

  // ROOT CAUSE:
  // One field held both the failed start and the doubt about the file, and the failed start won.
  it('still says so after a start that cannot be saved, until a choice is saved', async () => {
    const file = join(profile, 'window-history-options.json')
    await mkdir(file)
    await restartApp()
    await running.setEnabled({ enabled: true })
    expect(await running.get()).toMatchObject({ enabled: false, choice: 'still-on', startNotSaved: true })

    await running.setEnabled({ enabled: false })
    expect(await running.get()).toMatchObject({ enabled: false, choice: 'still-on', startNotSaved: false })

    await rm(file, { recursive: true })
    await running.setEnabled({ enabled: true })
    expect(await running.get()).toMatchObject({ state: 'recording', choice: 'saved', startNotSaved: false, marker: null, markersRevision: 0, markerRemovals: 0 })
  })
})

describe('window markers', () => {
  it('saves and lists a marker without a change of the choice, on and off and after a restart', async () => {
    expect(await running.markers()).toEqual({ markers: [], total: 0, incomplete: false })
    await running.mark()
    expect(await running.get()).toMatchObject({ state: 'off', enabled: false, choice: 'saved', marker: { source: 'developers', state: 'saved' } })
    expect(await readdir(profile)).toEqual(['window-history'])

    await restartApp()
    await running.setEnabled({ enabled: true })
    await running.service.markers.mark('tray')
    expect(await recordedTypes()).toEqual(['header', 'marker', 'header', 'baseline', 'marker'])
    const { marker } = await running.get()
    const { markers, total } = (await running.markers())!
    expect(total).toBe(2)
    expect(markers.map(({ source }) => source)).toEqual(['tray', 'developers'])
    expect(markers[0]).toEqual({ id: expect.stringMatching(/^[0-9a-f]{16}-3$/), at: marker!.at, source: 'tray' })
    // The command finds a marker by the ID that the list shows.
    expect((await runCommand(['history', '--profile', profile, '--marker', markers[1]!.id], { nowMs: Date.now() })).stdout).toContain('marked problem from developers')
  })

  it.each(['clear', 'erase'] as const)('forgets the markers after a %s, and tells the windows to read them again', async (control) => {
    await running.mark()
    const { markersRevision } = await running.get()
    await running[control]()
    expect(await running.get()).toMatchObject({ marker: null })
    expect((await running.get()).markersRevision).toBeGreaterThan(markersRevision)
    expect(await running.markers()).toEqual({ markers: [], total: 0, incomplete: false })
    expect(await readdir(history)).toEqual([])
  })

  it('says that a marker failed and that the markers cannot be read, without a path', async () => {
    await writeFile(history, '')
    await running.mark()
    expect(await running.get()).toMatchObject({ state: 'off', failure: null, marker: { state: 'failed' } })
    await rm(history)
    await mkdir(history, { mode: 0o000 })
    expect(await running.markers()).toBeNull()
    await chmod(history, 0o700)
    expect(JSON.stringify(published)).not.toContain(profile)
  })

  /** The documented lines, on the day of the test, so that local retention keeps them. */
  const today = (lines: string[]) => lines.map(line => line.replaceAll('2026-12-20', format(new UTCDate(), 'yyyy-MM-dd')))
  const [MARKER_HEADER, MARKER] = MARKER_SEGMENT_LINES as [string, string]
  const CHANGE = HISTORY_LINES[2]!

  // ROOT CAUSE:
  // The list passed over every record but the markers, also the baseline, and dropped what the reader found wrong.
  it.each([
    ['a sound history with markers', [[headerLine(1), BASELINE_LINE, CHANGE, LATER_LINES[4]!], [MARKER_HEADER, MARKER]], { total: 2, incomplete: false }],
    ['a sound history without a marker', [[headerLine(1), BASELINE_LINE, CHANGE]], { total: 0, incomplete: false }],
    ['a segment without its baseline', [[headerLine(1), LATER_LINES[4]!]], { total: 1, incomplete: true }],
    ['a segment without a header', [[MARKER], [MARKER_HEADER, MARKER]], { total: 1, incomplete: true }],
    ['a damaged marker', [[headerLine(1), BASELINE_LINE, LATER_LINES[4]!.replace('"tray"', '"canary"')], [MARKER_HEADER, MARKER]], { total: 1, incomplete: true }],
    ['a line that could have been a marker', [[headerLine(1), BASELINE_LINE, '{"type":"mark', CHANGE]], { total: 0, incomplete: true }],
    ['a line past the limit', [[headerLine(1), BASELINE_LINE, 'x'.repeat(1024 * 1024 + 1), CHANGE]], { total: 0, incomplete: true }],
    ['a later format', [[headerLine(1).replace('"version":1', '"version":2')], [MARKER_HEADER, MARKER]], { total: 1, incomplete: true }],
  ])('says whether the list is complete for %s', async (_, segments, expected) => {
    await mkdir(history, { mode: 0o700 })
    for (const [index, lines] of segments.entries())
      await writeSegment(history, index + 1, today(lines))
    const list = await running.markers()
    expect(list).toMatchObject(expected)
    expect(list!.markers).toHaveLength(expected.total)
    expect(JSON.stringify(list)).not.toContain('canary')
  })

  it('keeps the readable markers when a segment cannot be opened, and lists all of them once it can', async () => {
    await mkdir(history, { mode: 0o700 })
    const closed = await writeSegment(history, 1, today([headerLine(1), BASELINE_LINE, LATER_LINES[4]!]))
    await writeSegment(history, 2, today([MARKER_HEADER, MARKER]))
    await chmod(closed, 0o000)
    const list = await running.markers()
    expect(list).toMatchObject({ markers: [{ source: 'developers' }], total: 1, incomplete: true })
    expect(JSON.stringify(list)).not.toContain(profile)

    await chmod(closed, 0o600)
    expect(await running.markers()).toMatchObject({ total: 2, incomplete: false })
  })

  const expiringMarker = (segment: number, expiresAtMs: number) => {
    const at = new Date(expiresAtMs - 14 * millisecondsInDay).toISOString()
    return writeSegment(history, segment, MARKER_SEGMENT_LINES.map(line => line.replace('"segment":2', `"segment":${segment}`).replaceAll('2026-12-20T10:00:00.000Z', at)))
  }

  /** What a window with the page open knows: the removals that main counted, and the list that it gets then. */
  async function removalAfter(before: { markerRemovals: number }): Promise<Awaited<ReturnType<typeof running.markers>>> {
    await vi.waitFor(() => expect(published).toContainEqual(expect.objectContaining({ markerRemovals: before.markerRemovals + 1 })))
    return running.markers({ ifChanged: true })
  }

  it.each([
    ['is deleted', 0o700],
    ['can no longer be deleted', 0o500],
  ])('takes back a marker that expires while it is listed and recording is off, when its file %s', async (_, folderMode) => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    onTestFinished(() => void vi.useRealTimers())
    await running.service.shutdown()
    await mkdir(history, { mode: 0o700 })
    await expiringMarker(1, Date.now() + 100)
    const keptAt = new Date(Date.now() - 13 * millisecondsInDay).toISOString()
    const kept = await expiringMarker(2, Date.parse(keptAt) + 14 * millisecondsInDay)
    running = startApp()
    expect(await running.markers()).toMatchObject({ total: 2, incomplete: false })
    const before = await running.get()
    expect(before.state).toBe('off')

    // The marker that stays is still listed although its file cannot be read again.
    await chmod(kept, 0o000)
    await chmod(history, folderMode)
    const list = await removalAfter(before)
    expect(list).toMatchObject({ total: 1, incomplete: false })
    expect(list!.markers).toEqual([expect.objectContaining({ at: keptAt })])
  })

  it('takes back a marker whose segment goes for newer history', async () => {
    await running.mark()
    expect(await running.markers()).toMatchObject({ total: 1 })
    const newest = await writeSegment(history, 1, [headerLine(1, { at: new Date().toISOString() })])
    await truncate(newest, 256 * 1024 * 1024)
    const before = await running.get()
    await running.setEnabled({ enabled: true })
    expect(await removalAfter(before)).toEqual({ markers: [], total: 0, incomplete: false })
  })

  // ROOT CAUSE:
  // The list lost only the segments that storage deleted. It kept the ones that the user had moved away before, for example
  // to archive them, because no deletion named them.
  it.each([
    ['clear', 'goes on'],
    ['clear', 'cannot go on'],
    ['erase', 'ends'],
  ] as const)('forgets the markers of a moved history after a %s when the recording %s', async (control, recording) => {
    await running.setEnabled({ enabled: true })
    await running.mark()
    expect(await running.markers()).toMatchObject({ total: 1 })
    const before = await running.get()
    await rename(history, `${history}-moved`)
    if (recording === 'cannot go on')
      await refuseSettings()
    await running[control]()
    expect((await running.get()).failure?.during).toBe(recording === 'cannot go on' ? 'restart' : undefined)
    expect(await removalAfter(before)).toEqual({ markers: [], total: 0, incomplete: false })

    await acceptSettings()
    await running.mark()
    expect(await running.markers({ ifChanged: true })).toMatchObject({ markers: [{ source: 'developers' }], total: 1 })
  })

  it.each(['clear', 'erase'] as const)('takes back what a %s deletes, and keeps what it cannot delete', async (control) => {
    await running.mark()
    await running.mark()
    expect(await running.markers()).toMatchObject({ total: 2 })
    const before = await running.get()
    const [moved] = await readdir(history)
    await rename(join(history, moved!), join(profile, moved!))
    await chmod(history, 0o500)
    await running[control]()
    expect((await running.get()).markerRemovals).toBe(before.markerRemovals)
    expect(await running.markers({ ifChanged: true })).toMatchObject({ total: 1 })

    await chmod(history, 0o700)
    await running[control]()
    await rm(history, { recursive: true })
    await writeFile(history, '')
    expect(await removalAfter(before)).toEqual({ markers: [], total: 0, incomplete: false })
  })

  it('stays at the saved count while a recording goes on without a change of the markers', async () => {
    await running.mark()
    await running.setEnabled({ enabled: true })
    await running.markers()
    const before = await running.get()
    for (let i = 0; i < 20; i += 1)
      settings[i % 2 ? 'hide' : 'show']()
    await running.setEnabled({ enabled: false })
    expect(await running.get()).toMatchObject({ markersRevision: before.markersRevision, markerRemovals: before.markerRemovals })
  })

  it('lists no marker that has expired while AIRI was closed', async () => {
    await mkdir(history, { mode: 0o700 })
    await writeSegment(history, 1, MARKER_SEGMENT_LINES.map(line => line.replace('"segment":2', '"segment":1').replaceAll('2026-12-20', '2020-12-20')))
    expect(await running.markers()).toEqual({ markers: [], total: 0, incomplete: false })
  })
})

// ROOT CAUSE:
// The launcher applies an update that needs a restart with `app.exit()`, which emits no `before-quit`. What waited for the
// disk was lost, and the recording had no end.
describe('window history at an update that restarts AIRI', () => {
  /**
   * The updater service with a ready update, joined to window history as the app start does it. As in the launcher, an
   * apply ends the process in its call, so `exits` holds what the next start would find.
   */
  function readyUpdate() {
    const fake = createFakeUpdater({ status: 'ready', update })
    const exits: { records: Record<string, unknown>[], choice: unknown }[] = []
    fake.updater.applyUpdate.mockImplementation(async () => {
      fake.setStatus({ status: 'applying', update })
      exits.push({ records: recordsOnDisk(), choice: JSON.parse(readFileSync(join(profile, 'window-history-options.json'), 'utf8')) })
    })
    const service = setupAutoUpdater({ updater: fake.updater, fetchReleaseNotes: async () => undefined, beforeRestart: () => running.service.suspend() })
    return { ...fake, service, exits }
  }

  function recordsOnDisk(): Record<string, unknown>[] {
    if (!existsSync(history))
      return []
    return readdirSync(history).toSorted().flatMap(file => readFileSync(join(history, file), 'utf8').trimEnd().split('\n').map(line => JSON.parse(line)))
  }

  it('stores what waits and the end of the recording first, and records again after the restart', async () => {
    await running.setEnabled({ enabled: true })
    const { service, exits } = readyUpdate()
    settings.setPosition(200, 100)
    settings.hide()

    await service.quitAndInstall()

    expect(exits).toHaveLength(1)
    expect(exits[0]?.records).toMatchObject([
      { type: 'header' },
      { type: 'baseline' },
      { type: 'window-changed', change: 'hidden' },
      { type: 'geometry-changed', outcome: 'cancelled' },
      { type: 'recording-stopped', reason: 'app-quit' },
    ])
    expect(await readdir(history)).toEqual([expect.stringMatching(/-000001\.jsonl$/)])
    // The process ends now, so nothing may start another segment.
    expect(await running.get()).toMatchObject({ state: 'off' })
    expect(await savedChoice()).toEqual({ enabled: true })
    await restartApp()
    expect(await running.get()).toMatchObject({ enabled: true, choice: 'saved' })
  })

  it('stores a marker that comes while the update waits', async () => {
    await running.setEnabled({ enabled: true })
    const { service, exits } = readyUpdate()

    const applying = service.quitAndInstall()
    const marked = running.service.markers.mark('tray')
    await applying

    expect(exits).toHaveLength(1)
    expect(exits[0]?.records).toMatchObject([
      { type: 'header' },
      { type: 'baseline' },
      { type: 'recording-stopped', reason: 'app-quit' },
      { type: 'header', startedBy: 'marker' },
      { type: 'marker' },
    ])
    expect(await marked).toBe(true)
  })

  it.each(['fails', 'changes during the wait'] as const)('goes on recording when the update %s, and can apply it later', async (reason) => {
    await running.setEnabled({ enabled: true })
    const { service, setStatus, updater } = readyUpdate()
    if (reason === 'fails')
      updater.applyUpdate.mockRejectedValueOnce(new Error('The update is gone.'))
    settings.hide()

    const applying = service.quitAndInstall()
    if (reason !== 'fails')
      setStatus({ status: 'ready', update: { ...update, releaseId: update.releaseId + 1 } })
    await applying
    expect(updater.applyUpdate).toHaveBeenCalledTimes(reason === 'fails' ? 1 : 0)
    settings.show()
    await vi.waitFor(async () => expect(await recordedTypes()).toEqual(['header', 'baseline', 'window-changed', 'recording-stopped', 'header', 'baseline', 'window-changed']))
    expect(await running.get()).toMatchObject({ state: 'recording', choice: 'saved' })

    updater.applyUpdate.mockClear()
    await service.quitAndInstall()
    expect(updater.applyUpdate).toHaveBeenCalledTimes(1)
  })

  it('restarts after one second although the disk does not answer', async () => {
    await running.setEnabled({ enabled: true })
    const { service, exits } = readyUpdate()
    const stalled = Promise.withResolvers<void>()
    disk.beforeRename = stalled.promise
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const applying = service.quitAndInstall()
      await vi.advanceTimersByTimeAsync(999)
      expect(exits).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      await applying
      expect(exits).toHaveLength(1)
    }
    finally {
      stalled.resolve()
      vi.useRealTimers()
    }
  })

  // ROOT CAUSE:
  // The update went on after its second, also while "off" was still being saved or had just failed. The next start then read
  // the old choice and recorded again.
  it.each([
    { control: 'a stop', moment: 'before', offSaved: true },
    { control: 'a stop', moment: 'after', offSaved: true },
    { control: 'a stop', moment: 'after', offSaved: false },
    { control: 'a delete', moment: 'before', offSaved: true },
    { control: 'a delete', moment: 'after', offSaved: true },
  ] as const)('waits for another click when $control comes right $moment the click, and "off" is saved: $offSaved', async ({ control, moment, offSaved }) => {
    await running.setEnabled({ enabled: true })
    const { service, exits } = readyUpdate()
    const saves = Promise.withResolvers<void>()
    heldSaves = saves.promise
    const turnOff = () => control === 'a stop' ? running.setEnabled({ enabled: false }) : running.erase()

    const before = moment === 'before' ? turnOff() : undefined
    if (before)
      await vi.waitFor(async () => expect(await running.get()).toMatchObject({ choice: 'saving-off' }))
    const applying = service.quitAndInstall()
    const ending = before ?? turnOff()
    await applying
    await service.quitAndInstall()
    expect(exits).toEqual([])

    if (!offSaved)
      await refuseSettings()
    saves.resolve()
    await ending
    await vi.waitFor(() => expect(published.at(-1)).toMatchObject({ state: 'off', enabled: false, choice: offSaved ? 'saved' : 'still-on' }))
    await service.quitAndInstall()
    expect(exits).toMatchObject([{ choice: { enabled: !offSaved } }])
  })

  // ROOT CAUSE:
  // The save of "on" ended while the update waited for it, and the recording began after the end that the update had written.
  it.each(['before', 'after'] as const)('never cuts off a recording that the user starts right %s the click', async (moment) => {
    const { service, exits } = readyUpdate()
    const saves = Promise.withResolvers<void>()
    heldSaves = saves.promise
    const before = moment === 'before' ? running.setEnabled({ enabled: true }) : undefined
    if (before)
      await vi.waitFor(async () => expect(await running.get()).toMatchObject({ choice: 'saving-on' }))
    const applying = service.quitAndInstall()
    const enabling = before ?? running.setEnabled({ enabled: true })
    saves.resolve()
    await Promise.all([applying, enabling])
    expect(exits).toEqual([])
    expect(await running.get()).toMatchObject({ state: 'recording', choice: 'saved' })

    await service.quitAndInstall()
    expect(exits).toMatchObject([{ records: [{ type: 'header' }, { type: 'baseline' }, { type: 'recording-stopped', reason: 'app-quit' }], choice: { enabled: true } }])
  })

  it.each([
    { result: 'deletes the history', state: { state: 'recording', enabled: true, failure: null, choice: 'saved' } },
    { result: 'fails', state: { state: 'off', enabled: false, failure: { during: 'clear' }, choice: 'still-on' } },
  ])('waits for another click when a clear outlasts the second, and does what the clear leaves when it $result', async ({ result, state }) => {
    await running.setEnabled({ enabled: true })
    const { service, exits } = readyUpdate()
    const removal = Promise.withResolvers<void>()
    // The clear can reach the file only after the promise is rejected.
    removal.promise.catch(() => {})
    disk.beforeRemove = removal.promise
    let clearing: Promise<void> | undefined
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const applying = service.quitAndInstall()
      clearing = running.clear()
      await vi.advanceTimersByTimeAsync(1000)
      await applying
      expect(exits).toEqual([])
      const again = service.quitAndInstall()
      await vi.advanceTimersByTimeAsync(1000)
      await again
      expect(exits).toEqual([])
    }
    finally {
      vi.useRealTimers()
      if (result === 'fails')
        removal.reject(new Error('The file is in use.'))
      else
        removal.resolve()
    }
    await clearing
    await vi.waitFor(async () => expect(await running.get()).toMatchObject(state))
    await service.quitAndInstall()
    expect(exits).toHaveLength(1)
  })
})

describe('clearing window history', () => {
  it('starts a new baseline only while recording, and keeps the choice', async () => {
    await running.setEnabled({ enabled: true })
    settings.focus()
    await running.clear()
    expect(await recordedTypes()).toEqual(['header', 'baseline'])
    expect(await savedChoice()).toEqual({ enabled: true })

    await running.setEnabled({ enabled: false })
    await running.clear()
    expect(await readdir(history)).toEqual([])
    expect(await running.get()).toMatchObject({ state: 'off', choice: 'saved' })
  })

  it('leaves recording off after a failure, and warns that the kept choice starts it again', async () => {
    await running.setEnabled({ enabled: true })
    // The folder becomes a link, which the storage refuses.
    await rename(history, `${history}-moved`)
    await symlink(`${history}-moved`, history)
    await running.clear()
    expect(await running.get()).toMatchObject({ state: 'off', enabled: false, failure: { during: 'clear', retrying: false }, choice: 'still-on' })
    expect(await savedChoice()).toEqual({ enabled: true })

    await running.setEnabled({ enabled: false })
    expect(await running.get()).toMatchObject({ failure: { during: 'clear' }, choice: 'saved' })
  })
})

describe('erasing window history', () => {
  it('ends a start whose choice is still being saved, for good', async () => {
    await mkdir(history, { mode: 0o700 })
    await writeSegment(history, 1, MARKER_SEGMENT_LINES, { session: 'cccccccccccccccc' })
    const saves = Promise.withResolvers<void>()
    heldSaves = saves.promise
    const enabling = running.setEnabled({ enabled: true })
    await vi.waitFor(async () => expect(await running.get()).toMatchObject({ state: 'off', choice: 'saving-on' }))
    const erasing = running.erase()
    await vi.waitFor(async () => expect(await running.get()).toMatchObject({ enabled: false }))
    settings.focus()
    saves.resolve()
    await enabling
    expect(await erasing).toEqual({ historyDeleted: true, offSaved: true })

    expect(await readdir(history)).toEqual([])
    expect(await savedChoice()).toEqual({ enabled: false })
    await restartApp()
    settings.focus()
    expect(await running.get()).toMatchObject({ enabled: false })
    expect(await readdir(history)).toEqual([])
  })

  it('deletes the history although the choice cannot be saved, and the other way around', async () => {
    await running.setEnabled({ enabled: true })
    await refuseSettings()
    expect(await running.erase()).toEqual({ historyDeleted: true, offSaved: false })
    expect(await readdir(history)).toEqual([])
    expect(await running.get()).toMatchObject({ enabled: false, choice: 'still-on' })

    await acceptSettings()
    await rm(history, { recursive: true })
    await writeFile(history, '')
    expect(await running.erase()).toEqual({ historyDeleted: false, offSaved: true })
    expect(await savedChoice()).toEqual({ enabled: false })
    expect(await running.get()).toMatchObject({ enabled: false, failure: { during: 'clear' }, choice: 'saved' })
  })

  it('answers during the quit only for what is deleted by then', async () => {
    await running.setEnabled({ enabled: true })
    let ending = running.service.shutdown()
    const erased = running.erase()
    await ending
    expect(readdirSync(history)).toEqual([])
    expect(await erased).toEqual({ historyDeleted: true, offSaved: true })

    running = startApp()
    await running.setEnabled({ enabled: true })
    await rm(history, { recursive: true })
    await writeFile(history, '')
    ending = running.service.shutdown()
    expect(await running.erase()).toEqual({ historyDeleted: false, offSaved: true })
    await ending
  })

  // ROOT CAUSE:
  // The quit took its turn behind the saves when it began, so it did not wait for a choice that came after that.
  it.each([
    { offSaved: true, choice: { enabled: false } },
    { offSaved: false, choice: { enabled: true } },
  ])('ends the app only after a delete during the quit knows whether "off" is saved: $offSaved', async ({ offSaved, choice }) => {
    await running.setEnabled({ enabled: true })
    const saves = Promise.withResolvers<void>()
    heldSaves = saves.promise
    let ended = false
    const choiceAtQuit = running.service.shutdown().then(() => {
      ended = true
      return JSON.parse(readFileSync(join(profile, 'window-history-options.json'), 'utf8'))
    })
    const erasing = running.erase()
    // The recorder is done, so only the save is left.
    await vi.waitFor(async () => expect(await running.get()).toMatchObject({ state: 'off', choice: 'saving-off' }))
    await new Promise(setImmediate)
    expect(readdirSync(history)).toEqual([])
    expect(ended).toBe(false)

    if (!offSaved)
      await refuseSettings()
    saves.resolve()
    expect(await choiceAtQuit).toEqual(choice)
    expect(await erasing).toEqual({ historyDeleted: true, offSaved })
  })

  it('ends a recording for good although the handler of the other main-process records fails', async () => {
    // The handler reads nothing of the Electron options that its type names.
    setupStoredData(running.context as unknown as Parameters<typeof setupStoredData>[0], {
      fileLogger: () => ({ logFilePath: join(profile, 'logs', 'open.log'), logFileFd: null, appendLog: async () => {}, clear: () => Promise.reject(new Error('log left')), close: async () => {} }),
      clearComputerUseStore: async () => {},
    })
    await running.setEnabled({ enabled: true })

    const [erased, others] = await Promise.allSettled([running.erase(), defineInvoke(running.context, storedDataDeleteActivity)()])

    expect(others.status).toBe('rejected')
    expect(erased.status).toBe('fulfilled')
    expect(await readdir(history)).toEqual([])
    expect(await savedChoice()).toEqual({ enabled: false })
  })
})

describe('a request to delete all data', () => {
  const open = (role: Parameters<typeof registerWindowRole>[1]) => {
    const window = new FakeBrowserWindow()
    registerWindowRole(window, role)
    arriveAt(running.context, window)
    return window
  }

  it.each<[string, () => { window?: FakeBrowserWindow, frame?: unknown }]>([
    ['a frame inside the page', () => ({ frame: {} })],
    ['a frame that is gone', () => ({ frame: null })],
    ['a widget that claims to show the page', () => ({ window: open('widget') })],
    ['the main window while settings show elsewhere', () => ({ window: open('main') })],
    ['another window of settings', () => ({ window: open('settings') })],
    ['a window without a role', () => {
      settingsShownIn = new FakeBrowserWindow()
      arriveAt(running.context, settingsShownIn)
      return { window: settingsShownIn }
    }],
    ['another page of settings', () => {
      arriveAt(running.context, settings, '/settings/system')
      return {}
    }],
    ['a page below it', () => {
      arriveAt(running.context, settings, '/settings/data/migrate')
      return {}
    }],
    ['Developers at the address of the page', () => {
      arriveAt(running.context, settings, '/settings/data', 'developers')
      return {}
    }],
    ['a new document that has not arrived there', () => {
      settings.webContents.emit('did-navigate')
      return {}
    }],
    ['a hidden window', () => {
      settings.hide()
      return {}
    }],
    ['settings behind another surface', () => {
      settingsShownIn = undefined
      return {}
    }],
    ['a closed window', () => {
      settings.close()
      return {}
    }],
  ])('is refused from %s, and ends and deletes nothing', async (_, by) => {
    await running.setEnabled({ enabled: true })
    arriveAt(running.context, settings)
    const { window, frame } = by()

    await expect(running.beginErase(window, frame)).rejects.toThrow('Settings > Data')
    await expect(running.finishErase(window, frame)).rejects.toThrow('Settings > Data')
    expect(beforeErase).not.toHaveBeenCalled()
    expect(await running.get()).toMatchObject({ enabled: true, choice: 'saved' })
    expect(await savedChoice()).toEqual({ enabled: true })
    expect(await recordedTypes()).toContain('header')
  })

  it.each(['main', 'workspace'] as const)('is taken from the %s window while Data settings show there', async (role) => {
    settingsShownIn = open(role)
    await running.beginErase(settingsShownIn)
    expect(beforeErase).toHaveBeenCalledOnce()
    expect(await running.finishErase(settingsShownIn)).toEqual({ historyDeleted: true, offSaved: true })
    expect(beforeErase).toHaveBeenCalledTimes(2)
  })

  // The window deletes its own data between the two steps, and the user can go on meanwhile.
  it.each<[string, () => void]>([
    ['went to another page', () => arriveAt(running.context, settings, '/settings/system')],
    ['hid the window', () => settings.hide()],
    ['showed another surface', () => settingsShownIn = undefined],
  ])('is finished once after the user %s', async (_, leave) => {
    await running.setEnabled({ enabled: true })
    arriveAt(running.context, settings)
    await running.beginErase()
    leave()

    expect(await running.finishErase()).toEqual({ historyDeleted: true, offSaved: true })
    expect(await readdir(history)).toEqual([])
    expect(beforeErase).toHaveBeenCalledTimes(2)
    await expect(running.finishErase()).rejects.toThrow('Settings > Data')
    expect(beforeErase).toHaveBeenCalledTimes(2)
  })

  it('gives no later deletion a permission that a finished one on the page left', async () => {
    arriveAt(running.context, settings)
    await running.beginErase()
    await running.finishErase()
    settings.hide()
    await expect(running.finishErase()).rejects.toThrow('Settings > Data')
  })

  it.each<[string, () => FakeBrowserWindow]>([
    ['the next document of the window', () => {
      settings.webContents.emit('did-navigate')
      arriveAt(running.context, settings, '/settings/system')
      return settings
    }],
    ['the page after a crash', () => {
      settings.webContents.emit('render-process-gone', {}, { reason: 'crashed' })
      arriveAt(running.context, settings, '/settings/system')
      return settings
    }],
    ['another window', () => open('main')],
  ])('is not finished by %s', async (_, next) => {
    await running.setEnabled({ enabled: true })
    arriveAt(running.context, settings)
    await running.beginErase()
    await expect(running.finishErase(next())).rejects.toThrow('Settings > Data')
    expect(beforeErase).toHaveBeenCalledOnce()
    expect(await running.get()).toMatchObject({ enabled: true })
  })

  it('is finished even when the end of the live inspection failed at its begin', async () => {
    arriveAt(running.context, settings)
    beforeErase.mockImplementationOnce(() => {
      throw new Error('synthetic')
    })
    await expect(running.beginErase()).rejects.toThrow('synthetic')
    settings.hide()
    expect(await running.finishErase()).toEqual({ historyDeleted: true, offSaved: true })
  })

  it('is taken from the stage of motion QA alone, only when main allowed its bridge', async () => {
    const stage = new FakeBrowserWindow()
    registerWindowRole(stage, 'main')
    // The page can claim the bridge in its address.
    stage.webContents.getURL.mockReturnValue('http://localhost/index.html?motion-qa-bridge=true#/')
    await expect(running.beginErase(stage)).rejects.toThrow('Settings > Data')
    await expect(running.finishErase(stage)).rejects.toThrow('Settings > Data')

    motionQaStage = stage
    await expect(running.beginErase(stage, {})).rejects.toThrow('Settings > Data')
    await expect(running.finishErase(open('widget'))).rejects.toThrow('Settings > Data')
    expect(beforeErase).not.toHaveBeenCalled()
    await running.beginErase(stage)
    expect(await running.finishErase(stage)).toEqual({ historyDeleted: true, offSaved: true })
  })
})
