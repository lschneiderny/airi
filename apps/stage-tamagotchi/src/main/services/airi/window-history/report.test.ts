import type { ElectronMainContextExtensions, ElectronMainEmitOptions } from '@moeru/eventa/adapters/electron/main'

import type { WindowHistoryState, WindowReportFileReview, WindowReportPreview, WindowReportRequest } from '../../../../shared/eventa'

import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { chmod, link, mkdir, readdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import { crc32, createInflate, deflateSync } from 'node:zlib'

import { createContext, defineInvoke } from '@moeru/eventa'
import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { app, BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setupWindowHistory } from '.'
import { windowHistoryClear, windowHistoryErase, windowHistoryMark, windowHistoryMarkers, windowHistoryPageReport, windowHistoryRetry, windowHistorySetEnabled, windowReportChooseFile, windowReportDecideFile, windowReportDiscard, windowReportPreview, windowReportRevoked, windowReportSave } from '../../../../shared/eventa'
import { BASELINE_LINE, FIXTURE_SESSION, HISTORY_LINES, LATER_LINES } from '../../../../shared/window-history/recording.fixtures'
import { createWindowHistoryConfig } from '../../../configs/window-history'
import { headerLine, temporaryDirectory, writeSegment } from '../../../diagnostics/command.test-helper'
import { FakeBrowserWindow, messageFrom } from '../../../libs/electron/testing/electron-host'
import { registerWindowRole } from '../../../windows/shared/identity'
import { arriveAt } from './data-settings.test-helper'
import { WindowHistoryRecorder } from './recorder'

const { showOpenDialog, showSaveDialog } = vi.hoisted(() => ({ showOpenDialog: vi.fn(), showSaveDialog: vi.fn() }))
/** Runs when a save wrote the whole `content` of the report or of a copy, before that file has its name. */
const disk = vi.hoisted(() => ({
  written: undefined as ((content: unknown) => Promise<void>) | undefined,
  /** Runs before the recorder appends `content`, and can hold that. */
  appending: undefined as ((content: string) => Promise<void>) | undefined,
  /** Runs before a file is deleted, and can hold or refuse that. */
  removing: undefined as (() => Promise<void>) | undefined,
}))
/** Gets each state that main sends to the windows. */
const broadcast = vi.hoisted(() => ({
  onState: undefined as ((state: WindowHistoryState) => void) | undefined,
  /** Each report that main revoked, with the windows that it told. */
  revoked: [] as { windows: unknown, body: unknown }[],
}))
vi.mock('node:crypto', async (importOriginal) => {
  const crypto = await importOriginal<typeof import('node:crypto')>()
  return { ...crypto, randomUUID: vi.fn(crypto.randomUUID) }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const files = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...files,
    link: vi.fn(files.link),
    open: async (...args: Parameters<typeof files.open>) => {
      const handle = await files.open(...args)
      const append = handle.appendFile.bind(handle)
      handle.appendFile = async (data, options) => {
        await disk.appending?.(String(data))
        await append(data, options)
      }
      return handle
    },
    rm: async (...args: Parameters<typeof files.rm>) => {
      await disk.removing?.()
      await files.rm(...args)
    },
    writeFile: async (...args: Parameters<typeof files.writeFile>) => {
      await files.writeFile(...args)
      // Only a save writes through a handle.
      if (typeof args[0] === 'object' && 'fd' in args[0])
        await disk.written?.(args[1])
    },
  }
})
vi.mock('node:zlib', async (importOriginal) => {
  const zlib = await importOriginal<typeof import('node:zlib')>()
  return { ...zlib, createInflate: vi.fn(zlib.createInflate) }
})
vi.mock('electron', async () => ({
  ...(await import('../../../libs/electron/testing/electron-host')).createElectronHost(),
  dialog: { showOpenDialog, showSaveDialog },
}))
vi.mock('../../electron/host-capabilities', () => ({
  getCurrentHostCapabilities: () => capabilitiesForHost('linux-x11'),
  onHostCapabilitiesChange: () => () => {},
}))
vi.mock('@ergosphere-it/electron/main', () => ({ activeBundle: { version: '2026.12.0', releaseId: 1766916000000 } }))
vi.mock('../../../libs/electron/window-broadcast', () => ({
  createWindowBroadcast: () => (windows: unknown, event: { id: string }, body: unknown) => {
    if (event.id === windowReportRevoked.id)
      broadcast.revoked.push({ windows, body })
    else
      broadcast.onState?.(body as WindowHistoryState)
  },
}))

const NOW = '2026-12-20T10:10:00.000Z'
const EARLIER_SESSION = 'fedcba9876543210'
const GAP_LINE = HISTORY_LINES[9]!
const MARKER = `${FIXTURE_SESSION}-7`

let profile: string
let history: string
let settings: FakeBrowserWindow
/** The window that shows the settings pages now, as the fullscreen mode of the app start tells it. */
let settingsShownIn: FakeBrowserWindow | undefined
let running: ReturnType<typeof startApp>

function startApp() {
  const context = createContext<ElectronMainContextExtensions, ElectronMainEmitOptions>()
  const service = setupWindowHistory({ context, config: createWindowHistoryConfig(), stageMode: 'window', settingsShownIn: () => settingsShownIn as BrowserWindow | undefined, beforeErase: () => {} })
  service.restore()
  const preview = defineInvoke(context, windowReportPreview)
  const save = defineInvoke(context, windowReportSave)
  const discard = defineInvoke(context, windowReportDiscard)
  const chooseFile = defineInvoke(context, windowReportChooseFile)
  const decideFile = defineInvoke(context, windowReportDecideFile)
  const erase = defineInvoke(context, windowHistoryErase)
  return {
    context,
    service,
    setEnabled: defineInvoke(context, windowHistorySetEnabled),
    mark: defineInvoke(context, windowHistoryMark),
    markers: defineInvoke(context, windowHistoryMarkers),
    retry: defineInvoke(context, windowHistoryRetry),
    clear: defineInvoke(context, windowHistoryClear),
    erase: () => {
      settingsShownIn = settings
      arriveAt(context, settings)
      return erase(undefined, messageFrom(settings))
    },
    save: async (id: string, window = settings) => (await save({ id, files: [] }, messageFrom(window))).status,
    saveWithFiles: (id: string, files: string[] = []) => save({ id, files }, messageFrom(settings)),
    chooseFile: (id: string, window = settings) => chooseFile({ id }, messageFrom(window)),
    decideFile: (id: string, approved: boolean, window = settings) => decideFile({ id, approved }, messageFrom(window)),
    discard: (window = settings) => discard(undefined, messageFrom(window)),
    preview: (request: WindowReportRequest, window = settings) => preview(request, messageFrom(window)),
  }
}

function ready(preview: WindowReportPreview) {
  if (preview.status !== 'ready')
    throw new Error(`The preview is ${preview.status}.`)
  return { ...preview, report: JSON.parse(preview.json) }
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(NOW) })
  profile = await temporaryDirectory()
  history = join(profile, 'window-history')
  await mkdir(history, { mode: 0o700 })
  vi.mocked(app.getPath).mockReturnValue(profile)
  showSaveDialog.mockReset()
  showOpenDialog.mockReset()
  disk.written = undefined
  broadcast.revoked = []
  settings = new FakeBrowserWindow()
  registerWindowRole(settings, 'settings')
  settingsShownIn = undefined
  running = startApp()
})

afterEach(async () => {
  disk.appending = undefined
  disk.removing = undefined
  await running.service.shutdown()
  for (const window of BrowserWindow.getAllWindows())
    window.close()
  vi.useRealTimers()
  await rm(profile, { recursive: true, force: true })
})

/** An earlier app start, and the start with the marker. */
async function writeTwoSessions(): Promise<void> {
  await writeSegment(history, 1, [
    headerLine(1, { session: EARLIER_SESSION, at: '2026-12-20T09:59:00.000Z', startedBy: 'app-start' }),
    BASELINE_LINE.replace('10:00:00', '09:59:00'),
    '{"type":"window-changed","seq":3,"at":"2026-12-20T09:59:30.000Z","elapsedMs":31000,"window":{"id":1,"role":"main"},"change":"hidden"}',
    '{"type":"recording-stopped","seq":4,"at":"2026-12-20T09:59:50.000Z","elapsedMs":51000,"reason":"app-quit"}',
  ], { session: EARLIER_SESSION })
  await writeSegment(history, 1, [headerLine(1), BASELINE_LINE, ...LATER_LINES])
}

