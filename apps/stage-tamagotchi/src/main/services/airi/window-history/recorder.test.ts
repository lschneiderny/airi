import type { WindowHistoryStatus } from '../../../../shared/eventa'
import type { WindowHistoryFs } from './directory'

import { readdirSync } from 'node:fs'
import { mkdir, readdir, readFile, rm, truncate } from 'node:fs/promises'
import { basename, join } from 'node:path'

import * as nodeFs from 'node:fs/promises'

import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { BASELINE_LINE, MARKER_SEGMENT_LINES } from '../../../../shared/window-history/recording.fixtures'
import { headerLine, runCommand, temporaryDirectory, writeSegment } from '../../../diagnostics/command.test-helper'
import { FakeBrowserWindow } from '../../../libs/electron/testing/electron-host'
import { registerWindowRole } from '../../../windows/shared/identity'
import { WindowHistoryRecorder } from './recorder'
import { WindowHistorySession } from './session'
import { WindowObservations } from './windows'

const bundle = vi.hoisted(() => ({ version: '2026.12.0', releaseId: 7 }))

vi.mock('electron', async () => (await import('../../../libs/electron/testing/electron-host')).createElectronHost())
vi.mock('../../electron/host-capabilities', () => ({
  getCurrentHostCapabilities: () => capabilitiesForHost('linux-x11'),
  onHostCapabilitiesChange: () => () => {},
}))
vi.mock('@ergosphere-it/electron/main', () => ({ activeBundle: bundle }))

let profile: string
let history: string
let settings: FakeBrowserWindow
let recorder: WindowHistoryRecorder
let statuses: WindowHistoryStatus[]
let disk: ReturnType<typeof controlledDisk>

/** The real file system. A test can hold or fail what the recorder appends. */
function controlledDisk() {
  let held: PromiseWithResolvers<void> | null = null
  const waiting: { count: number, reached: () => void }[] = []
  const state = {
    appends: 0,
    /** How often the recorder looked at everything in the folder. */
    scans: 0,
    full: false,
    /** How many of the next appends fail. The disk works again after them. */
    failNext: 0,
    /** Lets this much of the next append reach the file before it fails. */
    tearAfterBytes: null as number | null,
    undeletable: false,
    release(): void {
      held?.resolve()
      held = null
    },
    /** Makes every append wait, as a stalled disk does, until the returned function runs. */
    hold(): () => void {
      held ??= Promise.withResolvers<void>()
      return state.release
    },
    /** Resolves when the recorder has begun `count` more appends. */
    nextAppend: (count = 1) => new Promise<void>(reached => waiting.push({ count: state.appends + count, reached })),
  }
  const open = async (...args: Parameters<typeof nodeFs.open>): Promise<nodeFs.FileHandle> => {
    const handle = await nodeFs.open(...args)
    const append = handle.appendFile.bind(handle)
    handle.appendFile = async (data, options) => {
      state.appends += 1
      for (const { reached } of waiting.filter(({ count }) => count === state.appends))
        reached()
      await held?.promise
      if (state.failNext > 0) {
        state.failNext -= 1
        throw new Error('EIO: canary')
      }
      if (state.full)
        throw Object.assign(new Error(`ENOSPC: canary ${profile}`), { code: 'ENOSPC' })
      if (state.tearAfterBytes !== null) {
        const torn = String(data).slice(0, state.tearAfterBytes)
        state.tearAfterBytes = null
        await append(torn, options)
        throw new Error('EIO: canary')
      }
      await append(data, options)
    }
    return handle
  }
  const readdir = (async (...args: Parameters<typeof nodeFs.readdir>) => {
    state.scans += 1
    return nodeFs.readdir(...args)
  }) as typeof nodeFs.readdir
  const rm: typeof nodeFs.rm = async (...args) => {
    if (state.undeletable)
      throw new Error('EPERM: canary')
    await nodeFs.rm(...args)
  }
  const fs: WindowHistoryFs = { ...nodeFs, open, readdir, rm }
  return Object.assign(state, { fs })
}

const statusChecks = new Set<(status: WindowHistoryStatus) => void>()

/** Resolves with the next reported status that `matches`. */
function reported(matches: (status: WindowHistoryStatus) => boolean): Promise<WindowHistoryStatus> {
  return new Promise((resolve) => {
    const check = (status: WindowHistoryStatus): void => {
      if (!matches(status))
        return
      statusChecks.delete(check)
      resolve(status)
    }
    statusChecks.add(check)
  })
}

function createRecorder(): WindowHistoryRecorder {
  const session = new WindowHistorySession({ stageMode: 'window' })
  return new WindowHistoryRecorder({
    directory: history,
    session,
    windows: new WindowObservations(session),
    onStatus: (status) => {
      statuses.push(status)
      for (const check of [...statusChecks])
        check(status)
    },
    fs: disk.fs,
  })
}

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-12-28T09:00:00.000Z'), toFake: ['Date', 'performance', 'setTimeout', 'clearTimeout'] })
  profile = await temporaryDirectory()
  history = join(profile, 'window-history')
  bundle.releaseId = 7
  statuses = []
  statusChecks.clear()
  disk = controlledDisk()
  settings = new FakeBrowserWindow()
  registerWindowRole(settings, 'settings')
  recorder = createRecorder()
  await recorder.open()
})

afterEach(async () => {
  disk.release()
  await recorder.shutdown()
  for (const window of BrowserWindow.getAllWindows())
    window.close()
  vi.useRealTimers()
  await rm(profile, { recursive: true, force: true })
})

/** Moves the clocks, so that each observation has its own time. */
function tick(ms = 1): void {
  vi.advanceTimersByTime(ms)
}

/** Lets the hourly age check start, and holds it while it looks at the folder until the returned function runs. */
async function holdRetention(): Promise<() => void> {
  const looking = Promise.withResolvers<void>()
  const held = Promise.withResolvers<void>()
  const { readdir } = disk.fs
  disk.fs.readdir = (async (...args: Parameters<typeof nodeFs.readdir>) => {
    disk.fs.readdir = readdir
    looking.resolve()
    await held.promise
    return readdir(...args)
  }) as typeof nodeFs.readdir
  tick(60 * 60 * 1000)
  await looking.promise
  return held.resolve
}

