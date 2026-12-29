import type { WindowHistoryFs } from './directory'
import type { WindowHistoryEntry, WindowHistoryEvent, WindowHistoryObservation, WindowHistorySnapshot, WindowHistoryStorageOptions } from './storage'

import { Buffer } from 'node:buffer'
import { chmod, cp, mkdir, readdir, readFile, rename, rm, stat, symlink, truncate, utimes, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import * as nodeFs from 'node:fs/promises'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { BASELINE_LINE, FIXTURE_SESSION, HEADER_LINE, HISTORY_LINES, LATER_LINES, MARKER_SEGMENT_LINES } from '../../../../shared/window-history/recording.fixtures'
import { headerLine, runCommand, temporaryDirectory, writeSegment } from '../../../diagnostics/command.test-helper'
import { WindowHistoryStorage } from './storage'

const { build, os, displayBackend, stageMode } = JSON.parse(HEADER_LINE)
const { windows, displays, externalStage } = JSON.parse(BASELINE_LINE)
const START = '2026-12-20T10:00:00.000Z'

let profile: string
let history: string
let nowMs: number
const opened: WindowHistoryStorage[] = []
const failures: unknown[] = []
/** The timer of the storage. It runs when a test moves the time past it, so a wait calls `passTime` until it is set. */
let timer: { callback: () => void, dueMs: number } | null

beforeEach(async () => {
  profile = await temporaryDirectory()
  history = join(profile, 'window-history')
  nowMs = Date.parse(START)
  timer = null
  failures.length = 0
})

afterEach(async () => {
  for (const storage of opened.splice(0))
    await storage.dispose()
  await rm(profile, { recursive: true, force: true })
})

/** The scene at `at`, with the stationary windows of the documented baseline. */
function observation(at = START, changes: Partial<WindowHistoryObservation> = {}): WindowHistoryObservation {
  return { at, elapsedMs: 1000 + Date.parse(at) - Date.parse(START), build, snapshot: { windows, displays, externalStage }, ...changes }
}

/** What a producer hands over for a documented line. The storage adds the number and the time. */
function eventOf(line: string): WindowHistoryEvent {
  const { seq: _seq, at: _at, elapsedMs: _elapsedMs, ...event } = JSON.parse(line)
  return event
}

const BLURRED = eventOf(HISTORY_LINES[2]!)

function passTime(at: string): void {
  nowMs = Date.parse(at)
  while (timer && timer.dueMs <= nowMs) {
    const { callback } = timer
    timer = null
    callback()
  }
}

function optionsOf(changes: Partial<WindowHistoryStorageOptions> = {}): WindowHistoryStorageOptions {
  return {
    directory: history,
    session: { id: FIXTURE_SESSION, os, displayBackend, stageMode },
    observe: () => observation(new Date(nowMs).toISOString()),
    onRetention: failure => failure && failures.push(failure),
    now: () => nowMs,
    setTimer: (callback, ms) => {
      const scheduled = { callback, dueMs: nowMs + ms }
      timer = scheduled
      return () => {
        if (timer === scheduled)
          timer = null
      }
    },
    ...changes,
  }
}

async function openStorage(options: Partial<WindowHistoryStorageOptions> = {}): Promise<WindowHistoryStorage> {
  const storage = new WindowHistoryStorage(optionsOf(options))
  opened.push(storage)
  await storage.open()
  return storage
}

interface ReadBack {
  code: number
  entries: { session: string, segment: number, record: Record<string, unknown> & { type: string, seq: number, startedBy?: string } }[]
  notices: Record<string, unknown>[]
  errors: Record<string, unknown>[]
}

/** Reads the profile with the shipped command, as an investigator does. */
async function readBack(args: string[] = []): Promise<ReadBack> {
  const { code, stdout } = await runCommand(['history', '--profile', profile, '--json', ...args], { nowMs })
  return { code, ...JSON.parse(stdout) }
}

/** The real file system, with writes that fail after `writtenBytes` while `broken` is set. */
function failingFs(writtenBytes: number): { fs: WindowHistoryFs, state: { broken: boolean } } {
  const state = { broken: false }
  const open = async (...args: Parameters<typeof nodeFs.open>): Promise<nodeFs.FileHandle> => {
    const handle = await nodeFs.open(...args)
    const append = handle.appendFile.bind(handle)
    handle.appendFile = async (data, options) => {
      if (!state.broken)
        return append(data, options)
      await append(String(data).slice(0, writtenBytes))
      throw Object.assign(new Error(`ENOSPC: canary ${profile}`), { code: 'ENOSPC' })
    }
    return handle
  }
  return { fs: { ...nodeFs, open }, state }
}

const headersOf = ({ entries }: ReadBack): unknown[] => entries.filter(({ record }) => record.type === 'header').map(({ segment, record }) => [segment, record.startedBy])

describe('window history storage', () => {
  it('writes a private recording that the command reads back with the observed times', async () => {
    const storage = await openStorage()
    await expect(stat(history)).rejects.toThrow('ENOENT')

    await storage.start('recording-enabled', observation())
    const active = await readdir(history)
    for (const line of HISTORY_LINES.slice(0, -1)) {
      const { at, elapsedMs } = JSON.parse(line)
      await storage.append(eventOf(line), observation(at, { elapsedMs }))
    }
    await storage.stop('disabled', observation('2026-12-20T10:00:11.000Z'))

    const result = await readBack()
    expect(result).toMatchObject({ code: 0, notices: [], errors: [] })
    expect(result.entries).toEqual([HEADER_LINE, BASELINE_LINE, ...HISTORY_LINES].map(line => ({ session: FIXTURE_SESSION, segment: 1, record: JSON.parse(line) })))
    expect(active).toEqual([`${FIXTURE_SESSION}-000001.active.jsonl`])
    expect(await readdir(history)).toEqual([`${FIXTURE_SESSION}-000001.jsonl`])
    expect((await stat(history)).mode & 0o777).toBe(0o700)
    expect((await stat(join(history, `${FIXTURE_SESSION}-000001.jsonl`))).mode & 0o777).toBe(0o600)
  })
  it('stores the marker, preview and UI records that later releases produce', async () => {
    const storage = await openStorage()
    await storage.start('recording-enabled', observation())
    for (const line of LATER_LINES) {
      const { at, elapsedMs } = JSON.parse(line)
      await storage.append(eventOf(line), observation(at, { elapsedMs }))
    }

    const result = await readBack()
    expect(result).toMatchObject({ code: 0, notices: [], errors: [] })
    expect(result.entries.map(({ record }) => record)).toEqual([HEADER_LINE, BASELINE_LINE, ...LATER_LINES].map(line => JSON.parse(line)))
  })

  it('starts a segment that explains itself on a new UTC day, an earlier clock and another build', async () => {
    const storage = await openStorage()
    await storage.start('app-start', observation('2026-12-20T23:59:59.999Z'))
    await storage.append(BLURRED, observation('2026-12-20T23:59:59.999Z'))
    const moved: WindowHistorySnapshot = { windows: [windows[1]], displays: 'unavailable', externalStage: 'running' }
    await storage.append(BLURRED, observation('2026-12-21T00:00:00.000Z', { snapshot: moved }))
    await storage.append(BLURRED, observation('2026-12-20T23:59:59.998Z'))
    await storage.append(BLURRED, observation('2026-12-20T23:59:59.998Z', { build: { ...build, releaseId: 8 } }))
    await storage.append(BLURRED, observation('2026-12-20T23:59:59.998Z', { build: { ...build, releaseId: 8 } }))

    const result = await readBack()

    expect(result).toMatchObject({ code: 0, notices: [], errors: [] })
    expect(headersOf(result)).toEqual([[1, 'app-start'], [2, 'new-day'], [3, 'clock-changed'], [4, 'build-changed']])
    expect(result.entries.map(({ record }) => record.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])
    expect(result.entries[4]!.record).toEqual({ type: 'baseline', seq: 5, at: '2026-12-21T00:00:00.000Z', elapsedMs: 50_401_000, ...moved })
    expect(result.entries[7]!.record).toMatchObject({ type: 'baseline', windows })
    expect(await readdir(history)).toEqual([1, 2, 3].map(segment => `${FIXTURE_SESSION}-00000${segment}.jsonl`).concat(`${FIXTURE_SESSION}-000004.active.jsonl`))
  })

  it('keeps every segment within 4 MiB and loses no record between them', async () => {
    const storage = await openStorage()
    const many = Array.from({ length: 1000 }, (_, index) => ({ ...windows[0], id: index + 1 }))
    await storage.start('app-start', observation())
    for (let count = 0; count < 20; count += 1)
      await storage.append({ type: 'marker', source: 'tray', windows: many, displays, externalStage }, observation())

    const sizes = await Promise.all((await readdir(history)).map(async name => (await stat(join(history, name))).size))
    const result = await readBack()

    expect(sizes).toHaveLength(2)
    expect(Math.max(...sizes)).toBeLessThanOrEqual(4 * 1024 * 1024)
    expect(Math.max(...sizes)).toBeGreaterThan(3.5 * 1024 * 1024)
    expect(result).toMatchObject({ code: 0, notices: [], errors: [] })
    expect(headersOf(result)).toEqual([[1, 'app-start'], [2, 'size-limit']])
    expect(result.entries.map(({ record }) => record.seq)).toEqual(Array.from({ length: 24 }, (_, index) => index + 1))
  })

  it('continues in a new segment after an interrupted append and never completes the torn line', async () => {
    const { fs, state } = failingFs(40)
    const storage = await openStorage({ fs })
    await storage.start('recording-enabled', observation())
    await storage.append(BLURRED, observation())
    state.broken = true
    const failure = await storage.append(BLURRED, observation()).catch((error: unknown) => error)
    // The disk is still full, so the attempts to start a segment leave nothing behind.
    for (let attempt = 0; attempt < 3; attempt += 1)
      await expect(storage.append(BLURRED, observation())).rejects.toMatchObject({ reason: 'write-failed' })
    const whileBroken = await readdir(history)
    state.broken = false
    const instant = { at: START, elapsedMs: 1000 }
    await storage.append({ type: 'gap', reason: 'write-failed', dropped: 4, from: instant, to: instant }, observation())

    const result = await readBack()

    expect(failure).toMatchObject({ reason: 'write-failed' })
    expect(JSON.stringify(failure, Object.getOwnPropertyNames(failure))).not.toContain('canary')
    expect(whileBroken).toEqual([`${FIXTURE_SESSION}-000001.interrupted.jsonl`])
    expect(result).toMatchObject({ code: 0, errors: [], notices: [{ code: 'interrupted-segment', segment: 1 }, { code: 'incomplete-tail', segment: 1 }] })
    expect(headersOf(result)).toEqual([[1, 'recording-enabled'], [2, 'storage-recovered']])
    // Six records and the four lost ones make ten numbers.
    expect(result.entries.map(({ record }) => record.seq)).toEqual([1, 2, 3, 4, 5, 10])
    expect(await readFile(join(history, `${FIXTURE_SESSION}-000001.interrupted.jsonl`), 'utf8')).toMatch(/\n[^\n]{40}$/)
  })

  it('recovers what an earlier session left open without changing its content', async () => {
    const crashed = 'aaaaaaaaaaaaaaaa'
    await mkdir(history)
    await chmod(history, 0o755)
    const tail = HISTORY_LINES[0]!.slice(0, 50)
    const left = await writeSegment(history, 1, [headerLine(1, { session: crashed }), BASELINE_LINE], { session: crashed, state: 'active', tail })
    const future = await writeSegment(history, 2, ['{"format":"airi-window-history","version":2,"payload":{}}'], { session: crashed })
    const before = [await readFile(left, 'utf8'), await readFile(future, 'utf8')]

    const storage = await openStorage()
    await storage.start('app-start', observation())

    const interrupted = join(history, `${crashed}-000001.interrupted.jsonl`)
    expect([await readFile(interrupted, 'utf8'), await readFile(future, 'utf8')]).toEqual(before)
    expect((await stat(history)).mode & 0o777).toBe(0o700)
    expect((await readdir(history)).sort()).toEqual([`${FIXTURE_SESSION}-000001.active.jsonl`, `${crashed}-000001.interrupted.jsonl`, `${crashed}-000002.jsonl`])
    expect(await readBack(['--session', FIXTURE_SESSION])).toMatchObject({ code: 0, notices: [], errors: [] })
    await expect(openStorage()).rejects.toThrow('already has a window history')
  })

  it('refuses a folder that leads somewhere else and leaves the other files there alone', async () => {
    const elsewhere = join(profile, 'elsewhere')
    await mkdir(elsewhere)
    await chmod(elsewhere, 0o755)
    await writeFile(join(elsewhere, 'notes.jsonl'), 'canary')
    await symlink(elsewhere, history)

    const storage = new WindowHistoryStorage(optionsOf())
    opened.push(storage)

    await expect(storage.open()).rejects.toMatchObject({ reason: 'write-failed' })
    await expect(storage.start('app-start', observation())).rejects.toMatchObject({ reason: 'write-failed' })
    await expect(storage.append(BLURRED, observation())).rejects.toThrow('not recording')
    expect(await readdir(elsewhere)).toEqual(['notes.jsonl'])
    expect((await stat(elsewhere)).mode & 0o777).toBe(0o755)
  })

  it('writes nothing of a record outside the format and keeps recording', async () => {
    const storage = await openStorage()
    await storage.start('app-start', observation())

    const invalid: WindowHistoryEvent = Object.assign({}, BLURRED, { title: 'canary-title' })
    await expect(storage.append(invalid, observation('2026-12-21T10:00:00.000Z'))).rejects.toThrow('format 1')
    for (const opening of [HEADER_LINE, BASELINE_LINE])
      await expect(storage.append(eventOf(opening), observation())).rejects.toThrow('open a segment')
    await storage.append(BLURRED, observation())
    // A marker has every field of a snapshot, and a type of its own.
    await storage.append(BLURRED, observation('2026-12-21T10:00:00.000Z', { snapshot: JSON.parse(MARKER_SEGMENT_LINES[1]!) }))

    const result = await readBack()
    expect(result).toMatchObject({ code: 0, notices: [], errors: [] })
    expect(result.entries.map(({ record }) => record.type)).toEqual(['header', 'baseline', 'window-changed', 'header', 'baseline', 'window-changed'])
  })
})

describe('window history appended in runs', () => {
  /** Stores all of `entries`, up to 16 with one call, and returns how many each call took. */
  async function appendInRuns(storage: WindowHistoryStorage, entries: WindowHistoryEntry[]): Promise<number[]> {
    const taken: number[] = []
    let [first, ...rest] = entries
    while (first) {
      const count = await storage.appendRun([first, ...rest.slice(0, 15)])
      taken.push(count);
      [first, ...rest] = [first, ...rest].slice(count)
    }
    return taken
  }

  it('leaves the same files as single appends across a day, a clock, a build and a full segment', async () => {
    const later = { ...build, releaseId: 8 }
    const instant = { at: START, elapsedMs: 1000 }
    const many = Array.from({ length: 1000 }, (_, index) => ({ ...windows[0], id: index + 1 }))
    const entries: WindowHistoryEntry[] = [
      ...['10:00:00.001', '10:00:00.002', '23:59:59.999'].map(time => ({ event: BLURRED, observation: observation(`2026-12-20T${time}Z`) })),
      ...['00:00:00.000', '00:00:00.001', '00:00:00.002'].map(time => ({ event: BLURRED, observation: observation(`2026-12-21T${time}Z`) })),
      ...['23:59:59.000', '23:59:59.001', '23:59:59.002'].map(time => ({ event: BLURRED, observation: observation(`2026-12-20T${time}Z`) })),
      ...['23:59:59.003', '23:59:59.004', '23:59:59.005'].map(time => ({ event: BLURRED, observation: observation(`2026-12-20T${time}Z`, { build: later }) })),
      { event: { type: 'gap', reason: 'queue-full', dropped: 4, from: instant, to: instant }, observation: observation('2026-12-20T23:59:59.006Z', { build: later }) },
      ...Array.from({ length: 24 }, (): WindowHistoryEntry => ({ event: { type: 'marker', source: 'tray', windows: many, displays, externalStage }, observation: observation('2026-12-20T23:59:59.007Z', { build: later }) })),
    ]
    const single = join(profile, 'single')
    const [inRuns, oneByOne] = [await openStorage(), await openStorage({ directory: single })]
    await inRuns.start('app-start', observation())
    await oneByOne.start('app-start', observation())
    const taken = await appendInRuns(inRuns, entries)
    for (const { event, observation } of entries)
      await oneByOne.append(event, observation)

    const names = (await readdir(single)).sort()
    expect((await readdir(history)).sort()).toEqual(names)
    for (const name of names)
      expect(await readFile(join(history, name), 'utf8')).toBe(await readFile(join(single, name), 'utf8'))
    expect(headersOf(await readBack())).toEqual([[1, 'app-start'], [2, 'new-day'], [3, 'clock-changed'], [4, 'build-changed'], [5, 'size-limit']])
    expect(taken.slice(0, 7)).toEqual([3, 1, 2, 1, 2, 1, 16])
  })

  it('stores what waits before a record outside the format', async () => {
    const storage = await openStorage()
    await storage.start('app-start', observation())
    const valid: WindowHistoryEntry = { event: BLURRED, observation: observation() }
    const invalid: WindowHistoryEntry = { event: Object.assign({}, BLURRED, { title: 'canary-title' }), observation: observation() }

    expect(await storage.appendRun([valid, valid, invalid, valid])).toBe(2)
    expect(await storage.appendRun([valid, { event: eventOf(BASELINE_LINE), observation: observation() }])).toBe(1)
    await expect(storage.appendRun([invalid, valid])).rejects.toThrow('format 1')
    expect((await readBack()).entries.map(({ record }) => record.seq)).toEqual([1, 2, 3, 4, 5])
  })

  const lineBytes = Buffer.byteLength(HISTORY_LINES[2]!) + 1
  it.each([
    ['nothing', 0, 0],
    ['part of the first record', 40, 0],
    ['two records', 2 * lineBytes, 2],
    ['two records and a part', 2 * lineBytes + 40, 2],
    ['all but the end of the last record', 4 * lineBytes - 1, 3],
  ])('knows what is stored when a write fails after %s', async (_, writtenBytes, stored) => {
    const { fs, state } = failingFs(writtenBytes)
    const storage = await openStorage({ fs })
    await storage.start('app-start', observation())
    const entry: WindowHistoryEntry = { event: BLURRED, observation: observation() }
    state.broken = true
    await expect(storage.appendRun([entry, entry, entry, entry])).rejects.toMatchObject({ reason: 'write-failed', stored })
    state.broken = false
    const dropped = 4 - stored
    const instant = { at: START, elapsedMs: 1000 }
    const gap: WindowHistoryEvent = { type: 'gap', reason: 'write-failed', dropped, from: instant, to: instant }
    // Without an open segment, a run starts one with its first record.
    expect(await storage.appendRun([{ event: gap, observation: observation() }, entry])).toBe(1)

    const result = await readBack()
    expect(result).toMatchObject({ code: 0, errors: [] })
    expect(headersOf(result)).toEqual([[1, 'app-start'], [2, 'storage-recovered']])
    const afterRun = 2 + stored
    expect(result.entries.map(({ record }) => record.seq)).toEqual([...Array.from({ length: afterRun }, (_, index) => index + 1), afterRun + 1, afterRun + 2, afterRun + 3 + dropped])
  })

  it('stores none of the numbers twice when the file cannot tell what a failed write left', async () => {
    const { fs, state } = failingFs(2 * lineBytes)
    const open = async (...args: Parameters<typeof nodeFs.open>): Promise<nodeFs.FileHandle> => {
      const handle = await fs.open(...args)
      const read = handle.stat.bind(handle)
      handle.stat = (async (options: { bigint: true }) => {
        if (state.broken)
          throw new Error('EIO: canary')
        return read(options)
      }) as typeof handle.stat
      return handle
    }
    const storage = await openStorage({ fs: { ...fs, open } })
    await storage.start('app-start', observation())
    const entry: WindowHistoryEntry = { event: BLURRED, observation: observation() }
    state.broken = true
    await expect(storage.appendRun([entry, entry, entry, entry])).rejects.toMatchObject({ reason: 'write-failed', stored: 0 })
    state.broken = false
    await storage.append(BLURRED, observation())

    expect((await readBack()).entries.map(({ record }) => record.seq)).toEqual([1, 2, 3, 4, 7, 8, 9])
  })
})

describe('window history whose files are replaced while it records', () => {
  const OLD = 'bbbbbbbbbbbbbbbb'
  let copy: string
  let storage: WindowHistoryStorage
  /** Runs once, before the storage hears that a file is deleted. */
  let duringDelete: (() => Promise<void>) | null

  /** Everything that a recorder could change in a folder. */
  async function stateOf(directory: string): Promise<unknown> {
    const files = (await readdir(directory)).sort().map(async (name) => {
      const path = join(directory, name)
      return { name, mode: (await stat(path)).mode, content: await readFile(path, 'utf8') }
    })
    return { mode: (await stat(directory)).mode, files: await Promise.all(files) }
  }

  /** What someone can do with the folder of a running app, for example to keep a copy. Each one leaves its files in `copy`. */
  const REPLACEMENTS = {
    'a link to the moved folder': async () => {
      await rename(history, copy)
      await symlink(copy, history)
    },
    'another folder': async () => {
      await rename(history, copy)
      await cp(copy, history, { recursive: true })
      await chmod(history, 0o755)
    },
    'another file': async () => {
      const active = `${FIXTURE_SESSION}-000001.active.jsonl`
      await mkdir(copy)
      await rename(join(history, active), join(copy, active))
      await cp(join(copy, active), join(history, active))
    },
  }
  const replacements = Object.keys(REPLACEMENTS) as (keyof typeof REPLACEMENTS)[]

  const MOMENTS = ['before an append', 'while an append makes room'] as const

  /** Changes files now, or while the next append deletes an old segment. */
  async function changeFiles(moment: typeof MOMENTS[number], change: () => Promise<void>): Promise<void> {
    if (moment === 'before an append')
      await change()
    else
      duringDelete = change
  }

  beforeEach(async () => {
    copy = join(profile, 'copy')
    await mkdir(history, { mode: 0o700 })
    const at = '2026-12-06T10:00:00.001Z'
    await writeSegment(history, 1, [headerLine(1, { session: OLD, at }), BASELINE_LINE], { session: OLD })
    duringDelete = null
    const rm: typeof nodeFs.rm = async (...args) => {
      await nodeFs.rm(...args)
      const change = duringDelete
      duringDelete = null
      await change?.()
    }
    storage = await openStorage({ fs: { ...nodeFs, rm } })
    await storage.start('app-start', observation())
    await storage.append(BLURRED, observation())
    // The old segment is due, so every operation has something to delete.
    nowMs += 1
  })

  it.each(replacements.flatMap(replacement => (['append', 'stop', 'clear', 'dispose'] as const).map(operation => [operation, replacement] as const)))('leaves everything as it is when %s finds %s', async (operation, replacement) => {
    await REPLACEMENTS[replacement]()
    const before = [await stateOf(copy), await stateOf(history)]

    const refused = { reason: 'write-failed' }
    if (operation === 'append')
      await expect(storage.append(BLURRED, observation())).rejects.toMatchObject(refused)
    else if (operation === 'stop')
      await expect(storage.stop('disabled', observation())).rejects.toMatchObject(refused)
    else if (operation === 'clear')
      await expect(storage.clear()).rejects.toMatchObject(refused)
    await storage.dispose()

    expect([await stateOf(copy), await stateOf(history)]).toEqual(before)
  })

  it.each(replacements.flatMap(replacement => MOMENTS.map(moment => [replacement, moment] as const)))('records on in the managed folder, but never behind a link, after %s %s', async (replacement, moment) => {
    let before: unknown[] = []
    await changeFiles(moment, async () => {
      await REPLACEMENTS[replacement]()
      before = [await stateOf(copy), await stateOf(history)]
    })
    await expect(storage.append(BLURRED, observation())).rejects.toMatchObject({ reason: 'write-failed' })
    expect([await stateOf(copy), await stateOf(history)]).toEqual(before)

    const next = storage.append(BLURRED, observation())
    if (replacement === 'a link to the moved folder') {
      await expect(next).rejects.toMatchObject({ reason: 'write-failed' })
    }
    else {
      await next
      expect(headersOf(await readBack())).toEqual([[1, 'app-start'], [2, 'storage-recovered']])
    }
    expect(await stateOf(copy)).toEqual(before[0])
  })

  it.each(MOMENTS)('loses nothing when its open segment or the whole folder is moved away %s', async (moment) => {
    const active = `${FIXTURE_SESSION}-000001.active.jsonl`
    const types = ['header', 'baseline', 'window-changed']
    await mkdir(copy)
    let before: unknown
    await changeFiles(moment, async () => {
      await rename(join(history, active), join(copy, active))
      before = await stateOf(copy)
    })
    await storage.append(BLURRED, observation())
    const afterFile = await readBack()
    expect(headersOf(afterFile)).toEqual([[2, 'storage-recovered']])
    expect(afterFile.entries.map(({ record }) => record.type)).toEqual(types)

    await writeSegment(history, 2, [headerLine(2, { session: OLD, at: '2026-12-06T10:00:00.001Z' }), BASELINE_LINE], { session: OLD })
    await changeFiles(moment, () => rename(history, join(profile, 'moved')))
    await storage.append(BLURRED, observation())
    const afterFolder = await readBack()
    expect(headersOf(afterFolder)).toEqual([[3, 'storage-recovered']])
    expect(afterFolder.entries.map(({ record }) => record.type)).toEqual(types)
    await rename(history, join(profile, 'moved-again'))
    await storage.clear()

    expect(await stateOf(copy)).toEqual(before)
    expect((await readdir(profile)).sort()).toEqual(['copy', 'moved', 'moved-again'])
  })

  it.each(MOMENTS)('never adds to an open segment whose length changed in place %s', async (moment) => {
    const active = join(history, `${FIXTURE_SESSION}-000001.active.jsonl`)
    // An earlier copy, cut off within its last line, that is written over the same file.
    const restored = `${HEADER_LINE}\n${BASELINE_LINE}\n${HISTORY_LINES[2]!.slice(0, 40)}`
    await changeFiles(moment, () => writeFile(active, restored))

    await storage.append(BLURRED, observation())

    const result = await readBack()
    expect(result.entries.filter(({ record }) => record.type === 'window-changed')).toMatchObject([{ segment: 2, record: { seq: 6 } }])
    expect(await readFile(join(history, `${FIXTURE_SESSION}-000001.interrupted.jsonl`), 'utf8')).toBe(restored)
    expect(result).toMatchObject({ code: 0, errors: [], notices: [{ code: 'interrupted-segment', segment: 1 }, { code: 'incomplete-tail', segment: 1 }] })
    expect(headersOf(result)).toEqual([[1, 'recording-enabled'], [2, 'storage-recovered']])
  })
})

describe('window history limits', () => {
  const MIB = 1024 * 1024
  const OLD = 'bbbbbbbbbbbbbbbb'

  /** A finished segment of an earlier session, made `bytes` long without using the space. */
  async function seed(segment: number, at: string, { bytes, lines = [BASELINE_LINE.replace('2026-12-20T10:00:00.000Z', at)], startedBy }: { bytes?: number, lines?: string[], startedBy?: string } = {}): Promise<string> {
    const path = await writeSegment(history, segment, [headerLine(segment, { session: OLD, at, ...(startedBy && { startedBy }) }), ...lines], { session: OLD })
    if (bytes !== undefined)
      await truncate(path, bytes)
    return path
  }

  const segmentsLeft = async (session = OLD): Promise<number[]> => (await readdir(history)).filter(name => name.startsWith(session)).map(name => Number(name.slice(17, 23))).sort()

  /** The real file system, on which nothing can be deleted while `broken` is set. */
  function undeletableFs(): { fs: WindowHistoryFs, state: { broken: boolean } } {
    const state = { broken: true }
    const rm: typeof nodeFs.rm = async (...args) => {
      if (state.broken)
        throw Object.assign(new Error('EPERM: canary'), { code: 'EPERM' })
      await nodeFs.rm(...args)
    }
    return { fs: { ...nodeFs, rm }, state }
  }

  beforeEach(() => mkdir(history, { mode: 0o700 }))

  it('deletes whole segments when their oldest record is 14 days old, at app start and while recording is off', async () => {
    await seed(1, '2026-12-06T09:59:59.999Z')
    await seed(2, '2026-12-06T10:00:00.000Z', { startedBy: 'marker', lines: [MARKER_SEGMENT_LINES[1]!.replace('2026-12-20T10:00:00.000Z', '2026-12-06T10:00:00.000Z')] })
    await seed(3, '2026-12-06T10:00:00.001Z', { startedBy: 'marker', lines: [MARKER_SEGMENT_LINES[1]!.replace('2026-12-20T10:00:00.000Z', '2026-12-06T10:00:00.001Z')] })
    // The last record is recent, but the first one is what counts.
    await seed(4, '2026-12-06T12:00:00.000Z', { lines: [BASELINE_LINE] })

    await openStorage()
    expect(await segmentsLeft()).toEqual([3, 4])
    expect((await readBack()).entries.map(({ segment }) => segment)).toEqual([3, 3, 4, 4])

    await vi.waitFor(async () => {
      passTime('2026-12-20T11:59:59.999Z')
      expect(await segmentsLeft()).toEqual([4])
    })
    await vi.waitFor(async () => {
      passTime('2026-12-20T12:00:00.000Z')
      expect(await segmentsLeft()).toEqual([])
    })
    expect(failures).toEqual([])
  })

  it('ages a segment without a readable header by its file', async () => {
    const paths = await Promise.all([
      writeSegment(history, 1, ['{"format":"airi-window-history","version":2,"payload":{}}'], { session: OLD }),
      writeSegment(history, 2, [], { session: OLD, tail: HEADER_LINE.slice(0, 30), state: 'interrupted' }),
      writeSegment(history, 3, ['{"format":"airi-window-history","version":2,"payload":{}}'], { session: OLD }),
    ])
    await utimes(paths[0]!, new Date(START), new Date('2026-12-06T10:00:00.000Z'))
    await utimes(paths[1]!, new Date(START), new Date('2026-12-06T10:00:00.000Z'))
    await utimes(paths[2]!, new Date(START), new Date('2026-12-06T10:00:00.001Z'))

    await openStorage()

    expect(await segmentsLeft()).toEqual([3])
  })

  it('reads at most the length of one record to find the age of a segment', async () => {
    let readBytes = 0
    const open = async (...args: Parameters<typeof nodeFs.open>): Promise<nodeFs.FileHandle> => {
      const handle = await nodeFs.open(...args)
      const read = handle.read.bind(handle)
      Object.assign(handle, { read: async (buffer: Buffer, offset: number, length: number, position: number | null) => {
        const result = await read(buffer, offset, length, position)
        readBytes += result.bytesRead
        return result
      } })
      return handle
    }
    // A damaged or restored file can have no newline at all.
    const path = await writeSegment(history, 1, [], { session: OLD, tail: HEADER_LINE.slice(0, 30) })
    await truncate(path, 50 * MIB)
    await utimes(path, new Date(START), new Date('2026-12-06T10:00:00.000Z'))

    await openStorage({ fs: { ...nodeFs, open } })

    expect(await segmentsLeft()).toEqual([])
    expect(readBytes).toBeLessThanOrEqual(MIB + 1)
  })

  it('deletes expired segments before an append when the clock jumps ahead of the timer', async () => {
    await seed(1, '2026-12-07T10:00:00.000Z')
    const storage = await openStorage()
    await storage.start('app-start', observation())
    nowMs = Date.parse('2026-12-21T10:00:00.000Z')

    await storage.append(BLURRED, observation('2026-12-20T10:00:00.000Z'))

    expect(await segmentsLeft()).toEqual([])
    expect(await readBack()).toMatchObject({ code: 0, errors: [], notices: [] })

    // The open segment is due now, but a record of the same day that waited since then is not.
    nowMs = Date.parse('2027-01-03T10:00:00.000Z')
    await storage.append(BLURRED, observation('2026-12-20T10:00:01.000Z'))
    const kept = await readBack()
    expect(headersOf(kept)).toEqual([[2, 'new-day']])
    expect(kept.entries.at(-1)?.record).toMatchObject({ type: 'window-changed', at: '2026-12-20T10:00:01.000Z' })
    expect(await segmentsLeft(FIXTURE_SESSION)).toEqual([2])

    const outdated = { reason: 'storage-limit', outdated: true }
    await expect(storage.append(BLURRED, observation('2026-12-20T10:00:00.000Z'))).rejects.toMatchObject(outdated)
    expect((await readBack()).entries).toEqual(kept.entries)
    await expect(storage.start('recording-enabled', observation('2026-12-20T10:00:00.000Z'))).rejects.toMatchObject(outdated)
    expect((await readBack()).entries).toEqual(kept.entries)
  })

  it('stores no expired record when the clock jumps while it makes room or opens a file', async () => {
    let jumpTo: string | null = null
    const jump = (): void => {
      if (jumpTo)
        nowMs = Date.parse(jumpTo)
      jumpTo = null
    }
    const open = async (...args: Parameters<typeof nodeFs.open>): Promise<nodeFs.FileHandle> => {
      const handle = await nodeFs.open(...args)
      if (args[1] === 'ax')
        jump()
      return handle
    }
    const rm: typeof nodeFs.rm = async (...args) => {
      await nodeFs.rm(...args)
      jump()
    }
    await seed(1, '2026-12-06T10:00:00.001Z')
    const storage = await openStorage({ fs: { ...nodeFs, open, rm } })
    await storage.start('app-start', observation())

    // The old segment is due, so the append deletes it first. Meanwhile the open segment expires, but not the record.
    nowMs += 1
    jumpTo = '2027-01-03T10:00:00.000Z'
    await storage.append(BLURRED, observation('2026-12-20T10:00:01.000Z'))
    expect(headersOf(await readBack())).toEqual([[2, 'new-day']])

    // Now the record expires as well.
    const outdated = { reason: 'storage-limit', outdated: true }
    const active = join(history, `${FIXTURE_SESSION}-000002.active.jsonl`)
    const before = await readFile(active, 'utf8')
    await seed(2, '2026-12-20T09:00:00.000Z')
    jumpTo = '2027-01-03T10:00:02.000Z'
    await expect(storage.append(BLURRED, observation('2026-12-20T10:00:02.000Z'))).rejects.toMatchObject(outdated)
    expect(await readFile(active, 'utf8')).toBe(before)

    // A new segment waits for more file operations. Its empty file goes too.
    await storage.append(BLURRED, observation('2027-01-03T10:00:02.000Z'))
    jumpTo = '2027-01-18T10:00:00.000Z'
    await expect(storage.append(BLURRED, observation('2027-01-04T10:00:00.000Z'))).rejects.toMatchObject(outdated)
    expect(await readdir(history)).toEqual([`${FIXTURE_SESSION}-000003.jsonl`])

    await storage.append(BLURRED, observation('2027-01-18T10:00:00.000Z'))
    expect(headersOf(await readBack())).toEqual([[4, 'storage-recovered']])
    expect(await segmentsLeft(FIXTURE_SESSION)).toEqual([4])
  })

  it('replaces an open segment that expires while no window changes', async () => {
    const storage = await openStorage()
    await storage.start('app-start', observation())

    await vi.waitFor(async () => {
      passTime('2027-01-03T10:00:00.000Z')
      expect(await segmentsLeft(FIXTURE_SESSION)).toEqual([2])
    })
    await storage.append(BLURRED, observation('2027-01-03T10:00:01.000Z'))

    const result = await readBack()
    expect(result).toMatchObject({ code: 0, errors: [], notices: [{ code: 'missing-segments', first: 1, last: 1 }] })
    expect(headersOf(result)).toEqual([[2, 'new-day']])
    expect(result.entries.map(({ record }) => [record.seq, record.at])).toEqual([[3, '2027-01-03T10:00:00.000Z'], [4, '2027-01-03T10:00:00.000Z'], [5, '2027-01-03T10:00:01.000Z']])
  })

  it('makes room before a write would pass 256 MiB, counts the open segment and deletes the oldest first', async () => {
    const storage = await openStorage()
    await storage.start('app-start', observation())
    const activeBytes = (await stat(join(history, `${FIXTURE_SESSION}-000001.active.jsonl`))).size
    const eventBytes = Buffer.byteLength(HISTORY_LINES[2]!) + 1
    await storage.dispose()
    await rm(join(history, `${FIXTURE_SESSION}-000001.interrupted.jsonl`))
    // The names are in another order than the times. Together with the open segment and one record they fill the limit.
    await seed(1, '2026-12-19T12:00:00.000Z', { bytes: 100 * MIB })
    await seed(2, '2026-12-18T12:00:00.000Z', { bytes: 100 * MIB })
    await seed(3, '2026-12-19T18:00:00.000Z', { bytes: 56 * MIB - activeBytes - eventBytes })
    await writeFile(join(history, 'notes.txt'), 'kept')
    await writeFile(join(profile, `${OLD}-000009.jsonl`), 'kept')

    const second = await openStorage()
    await second.start('app-start', observation())
    await second.append(BLURRED, observation())
    expect(await segmentsLeft()).toEqual([1, 2, 3])
    await second.append(BLURRED, observation())

    expect(await segmentsLeft()).toEqual([1, 3])
    expect(await readFile(join(history, 'notes.txt'), 'utf8')).toBe('kept')
    expect(await readFile(join(profile, `${OLD}-000009.jsonl`), 'utf8')).toBe('kept')
    expect((await readBack(['--session', FIXTURE_SESSION])).entries.map(({ record }) => record.seq)).toEqual([1, 2, 3, 4])
  })

  it('makes room for a marker while recording is off, and gives it up as the oldest segment', async () => {
    await seed(1, '2026-12-18T12:00:00.000Z', { bytes: 100 * MIB })
    await seed(2, '2026-12-19T12:00:00.000Z', { bytes: 156 * MIB })
    const storage = await openStorage()
    await storage.mark('developers', observation())
    expect(await segmentsLeft()).toEqual([2])
    expect(await readdir(history)).toContain(`${FIXTURE_SESSION}-000001.jsonl`)

    await seed(3, '2026-12-20T11:00:00.000Z', { bytes: 100 * MIB })
    await seed(4, '2026-12-20T12:00:00.000Z', { bytes: 156 * MIB })
    await storage.mark('tray', observation('2026-12-20T13:00:00.000Z'))
    expect(await segmentsLeft()).toEqual([4])
    expect(await segmentsLeft(FIXTURE_SESSION)).toEqual([2])
  })

  it('leaves no marker that it reported as failed when the segment cannot be completed', async () => {
    const storage = await openStorage({ fs: { ...nodeFs, rename: () => Promise.reject(new Error('EIO: canary')) } })
    await expect(storage.mark('tray', observation())).rejects.toMatchObject({ reason: 'write-failed' })
    expect(await readdir(history)).toEqual([])
  })

  it('gives up its own older segment before newer ones after the clock moved back', async () => {
    const storage = await openStorage()
    await storage.start('app-start', observation())
    const activeBytes = (await stat(join(history, `${FIXTURE_SESSION}-000001.active.jsonl`))).size
    const eventBytes = Buffer.byteLength(HISTORY_LINES[2]!) + 1
    const newer = await seed(1, '2026-12-20T11:00:00.000Z', { bytes: 100 * MIB })
    await seed(2, '2026-12-20T12:00:00.000Z', { bytes: 156 * MIB - activeBytes - eventBytes - 50 })
    // This one still fits, and the next one does not.
    await storage.append(BLURRED, observation())
    await storage.append(BLURRED, observation('2026-12-20T10:00:01.000Z'))

    expect(await segmentsLeft()).toEqual([1, 2])
    const kept = await readBack(['--session', FIXTURE_SESSION])
    expect(headersOf(kept)).toEqual([[2, 'size-limit']])
    expect(kept.entries.map(({ record }) => record.type)).toEqual(['header', 'baseline', 'window-changed'])

    // Now even the room of the open segment is not enough. The limit holds, and the newer evidence stays.
    await truncate(newer, 100 * MIB + activeBytes)
    await expect(storage.append(BLURRED, observation('2026-12-20T10:00:02.000Z'))).rejects.toMatchObject({ reason: 'storage-limit', outdated: true })
    expect(await segmentsLeft()).toEqual([1, 2])
    const sizes = await Promise.all((await readdir(history)).map(async name => (await stat(join(history, name))).size))
    expect(sizes.reduce((sum, size) => sum + size, 0)).toBeLessThanOrEqual(256 * MIB)

    // Once the clock is past them, the oldest one makes room again.
    await storage.append(BLURRED, observation('2026-12-20T11:00:00.001Z'))
    expect(await segmentsLeft()).toEqual([2])
  })

  it('keeps the limit on its timer although its own segment is the oldest', async () => {
    const storage = await openStorage()
    await storage.start('app-start', observation())
    await seed(1, '2026-12-20T10:30:00.000Z', { bytes: 256 * MIB })

    await vi.waitFor(async () => {
      passTime('2026-12-20T11:00:00.000Z')
      expect(headersOf(await readBack(['--session', FIXTURE_SESSION]))).toEqual([[2, 'size-limit']])
    })

    expect(await segmentsLeft()).toEqual([])
    expect(failures).toEqual([])
  })

  it('counts segments that are put back while it records, and reads each header once', async () => {
    const headerReads: string[] = []
    const open = async (...args: Parameters<typeof nodeFs.open>): Promise<nodeFs.FileHandle> => {
      if (typeof args[1] === 'number')
        headerReads.push(String(args[0]))
      return nodeFs.open(...args)
    }
    await seed(1, '2026-12-19T12:00:00.000Z', { bytes: 100 * MIB })
    const storage = await openStorage({ fs: { ...nodeFs, open } })
    await storage.start('app-start', observation())

    const restored = await seed(2, '2026-12-18T12:00:00.000Z', { bytes: 100 * MIB })
    await storage.append(BLURRED, observation())
    expect(await segmentsLeft()).toEqual([1, 2])
    headerReads.length = 0
    await storage.append(BLURRED, observation())
    expect(headerReads).toEqual([])

    // A copy that is still being made grows without a change to the folder.
    await truncate(restored, 156 * MIB)
    await storage.append(BLURRED, observation())
    expect(await segmentsLeft()).toEqual([1])
    await seed(3, '2026-12-06T09:00:00.000Z')
    await storage.append(BLURRED, observation())
    expect(await segmentsLeft()).toEqual([1])

    // The open segment is also counted with the length that it has now.
    const active = join(history, `${FIXTURE_SESSION}-000001.active.jsonl`)
    await truncate(active, 156 * MIB)
    headerReads.length = 0
    await storage.append(BLURRED, observation())
    expect(headerReads).toContain(active)
    expect(headerReads.filter(path => !path.includes(`${FIXTURE_SESSION}-000001`))).toEqual([])
    expect(await segmentsLeft()).toEqual([])
    expect(await segmentsLeft(FIXTURE_SESSION)).toEqual([1, 2])
    headerReads.length = 0
    await storage.append(BLURRED, observation())
    expect(headerReads).toEqual([])
  })

  it('writes nothing while a limit cannot be enforced, and goes on when it can', async () => {
    const { fs, state } = undeletableFs()
    await seed(1, '2026-12-06T10:00:00.001Z')
    const storage = await openStorage({ fs })
    await storage.start('app-start', observation())
    await storage.append(BLURRED, observation())
    const active = join(history, `${FIXTURE_SESSION}-000001.active.jsonl`)
    const { size } = await stat(active)

    nowMs += 1
    await expect(storage.append(BLURRED, observation())).rejects.toMatchObject({ reason: 'storage-limit' })
    await expect(storage.append(BLURRED, observation('2026-12-21T10:00:00.000Z'))).rejects.toMatchObject({ reason: 'storage-limit' })
    expect((await stat(join(history, `${FIXTURE_SESSION}-000001.jsonl`))).size).toBe(size)
    await vi.waitFor(() => {
      passTime('2026-12-20T11:00:00.001Z')
      expect(failures).toMatchObject([{ reason: 'storage-limit' }])
    })

    state.broken = false
    await storage.append(BLURRED, observation())
    expect(await segmentsLeft()).toEqual([])
    expect(headersOf(await readBack())).toEqual([[1, 'app-start'], [2, 'storage-recovered']])
  })

  it('ends a run before the record that an older segment has to go for', async () => {
    const { fs, state } = undeletableFs()
    const storage = await openStorage({ fs })
    await storage.start('app-start', observation())
    const activeBytes = (await stat(join(history, `${FIXTURE_SESSION}-000001.active.jsonl`))).size
    const eventBytes = Buffer.byteLength(HISTORY_LINES[2]!) + 1
    await seed(1, '2026-12-19T12:00:00.000Z', { bytes: 100 * MIB })
    await seed(2, '2026-12-19T13:00:00.000Z', { bytes: 156 * MIB - activeBytes - 2 * eventBytes })
    const entry: WindowHistoryEntry = { event: BLURRED, observation: observation() }

    expect(await storage.appendRun([entry, entry, entry, entry])).toBe(2)
    expect(await segmentsLeft()).toEqual([1, 2])
    await expect(storage.appendRun([entry, entry])).rejects.toMatchObject({ reason: 'storage-limit', stored: 0 })
    state.broken = false
    expect(await storage.appendRun([entry, entry])).toBe(1)
    expect(await segmentsLeft()).toEqual([2])
    expect(await storage.appendRun([entry, entry])).toBe(2)
    expect((await readBack(['--session', FIXTURE_SESSION])).entries.map(({ record }) => record.seq)).toEqual([1, 2, 3, 4, 5, 6, 7])
  })

  it('refuses to start when the room for a segment cannot be made', async () => {
    const { fs } = undeletableFs()
    await seed(1, '2026-12-19T12:00:00.000Z', { bytes: 256 * MIB })
    const storage = await openStorage({ fs })

    await expect(storage.start('recording-enabled', observation())).rejects.toMatchObject({ reason: 'storage-limit' })
    await expect(storage.append(BLURRED, observation())).rejects.toThrow('not recording')
    expect(await segmentsLeft(FIXTURE_SESSION)).toEqual([])
  })
})

describe('window history clear', () => {
  it('deletes every segment and continues the numbers in a fresh one while recording', async () => {
    const storage = await openStorage()
    await storage.start('app-start', observation())
    await storage.append(BLURRED, observation('2026-12-21T10:00:00.000Z'))
    await writeSegment(history, 1, MARKER_SEGMENT_LINES, { session: 'cccccccccccccccc' })
    await writeFile(join(history, 'notes.txt'), 'kept')
    nowMs = Date.parse('2026-12-21T10:00:01.000Z')

    await storage.clear()
    await storage.start('history-cleared', observation('2026-12-21T10:00:01.000Z'))
    await storage.append(BLURRED, observation('2026-12-21T10:00:02.000Z'))

    const result = await readBack()
    expect(headersOf(result)).toEqual([[3, 'history-cleared']])
    expect(result.entries.map(({ record }) => record.seq)).toEqual([6, 7, 8])
    expect((await readdir(history)).sort()).toEqual([`${FIXTURE_SESSION}-000003.active.jsonl`, 'notes.txt'])

    await storage.clear()
    expect(await readdir(history)).toEqual(['notes.txt'])
    await expect(storage.append(BLURRED, observation())).rejects.toThrow('not recording')
    await storage.start('recording-enabled', observation('2026-12-21T10:00:03.000Z'))
    expect(headersOf(await readBack())).toEqual([[4, 'recording-enabled']])
  })

  it('deletes what it can, reports the rest and does not record over it', async () => {
    const storage = await openStorage({ fs: { ...nodeFs, rm: async (path, options) => {
      if (String(path).includes('-000001'))
        throw new Error('EPERM: canary')
      await nodeFs.rm(path, options)
    } } })
    await storage.start('app-start', observation())
    await storage.append(BLURRED, observation('2026-12-21T10:00:00.000Z'))

    await expect(storage.clear()).rejects.toMatchObject({ reason: 'write-failed' })

    expect(await readdir(history)).toEqual([`${FIXTURE_SESSION}-000001.jsonl`])
    await expect(storage.append(BLURRED, observation())).rejects.toThrow('not recording')
  })
})