describe('window report', () => {
  it('counts the time from the marker, also in another session, and holds the state at the marker', async () => {
    await writeTwoSessions()
    const { report, events, incomplete } = ready(await running.preview({ marker: MARKER, minutes: 5, utc: false }))
    const marker = JSON.parse(LATER_LINES[4]!)

    expect(report).toMatchObject({ format: 'airi-window-report', version: 1, times: 'relative', range: { fromMs: -300_000, toMs: 300_000 }, unrecorded: [], problems: [] })
    expect(report.snapshot).toEqual({
      taken: 'at-marker',
      session: FIXTURE_SESSION,
      offsetMs: 0,
      elapsedMs: 6000,
      build: { version: 'omitted', releaseId: 'omitted', commit: '03b70720d603b70720d603b70720d603b70720d6', electron: '43.8.13' },
      os: 'linux',
      displayBackend: 'linux-wayland',
      stageMode: 'window',
      source: 'tray',
      windows: marker.windows,
      displays: marker.displays,
      externalStage: 'unavailable',
    })
    const timeline = report.sessions.map(({ session, events }: { session: string, events: { type: string, offsetMs: number }[] }) => [session, events.map(({ type, offsetMs }) => [type, offsetMs])])
    expect(timeline).toEqual([
      [EARLIER_SESSION, [['header', -65_000], ['baseline', -65_000], ['window-changed', -35_000], ['recording-stopped', -15_000]]],
      [FIXTURE_SESSION, [['header', -5000], ['baseline', -5000], ['navigation', -4000], ['dialog', -3000], ['action', -2000], ['window-created', -1000]]],
    ])
    expect(report.sessions[1].events[4]).toEqual({ type: 'action', offsetMs: -2000, elapsedMs: 4000, window: null, action: 'show-floating-chat', outcome: 'superseded', durationMs: 120, operation: 4 })
    expect({ events, incomplete }).toEqual({ events: 10, incomplete: false })
  })

  describe('without UTC times', () => {
    const beforeMidnight = '{"type":"window-changed","seq":3,"at":"2026-12-19T23:59:58.000Z","elapsedMs":7000,"window":{"id":1,"role":"main"},"change":"hidden"}'
    const afterMidnight = '{"type":"window-changed","seq":6,"at":"2026-12-20T00:00:03.000Z","elapsedMs":12000,"window":{"id":1,"role":"main"},"change":"shown"}'
    const NIGHT = { sinceMs: Date.parse('2026-12-19T23:59:00.000Z'), untilMs: Date.parse('2026-12-20T00:01:00.000Z') }

    /** A recording over midnight, whose second segment starts for `startedBy`. */
    async function writeNight(startedBy: string, header = headerLine(2, { at: '2026-12-20T00:00:00.000Z', seq: 4, startedBy })): Promise<void> {
      await writeSegment(history, 1, [headerLine(1, { at: '2026-12-19T23:00:00.000Z' }), BASELINE_LINE.replace('2026-12-20T10', '2026-12-19T23'), beforeMidnight])
      await writeSegment(history, 2, [header, BASELINE_LINE.replace('"seq":2', '"seq":5').replace('T10', 'T00'), afterMidnight])
    }

    it.each(['new-day', 'size-limit'])('does not show where a segment ended with %s, because midnight tells the time of day', async (startedBy) => {
      await writeNight(startedBy)
      const { report, json } = ready(await running.preview({ ...NIGHT, utc: false }))
      expect(report.sessions).toHaveLength(1)
      expect(report.sessions[0].events).toEqual([
        { type: 'window-changed', offsetMs: 58_000, elapsedMs: 7000, window: { id: 1, role: 'main' }, change: 'hidden' },
        { type: 'window-changed', offsetMs: 63_000, elapsedMs: 12000, window: { id: 1, role: 'main' }, change: 'shown' },
      ])
      expect(json).not.toMatch(/new-day|size-limit|"seq"|"segment"/)
    })

    it('still shows a build that changed at the end of a segment', async () => {
      const header = JSON.parse(headerLine(2, { at: '2026-12-20T00:00:00.000Z', seq: 4, startedBy: 'new-day' }))
      await writeNight('new-day', JSON.stringify({ ...header, build: { ...header.build, version: '2026.12.0', commit: 'a'.repeat(40) } }))
      const { report } = ready(await running.preview({ ...NIGHT, utc: false }))
      expect(report.sessions[0].build.commit).toBe('03b70720d603b70720d603b70720d603b70720d6')
      expect(report.sessions[0].events[1]).toMatchObject({ type: 'header', startedBy: 'build-changed', build: { version: 'omitted', commit: 'a'.repeat(40) } })
      expect(report.sessions[0].events.map(({ type }: { type: string }) => type)).toEqual(['window-changed', 'header', 'baseline', 'window-changed'])
    })

    it.each([
      ['names a build whose segment began before the range, but not the midnight after it', '10:10:30', true, ['hidden', 'build-changed', 'shown']],
      ['names no build that changed back before the next event', '10:09:00', false, ['hidden', 'shown']],
    ])('%s, when the clock was set back', async (_, midnight, stays, expected) => {
      vi.setSystemTime('2026-12-20T10:30:00.000Z')
      const segment = (number: number, time: string, startedBy: string, updated: boolean) => {
        const header = JSON.parse(headerLine(number, { at: `2026-12-20T${time}.000Z`, startedBy }))
        const build = updated ? { ...header.build, version: '2026.12.0', commit: 'a'.repeat(40) } : header.build
        return [JSON.stringify({ ...header, build }), BASELINE_LINE.replace('10:00:00', time)]
      }
      const change = (time: string, change: string) => `{"type":"window-changed","seq":3,"at":"2026-12-20T${time}.000Z","elapsedMs":7000,"window":{"id":1,"role":"main"},"change":"${change}"}`
      await writeSegment(history, 1, [...segment(1, '10:05:00', 'app-start', false), change('10:12:00', 'hidden')])
      await writeSegment(history, 2, segment(2, '10:00:00', 'build-changed', true))
      await writeSegment(history, 3, [...segment(3, midnight, 'new-day', stays), change('10:11:00', 'shown')])
      const { report, events } = ready(await running.preview({ sinceMs: Date.parse('2026-12-20T10:10:00.000Z'), untilMs: Date.parse('2026-12-20T10:20:00.000Z'), utc: false }))
      const [session] = report.sessions
      expect(session.build.commit).toBe('03b70720d603b70720d603b70720d603b70720d6')
      expect(session.events.map(({ change, startedBy }: { change?: string, startedBy?: string }) => change ?? startedBy)).toEqual(expected)
      expect(events).toBe(expected.length)
      if (stays)
        expect(session.events[1]).toMatchObject({ type: 'header', offsetMs: -600_000, build: { version: 'omitted', commit: 'a'.repeat(40) } })
    })

    it.each([
      ['45.0.0-nightly.20261228', '45.0.0-nightly'],
      ['45.0.0-beta.20261228', '45.0.0-beta'],
      ['45.0.0-beta.3', '45.0.0-beta.3'],
    ])('shows Electron %s as %s in every place that names a build, and in full with UTC times', async (electron, shown) => {
      const header = JSON.parse(headerLine(1))
      await writeSegment(history, 1, [JSON.stringify({ ...header, build: { ...header.build, electron } }), BASELINE_LINE, ...LATER_LINES])
      const versions = async (utc: boolean) => {
        const { report } = ready(await running.preview({ marker: MARKER, minutes: 5, utc }))
        const [session] = report.sessions
        return [report.snapshot, session, session.events[0]].map(({ build }) => build.electron)
      }
      expect(await versions(false)).toEqual([shown, shown, shown])
      expect(await versions(true)).toEqual([electron, electron, electron])
    })

    it('holds no date, version, release or file name, and has all of them with UTC times', async () => {
      await writeTwoSessions()
      const request = { sinceMs: Date.parse('2026-12-20T09:58:00.000Z'), untilMs: Date.parse('2026-12-20T10:05:00.000Z') }
      const { json } = ready(await running.preview({ ...request, utc: false }))
      // The fixtures and this app start hold each of these: dates, clock times, a nightly with its day, and release IDs.
      for (const canary of ['2026', '1766', '20261228', 'T10:', '10:00', '09:5', 'nightly', 'jsonl', 'airi-diagnostics-', profile])
        expect(json).not.toContain(canary)

      const utc = ready(await running.preview({ ...request, utc: true }))
      expect(utc.report).toMatchObject({
        times: 'utc',
        range: { fromMs: 0, toMs: 420_000, from: '2026-12-20T09:58:00.000Z', to: '2026-12-20T10:05:00.000Z' },
        snapshot: { taken: 'at-export', at: NOW, offsetMs: 720_000, build: { version: '2026.12.0', releaseId: 1766916000000 } },
      })
      expect(utc.report.sessions[0].events[2]).toMatchObject({ at: '2026-12-20T09:59:30.000Z', offsetMs: 90_000 })
      expect(utc.report.sessions[0].build.version).toBe('2026.12.0-nightly.20261228.03b70720d')
      expect(utc.json).not.toContain(profile)
    })
  })

  /** Everything of the last ten minutes. */
  const LATEST = { sinceMs: Date.parse('2026-12-20T10:00:00.000Z'), untilMs: Date.parse('2026-12-20T10:30:00.000Z'), utc: false }

  it('saves exactly what the user reviewed, although recording went on, over a restart', async () => {
    const at = (time: string) => vi.setSystemTime(`2026-12-20T${time}.000Z`)
    at('10:01:00')
    await running.setEnabled({ enabled: true })
    at('10:02:00')
    settings.hide()
    at('10:03:00')
    await running.service.shutdown()
    at('10:04:00')
    running = startApp()
    at('10:05:00')
    settings.show()
    at('10:06:00')
    const asked = running.preview(LATEST)
    // Observed at the cutoff and after it, while main reads.
    settings.focus()
    at('10:06:01')
    settings.hide()
    const { id, json, report, incomplete } = ready(await asked)

    const events = report.sessions.map(({ events }: { events: { type: string, offsetMs: number, change?: string }[] }) => events.map(({ type, offsetMs, change }) => [change ?? type, offsetMs]))
    expect(events).toEqual([
      [['header', 60_000], ['baseline', 60_000], ['hidden', 120_000], ['recording-stopped', 180_000]],
      [['header', 240_000], ['baseline', 240_000], ['shown', 300_000]],
    ])
    expect(incomplete).toBe(false)
    expect(report.range).toEqual({ fromMs: 0, toMs: 360_000 })
    expect(report.snapshot).toMatchObject({ taken: 'at-export', session: report.sessions[1].session, offsetMs: 360_000 })
    expect(report.snapshot.windows).toEqual([expect.objectContaining({ role: 'settings', visible: true, focused: false })])

    const file = join(profile, 'report.json')
    showSaveDialog.mockImplementation(async () => {
      settings.show()
      return { canceled: false, filePath: file }
    })
    expect(await running.save(id)).toBe('saved')
    expect(await readFile(file, 'utf8')).toBe(json)
    expect(showSaveDialog.mock.calls).toEqual([[settings, { defaultPath: 'airi-window-report.json', filters: [{ name: 'JSON', extensions: ['json'] }], properties: ['createDirectory', 'showOverwriteConfirmation'] }]])
  })

  it('reports on a marker that was saved while recording is off', async () => {
    await running.mark()
    const { markers } = (await running.markers())!
    vi.setSystemTime('2026-12-20T10:10:30.000Z')
    const { report } = ready(await running.preview({ marker: markers[0]!.id, minutes: 5, utc: false }))
    expect(report.snapshot).toMatchObject({ taken: 'at-marker', source: 'developers', offsetMs: 0 })
    expect(report.range).toEqual({ fromMs: -300_000, toMs: 30_000 })
  })

  describe('while a control waits for the disk', () => {
    /** Runs `control`, whose write the disk holds, and then previews. `release` runs only if the preview waits for the write. */
    async function previewDuring(control: () => Promise<unknown>, release: (answer: PromiseWithResolvers<void>) => void, limitMs?: number) {
      const writing = Promise.withResolvers<void>()
      const answer = Promise.withResolvers<void>()
      disk.appending = async () => {
        writing.resolve()
        await answer.promise
      }
      const { settled } = WindowHistoryRecorder.prototype
      vi.spyOn(WindowHistoryRecorder.prototype, 'settled').mockImplementationOnce(function (this: WindowHistoryRecorder, givenMs, signal) {
        let ended = false
        const waited = settled.call(this, limitMs ?? givenMs, signal).finally(() => ended = true)
        setImmediate(() => {
          if (!ended)
            release(answer)
        })
        return waited
      })
      vi.setSystemTime('2026-12-20T10:10:01.000Z')
      const controlled = control()
      await writing.promise
      vi.setSystemTime('2026-12-20T10:10:02.000Z')
      const { report, incomplete } = ready(await running.preview(LATEST))
      answer.resolve()
      await controlled
      const types = report.sessions.flatMap(({ events }: { events: { type: string }[] }) => events.map(({ type }) => type))
      return { types, problems: report.problems, incomplete }
    }

    it.each<[string, boolean, () => Promise<unknown>, string[]]>([
      ['a marker while recording is off', false, () => running.mark(), ['header', 'marker']],
      ['the start of a recording', false, () => running.setEnabled({ enabled: true }), ['header', 'baseline']],
      ['the end of a recording', true, () => running.setEnabled({ enabled: false }), ['header', 'baseline', 'recording-stopped']],
    ])('has %s', async (_, enabled, control, types) => {
      await running.setEnabled({ enabled })
      expect(await previewDuring(control, answer => answer.resolve())).toEqual({ types, problems: [], incomplete: false })
    })

    it.each<[string, (answer: PromiseWithResolvers<void>) => void, number | undefined]>([
      ['the disk refuses it', answer => answer.reject(new Error('ENOSPC')), undefined],
      ['the time for the wait is over', () => {}, 1],
    ])('says that a marker is missing when %s', async (_, release, limitMs) => {
      const { types, problems, incomplete } = await previewDuring(() => running.mark(), release, limitMs)
      expect(types).toEqual([])
      expect(problems).toContainEqual({ code: 'waiting-observations', count: 1 })
      expect(incomplete).toBe(true)
    })
  })

  it('keeps the report after a cancelled and a failed save, and leaves the old file until a save works', async () => {
    const folder = join(profile, 'reports')
    await mkdir(folder)
    const file = join(folder, 'report.json')
    await writeFile(file, 'old')
    const { id, json } = ready(await running.preview(LATEST))

    showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: '' })
    expect(await running.save(id)).toBe('cancelled')
    showSaveDialog.mockRejectedValueOnce(new Error(`no portal for ${file}`))
    expect(await running.save(id)).toBe('failed')
    showSaveDialog.mockResolvedValue({ canceled: false, filePath: file })
    await chmod(folder, 0o500)
    expect(await running.save(id)).toBe('failed')
    await chmod(folder, 0o700)
    expect(await readFile(file, 'utf8')).toBe('old')
    // The write works and the step after it does not.
    showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: folder })
    expect(await running.save(id)).toBe('failed')
    expect(await readdir(profile)).not.toContainEqual(expect.stringContaining('.tmp'))

    showSaveDialog.mockClear()
    expect(await Promise.all([running.save(id), running.save(id)])).toEqual(['saved', 'saved'])
    expect(showSaveDialog).toHaveBeenCalledOnce()
    expect(await readFile(file, 'utf8')).toBe(json)
    expect(await readdir(folder)).toEqual(['report.json'])
  })

  it.each<[string, () => unknown]>([
    ['the history is cleared', () => running.clear()],
    ['all data is deleted', () => running.erase()],
    ['the page reloads', () => settings.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })],
    ['the page crashes', () => settings.webContents.emit('render-process-gone')],
    ['the window closes', () => settings.close()],
    ['the page discards it', () => running.discard()],
    ['the user asks for another one', () => running.preview(LATEST)],
  ])('writes nothing when %s while the dialog is open', async (_, change) => {
    const { id } = ready(await running.preview(LATEST))
    const file = join(profile, 'report.json')
    showSaveDialog.mockImplementation(async () => {
      await change()
      return { canceled: false, filePath: file }
    })
    expect(await running.save(id)).toBe('gone')
    expect(await readdir(profile)).not.toContain('report.json')
  })

  it.each(['clear', 'erase', 'discard'] as const)('gives no report when a %s comes while main reads', async (control) => {
    await writeTwoSessions()
    const asked = running.preview(LATEST)
    await running[control]()
    expect(await asked).toEqual({ status: 'superseded' })
  })

  it.each<['clear' | 'erase', string, number]>([
    ['clear', 'works', 0],
    ['clear', 'fails', 2],
    ['erase', 'works', 0],
    ['erase', 'fails', 2],
  ])('gives no report to any window until a %s and the clear after it have ended, also when that %s', async (control, result, sessions) => {
    await writeTwoSessions()
    const other = new FakeBrowserWindow()
    registerWindowRole(other, 'workspace')
    const deleting = Promise.withResolvers<void>()
    const answer = Promise.withResolvers<void>()
    disk.removing = async () => {
      deleting.resolve()
      await answer.promise
      if (result === 'fails')
        throw new Error('EPERM')
    }
    const first = running[control]()
    await deleting.promise
    expect(await running.preview(LATEST, other)).toEqual({ status: 'superseded' })
    const second = running.clear()
    expect(await running.preview(LATEST, other)).toEqual({ status: 'superseded' })

    answer.resolve()
    await Promise.all([first, second])
    const { report } = ready(await running.preview({ ...LATEST, sinceMs: Date.parse('2026-12-20T09:58:00.000Z') }, other))
    expect(report.sessions).toHaveLength(sessions)
  })

  it.each<[string, () => Promise<unknown>]>([
    ['the history is cleared', () => running.clear()],
    ['all data is deleted', () => running.erase()],
    ['another window previews a report', () => {
      const other = new FakeBrowserWindow()
      registerWindowRole(other, 'workspace')
      return running.preview(LATEST, other)
    }],
  ])('tells only the page with the report that it is gone, and before the deletion ends, when %s', async (_, change) => {
    await writeTwoSessions()
    const { id } = ready(await running.preview(LATEST))
    const held = Promise.withResolvers<void>()
    disk.removing = () => held.promise
    const changing = change()
    await vi.waitFor(() => expect(broadcast.revoked).toEqual([{ windows: [settings], body: { id } }]))
    held.resolve()
    await changing
    await running.clear()
    expect(broadcast.revoked.filter(({ body }) => (body as { id: string }).id === id)).toHaveLength(1)
  })

  it('gives only the newest of two requests, and only to the window that asked', async () => {
    const other = new FakeBrowserWindow()
    registerWindowRole(other, 'workspace')
    const [first, second] = await Promise.all([running.preview(LATEST), running.preview(LATEST, other)])
    expect(first).toEqual({ status: 'superseded' })
    const { id } = ready(second)
    expect(await running.save(id)).toBe('gone')
    await running.discard()
    showSaveDialog.mockResolvedValue({ canceled: true, filePath: '' })
    expect(await running.save(id, other)).toBe('cancelled')
  })

  it.each<[string, () => unknown]>([
    ['the page discards it', () => running.discard()],
    ['the user asks for another one', () => void running.preview(LATEST)],
  ])('stops waiting for the disk at once when %s', async (_, change) => {
    await running.setEnabled({ enabled: true })
    // Nothing moves these timers, so neither the limit of the wait nor another try of the write comes.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'], now: Date.parse(NOW) + 1000 })
    await rm(history, { recursive: true })
    await writeFile(history, '')
    // Its write has failed after this, and the gap for it waits.
    await running.mark()
    const waiting = Promise.withResolvers<void>()
    const { settled } = WindowHistoryRecorder.prototype
    vi.spyOn(WindowHistoryRecorder.prototype, 'settled').mockImplementationOnce(function (this: WindowHistoryRecorder, ...args) {
      waiting.resolve()
      return settled.apply(this, args)
    })
    const asked = running.preview(LATEST)
    await waiting.promise
    change()
    expect(await asked).toEqual({ status: 'superseded' })
    vi.advanceTimersByTime(1000)
  })

  it('refuses pages that do not show the report, and requests with anything else in them', async () => {
    const preview = defineInvoke(running.context, windowReportPreview)
    await expect(preview(LATEST, messageFrom(settings, {}))).rejects.toThrow()
    const widget = new FakeBrowserWindow()
    await expect(running.preview(LATEST, widget)).rejects.toThrow()
    registerWindowRole(widget, 'widget')
    await expect(running.preview(LATEST, widget)).rejects.toThrow()

    const { id } = ready(await running.preview(LATEST))
    const save = defineInvoke(running.context, windowReportSave)
    const forged = { id, files: [], path: join(profile, 'forged.json'), json: 'canary' }
    await expect(save(forged, messageFrom(settings))).rejects.toThrow()
    for (const request of [{ ...LATEST, directory: '/home/user' }, { ...LATEST, sinceMs: Number.NaN }, { marker: `../${MARKER}`, minutes: 5, utc: false }, { marker: MARKER, minutes: 0, utc: false }])
      await expect(running.preview(request)).rejects.toThrow()
    expect(showSaveDialog).not.toHaveBeenCalled()
  })

  it('gives the main window a report of a marker only while Developers shows there, and lets it drop the report after that', async () => {
    const main = new FakeBrowserWindow()
    registerWindowRole(main, 'main')
    let sequence = 0
    const goTo = (destination: 'developers' | 'settings' | 'stage') =>
      running.context.emit(windowHistoryPageReport, { sequence: sequence += 1, type: 'navigation', destination, outcome: 'succeeded' }, messageFrom(main))
    await running.mark()
    vi.setSystemTime('2026-12-20T10:10:30.000Z')
    const request = { marker: (await running.markers())!.markers[0]!.id, minutes: 5, utc: false }

    // The page alone cannot say that it shows Developers, and settings that show there can be on another page.
    void goTo('developers')
    await expect(running.preview(request, main)).rejects.toThrow()
    settingsShownIn = main
    void goTo('settings')
    await expect(running.preview(request, main)).rejects.toThrow()

    void goTo('developers')
    const { id, report } = ready(await running.preview(request, main))
    expect(report.snapshot).toMatchObject({ taken: 'at-marker', source: 'developers' })
    showSaveDialog.mockResolvedValue({ canceled: true, filePath: '' })
    expect(await running.save(id, main)).toBe('cancelled')

    // Another surface shows in front of the settings, which stay mounted with the report.
    settingsShownIn = undefined
    await expect(running.save(id, main)).rejects.toThrow()
    settingsShownIn = main
    expect(await running.save(id, main)).toBe('cancelled')

    // The page unmounts Developers after it told main that it left.
    void goTo('stage')
    settingsShownIn = undefined
    await running.discard(main)
    settingsShownIn = main
    void goTo('developers')
    expect(await running.save(id, main)).toBe('gone')
  })

  it('says why there is no report', async () => {
    expect(await running.preview({ ...LATEST, sinceMs: Date.parse(NOW) })).toEqual({ status: 'future-range' })
    expect(await running.preview({ marker: MARKER, minutes: 5, utc: false })).toEqual({ status: 'marker-gone' })
    await writeTwoSessions()
    // The segment reaches its age limit between the list and the request, and its file is still there.
    vi.setSystemTime('2027-01-03T10:00:00.000Z')
    expect(await running.preview({ marker: MARKER, minutes: 5, utc: false })).toEqual({ status: 'marker-gone' })
    await chmod(history, 0o000)
    expect(await running.preview(LATEST)).toEqual({ status: 'unreadable' })
    await chmod(history, 0o700)
  })

  it('refuses a report past its size limit, and reads a small range of the same history', async () => {
    const line = (seq: number) => `{"type":"window-changed","seq":${seq},"at":"${new Date(LATEST.sinceMs + seq).toISOString()}","elapsedMs":${seq},"window":{"id":1,"role":"main"},"change":"hidden"}`
    await writeSegment(history, 1, [headerLine(1), BASELINE_LINE, ...Array.from({ length: 50_000 }, (_, index) => line(index + 3))])
    expect(await running.preview(LATEST)).toEqual({ status: 'too-large' })
    const { report } = ready(await running.preview({ ...LATEST, sinceMs: LATEST.sinceMs + 1000, untilMs: LATEST.sinceMs + 1003 }))
    expect(report.sessions[0].events.map(({ offsetMs }: { offsetMs: number }) => offsetMs)).toEqual([0, 1, 2])
  })

  it('takes a report of exactly 4 MiB, and refuses it when the problems at its end make it longer', async () => {
    const limitBytes = 4 * 1024 * 1024
    const events = 1056
    const displays = JSON.stringify(Array.from({ length: 32 }, (_, index) => ({ id: index + 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, workArea: { x: 0, y: 0, width: 1920, height: 1040 }, scale: 1 })))
    /** The report around a marker, whose snapshot does not change. Each byte of `padding` is a digit of an `elapsedMs`. */
    const previewPadded = async (padding: number, ...damaged: string[]) => {
      const lines = Array.from({ length: events }, (_, index) => {
        const digits = Math.min(14, Math.max(0, padding - index * 14))
        return `{"type":"displays-changed","seq":${index + 4},"at":"2026-12-20T10:00:06.000Z","elapsedMs":1${'0'.repeat(digits)},"displays":${displays}}`
      })
      await writeSegment(history, 1, [headerLine(1), BASELINE_LINE, LATER_LINES[4]!.replace('"seq":7', '"seq":3'), ...lines, ...damaged])
      return running.preview({ marker: `${FIXTURE_SESSION}-3`, minutes: 5, utc: false })
    }
    const unpaddedBytes = Buffer.byteLength(ready(await previewPadded(0)).json)
    const full = ready(await previewPadded(limitBytes - unpaddedBytes))
    expect(Buffer.byteLength(full.json)).toBe(limitBytes)
    expect(full.report.sessions[0].events).toHaveLength(events + 2)
    const { status } = await previewPadded(limitBytes - unpaddedBytes, 'damaged')
    expect(status).toBe('too-large')
  })

  it('has what began in the range and ended after it', async () => {
    await writeSegment(history, 1, [headerLine(1), BASELINE_LINE, HISTORY_LINES[6]!, HISTORY_LINES[7]!, GAP_LINE])
    const typesUntil = async (time: string) => {
      const { report } = ready(await running.preview({ ...LATEST, sinceMs: LATEST.sinceMs + 1000, untilMs: Date.parse(`2026-12-20T10:00:${time}Z`) }))
      return report.sessions.flatMap(({ events }: { events: { type: string }[] }) => events.map(({ type }) => type))
    }
    expect(await typesUntil('06.300')).toEqual([])
    expect(await typesUntil('06.500')).toEqual(['geometry-changed'])
    expect(await typesUntil('09.500')).toEqual(['geometry-changed', 'displays-changed', 'gap'])
  })

  it.each([
    ['has a gap whose losses are in the range', '10:16:00.000', '10:10', '10:20', 1],
    ['has a gap whose losses span the change of the clock', '10:00:08.000', '10:10', '10:20', 1],
    ['leaves out a gap whose losses are older', '10:16:00.000', '10:17', '10:20', 0],
    ['leaves out a gap whose losses are later', '10:16:00.000', '10:05', '10:15', 0],
  ])('%s, although it was written with an earlier time after the clock was set back', async (_, to, since, until, count) => {
    vi.setSystemTime('2026-12-20T10:30:00.000Z')
    const gap = GAP_LINE.replace('10:00:09.100', '10:15:00.000').replace('10:00:09.900', to)
    await writeSegment(history, 1, [headerLine(1), BASELINE_LINE, gap])
    const { report } = ready(await running.preview({ sinceMs: Date.parse(`2026-12-20T${since}:00.000Z`), untilMs: Date.parse(`2026-12-20T${until}:00.000Z`), utc: false }))
    expect(report.sessions.flatMap(({ events }: { events: { type: string }[] }) => events.map(({ type }) => type))).toEqual(Array.from({ length: count }).fill('gap'))
  })

  it('leaves out what was observed at the preview or later, although it began before', async () => {
    const at = (time: string) => `"at":"2026-12-20T10:${time}Z"`
    const action = (seq: number, time: string) => LATER_LINES[2]!.replace('"seq":5', `"seq":${seq}`).replace(at('00:03.000'), at(time)).replace('"durationMs":120', '"durationMs":5000')
    await writeSegment(history, 1, [
      headerLine(1),
      BASELINE_LINE,
      action(3, '09:59.999'),
      action(4, '10:00.000'),
      GAP_LINE.replace(at('00:10.000'), at('10:00.001')),
    ])
    const { report } = ready(await running.preview({ ...LATEST, sinceMs: LATEST.sinceMs + 1000 }))
    expect(report.sessions[0].events).toEqual([{ type: 'action', offsetMs: 598_999, elapsedMs: 4000, window: null, action: 'show-floating-chat', outcome: 'superseded', durationMs: 5000, operation: 4 }])
  })

  describe('when the system clock is set back', () => {
    beforeEach(() => {
      // Nothing moves the clock of the app session here, so all of it is one millisecond of `elapsedMs`.
      vi.useFakeTimers({ toFake: ['Date', 'performance'], now: Date.parse(NOW) })
    })

    /** Runs `change` after the next preview has waited for the disk and before it reads. */
    function beforeRead(change: () => Promise<unknown>): void {
      const { settled } = WindowHistoryRecorder.prototype
      vi.spyOn(WindowHistoryRecorder.prototype, 'settled').mockImplementationOnce(async function (this: WindowHistoryRecorder, ...args) {
        const result = await settled.apply(this, args)
        await change()
        return result
      })
    }

    const changesOf = (events: { type: string, change?: string }[]) => events.map(({ type, change }) => change ?? type)

    it('has everything from before the preview and nothing from after it, also in the same millisecond', async () => {
      await writeTwoSessions()
      await running.setEnabled({ enabled: true })
      settings.focus()
      await running.mark()
      settings.hide()
      const [marker] = (await running.markers())!.markers
      beforeRead(async () => {
        vi.setSystemTime('2026-12-20T10:09:00.000Z')
        settings.show()
        // It is stored behind the change.
        await running.mark()
      })
      const { report, incomplete } = ready(await running.preview({ marker: marker!.id, minutes: 15, utc: false }))
      // The other sessions are older, although more time had passed in them.
      expect(report.sessions.map(({ events }: { events: [] }) => changesOf(events))).toEqual([
        ['header', 'baseline', 'hidden', 'recording-stopped'],
        ['header', 'baseline', 'navigation', 'opened', 'action', 'window-created', 'marker'],
        ['header', 'baseline', 'focused', 'hidden'],
      ])
      expect(incomplete).toBe(false)
    })

    it.each(['before', 'during'])('counts the second of two losses from one millisecond when the gap for the first is stored %s the wait of the preview', async (moment) => {
      await running.setEnabled({ enabled: true })
      disk.appending = async (content) => {
        if (content.includes('"type":"window-changed"'))
          throw new Error('The disk refuses the change.')
      }
      /**
       * Runs `action` and waits until main announces `count` losses in all. The recorder counts a loss when it is done with
       * the failed write, so that a retry works from then on.
       */
      const lose = async (count: number, action: () => Promise<unknown> | void) => {
        const announced = Promise.withResolvers<void>()
        broadcast.onState = ({ lost }) => {
          if (lost === count)
            announced.resolve()
        }
        const timeout = setTimeout(() => announced.reject(new Error(`Main did not announce ${count} losses.`)), 2000)
        try {
          await Promise.all([action(), announced.promise])
        }
        finally {
          clearTimeout(timeout)
          broadcast.onState = undefined
        }
      }
      await lose(1, () => {
        settings.focus()
        settings.hide()
      })
      const storeFirstGap = () => lose(2, () => running.retry())
      if (moment === 'before')
        await storeFirstGap()
      const { settled } = WindowHistoryRecorder.prototype
      vi.spyOn(WindowHistoryRecorder.prototype, 'settled').mockImplementationOnce(async function (this: WindowHistoryRecorder, limitMs, signal) {
        const result = settled.call(this, moment === 'before' ? 1 : limitMs, signal)
        if (moment === 'during')
          await storeFirstGap()
        return result
      })
      const { report } = ready(await running.preview(LATEST))

      const lost = { reason: 'write-failed', dropped: 1, from: { offsetMs: 600_000 }, to: { offsetMs: 600_000 } }
      expect(report.sessions[0].events.filter(({ type }: { type: string }) => type === 'gap')).toMatchObject([lost])
      expect(report.unrecorded).toMatchObject([lost])
    })

    it('has what led to a marker from before the change of the clock', async () => {
      await running.setEnabled({ enabled: true })
      vi.setSystemTime('2026-12-20T10:20:00.000Z')
      settings.hide()
      vi.setSystemTime('2026-12-20T10:20:02.000Z')
      await running.mark()
      const [marker] = (await running.markers())!.markers
      vi.setSystemTime('2026-12-20T10:12:00.000Z')
      const { report } = ready(await running.preview({ marker: marker!.id, minutes: 5, utc: false }))
      expect(report.sessions[0].events).toMatchObject([{ change: 'hidden', offsetMs: -2000 }])
      expect(report.range).toEqual({ fromMs: -300_000, toMs: 0 })
    })

    it('does not take a marker that was saved after the preview', async () => {
      await running.setEnabled({ enabled: true })
      await running.mark()
      const [marker] = (await running.markers())!.markers
      const [session, seq] = marker!.id.split('-')
      beforeRead(() => running.mark())
      expect(await running.preview({ marker: `${session}-${Number(seq) + 1}`, minutes: 5, utc: false })).toEqual({ status: 'marker-gone' })
    })
  })

  it('counts only the changes that were lost before the preview, although one gap reports them with later ones', async () => {
    await running.setEnabled({ enabled: true })
    /** More changes than the queue takes, one each millisecond. */
    const overflow = (startMs: number) => {
      for (let count = 0; count < 1100; count += 1) {
        vi.setSystemTime(startMs + count)
        settings.emit('focus')
      }
    }
    overflow(Date.parse(NOW) + 1)
    vi.setSystemTime(Date.parse(NOW) + 1101)
    const asked = running.preview(LATEST)
    overflow(Date.parse(NOW) + 2000)
    const { report } = ready(await asked)

    expect(report.range.toMs).toBe(601_101)
    expect(report.unrecorded).toHaveLength(1)
    const [{ reason, dropped, from, to }] = report.unrecorded
    expect(reason).toBe('queue-full')
    // Each millisecond from the first lost change to the last one before the preview lost one.
    expect(dropped).toBe(601_101 - from.offsetMs)
    expect(to.offsetMs).toBeLessThan(601_101)
    expect(report.sessions[0].events.every(({ type, offsetMs }: { type: string, offsetMs: number }) => type !== 'gap' && offsetMs < 601_101)).toBe(true)
  })

  it('keeps the newer losses when the gap for the older ones reaches the disk after the wait', async () => {
    await running.setEnabled({ enabled: true })
    const overflow = (startMs: number, count: number) => {
      vi.setSystemTime(startMs)
      for (let index = 0; index < count; index += 1)
        settings.emit('focus')
    }
    const gapWaits = Promise.withResolvers<void>()
    const disks = Promise.withResolvers<void>()
    const gapStored = Promise.withResolvers<void>()
    const quit = Promise.withResolvers<void>()
    let held = false
    disk.appending = async (content) => {
      if (content.startsWith('{"type":"gap"')) {
        held = true
        gapWaits.resolve()
        await disks.promise
      }
      else if (held) {
        // The recorder writes one record at a time, so the gap is on the disk now.
        gapStored.resolve()
        await quit.promise
      }
    }
    // The queue takes 1024 records at most, and fewer when they are long.
    overflow(Date.parse(NOW) + 1000, 1100)
    await gapWaits.promise
    overflow(Date.parse(NOW) + 2000, 1200)
    vi.setSystemTime(Date.parse(NOW) + 3000)
    const { settled } = WindowHistoryRecorder.prototype
    vi.spyOn(WindowHistoryRecorder.prototype, 'settled').mockImplementationOnce(async function (this: WindowHistoryRecorder, _, signal) {
      const result = await settled.call(this, 1, signal)
      disks.resolve()
      await gapStored.promise
      return result
    })
    const { report, incomplete } = ready(await running.preview(LATEST))
    quit.resolve()

    const gaps = report.sessions[0].events.filter(({ type }: { type: string }) => type === 'gap')
    const older = { reason: 'queue-full', from: { offsetMs: 601_000 }, to: { offsetMs: 601_000 } }
    const newer = { reason: 'queue-full', from: { offsetMs: 602_000 }, to: { offsetMs: 602_000 } }
    expect(gaps).toMatchObject([older])
    expect(report.unrecorded).toMatchObject([newer])
    // Every change is on the disk, waits for it, or is counted once as lost.
    const stored = report.sessions[0].events.filter(({ change }: { change?: string }) => change === 'focused').length
    const [{ count: waiting }] = report.problems.filter(({ code }: { code: string }) => code === 'waiting-observations')
    expect(stored + waiting + gaps[0].dropped + report.unrecorded[0].dropped).toBe(2300)
    expect(incomplete).toBe(true)
  })

  it('says that events can be missing, and repeats nothing of a damaged line', async () => {
    await writeSegment(history, 1, [
      headerLine(1),
      BASELINE_LINE,
      '{"type":"window-changed","seq":3,"at":"2026-12-20T10:00:03.000Z","elapsedMs":4000,"window":{"id":1,"role":"main"},"change":"canary"}',
      // Two lines that a failed write joined. The first is before the range, the second in it.
      `{"type":"window-changed","seq":4,"at":"2026-12-20T09:00:00.000Z"${LATER_LINES[1]}`,
      LATER_LINES[2]!,
      GAP_LINE,
    ])
    const { report, json, incomplete } = ready(await running.preview({ ...LATEST, sinceMs: LATEST.sinceMs + 1000 }))
    expect(incomplete).toBe(true)
    expect(report.problems).toEqual([{ code: 'malformed-record', count: 2 }])
    expect(json).not.toContain('canary')
    expect(report.sessions[0].events.at(-1)).toEqual({ type: 'gap', offsetMs: 9000, elapsedMs: 11000, reason: 'queue-full', dropped: 3, from: { offsetMs: 8100, elapsedMs: 10100 }, to: { offsetMs: 8900, elapsedMs: 10900 } })
  })

  it.each<[string, boolean, () => Promise<unknown>]>([
    ['missing-segments', true, () => writeSegment(history, 2, [headerLine(2), BASELINE_LINE])],
    // A clear deletes every earlier segment, so one that is still there says that the others went another way.
    ['missing-segments', true, async () => {
      await writeSegment(history, 1, [headerLine(1), BASELINE_LINE])
      await writeSegment(history, 3, [headerLine(3, { startedBy: 'history-cleared' }), BASELINE_LINE])
    }],
    ['interrupted-segment', true, () => writeSegment(history, 1, [headerLine(1), BASELINE_LINE], { state: 'interrupted' })],
    ['incomplete-segment', true, () => writeSegment(history, 1, [headerLine(1)], { state: 'active' })],
    ['incomplete-tail', true, () => writeSegment(history, 1, [headerLine(1), BASELINE_LINE], { state: 'active', tail: '{"type":"window' })],
    ['expired-segments', false, () => writeSegment(history, 1, [headerLine(1, { at: '2026-12-01T10:00:00.000Z' }), BASELINE_LINE])],
  ])('with the notice %s, says that events can be missing: %s', async (code, missing, write) => {
    // The app start recovers active files, and a clear waits for that. Nothing touches the files after it.
    await running.clear()
    await write()
    const { report, incomplete } = ready(await running.preview(LATEST))
    expect(report.problems).toEqual([{ code, count: 1 }])
    expect(incomplete).toBe(missing)
  })

  it('does not say that events can be missing because the user cleared the history while recording', async () => {
    await running.setEnabled({ enabled: true })
    settings.hide()
    await running.clear()
    settings.show()
    const { report, incomplete } = ready(await running.preview(LATEST))
    expect(report.sessions[0].events).toMatchObject([{ type: 'header', startedBy: 'history-cleared' }, { type: 'baseline' }, { change: 'shown' }])
    expect(report.problems).toEqual([{ code: 'missing-segments', count: 1 }])
    expect(incomplete).toBe(false)
  })

  it('names the changes that the disk did not take yet', async () => {
    await running.setEnabled({ enabled: true })
    await rm(history, { recursive: true })
    await writeFile(history, '')
    vi.setSystemTime('2026-12-20T10:11:00.000Z')
    settings.hide()
    vi.setSystemTime('2026-12-20T10:12:00.000Z')
    const { report, incomplete } = ready(await running.preview(LATEST))
    expect(incomplete).toBe(true)
    expect(report.unrecorded).toEqual([{ reason: 'write-failed', dropped: 1, from: { offsetMs: 660_000, elapsedMs: expect.any(Number) }, to: { offsetMs: 660_000, elapsedMs: expect.any(Number) } }])
  })
})