/** Reads the profile with the shipped command, as an investigator does. */
async function readBack() {
  const { code, stdout } = await runCommand(['history', '--profile', profile, '--json'], { nowMs: Date.now() })
  const result: {
    entries: { segment: number, record: Record<string, unknown> & { type: string } }[]
    notices: unknown[]
    errors: unknown[]
  } = JSON.parse(stdout)
  return { code, ...result, records: result.entries.map(({ record }) => record), types: result.entries.map(({ record }) => record.type) }
}

async function writeSegmentOfAnotherSession(): Promise<void> {
  await mkdir(history, { mode: 0o700, recursive: true })
  await writeSegment(history, 1, MARKER_SEGMENT_LINES, { session: 'cccccccccccccccc' })
}

describe('window history recorder', () => {
  it('records the open windows and their changes with the time and the build of the observation', async () => {
    const release = disk.hold()
    const starting = recorder.start('recording-enabled')
    tick()
    settings.focus()
    bundle.releaseId = 8
    tick()
    settings.hide()
    tick(500)
    release()
    await starting
    await recorder.stop()
    settings.show()

    const { code, notices, errors, records, types } = await readBack()
    expect({ code, notices, errors }).toEqual({ code: 0, notices: [], errors: [] })
    expect(types).toEqual(['header', 'baseline', 'window-changed', 'header', 'baseline', 'window-changed', 'recording-stopped'])
    expect(records[1]).toMatchObject({ at: '2026-12-28T09:00:00.000Z', windows: [{ role: 'settings', visible: true, focused: false }] })
    expect(records[2]).toMatchObject({ at: '2026-12-28T09:00:00.001Z', change: 'focused' })
    expect(records[3]).toMatchObject({ startedBy: 'build-changed', build: { releaseId: 8 } })
    expect(records[4]).toMatchObject({ at: '2026-12-28T09:00:00.002Z', windows: [{ visible: false, focused: true }] })
    expect(records[6]).toMatchObject({ at: '2026-12-28T09:00:00.502Z', reason: 'disabled' })
  })
  it('stays off until it is started, and settles a second start and stop', async () => {
    settings.focus()
    await recorder.stop()
    expect(recorder.status()).toEqual({ state: 'off', enabled: false, failure: null, unreported: [], lost: 0 })
    await expect(readdir(history)).rejects.toThrow('ENOENT')

    await Promise.all([recorder.start('app-start'), recorder.start('recording-enabled')])
    expect(recorder.status().state).toBe('recording')
    await Promise.all([recorder.stop(), recorder.stop()])
    expect((await readBack()).types).toEqual(['header', 'baseline', 'recording-stopped'])
  })
})

