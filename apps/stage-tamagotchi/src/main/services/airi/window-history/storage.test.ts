import type { WindowHistoryFs } from './directory'
import type { WindowHistoryEvent, WindowHistoryObservation, WindowHistorySnapshot, WindowHistoryStorageOptions } from './storage'

import { mkdir, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import * as nodeFs from 'node:fs/promises'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { BASELINE_LINE, FIXTURE_SESSION, HEADER_LINE, HISTORY_LINES } from '../../../../shared/window-history/recording.fixtures'
import { headerLine, runCommand, temporaryDirectory, writeSegment } from '../../../diagnostics/command.test-helper'
import { WindowHistoryStorage } from './storage'

const { build, os, displayBackend, stageMode } = JSON.parse(HEADER_LINE)
const { windows, displays, externalStage } = JSON.parse(BASELINE_LINE)
const START = '2026-12-20T10:00:00.000Z'

let profile: string
let history: string
let nowMs: number
const opened: WindowHistoryStorage[] = []

beforeEach(async () => {
  profile = await temporaryDirectory()
  history = join(profile, 'window-history')
  nowMs = Date.parse(START)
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

async function openStorage(options: Partial<WindowHistoryStorageOptions> = {}): Promise<WindowHistoryStorage> {
  const storage = new WindowHistoryStorage({
    directory: history,
    session: { id: FIXTURE_SESSION, os, displayBackend, stageMode },
    ...options,
  })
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
    expect(result).toMatchObject({ code: 0, errors: [], notices: [{ code: 'incomplete-tail', segment: 1 }] })
    expect(headersOf(result)).toEqual([[1, 'recording-enabled'], [2, 'storage-recovered']])
    // Six records and the four lost ones make ten numbers.
    expect(result.entries.map(({ record }) => record.seq)).toEqual([1, 2, 3, 4, 5, 10])
    expect(await readFile(join(history, `${FIXTURE_SESSION}-000001.interrupted.jsonl`), 'utf8')).toMatch(/\n[^\n]{40}$/)
  })

  it('recovers what an earlier session left open without changing its content', async () => {
    const crashed = 'aaaaaaaaaaaaaaaa'
    await mkdir(history, { mode: 0o755 })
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
  })

  it('refuses a folder that leads somewhere else and leaves the other files there alone', async () => {
    const elsewhere = join(profile, 'elsewhere')
    await mkdir(elsewhere, { mode: 0o755 })
    await writeFile(join(elsewhere, 'notes.jsonl'), 'canary')
    await symlink(elsewhere, history)

    const storage = new WindowHistoryStorage({ directory: history, session: { id: FIXTURE_SESSION, os, displayBackend, stageMode } })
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
    await storage.append(BLURRED, observation())

    const result = await readBack()
    expect(result).toMatchObject({ code: 0, notices: [], errors: [] })
    expect(result.entries.map(({ record }) => record.type)).toEqual(['header', 'baseline', 'window-changed'])
  })
})