function pngChunk(type: string, data: Uint8Array): Buffer {
  const chunk = Buffer.alloc(data.length + 12)
  chunk.writeUInt32BE(data.length)
  chunk.write(type, 4, 'latin1')
  chunk.set(data, 8)
  chunk.writeUInt32BE(crc32(chunk.subarray(4, -4)), chunk.length - 4)
  return chunk
}

/** A chunk with `head`, one character for each byte, and then `parts`. */
function pngText(type: string, head: string, ...parts: Uint8Array[]): Buffer {
  return pngChunk(type, Buffer.concat([Buffer.from(head, 'latin1'), ...parts]))
}

/** The packed pixels of the smallest grey PNG. */
const GREY = deflateSync(Buffer.alloc(2))

interface PngParts {
  width?: number
  height?: number
  /** The bits of one channel. */
  depth?: number
  color?: number
  compression?: number
  filter?: number
  interlaced?: number
  extra?: Buffer[]
  pixels?: Buffer[]
  end?: Buffer
}

/** A PNG with `extra` chunks before its `pixels`, grey with a byte for each pixel by default. */
function png({ width = 1, height = 1, depth = 8, color = 0, compression = 0, filter = 0, interlaced = 0, extra = [], pixels = [pngChunk('IDAT', GREY)], end = Buffer.alloc(0) }: PngParts = {}): Buffer {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(height, 4)
  header.set([depth, color, compression, filter, interlaced], 8)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
    pngChunk('IHDR', header),
    ...extra,
    ...pixels,
    pngChunk('IEND', end),
  ])
}