describe('window markers', () => {
  it('adds one record to a recording, also when the marker needs a new segment', async () => {
    await recorder.start('recording-enabled')
    tick()
    const { at, stored } = recorder.mark('tray')
    settings.hide()
    expect(await stored).toBe(true)
    bundle.releaseId = 8
    tick()
    expect(await recorder.mark('developers').stored).toBe(true)
    expect(recorder.status()).toMatchObject({ state: 'recording', enabled: true, failure: null, lost: 0 })
    await recorder.stop()

    const { code, notices, errors, records, types } = await readBack()
    expect({ code, notices, errors }).toEqual({ code: 0, notices: [], errors: [] })
    expect(types).toEqual(['header', 'baseline', 'marker', 'window-changed', 'header', 'baseline', 'marker', 'recording-stopped'])
    expect(at).toBe('2026-12-28T09:00:00.001Z')
    expect(records[2]).toMatchObject({ at, source: 'tray', windows: [{ role: 'settings', visible: true }] })
    expect(records[4]).toMatchObject({ startedBy: 'build-changed' })
    expect(records[6]).toMatchObject({ source: 'developers', windows: [{ visible: false }] })
  })

  it('says that a marker is lost, and counts it in the gap with the other losses', async () => {
    await recorder.start('recording-enabled')
    disk.failNext = 1
    tick()
    const failed = recorder.mark('tray')
    tick()
    const waiting = recorder.mark('developers')
    expect(await failed.stored).toBe(false)
    recorder.retry()
    expect(await waiting.stored).toBe(true)

    const release = disk.hold()
    const writing = disk.nextAppend()
    settings.emit('focus')
    await writing
    // The failed marker is one loss already.
    while (recorder.status().lost < 2)
      settings.emit('focus')
    const { lost } = recorder.status()
    // The queue is full, so nothing has to be waited for.
    expect(await recorder.mark('tray').stored).toBe(false)
    expect(recorder.status().lost).toBe(lost + 1)
    release()
    await reported(status => status.unreported.length === 0)
    await recorder.stop()

    const { code, records, types } = await readBack()
    expect(code).toBe(0)
    expect(types.filter(type => type === 'marker')).toHaveLength(1)
    expect(records.filter(({ type }) => type === 'gap')).toMatchObject([
      { reason: 'write-failed', dropped: 1, from: { at: failed.at } },
      { reason: 'queue-full', dropped: lost },
    ])
  })

  // ROOT CAUSE:
  // A marker after the stop went before any waiting start, also before one that was being written. The first recording was
  // then begun twice, and the marker was refused.
  it.each(['start', 'last change'] as const)('keeps a marker apart from a recording that ends while its %s is written, and from one that has not begun', async (written) => {
    const beginning = recorder.start('recording-enabled')
    if (written === 'last change')
      await beginning
    const release = disk.hold()
    const writing = disk.nextAppend()
    if (written === 'last change')
      settings.focus()
    await writing
    const stopping = recorder.stop()
    tick()
    const marker = recorder.mark('tray')
    expect(recorder.status()).toMatchObject({ state: 'stopping', enabled: false })
    tick()
    const starting = recorder.start('recording-enabled')
    const second = recorder.mark('tray')
    expect(recorder.status()).toMatchObject({ state: 'starting', enabled: true })
    release()
    expect(await Promise.all([marker.stored, second.stored])).toEqual([true, true])
    await Promise.all([beginning, stopping, starting])

    const { code, notices, errors, types } = await readBack()
    expect({ code, notices, errors }).toEqual({ code: 0, notices: [], errors: [] })
    expect(types).toEqual(['header', 'baseline', ...written === 'last change' ? ['window-changed'] : [], 'recording-stopped', 'header', 'marker', 'header', 'marker', 'header', 'baseline'])
  })

  it.each(['clear', 'purge'] as const)('leaves nothing of a marker whose write races a %s, and keeps one from after it', async (control) => {
    const release = disk.hold()
    const writing = disk.nextAppend()
    const markers = [recorder.mark('tray'), recorder.mark('developers')]
    await writing
    const deleted = recorder[control]()
    tick()
    const after = recorder.mark('tray')
    release()
    await deleted
    expect(await Promise.all([...markers, after].map(({ stored }) => stored))).toEqual([false, false, true])
    expect((await readBack()).records).toMatchObject([{ type: 'header', startedBy: 'marker', at: after.at }, { type: 'marker', at: after.at }])

    await recorder[control]()
    expect(await readdir(history)).toEqual([])
    expect(recorder.status()).toMatchObject({ state: 'off', enabled: false, failure: null })
  })

  it('keeps a marker that waits behind a clear that fails, and the news about that clear', async () => {
    await writeSegmentOfAnotherSession()
    disk.undeletable = true
    const clearing = recorder.clear()
    const marker = recorder.mark('tray')
    await expect(clearing).rejects.toMatchObject({ reason: 'write-failed' })
    expect(await marker.stored).toBe(true)
    expect(recorder.status()).toMatchObject({ state: 'off', failure: { during: 'clear', retrying: false } })
  })

  it('fails alone while the disk is full, without a loss that a later recording would report', async () => {
    disk.full = true
    expect(await recorder.mark('tray').stored).toBe(false)
    expect(recorder.status()).toEqual({ state: 'off', enabled: false, failure: null, unreported: [], lost: 0 })
    expect(await readdir(history)).toEqual([])
    disk.full = false
    await recorder.start('recording-enabled')
    expect((await readBack()).types).toEqual(['header', 'baseline'])
  })

  it('finishes a marker before the quit and takes none after it', async () => {
    const release = disk.hold()
    const marker = recorder.mark('tray')
    const ending = recorder.shutdown()
    const late = recorder.mark('tray')
    release()
    await ending
    expect(await Promise.all([marker.stored, late.stored])).toEqual([true, false])
    expect(await readdir(history)).toEqual([expect.stringMatching(/-000001\.jsonl$/)])
  })

  /** Fails the next write that the recorder begins, and lets it go on to wait for its next try. */
  async function failWrite(begin: () => void): Promise<void> {
    disk.failNext = 1
    const failed = disk.nextAppend().then(() => reported(({ failure }) => failure?.retrying === true))
    begin()
    await failed
  }

  // ROOT CAUSE:
  // A failed write keeps its place in the queue, and nothing ended the wait of a marker behind it. The tray never said
  // what became of the marker.
  it('gives up a marker after 10 seconds behind a write that keeps failing, and reports it in its place', async () => {
    await recorder.start('recording-enabled')
    await failWrite(() => settings.focus())
    tick(10)
    const marker = recorder.mark('tray')
    let result: boolean | undefined
    void marker.stored.then(stored => result = stored)
    const report = recorder.settled(60_000, new AbortController().signal)
    settings.hide()
    await failWrite(() => tick(4990))
    await failWrite(() => tick(5000))
    tick(9)
    await new Promise(setImmediate)
    expect(result).toBeUndefined()
    expect(recorder.status().lost).toBe(1)

    tick(1)
    await new Promise(setImmediate)
    expect(result).toBe(false)
    expect(statuses.at(-1)).toMatchObject({ state: 'recording', enabled: true, lost: 2, unreported: [{ reason: 'write-failed', dropped: 2 }] })
    recorder.retry()
    // The report began after the first loss, so it counts the marker alone, and the change behind it is stored.
    expect(await report).toMatchObject({ waiting: 0, losses: [{ reason: 'write-failed', dropped: 1, from: { at: marker.at } }] })
    await recorder.stop()

    const { code, records, types } = await readBack()
    expect(code).toBe(0)
    expect(types.filter(type => type !== 'header' && type !== 'baseline')).toEqual(['gap', 'gap', 'window-changed', 'recording-stopped'])
    expect(records.filter(({ type }) => type === 'gap')).toMatchObject([
      { dropped: 1, from: { at: '2026-12-28T09:00:00.000Z' } },
      { dropped: 1, from: { at: marker.at }, to: { at: marker.at } },
    ])
  })

  it('waits for its own write for as long as that takes, also for a write of several records', async () => {
    await recorder.start('recording-enabled')
    const release = disk.hold()
    const writing = disk.nextAppend()
    const alone = recorder.mark('tray')
    await writing
    tick(60_000)
    const run = disk.nextAppend()
    settings.hide()
    const together = recorder.mark('tray')
    // This one needs a segment of its own, so the write of the others leaves it behind.
    bundle.releaseId = 8
    const behind = recorder.mark('tray')
    const suspended = recorder.suspend()
    release()
    disk.hold()
    expect(await alone.stored).toBe(true)
    await run
    tick(60_000)
    expect(recorder.status()).toMatchObject({ failure: null, lost: 0 })
    disk.release()
    expect(await Promise.all([together.stored, behind.stored])).toEqual([true, false])
    await suspended

    const { code, records, types } = await readBack()
    expect(code).toBe(0)
    expect(types.filter(type => type !== 'header' && type !== 'baseline')).toEqual(['marker', 'window-changed', 'marker', 'gap', 'recording-stopped'])
    expect(records.find(({ type }) => type === 'gap')).toMatchObject({ dropped: 1, from: { at: behind.at }, to: { at: behind.at } })
  })

  it('never writes a separate marker after it gave it up behind a stop that the disk holds', async () => {
    await recorder.start('recording-enabled')
    const release = disk.hold()
    const writing = disk.nextAppend()
    const stopping = recorder.stop()
    await writing
    const marker = recorder.mark('tray')
    const starting = recorder.start('recording-enabled')
    tick(10_000)
    expect(await marker.stored).toBe(false)
    release()
    await Promise.all([stopping, starting])
    expect((await readBack()).types).toEqual(['header', 'baseline', 'recording-stopped', 'header', 'baseline'])
    expect(recorder.status()).toEqual({ state: 'recording', enabled: true, failure: null, unreported: [], lost: 0 })
  })

  it('goes with its whole segment after 14 days, although nothing was recorded since', async () => {
    await recorder.mark('tray').stored
    vi.setSystemTime('2027-01-11T08:59:59.999Z')
    await recorder.mark('tray').stored
    expect(await readdir(history)).toHaveLength(2)
    tick(60 * 60 * 1000)
    await vi.waitFor(async () => expect(await readdir(history)).toEqual([expect.stringMatching(/-000002\.jsonl$/)]))
  })
})

describe('window history under load', () => {
  it('holds 1,024 records while storage stalls, reports the loss at once and writes its exact count and range', async () => {
    const release = disk.hold()
    const starting = recorder.start('app-start')
    // The start waits too, so 1,023 of these fit.
    for (let count = 0; count < 1023; count += 1) {
      tick()
      settings.emit('focus')
    }
    expect(recorder.status()).toMatchObject({ unreported: [], lost: 0 })
    const statusesBefore = statuses.length

    tick()
    settings.emit('blur')
    const first = { at: '2026-12-28T09:00:01.024Z', elapsedMs: expect.any(Number) }
    expect(statuses.at(-1)).toEqual({ state: 'starting', enabled: true, failure: null, unreported: [{ reason: 'queue-full', dropped: 1, from: first, to: first }], lost: 1 })
    for (let count = 0; count < 476; count += 1) {
      tick()
      settings.emit('blur')
    }
    expect(recorder.status().lost).toBe(477)
    // A control surface in another window gets one message now and one per second, not one per record.
    expect(statuses.length - statusesBefore).toBe(1)
    tick(1000)
    expect(statuses.at(-1)?.lost).toBe(477)

    release()
    await starting
    await reported(status => status.unreported.length === 0)
    tick()
    settings.emit('blur')
    await recorder.stop()

    const { code, notices, errors, records, types } = await readBack()
    expect({ code, notices, errors }).toEqual({ code: 0, notices: [], errors: [] })
    expect(types.filter(type => type === 'window-changed')).toHaveLength(1024)
    expect(types.slice(-4)).toEqual(['window-changed', 'gap', 'window-changed', 'recording-stopped'])
    expect(records.at(-3)).toMatchObject({ reason: 'queue-full', dropped: 477, from: first, to: { at: '2026-12-28T09:00:01.500Z' } })
    // The numbers of the lost records stay unused: header, baseline, 1,024 changes, 477 lost, the gap and the end.
    expect(records.at(-1)?.seq).toBe(1505)
    expect(recorder.status()).toEqual({ state: 'off', enabled: false, failure: null, unreported: [], lost: 477 })
  })

  it('holds at most 1 MiB with the window states, also when it is stopped then', async () => {
    for (let count = 0; count < 39; count += 1)
      registerWindowRole(new FakeBrowserWindow(), 'widget')
    const release = disk.hold()
    void recorder.start('app-start')
    for (let count = 0; count < 500; count += 1)
      settings.emit('focus')
    const stopping = recorder.stop()
    const { lost } = recorder.status()
    release()
    await stopping

    const { records, types } = await readBack()
    const written = types.filter(type => type === 'window-changed').length
    const snapshotBytes = JSON.stringify(records[1]).length
    expect(written + lost).toBe(500)
    expect(records.at(-2)).toMatchObject({ type: 'gap', reason: 'queue-full', dropped: lost })
    // The start, the gap and the end hold a state too.
    expect((written + 3) * snapshotBytes).toBeLessThanOrEqual(1024 * 1024)
    expect((written + 8) * snapshotBytes).toBeGreaterThan(1024 * 1024 * 0.9)
  })

  it('counts a failed write once, keeps what waits behind it and recovers although the gap fails too', async () => {
    await recorder.start('recording-enabled')
    disk.full = true
    tick()
    settings.focus()
    const failed = await reported(status => status.failure !== null)
    tick()
    settings.hide()
    tick()
    settings.show()
    const lost = { at: '2026-12-28T09:00:00.001Z', elapsedMs: expect.any(Number) }
    const failing = { state: 'recording', enabled: true, failure: { during: 'write', reason: 'write-failed', retrying: true }, unreported: [{ reason: 'write-failed', dropped: 1, from: lost, to: lost }], lost: 1 }
    expect(failed).toEqual(failing)
    expect(JSON.stringify(statuses)).not.toContain('canary')

    // The next try runs by itself, and the user can ask for one.
    const automatic = disk.nextAppend()
    tick(5000)
    await automatic
    const again = reported(status => status.failure !== null)
    recorder.retry()
    expect(await again).toEqual(failing)

    disk.full = false
    recorder.retry()
    expect(await reported(status => status.failure === null)).toEqual({ state: 'recording', enabled: true, failure: null, unreported: [], lost: 1 })
    await recorder.stop()

    const { code, notices, errors, records, types } = await readBack()
    expect({ code, notices, errors }).toMatchObject({ code: 0, notices: [{ code: 'interrupted-segment', segment: 1 }], errors: [] })
    expect(types).toEqual(['header', 'baseline', 'header', 'baseline', 'gap', 'window-changed', 'window-changed', 'recording-stopped'])
    expect(records[2]).toMatchObject({ startedBy: 'storage-recovered', at: '2026-12-28T09:00:00.001Z' })
    expect(records[4]).toMatchObject({ reason: 'write-failed', dropped: 1, seq: 6 })
    expect(records[5]).toMatchObject({ change: 'hidden', at: '2026-12-28T09:00:00.002Z' })
  })

  it('stops while the disk is full, keeps the exact loss and reports it in the next recording', async () => {
    await recorder.start('recording-enabled')
    disk.full = true
    for (let count = 0; count < 3; count += 1) {
      tick()
      settings.emit('focus')
    }
    await recorder.stop()
    expect(recorder.status()).toMatchObject({ state: 'off', failure: { reason: 'write-failed', retrying: false }, unreported: [{ reason: 'write-failed', dropped: 3 }], lost: 3 })

    disk.full = false
    await recorder.start('recording-enabled')
    settings.emit('focus')
    await recorder.stop()

    const { code, records, types } = await readBack()
    expect(code).toBe(0)
    expect(types).toEqual(['header', 'baseline', 'header', 'baseline', 'gap', 'window-changed', 'recording-stopped'])
    expect(records[4]).toMatchObject({ dropped: 3, from: { at: '2026-12-28T09:00:00.001Z' }, to: { at: '2026-12-28T09:00:00.003Z' } })
    expect(recorder.status()).toMatchObject({ failure: null, unreported: [] })

    await recorder.start('recording-enabled')
    disk.full = true
    await recorder.stop()
    // Without a lost change, only the failure says that the end is missing.
    expect(recorder.status()).toMatchObject({ state: 'off', failure: { during: 'stop', reason: 'write-failed', retrying: false }, unreported: [] })
  })

  // ROOT CAUSE:
  // Only a failed change got one more try with everything that was lost. When a waiting `gap` failed instead, the recorder
  // dropped it with the changes behind it and still wrote the end of the recording, which then looked complete.
  it('reports every loss before the end when a waiting gap fails at quit and the disk works again', async () => {
    await recorder.start('app-start')
    disk.failNext = 2
    tick()
    settings.focus()
    await reported(status => status.failure !== null)
    tick()
    settings.hide()
    tick()
    settings.show()
    await recorder.shutdown()

    const { code, records, types } = await readBack()
    expect(code).toBe(0)
    expect(types).toEqual(['header', 'baseline', 'header', 'baseline', 'gap', 'recording-stopped'])
    expect(records[4]).toMatchObject({ reason: 'write-failed', dropped: 3, seq: 8, from: { at: '2026-12-28T09:00:00.001Z' }, to: { at: '2026-12-28T09:00:00.003Z' } })
    expect(recorder.status()).toMatchObject({ state: 'off', failure: null, unreported: [], lost: 3 })
  })

  it('writes no end when the last try to report the losses fails, and reports each once in the next recording', async () => {
    await recorder.start('recording-enabled')
    const release = disk.hold()
    for (let count = 0; count < 1100; count += 1)
      settings.emit('focus')
    disk.failNext = 2
    const stopping = recorder.stop()
    release()
    await stopping

    const status = recorder.status()
    expect(status).toMatchObject({ state: 'off', failure: { during: 'stop', reason: 'write-failed', retrying: false }, lost: 1100 })
    expect(status.unreported.map(({ reason }) => reason).sort()).toEqual(['queue-full', 'write-failed'])
    expect(status.unreported.reduce((sum, { dropped }) => sum + dropped, 0)).toBe(1100)
    expect((await readBack()).types).toEqual(['header', 'baseline'])
    expect(await readdir(history)).toEqual([expect.stringMatching(/\.interrupted\.jsonl$/)])
    // Every line that is left is sound, so only the notice says that evidence can be missing.
    for (const command of ['history', 'summary']) {
      const json = await runCommand([command, '--profile', profile, '--json'], { nowMs: Date.now() })
      expect(json.code).toBe(0)
      expect(JSON.parse(json.stdout)).toMatchObject({ errors: [], notices: [{ code: 'interrupted-segment', segment: 1 }] })
      const text = await runCommand([command, '--profile', profile], { nowMs: Date.now() })
      expect(text.code).toBe(0)
      expect(text.stderr).toMatch(/^notice interrupted-segment: Segment 1 of session [0-9a-f]{16} was interrupted, so records after its last one can be missing\.$/m)
    }

    await recorder.start('recording-enabled')
    await recorder.stop()
    const { code, records, types } = await readBack()
    expect(code).toBe(0)
    expect(types).toEqual(['header', 'baseline', 'header', 'baseline', 'gap', 'gap', 'recording-stopped'])
    expect(records.slice(4, 6).map(({ reason, dropped }) => ({ reason, dropped }))).toEqual(status.unreported.map(({ reason, dropped }) => ({ reason, dropped })))
    expect(recorder.status()).toMatchObject({ failure: null, unreported: [], lost: 1100 })
  })

  it('goes on after a disk that was full for 14 days, and counts what became too old to store', async () => {
    await recorder.start('recording-enabled')
    disk.full = true
    tick()
    settings.focus()
    await reported(status => status.failure !== null)
    tick()
    settings.hide()
    vi.setSystemTime('2027-01-11T10:00:00.000Z')
    settings.show()
    disk.full = false
    recorder.retry()
    expect(await reported(status => status.failure === null && status.unreported.length === 0)).toEqual({ state: 'recording', enabled: true, failure: null, unreported: [], lost: 2 })
    await recorder.stop()

    const { code, errors, records, types } = await readBack()
    expect({ code, errors }).toEqual({ code: 0, errors: [] })
    expect(types).toEqual(['header', 'baseline', 'gap', 'gap', 'window-changed', 'recording-stopped'])
    expect(records[0]).toMatchObject({ at: '2027-01-11T10:00:00.000Z' })
    expect(records[2]).toMatchObject({ reason: 'write-failed', dropped: 1, from: { at: '2026-12-28T09:00:00.001Z' }, to: { at: '2026-12-28T09:00:00.001Z' } })
    expect(records[3]).toMatchObject({ reason: 'storage-limit', dropped: 1, from: { at: '2026-12-28T09:00:00.002Z' }, to: { at: '2026-12-28T09:00:00.002Z' } })
    expect(records[4]).toMatchObject({ change: 'shown', at: '2027-01-11T10:00:00.000Z' })
  })

  it('reports a loss from the current windows when nothing newer waits behind it', async () => {
    await recorder.start('recording-enabled')
    disk.full = true
    tick()
    settings.focus()
    await reported(status => status.failure !== null)
    disk.full = false
    vi.setSystemTime('2027-01-11T10:00:00.000Z')
    recorder.retry()
    // Only the clock moved, so the recorder waits before it tries the new observation.
    await reported(status => status.failure?.reason === 'storage-limit')
    recorder.retry()
    await reported(status => status.failure === null)
    await recorder.stop()

    const { records, types } = await readBack()
    expect(types).toEqual(['header', 'baseline', 'gap', 'recording-stopped'])
    expect(records[1]).toMatchObject({ at: '2027-01-11T10:00:00.000Z', windows: [{ focused: true }] })
    expect(records[2]).toMatchObject({ reason: 'write-failed', dropped: 1, from: { at: '2026-12-28T09:00:00.001Z' } })
    expect(recorder.status().lost).toBe(1)
  })

  it('starts from the first observation that can still be stored when an app start had to wait too long', async () => {
    disk.full = true
    await recorder.start('app-start')
    tick()
    settings.focus()
    vi.setSystemTime('2027-01-11T10:00:00.000Z')
    settings.hide()
    disk.full = false
    recorder.retry()
    await reported(status => status.state === 'recording' && status.unreported.length === 0)
    await recorder.stop()

    const { code, errors, records, types } = await readBack()
    expect({ code, errors }).toEqual({ code: 0, errors: [] })
    expect(types).toEqual(['header', 'baseline', 'gap', 'window-changed', 'recording-stopped'])
    expect(records[0]).toMatchObject({ startedBy: 'app-start', at: '2027-01-11T10:00:00.000Z' })
    expect(records[2]).toMatchObject({ reason: 'storage-limit', dropped: 1, from: { at: '2026-12-28T09:00:00.001Z' } })
    expect(records[3]).toMatchObject({ change: 'hidden' })
    expect(recorder.status()).toMatchObject({ failure: null, lost: 1 })
  })

  // ROOT CAUSE:
  // The timer took the current windows for the new segment, although an older change waited for the scan to end. That
  // change then had a time from before the segment, so it went into another one that blamed the clock.
  it('opens the segment after an expired one with the oldest change that waits', async () => {
    await recorder.start('recording-enabled')
    vi.setSystemTime('2027-01-11T08:30:00.000Z')
    const release = await holdRetention()
    settings.focus()
    tick()
    settings.hide()
    tick()
    release()
    await recorder.stop()

    const { code, records, types } = await readBack()
    expect(code).toBe(0)
    expect(types).toEqual(['header', 'baseline', 'window-changed', 'window-changed', 'recording-stopped'])
    expect(records[0]).toMatchObject({ segment: 2, startedBy: 'new-day', at: '2027-01-11T09:30:00.000Z' })
    expect(records[1]).toMatchObject({ windows: [{ focused: true, visible: true }] })
    expect(records.slice(2).map(({ at }) => at)).toEqual(['2027-01-11T09:30:00.000Z', '2027-01-11T09:30:00.001Z', '2027-01-11T09:30:00.002Z'])
  })

  it('deletes an expired segment although the oldest change that waits has expired too', async () => {
    await recorder.start('recording-enabled')
    const release = await holdRetention()
    settings.focus()
    vi.setSystemTime('2027-01-12T09:00:00.000Z')
    settings.hide()
    tick()
    release()
    await recorder.stop()

    const { code, records, types } = await readBack()
    expect(code).toBe(0)
    expect(types).toEqual(['header', 'baseline', 'gap', 'window-changed', 'recording-stopped'])
    expect(records[0]).toMatchObject({ segment: 2, startedBy: 'new-day', at: '2027-01-12T09:00:00.000Z' })
    expect(records[2]).toMatchObject({ reason: 'storage-limit', dropped: 1 })
    expect(statuses.filter(({ failure }) => failure?.during === 'retention')).toEqual([])
  })

  it('starts by itself when the clock is past the newer history that fills the folder', async () => {
    await mkdir(history, { mode: 0o700 })
    const session = 'cccccccccccccccc'
    const newer = await writeSegment(history, 1, [headerLine(1, { session, at: '2026-12-28T10:00:00.000Z' }), BASELINE_LINE.replace('2026-12-20', '2026-12-28')], { session })
    await truncate(newer, 256 * 1024 * 1024)

    await recorder.start('app-start')
    expect(recorder.status()).toMatchObject({ state: 'starting', failure: { during: 'start', reason: 'storage-limit', retrying: true } })
    expect(await readdir(history)).toEqual([basename(newer)])

    vi.setSystemTime('2026-12-28T10:00:00.001Z')
    tick(5000)
    await reported(status => status.failure === null)
    await recorder.stop()
    const { records, types } = await readBack()
    expect(types).toEqual(['header', 'baseline', 'recording-stopped'])
    expect(records[0]).toMatchObject({ startedBy: 'app-start', at: '2026-12-28T10:00:05.001Z' })
  })
})