describe('private files of a window report', () => {
  const LATEST = { sinceMs: Date.parse('2026-12-20T10:00:00.000Z'), untilMs: Date.parse('2026-12-20T10:30:00.000Z'), utc: false }
  const LOG = Buffer.from('\uFEFF<img src="https://example.com/canary">\r\nsecond \u202E line')
  const TRACE = Buffer.from('{"type":"canary"}\n{"type":"end"}\n')

  let sources: string
  let target: string
  let id: string
  let json: string

  beforeEach(async () => {
    sources = join(profile, 'canary-sources')
    target = join(profile, 'reports')
    await mkdir(sources)
    await mkdir(target)
    ;({ id, json } = ready(await running.preview(LATEST)))
    showSaveDialog.mockResolvedValue({ canceled: false, filePath: join(target, 'report.json') })
  })

  async function choose(name: string, content?: Uint8Array): Promise<WindowReportFileReview> {
    const file = join(sources, name)
    if (content)
      await writeFile(file, content)
    showOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [file] })
    return running.chooseFile(id)
  }

  async function review(name: string, content: Uint8Array) {
    const answer = await choose(name, content)
    if (answer.status !== 'review')
      throw new Error(`The file is ${answer.status}.`)
    return answer
  }

  async function approve(name: string, content: Uint8Array): Promise<string> {
    const { id: file } = await review(name, content)
    expect(await running.decideFile(file, true)).toBe(true)
    return file
  }

  it('saves the approved bytes of each file once, under a neutral name beside an unchanged report', async () => {
    const image = png()
    const reviewed = await review('canary-screen.PNG', image)
    expect(reviewed).toMatchObject({ kind: 'image', hidden: [] })
    expect(Buffer.from(reviewed.bytes)).toEqual(image)
    expect(JSON.stringify(reviewed)).not.toContain('canary')
    expect(await running.decideFile(reviewed.id, true)).toBe(true)
    const log = await approve('canary.log', LOG)
    const trace = await approve('canary.jsonl', TRACE)
    expect(showOpenDialog.mock.calls[0]).toEqual([settings, { filters: [{ name: 'PNG, log, JSON Lines', extensions: ['png', 'log', 'txt', 'jsonl'] }], properties: ['openFile', 'dontAddToRecent'] }])
    expect(await readdir(target)).toEqual([])

    expect(await running.saveWithFiles(id, [reviewed.id, log, trace])).toEqual({
      status: 'saved',
      files: [
        { id: reviewed.id, status: 'saved', name: 'airi-window-report-image.png' },
        { id: log, status: 'saved', name: 'airi-window-report-log.txt' },
        { id: trace, status: 'saved', name: 'airi-window-report-trace.jsonl' },
      ],
    })
    expect(await readFile(join(target, 'report.json'), 'utf8')).toBe(json)
    expect(await readFile(join(target, 'airi-window-report-image.png'))).toEqual(image)
    expect(await readFile(join(target, 'airi-window-report-log.txt'))).toEqual(LOG)
    expect(await readFile(join(target, 'airi-window-report-trace.jsonl'))).toEqual(TRACE)

    // Neither the same report nor the next one has them again.
    expect(await running.saveWithFiles(id, [log])).toEqual({ status: 'saved', files: [{ id: log, status: 'gone' }] })
    ;({ id } = ready(await running.preview(LATEST)))
    expect(await running.saveWithFiles(id, [trace])).toEqual({ status: 'saved', files: [{ id: trace, status: 'gone' }] })
    expect(await readdir(target)).toHaveLength(4)
  })

  it('shows the data of an image that its picture does not show', async () => {
    const latin1 = (text: string) => Buffer.from(text, 'latin1')
    const { hidden } = await review('screen.png', png({ extra: [
      pngChunk('pHYs', Buffer.alloc(9)),
      pngChunk('tEXt', latin1('Title\0Private window')),
      pngChunk('zTXt', Buffer.concat([latin1('Comment\0\0'), deflateSync('packed text')])),
      pngChunk('iTXt', Buffer.concat([latin1('XML\0\x01\0en\0\0'), deflateSync('packed ünicode')])),
      pngChunk('iTXt', Buffer.from('Author\0\0\0\0\0plain ünicode')),
      // The name is Latin-1, unlike the rest of the chunk.
      pngText('iTXt', 'Café\0\0\0\0\0', Buffer.from('漢')),
      pngText('iCCP', 'Profile\0\0', deflateSync('packed profile')),
      pngText('zTXt', 'Nothing\0\0', deflateSync('')),
      pngChunk('eXIf', latin1('MM camera')),
    ] }))
    expect(hidden).toEqual([
      { type: 'tEXt', text: 'Title\0Private window' },
      { type: 'zTXt', text: 'Comment\0\0packed text' },
      { type: 'iTXt', text: 'XML\0\x01\0en\0\0packed ünicode' },
      { type: 'iTXt', text: 'Author\0\0\0\0\0plain ünicode' },
      { type: 'iTXt', text: 'Café\0\0\0\0\0漢' },
      { type: 'iCCP', text: 'Profile\0\0packed profile' },
      { type: 'zTXt', text: 'Nothing\0\0' },
      { type: 'eXIf', text: 'MM camera' },
    ])
  })

  it('takes a file of exactly 16 MiB, and refuses one that is longer', async () => {
    const limitBytes = 16 * 1024 * 1024
    const { bytes } = await review('full.log', Buffer.alloc(limitBytes, 'a'))
    expect(bytes).toHaveLength(limitBytes)
    expect(await choose('longer.log', Buffer.alloc(limitBytes + 1, 'a'))).toEqual({ status: 'too-large' })
    expect(await choose('huge.png', png({ width: 8192, height: 8193 }))).toEqual({ status: 'too-large' })
  })

  it('takes a trace with a byte order mark, Windows line ends, empty lines and no line end after the last one', async () => {
    expect(await review('trace.jsonl', Buffer.from('\uFEFF{}\r\n\r\n\n{"type":"end"}'))).toMatchObject({ kind: 'trace' })
  })

  it('counts the unpacked bytes of all hidden data of an image toward one limit of 16 MiB', async () => {
    const limitBytes = 16 * 1024 * 1024
    const packed = (type: string, start: string, content: Buffer) => pngChunk(type, Buffer.concat([Buffer.from(start, 'latin1'), deflateSync(content)]))
    // The three bytes before the packed part count too.
    const full = packed('zTXt', 'a\0\0', Buffer.alloc(limitBytes - 3, 'a'))
    const { hidden } = await review('full.png', png({ extra: [full] }))
    expect(hidden[0]!.text).toHaveLength(limitBytes)
    expect(await choose('one-more.png', png({ extra: [full, packed('zTXt', 'a\0\0', Buffer.from('b'))] }))).toEqual({ status: 'unsupported' })
    // Together 18 MiB, and 6 Mi characters.
    const wide = packed('iTXt', 'a\0\x01\0\0\0', Buffer.alloc(9 * 1024 * 1024, '漢'))
    expect(await choose('wide.png', png({ extra: [wide, wide] }))).toEqual({ status: 'unsupported' })
  })

  it('takes an image in many small parts, and refuses one in far more parts than an encoder writes', async () => {
    const empty = Buffer.alloc(0)
    await review('empty-parts.png', png({ extra: Array.from({ length: 4096 }, () => pngChunk('IDAT', empty)) }))
    const parts = [...GREY].flatMap(byte => [pngChunk('IDAT', Buffer.of(byte)), pngChunk('IDAT', empty)])
    await review('parts.png', png({ pixels: parts }))
    expect(await choose('fragments.png', png({ extra: Array.from({ length: 20_000 }, () => pngChunk('teSt', empty)) }))).toEqual({ status: 'unsupported' })
  })

  const damaged = png()
  damaged[damaged.length - 20]! ^= 1
  it.each<[string, string, Uint8Array]>([
    ['a page', 'page.html', Buffer.from('<p>canary</p>')],
    ['an image of another format', 'image.png', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    ['an image that calls itself a log', 'image.log', png()],
    ['a damaged image', 'image.png', damaged],
    ['an image that ends early', 'image.png', png().subarray(0, -12)],
    ['an image with something behind it', 'image.png', Buffer.concat([png(), Buffer.from('canary')])],
    ['an animation', 'image.png', png({ extra: [pngChunk('acTL', Buffer.alloc(8))] })],
    ['an image whose text unpacks without end', 'image.png', png({ extra: [pngChunk('zTXt', Buffer.concat([Buffer.from('a\0\0'), deflateSync(Buffer.alloc(17 * 1024 * 1024))]))] })],
    ['an empty log', 'empty.log', Buffer.alloc(0)],
    ['a log with binary data', 'binary.log', Buffer.from('a\0b')],
    ['a log in another encoding', 'latin1.log', Buffer.from('caf\u00E9', 'latin1')],
    ['a trace that ends in the middle of a line', 'trace.jsonl', Buffer.from('{}\n{"type":')],
    ['a trace with a line that is no JSON', 'trace.jsonl', Buffer.from('{}\nnot json\n')],
  ])('refuses %s', async (_, name, content) => {
    expect(await choose(name, content)).toEqual({ status: 'unsupported' })
    expect(await running.saveWithFiles(id)).toEqual({ status: 'saved', files: [] })
  })

  const PACKED = deflateSync('packed text')
  it.each<[string, Buffer]>([
    ['bytes after its packed text', pngText('zTXt', 'a\0\0', PACKED, Buffer.from('canary'))],
    ['a second packed text after the first one', pngText('zTXt', 'a\0\0', PACKED, PACKED)],
    ['bytes after its packed color profile', pngText('iCCP', 'a\0\0', PACKED, Buffer.from('canary'))],
    ['bytes after its packed international text', pngText('iTXt', 'a\0\x01\0\0\0', PACKED, Buffer.from('canary'))],
    ['packed text without a name', pngText('zTXt', '\0\0', PACKED)],
    ['packed text without an end of its name', pngText('zTXt', 'a', deflateSync('canary'.repeat(50)))],
    ['packed text with an unknown method', pngText('zTXt', 'a\0\x01', PACKED)],
    ['a color profile with an unknown method', pngText('iCCP', 'a\0\x01', PACKED)],
    ['international text with an unknown flag', pngText('iTXt', 'a\0\x02\0\0\0', PACKED)],
    ['international text with an unknown method', pngText('iTXt', 'a\0\x01\x01\0\0', PACKED)],
    ['international text without an end of its language', pngText('iTXt', 'a\0\0\0en')],
    ['international text without an end of its translated name', pngText('iTXt', 'a\0\0\0en\0name')],
    ['international text that is not UTF-8', pngText('iTXt', 'a\0\0\0\0\0caf\xE9')],
    ['text in the size of its pixels', pngText('pHYs', '\0'.repeat(9), Buffer.from('canary'))],
    ['text in its palette', pngText('PLTE', 'canary'.repeat(200))],
  ])('refuses an image with %s', async (_, chunk) => {
    expect(await choose('image.png', png({ extra: [chunk] }))).toEqual({ status: 'unsupported' })
  })

  it('refuses an image with text in its end mark', async () => {
    expect(await choose('image.png', png({ end: Buffer.from('canary') }))).toEqual({ status: 'unsupported' })
  })

  it.each<[string, PngParts]>([
    ['a second size of its pixels', { extra: [pngChunk('pHYs', Buffer.alloc(9)), pngText('pHYs', 'of canary')] }],
    ['a second palette behind other parts', { extra: [pngText('PLTE', 'abc'), pngText('tEXt', 'a\0b'), pngText('PLTE', 'abc')] }],
    ['pixels on both sides of another part', { pixels: [pngChunk('IDAT', GREY.subarray(0, 4)), pngText('tEXt', 'a\0b'), pngChunk('IDAT', GREY.subarray(4))] }],
  ])('refuses an image with %s, which the PNG format does not allow', async (_, parts) => {
    expect(await choose('image.png', png(parts))).toEqual({ status: 'unsupported' })
  })

  it.each<[string, Buffer[]]>([
    ['bytes after the pixels', [Buffer.concat([GREY, Buffer.from('canary')])]],
    ['bytes in a part after the pixels', [GREY, Buffer.from('canary')]],
    ['bytes in a later part, after an empty one', [GREY.subarray(0, 4), GREY.subarray(4), Buffer.alloc(0), Buffer.from('can'), Buffer.from('ary')]],
    ['a second picture after the first one', [GREY, GREY]],
    ['pixels that end early', [GREY.subarray(0, -1)]],
    ['pixels that are not packed', [Buffer.from('canary')]],
    ['only an empty part for its pixels', [Buffer.alloc(0)]],
  ])('refuses an image with %s', async (_, parts) => {
    expect(await choose('image.png', png({ pixels: parts.map(part => pngChunk('IDAT', part)) }))).toEqual({ status: 'unsupported' })
  })

  const pixelsOf = (bytes: number) => [pngChunk('IDAT', deflateSync(Buffer.alloc(bytes)))]
  // ImageMagick packs the first five of these images into as many bytes.
  it.each<[string, PngParts, number]>([
    ['of grey pixels that share bytes', { width: 9, height: 2, depth: 1 }, 6],
    ['of palette colors that share bytes', { width: 3, height: 2, depth: 4, color: 3 }, 6],
    ['in seven passes', { width: 8, height: 8, interlaced: 1 }, 79],
    ['in passes of pixels that share bytes, one of them without a row', { width: 5, height: 3, depth: 2, interlaced: 1 }, 15],
    ['in passes, three of them without a column', { height: 5, color: 2, interlaced: 1 }, 20],
    ['of one grey byte for each pixel', { width: 1000 }, 1001],
    ['of grey pixels with transparency', { width: 3, height: 2, color: 4 }, 14],
    ['of the widest pixels in the narrowest rows', { height: 1000, depth: 16, color: 6 }, 9000],
  ])('takes an image %s, and refuses it with a byte more or less than its picture has', async (_, format, bytes) => {
    await review('exact.png', png({ ...format, pixels: pixelsOf(bytes) }))
    for (const wrong of [bytes - 1, bytes + 1])
      expect(await choose('wrong.png', png({ ...format, pixels: pixelsOf(wrong) })), `${wrong} bytes`).toEqual({ status: 'unsupported' })
  })

  it.each<[string, PngParts]>([
    ['depth for its colors', { depth: 4, color: 2 }],
    ['kind of colors', { color: 1 }],
    ['compression', { compression: 1 }],
    ['filter', { filter: 1 }],
    ['order of its rows', { interlaced: 2 }],
  ])('refuses an image with an unknown %s', async (_, format) => {
    expect(await choose('image.png', png(format))).toEqual({ status: 'unsupported' })
  })

  it('stops unpacking an image as soon as it has more bytes than its picture', async () => {
    const inflate = createInflate()
    vi.mocked(createInflate).mockReturnValueOnce(inflate)
    const pixels = pixelsOf(64 * 1024 * 1024)
    expect(await choose('bomb.png', png({ pixels }))).toEqual({ status: 'unsupported' })
    expect(inflate.destroyed).toBe(true)
    expect(inflate.bytesWritten).toBeLessThan(pixels[0]!.length)
  })

  it('stops the check of an image when the report goes in the meantime', async () => {
    // Takes the first part and never finishes it.
    const stalled = new Transform({ transform: () => void running.discard() })
    vi.mocked(createInflate).mockReturnValueOnce(stalled as ReturnType<typeof createInflate>)
    expect(await choose('image.png', png())).toEqual({ status: 'gone' })
    expect(stalled.destroyed).toBe(true)
  })

  it('refuses what is no readable regular file', async () => {
    await writeFile(join(sources, 'real.log'), LOG)
    await symlink('real.log', join(sources, 'link.log'))
    expect(await choose('link.log')).toEqual({ status: 'unsupported' })
    await mkdir(join(sources, 'folder.log'))
    expect(await choose('folder.log')).toEqual({ status: 'unsupported' })
    expect(await choose('missing.log')).toEqual({ status: 'unreadable' })
    await chmod(join(sources, 'real.log'), 0o000)
    expect(await choose('real.log')).toEqual({ status: 'unreadable' })
    showOpenDialog.mockRejectedValueOnce(new Error(`no portal for ${sources}`))
    expect(await running.chooseFile(id)).toEqual({ status: 'failed' })
  })

  it('saves nothing without an approval, after a rejection, or when a dialog is cancelled', async () => {
    showOpenDialog.mockResolvedValueOnce({ canceled: true, filePaths: [] })
    expect(await running.chooseFile(id)).toEqual({ status: 'cancelled' })

    const { id: rejected } = await review('rejected.log', LOG)
    expect(await running.decideFile(rejected, false)).toBe(true)
    expect(await running.decideFile(rejected, true)).toBe(false)
    const removed = await approve('removed.log', LOG)
    await running.decideFile(removed, false)
    const { id: replaced } = await review('replaced.log', LOG)
    const { id: undecided } = await review('undecided.log', LOG)
    expect(await running.decideFile(replaced, true)).toBe(false)
    const refused = [rejected, removed, replaced, undecided]
    expect(await running.saveWithFiles(id, refused)).toEqual({ status: 'saved', files: refused.map(file => ({ id: file, status: 'gone' })) })
    expect(await readdir(target)).toEqual(['report.json'])
    await rm(join(target, 'report.json'))

    const kept = await approve('kept.log', LOG)
    showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: '' })
    expect(await running.saveWithFiles(id, [kept])).toEqual({ status: 'cancelled', files: [] })
    expect(await readdir(target)).toEqual([])
    expect(await running.saveWithFiles(id, [kept])).toEqual({ status: 'saved', files: [{ id: kept, status: 'saved', name: 'airi-window-report-log.txt' }] })
  })

  it('copies only the files that the page names, and only with an approval from before the save', async () => {
    const shown = await approve('shown.log', LOG)
    // The page did not get the answer to this approval, so it does not show the file as approved.
    await approve('unknown.jsonl', TRACE)
    const removed = await approve('removed.log', LOG)
    const { id: late } = await review('late.png', png())
    showSaveDialog.mockImplementation(async () => {
      expect(await running.decideFile(late, true)).toBe(true)
      await running.decideFile(removed, false)
      return { canceled: false, filePath: join(target, 'report.json') }
    })
    expect(await running.saveWithFiles(id, [shown, removed, late, shown])).toEqual({
      status: 'saved',
      files: [
        { id: shown, status: 'saved', name: 'airi-window-report-log.txt' },
        { id: removed, status: 'gone' },
        { id: late, status: 'gone' },
      ],
    })
    expect((await readdir(target)).sort()).toEqual(['airi-window-report-log.txt', 'report.json'])
  })

  it('names each file that it could not save, never saves a changed one, and tries the others again', async () => {
    const changed = await approve('changed.log', LOG)
    const missing = await approve('missing.log', LOG)
    const linked = await approve('linked.log', LOG)
    const good = await approve('good.jsonl', TRACE)
    // The same length, so that only the content tells.
    await writeFile(join(sources, 'changed.log'), Buffer.from(LOG).fill('x', 5, 6))
    await rm(join(sources, 'missing.log'))
    await rm(join(sources, 'linked.log'))
    await symlink('good.jsonl', join(sources, 'linked.log'))
    expect(await running.saveWithFiles(id, [changed, missing, linked, good])).toEqual({
      status: 'saved',
      files: [
        { id: changed, status: 'changed' },
        { id: missing, status: 'unreadable' },
        { id: linked, status: 'changed' },
        { id: good, status: 'saved', name: 'airi-window-report-trace.jsonl' },
      ],
    })
    expect((await readdir(target)).sort()).toEqual(['airi-window-report-trace.jsonl', 'report.json'])

    await writeFile(join(sources, 'changed.log'), LOG)
    await writeFile(join(sources, 'missing.log'), LOG)
    expect(await running.saveWithFiles(id, [missing])).toEqual({ status: 'saved', files: [{ id: missing, status: 'saved', name: 'airi-window-report-log.txt' }] })
  })

  it('never puts the report in the place of a file that the user added, also under another name for it', async () => {
    const approved = await approve('approved.log', LOG)
    const { id: rejected } = await review('rejected.log', LOG)
    await running.decideFile(rejected, false)
    await symlink(sources, join(profile, 'same-folder'))
    await link(join(sources, 'approved.log'), join(target, 'hard-link.json'))
    await symlink(join(sources, 'approved.log'), join(target, 'link.json'))
    for (const place of [join(sources, 'approved.log'), join(sources, 'rejected.log'), join(profile, 'same-folder', 'approved.log'), join(target, 'hard-link.json'), join(target, 'link.json')]) {
      showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: place })
      expect(await running.saveWithFiles(id, [approved])).toEqual({ status: 'source', files: [] })
      expect(await readFile(place)).toEqual(LOG)
    }
    expect((await readdir(target)).sort()).toEqual(['hard-link.json', 'link.json'])
    expect((await readdir(sources)).sort()).toEqual(['approved.log', 'rejected.log'])

    // The user confirmed in the dialog that another file can go. The approval is still there for this save.
    await writeFile(join(target, 'report.json'), 'an older report')
    expect(await running.saveWithFiles(id, [approved])).toEqual({ status: 'saved', files: [{ id: approved, status: 'saved', name: 'airi-window-report-log.txt' }] })
    expect(await readFile(join(target, 'report.json'), 'utf8')).toBe(json)

    // The copy used up the approval, and the source is still the user's file.
    showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: join(sources, 'approved.log') })
    expect(await running.saveWithFiles(id)).toEqual({ status: 'source', files: [] })
    expect(await readFile(join(sources, 'approved.log'))).toEqual(LOG)
  })

  it('never puts the report in the place of a file that the user added and then moved', async () => {
    const approved = await approve('approved.log', LOG)
    const { id: rejected } = await review('rejected.log', LOG)
    await running.decideFile(rejected, false)
    const removed = await approve('removed.log', LOG)
    await running.decideFile(removed, false)
    expect(await choose('refused.png', LOG)).toEqual({ status: 'unsupported' })
    // An editor can put a new file in the place of the reviewed one. The copy comes from that file then.
    await writeFile(join(sources, 'new.log'), LOG)
    await rename(join(sources, 'approved.log'), join(sources, 'first.log'))
    await rename(join(sources, 'new.log'), join(sources, 'approved.log'))
    expect((await running.saveWithFiles(id, [approved])).files).toEqual([{ id: approved, status: 'saved', name: 'airi-window-report-log.txt' }])

    for (const name of ['first.log', 'approved.log', 'rejected.log', 'removed.log', 'refused.png']) {
      const place = join(target, `${name}.json`)
      await rename(join(sources, name), place)
      showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: place })
      expect(await running.saveWithFiles(id), name).toEqual({ status: 'source', files: [] })
      expect(await readFile(place)).toEqual(LOG)
    }
  })

  it('saves the report and the other files when one that the user added cannot be reached, and still protects that one', async () => {
    const locked = join(sources, 'locked')
    await mkdir(locked)
    const unreachable = await approve('locked/approved.log', LOG)
    const { id: rejected } = await review('locked/rejected.log', LOG)
    await running.decideFile(rejected, false)
    await writeFile(join(locked, 'unreadable.log'), LOG)
    await chmod(join(locked, 'unreadable.log'), 0o200)
    expect(await choose('locked/unreadable.log')).toEqual({ status: 'unreadable' })
    const good = await approve('good.log', LOG)
    for (const name of ['approved.log', 'rejected.log', 'unreadable.log'])
      await link(join(locked, name), join(target, name))
    await writeFile(join(target, 'report.json'), 'an older report')
    await chmod(locked, 0o000)
    try {
      for (const name of ['approved.log', 'rejected.log', 'unreadable.log']) {
        showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: join(target, name) })
        expect(await running.saveWithFiles(id), name).toEqual({ status: 'source', files: [] })
      }
      // AIRI cannot tell what is at this place, so it writes nothing there.
      showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: join(locked, 'approved.log') })
      expect(await running.saveWithFiles(id)).toEqual({ status: 'failed', files: [] })

      expect(await running.saveWithFiles(id, [unreachable, good])).toEqual({
        status: 'saved',
        files: [{ id: unreachable, status: 'unreadable' }, { id: good, status: 'saved', name: 'airi-window-report-log.txt' }],
      })
      expect(await readFile(join(target, 'report.json'), 'utf8')).toBe(json)
    }
    finally {
      await chmod(locked, 0o700)
    }
  })

  it('keeps the files that are there, also behind a link', async () => {
    const outside = join(profile, 'outside.txt')
    await writeFile(join(target, 'airi-window-report-log.txt'), 'old')
    await symlink(outside, join(target, 'airi-window-report-log-2.txt'))
    const first = await approve('first.log', LOG)
    const second = await approve('second.log', TRACE)
    expect((await running.saveWithFiles(id, [first, second])).files).toEqual([
      { id: first, status: 'saved', name: 'airi-window-report-log-3.txt' },
      { id: second, status: 'saved', name: 'airi-window-report-log-4.txt' },
    ])
    expect(await readFile(join(target, 'airi-window-report-log.txt'), 'utf8')).toBe('old')
    expect(await readFile(join(target, 'airi-window-report-log-3.txt'))).toEqual(LOG)
    await expect(readFile(outside)).rejects.toThrow()
  })

  it.each<[string, () => unknown]>([
    ['the history is cleared', () => running.clear()],
    ['all data is deleted', () => running.erase()],
    ['the page reloads', () => settings.webContents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })],
    ['the page crashes', () => settings.webContents.emit('render-process-gone')],
    ['the window closes', () => settings.close()],
    ['the page discards the report', () => running.discard()],
    ['the user previews another report', () => running.preview(LATEST)],
  ])('forgets the files when %s', async (_, change) => {
    const approved = await approve('approved.log', LOG)
    showOpenDialog.mockImplementationOnce(async () => {
      await change()
      return { canceled: false, filePaths: [join(sources, 'approved.log')] }
    })
    expect(await running.chooseFile(id)).toEqual({ status: 'gone' })
    const window = settings.isDestroyed() ? new FakeBrowserWindow() : settings
    if (window !== settings)
      registerWindowRole(window, 'settings')
    expect(await running.decideFile(approved, true, window)).toBe(false)
    const next = ready(await running.preview(LATEST, window))
    expect(await defineInvoke(running.context, windowReportSave)({ id: next.id, files: [approved] }, messageFrom(window))).toEqual({ status: 'saved', files: [{ id: approved, status: 'gone' }] })
    expect(await readdir(target)).toEqual(['report.json'])
  })

  /** Runs `change` once while a save writes a private file, after it wrote the report. */
  function duringCopy(change: () => Promise<unknown>): void {
    disk.written = async (content) => {
      if (content === json)
        return
      disk.written = undefined
      await change()
    }
  }

  it.each<[string, (file: string) => Promise<unknown>]>([
    ['the history is cleared', () => running.clear()],
    ['the page discards the report', () => running.discard()],
    ['the user removes the file', file => running.decideFile(file, false)],
  ])('never shows a copy that is not whole, and leaves nothing of it when %s in the meantime', async (_, change) => {
    const approved = await approve('approved.log', LOG)
    let names: string[] = []
    duringCopy(async () => {
      names = await readdir(target)
      await change(approved)
    })
    expect(await running.saveWithFiles(id, [approved])).toEqual({ status: 'saved', files: [{ id: approved, status: 'gone' }] })
    expect(names.filter(name => !name.startsWith('.'))).toEqual(['report.json'])
    expect(await readdir(target)).toEqual(['report.json'])
  })

  it('never touches a file that takes the name of a copy in the meantime', async () => {
    const taken = join(target, 'airi-window-report-log.txt')
    const first = await approve('first.log', LOG)
    duringCopy(async () => {
      await rm(taken, { force: true })
      await writeFile(taken, 'of another program')
      await running.decideFile(first, false)
    })
    expect((await running.saveWithFiles(id, [first])).files).toEqual([{ id: first, status: 'gone' }])
    expect(await readFile(taken, 'utf8')).toBe('of another program')

    await rm(taken)
    const second = await approve('second.log', LOG)
    duringCopy(() => writeFile(taken, 'of another program'))
    expect((await running.saveWithFiles(id, [second])).files).toEqual([{ id: second, status: 'saved', name: 'airi-window-report-log-2.txt' }])
    expect(await readFile(taken, 'utf8')).toBe('of another program')
    expect(await readFile(join(target, 'airi-window-report-log-2.txt'))).toEqual(LOG)
  })

  it('leaves nothing of a copy on a drive without hard links, and tries again', async () => {
    const approved = await approve('approved.log', LOG)
    vi.mocked(link).mockRejectedValueOnce(Object.assign(new Error('operation not permitted'), { code: 'EPERM' }))
    expect(await running.saveWithFiles(id, [approved])).toEqual({ status: 'saved', files: [{ id: approved, status: 'failed' }] })
    expect(await readdir(target)).toEqual(['report.json'])
    expect((await running.saveWithFiles(id, [approved])).files).toEqual([{ id: approved, status: 'saved', name: 'airi-window-report-log.txt' }])
  })

  it('removes its own hidden file after a failed write, and never one that was there before', async () => {
    disk.written = async () => {
      disk.written = undefined
      throw new Error('no space left on device')
    }
    expect(await running.saveWithFiles(id)).toEqual({ status: 'failed', files: [] })
    expect(await readdir(target)).toEqual([])

    const taken = '00000000-0000-4000-8000-000000000000'
    const hidden = `.airi-window-report-${taken}.tmp`
    await writeFile(join(target, hidden), 'of another program')
    vi.mocked(randomUUID).mockReturnValueOnce(taken)
    expect(await running.saveWithFiles(id)).toEqual({ status: 'failed', files: [] })
    expect(await readdir(target)).toEqual([hidden])
    expect(await readFile(join(target, hidden), 'utf8')).toBe('of another program')

    expect(await running.saveWithFiles(id)).toEqual({ status: 'saved', files: [] })
    expect((await stat(join(target, 'report.json'))).mode & 0o777).toBe(0o600)
  })

  it('leaves the old file in place when the report is dropped while AIRI writes it', async () => {
    const place = join(target, 'report.json')
    await writeFile(place, 'an older report')
    const approved = await approve('approved.log', LOG)
    disk.written = async () => {
      disk.written = undefined
      await running.discard()
    }
    expect(await running.saveWithFiles(id, [approved])).toEqual({ status: 'gone', files: [] })
    expect(await readFile(place, 'utf8')).toBe('an older report')
    expect(await readdir(target)).toEqual(['report.json'])
  })

  it('takes files only from the page that shows the report, and nothing but an ID and a decision', async () => {
    const other = new FakeBrowserWindow()
    registerWindowRole(other, 'workspace')
    const widget = new FakeBrowserWindow()
    registerWindowRole(widget, 'widget')
    const { id: file } = await review('own.log', LOG)
    showOpenDialog.mockClear()

    expect(await running.chooseFile(id, other)).toEqual({ status: 'gone' })
    expect(await running.decideFile(file, true, other)).toBe(false)
    await running.decideFile(file, false, other)
    await expect(running.chooseFile(id, widget)).rejects.toThrow()
    await expect(running.decideFile(file, true, widget)).rejects.toThrow()
    const chooseFile = defineInvoke(running.context, windowReportChooseFile)
    const decideFile = defineInvoke(running.context, windowReportDecideFile)
    await expect(chooseFile({ id }, messageFrom(settings, {}))).rejects.toThrow()
    await expect(decideFile({ id: file, approved: true }, messageFrom(settings, {}))).rejects.toThrow()
    const forgedChoice = { id, path: join(sources, 'own.log') }
    await expect(chooseFile(forgedChoice, messageFrom(settings))).rejects.toThrow()
    const forgedDecision = { id: file, approved: true, bytes: LOG }
    await expect(decideFile(forgedDecision, messageFrom(settings))).rejects.toThrow()
    expect(showOpenDialog).not.toHaveBeenCalled()

    const forgedSave = { id, files: [], path: join(sources, 'own.log') }
    await expect(defineInvoke(running.context, windowReportSave)(forgedSave, messageFrom(settings))).rejects.toThrow()
    expect((await running.saveWithFiles(id)).files).toEqual([])
    expect(await running.decideFile(file, true)).toBe(true)
  })

  it('opens one dialog for two presses', async () => {
    const chosen = Promise.withResolvers<unknown>()
    showOpenDialog.mockReturnValueOnce(chosen.promise)
    const presses = [running.chooseFile(id), running.chooseFile(id)]
    chosen.resolve({ canceled: true, filePaths: [] })
    expect(await Promise.all(presses)).toEqual([{ status: 'cancelled' }, { status: 'cancelled' }])
    expect(showOpenDialog).toHaveBeenCalledOnce()
  })
})