describe('the wait for a window report', () => {
  /** A recording with a marker whose write the disk holds, and a change behind it. */
  async function stalled() {
    await recorder.start('recording-enabled')
    const release = disk.hold()
    const writing = disk.nextAppend()
    const marker = recorder.mark('tray')
    await writing
    // The marker has its write, so the end of its own time changes nothing.
    tick(10_000)
    settings.hide()
    return { marker, release }
  }

  // ROOT CAUSE:
  // Each wait wrapped the callback of every waiting record and never took its wrapper back. The chain held the records of
  // every report before it, and grew until the call that ended it had no stack left.
  it.each(['its time is over', 'nobody wants it any longer'] as const)('leaves nothing on the waiting records once %s', async (end) => {
    const { marker, release } = await stalled()
    const timers = vi.getTimerCount()
    for (let count = 0; count < 20_000; count += 1) {
      const wanted = new AbortController()
      const settled = recorder.settled(1, wanted.signal)
      if (end === 'its time is over')
        tick()
      else
        wanted.abort()
      expect(await settled).toMatchObject({ waiting: 2, losses: [] })
    }
    expect(vi.getTimerCount()).toBe(timers)

    release()
    expect(await marker.stored).toBe(true)
    await recorder.stop()
    expect((await readBack()).types).toEqual(['header', 'baseline', 'marker', 'window-changed', 'recording-stopped'])
    expect(recorder.status()).toMatchObject({ failure: null, lost: 0 })
  })

  it('counts each loss for every report that waits, and tells the marker', async () => {
    const { marker, release } = await stalled()
    const { signal } = new AbortController()
    const both = Promise.all([recorder.settled(1000, signal), recorder.settled(1000, signal)])
    disk.failNext = 1
    release()
    expect(await marker.stored).toBe(false)
    recorder.retry()
    const lost = { waiting: 0, losses: [expect.objectContaining({ reason: 'write-failed', dropped: 1 })] }
    expect(await both).toMatchObject([lost, lost])
    expect(recorder.status().lost).toBe(1)
  })

  it('ends with the quit, which gives a stalled disk one second', async () => {
    const { marker } = await stalled()
    const timers = vi.getTimerCount()
    const settled = recorder.settled(5000, new AbortController().signal)
    const ended = recorder.shutdown()
    tick(1000)
    await ended
    expect(await settled).toMatchObject({ waiting: 2, losses: [] })
    expect(await marker.stored).toBe(false)
    expect(vi.getTimerCount()).toBe(timers)
  })
})

describe('window history controls', () => {
  it('keeps an unfinished move when it stops, and no place from before a clear', async () => {
    await recorder.start('recording-enabled')
    settings.setPosition(4111, 0)
    tick()
    await recorder.clear()
    settings.setPosition(4222, 0)
    tick()
    await recorder.stop()

    const { records, types } = await readBack()
    expect(types).toEqual(['header', 'baseline', 'geometry-changed', 'recording-stopped'])
    expect(records[2]).toMatchObject({ from: { position: { x: 4111 } }, to: { position: { x: 4222 } }, outcome: 'cancelled', durationMs: 1 })
  })

  it('rolls back an enable that fails, but keeps trying after an app start', async () => {
    disk.full = true
    await expect(recorder.start('recording-enabled')).rejects.toMatchObject({ reason: 'write-failed' })
    expect(recorder.status()).toMatchObject({ state: 'off', failure: { during: 'start', reason: 'write-failed', retrying: false } })
    expect(settings.listenerCount('focus')).toBe(0)

    await recorder.start('app-start')
    expect(recorder.status()).toMatchObject({ state: 'starting', enabled: true, failure: { during: 'start', retrying: true } })
    tick()
    settings.focus()
    disk.full = false
    recorder.retry()
    await reported(status => status.failure === null)
    await recorder.stop()

    const { records, types } = await readBack()
    expect(types).toEqual(['header', 'baseline', 'window-changed', 'recording-stopped'])
    expect(records[0]).toMatchObject({ startedBy: 'app-start', at: '2026-12-28T09:00:00.000Z' })
  })

  it('keeps nothing from before a clear, also not a write that was under way', async () => {
    await writeSegmentOfAnotherSession()
    await recorder.start('recording-enabled')
    const release = disk.hold()
    const writing = disk.nextAppend()
    settings.focus()
    await writing
    settings.hide()
    tick(10)
    const cleared = Promise.all([recorder.clear(), recorder.clear()])
    expect(recorder.status()).toEqual({ state: 'clearing', enabled: true, failure: null, unreported: [], lost: 0 })
    tick()
    settings.show()
    release()
    await cleared
    expect(recorder.status().state).toBe('recording')
    await recorder.stop()

    const { code, records, types } = await readBack()
    expect(code).toBe(0)
    expect(types).toEqual(['header', 'baseline', 'window-changed', 'recording-stopped'])
    expect(records[0]).toMatchObject({ startedBy: 'history-cleared', at: '2026-12-28T09:00:00.010Z' })
    expect(records[2]).toMatchObject({ change: 'shown' })

    // Stopped history stays until it is cleared, and a clear does not start a recording.
    await recorder.clear()
    expect(await readdir(history)).toEqual([])
    expect(recorder.status().state).toBe('off')
  })

  it('purges for good while a write, a stop and a new start wait', async () => {
    await recorder.start('recording-enabled')
    const release = disk.hold()
    const writing = disk.nextAppend()
    settings.focus()
    await writing
    const stopping = recorder.stop()
    const starting = recorder.start('recording-enabled')
    const purged = recorder.purge()
    settings.show()
    release()
    await Promise.all([stopping, starting, purged])

    expect(await readdir(history)).toEqual([])
    expect(recorder.status()).toEqual({ state: 'off', enabled: false, failure: null, unreported: [], lost: 0 })
    expect(settings.listenerCount('focus')).toBe(0)
  })

  it('turns off and says so when the history cannot be deleted', async () => {
    await recorder.start('recording-enabled')
    disk.undeletable = true
    const cleared = recorder.clear()
    settings.focus()

    await expect(cleared).rejects.toMatchObject({ reason: 'write-failed' })
    expect(recorder.status()).toMatchObject({ state: 'off', failure: { during: 'clear', reason: 'write-failed', retrying: false }, lost: 1 })
    disk.undeletable = false
    await recorder.purge()
    expect(recorder.status()).toEqual({ state: 'off', enabled: false, failure: null, unreported: [], lost: 0 })
    expect(await readdir(history)).toEqual([])
  })

  it('says that only the new start failed when the history is gone but nothing can be written', async () => {
    await recorder.start('recording-enabled')
    disk.full = true

    await expect(recorder.clear()).rejects.toMatchObject({ reason: 'write-failed' })
    expect(await readdir(history)).toEqual([])
    expect(recorder.status()).toMatchObject({ state: 'off', enabled: false, failure: { during: 'restart', reason: 'write-failed', retrying: false } })
    expect(settings.listenerCount('focus')).toBe(0)

    disk.full = false
    await recorder.start('recording-enabled')
    expect(recorder.status()).toMatchObject({ state: 'recording', failure: null })
  })

  it('starts again after a stop that still waits, and leaves out a start that was taken back', async () => {
    await recorder.start('recording-enabled')
    const release = disk.hold()
    settings.focus()
    const waiting: Promise<void>[] = []
    for (let count = 0; count < 3; count += 1)
      waiting.push(recorder.stop(), recorder.start('recording-enabled'))
    expect(recorder.status().state).toBe('starting')
    settings.hide()
    release()
    await Promise.all(waiting)
    settings.show()
    await recorder.stop()

    const { code, records, types } = await readBack()
    expect(code).toBe(0)
    expect(types).toEqual(['header', 'baseline', 'window-changed', 'recording-stopped', 'header', 'baseline', 'window-changed', 'recording-stopped'])
    expect(records[5]).toMatchObject({ windows: [{ visible: false }] })
  })

  it('writes what waits at quit, but gives a stalled disk one second and then writes nothing more', async () => {
    await recorder.start('app-start')
    settings.focus()
    await recorder.shutdown()
    expect((await readBack()).records.at(-1)).toMatchObject({ type: 'recording-stopped', reason: 'app-quit' })

    // The command orders sessions by their time.
    tick()
    recorder = createRecorder()
    await recorder.open()
    await recorder.start('app-start')
    const release = disk.hold()
    const writing = disk.nextAppend()
    settings.focus()
    await writing
    settings.hide()
    let ended = false
    const shutdown = recorder.shutdown().then(() => {
      ended = true
    })
    tick(999)
    await new Promise(setImmediate)
    expect(ended).toBe(false)
    tick(1)
    await shutdown

    release()
    // The storage lets go of its file last, which gives the segment its final name.
    await vi.waitFor(async () => expect((await readdir(history)).some(name => name.endsWith('.interrupted.jsonl'))).toBe(true))
    expect((await readBack()).types.slice(-3)).toEqual(['header', 'baseline', 'window-changed'])
  })

  // ROOT CAUSE:
  // The clear took the place of the stop that the quit waited for, so the quit went on and settled the clear as done.
  it.each(['clear', 'purge'] as const)('ends the app only after a %s during the quit has deleted the history', async (control) => {
    await writeSegmentOfAnotherSession()
    await recorder.start('app-start')
    const release = disk.hold()
    const writing = disk.nextAppend()
    settings.focus()
    await writing
    const filesLeft = (): string[] => readdirSync(history)
    const leftAtQuit = recorder.shutdown().then(filesLeft)
    const leftAtDelete = recorder[control]().then(filesLeft)
    release()

    expect(await leftAtDelete).toEqual([])
    expect(await leftAtQuit).toEqual([])
  })

  it.each(['before', 'during'] as const)('gives a delete from %s the quit no more than its one second, and then says that it failed', async (moment) => {
    await recorder.start('recording-enabled')
    const deleting = Promise.withResolvers<void>()
    const held = Promise.withResolvers<void>()
    const deleteFile = disk.fs.rm
    disk.fs.rm = async (...args) => {
      deleting.resolve()
      await held.promise
      await deleteFile(...args)
    }
    const settled: string[] = []
    const early = moment === 'before' ? recorder.clear() : null
    const shutdown = recorder.shutdown().finally(() => settled.push('shutdown'))
    tick(600)
    const deleted = (early ?? recorder.purge()).finally(() => settled.push('delete'))
    const refused = expect(deleted).rejects.toMatchObject({ reason: 'write-failed' })
    await deleting.promise
    tick(399)
    await new Promise(setImmediate)
    expect(settled).toEqual([])
    tick(1)
    await Promise.all([refused, shutdown])
    expect(recorder.status()).toMatchObject({ state: 'off', enabled: false, failure: { during: 'clear', reason: 'write-failed', retrying: false } })
    // The disk still does not answer, and nothing waits for it anymore.
    await expect(recorder.clear()).rejects.toMatchObject({ reason: 'write-failed' })
    await expect(recorder.purge()).rejects.toMatchObject({ reason: 'write-failed' })

    held.resolve()
    await vi.waitFor(async () => expect(await readdir(history)).toEqual([]))
    recorder = createRecorder()
    await recorder.open()
    expect(await readdir(history)).toEqual([])
  })

  it.each(['stop', 'shutdown'] as const)('keeps each record of a full queue at %s, and only a quit writes them together', async (end) => {
    const release = disk.hold()
    const starting = recorder.start('app-start')
    const times: string[] = []
    for (let count = 0; count < 1100; count += 1) {
      tick()
      times.push(new Date().toISOString())
      settings.emit(count % 2 ? 'focus' : 'blur')
    }
    const ended = recorder[end]()
    release()
    await Promise.all([starting, ended])
    // The start, one gap for the overflow and the end take the other places of the queue.
    const kept = times.slice(0, 1019)
    const writes = (end === 'stop' ? kept.length : 64) + 2
    // The start is one more write, but there is no folder to look at yet.
    expect(disk.appends).toBe(1 + writes)
    // Opening the recorder found no folder either.
    expect(disk.scans).toBe(writes)

    const { code, notices, errors, records, types } = await readBack()
    expect({ code, notices, errors }).toEqual({ code: 0, notices: [], errors: [] })
    expect(types).toEqual(['header', 'baseline', ...kept.map(() => 'window-changed'), 'gap', 'recording-stopped'])
    expect(records.slice(2, -2).map(({ at, change }) => [at, change])).toEqual(kept.map((at, index) => [at, index % 2 ? 'focused' : 'blurred']))
    expect(records.slice(0, -2).map(({ seq }) => seq)).toEqual(Array.from({ length: 1021 }, (_, index) => index + 1))
    expect(records.at(-2)).toMatchObject({ dropped: 81, seq: 1103 })
  })

  it('counts exactly what a write at quit did not store when it fails halfway', async () => {
    await recorder.start('app-start')
    const release = disk.hold()
    const writing = disk.nextAppend()
    for (let count = 0; count < 41; count += 1) {
      tick()
      settings.emit('focus')
    }
    await writing
    const run = disk.nextAppend()
    const shutdown = recorder.shutdown()
    release()
    disk.hold()
    await run
    const [active] = await readdir(history)
    const lineBytes = (await readFile(join(history, active!), 'utf8')).split('\n').at(-2)!.length + 1
    disk.tearAfterBytes = 5 * lineBytes + 40
    disk.release()
    await shutdown

    const { code, errors, notices, records, types } = await readBack()
    expect({ code, errors }).toEqual({ code: 0, errors: [] })
    expect(notices).toMatchObject([{ code: 'interrupted-segment' }, { code: 'incomplete-tail' }])
    // One record went alone before the quit, and five of the run are whole.
    expect(types).toEqual(['header', 'baseline', ...Array.from({ length: 6 }).fill('window-changed'), 'header', 'baseline', 'gap', 'recording-stopped'])
    expect(records.at(-2)).toMatchObject({ reason: 'write-failed', dropped: 35, from: { at: '2026-12-28T09:00:00.007Z' }, to: { at: '2026-12-28T09:00:00.041Z' } })
    expect(records.map(({ seq }) => seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 46, 47])
    expect(statuses).toContainEqual(expect.objectContaining({ failure: { during: 'write', reason: 'write-failed', retrying: true }, lost: 35 }))
  })

  it.each(['the deadline', 'a purge'] as const)('writes nothing after %s but the write that was under way', async (limit) => {
    await recorder.start('app-start')
    const release = disk.hold()
    const writing = disk.nextAppend()
    for (let count = 0; count < 41; count += 1)
      settings.emit('focus')
    await writing
    const run = disk.nextAppend()
    const shutdown = recorder.shutdown()
    release()
    disk.hold()
    await run
    const { appends } = disk

    if (limit === 'the deadline') {
      tick(1000)
      await shutdown
      disk.release()
      await vi.waitFor(async () => expect((await readdir(history)).some(name => name.endsWith('.interrupted.jsonl'))).toBe(true))
      expect((await readBack()).types).toEqual(['header', 'baseline', ...Array.from({ length: 17 }).fill('window-changed')])
    }
    else {
      const filesLeft = (): string[] => readdirSync(history)
      const leftAtQuit = shutdown.then(filesLeft)
      const leftAtPurge = recorder.purge().then(filesLeft)
      disk.release()
      expect(await leftAtPurge).toEqual([])
      expect(await leftAtQuit).toEqual([])
    }
    expect(disk.appends).toBe(appends)
  })

  it('reports that old history could not be deleted while recording is off, until it is', async () => {
    await writeSegmentOfAnotherSession()
    disk.undeletable = true
    recorder = createRecorder()
    vi.setSystemTime('2027-01-28T09:00:00.000Z')
    await recorder.open()
    expect(recorder.status()).toMatchObject({ state: 'off', failure: { during: 'retention', reason: 'storage-limit', retrying: true } })

    disk.undeletable = false
    const recovered = reported(status => status.failure === null)
    tick(60 * 60 * 1000)
    await recovered
    expect(await readdir(history)).toEqual([])
  })
})
