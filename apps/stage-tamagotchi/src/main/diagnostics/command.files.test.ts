import { rename, rm, utimes } from 'node:fs/promises'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { BASELINE_LINE, FIXTURE_SESSION, HEADER_LINE } from '../../shared/window-history/recording.fixtures'
import { headerLine, runCommand, temporaryDirectory, writeSegment } from './command.test-helper'

const calls = vi.hoisted(() => ({
  listings: 0,
  beforeOpen: undefined as ((path: string) => Promise<void>) | undefined,
}))

// The real files, with a count of the directory scans and a moment just before each open.
vi.mock('node:fs/promises', async (importOriginal) => {
  const files = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...files,
    open: async (...args: Parameters<typeof files.open>) => {
      await calls.beforeOpen?.(String(args[0]))
      return files.open(...args)
    },
    readdir: (...args: Parameters<typeof files.readdir>) => {
      calls.listings += 1
      return files.readdir(...args)
    },
  }
})

let directory: string

beforeEach(async () => {
  directory = await temporaryDirectory()
  calls.listings = 0
  calls.beforeOpen = undefined
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

it('scans the folder of a copy again only for a session that does not end with a quit, however many gaps it has', async () => {
  const sessions = [FIXTURE_SESSION, 'aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb']
  const quit = '{"type":"recording-stopped","seq":3,"at":"2026-12-20T10:00:01.000Z","elapsedMs":2000,"reason":"app-quit"}'
  for (const session of sessions) {
    for (const segment of [2, 4, 6])
      await writeSegment(directory, segment, [headerLine(segment, { session }), BASELINE_LINE, ...segment === 6 && session !== FIXTURE_SESSION ? [quit] : []], { session })
  }

  const { code, stdout } = await runCommand(['history', '--recording', directory, '--json'])

  expect(code).toBe(0)
  const output = JSON.parse(stdout)
  expect(output.entries).toHaveLength(20)
  expect(output.notices).toEqual(sessions.flatMap(session => [1, 3, 5].map(segment => ({ code: 'missing-segments', session, first: segment, last: segment }))))
  expect(calls.listings).toBe(2)
})

it('finds an active segment that recovery renames while the command looks for it', async () => {
  const active = await writeSegment(directory, 1, [HEADER_LINE, BASELINE_LINE], { state: 'active' })
  let renamed = false
  // The first open orders the sessions, so the rename falls into the read itself only when the name is tried again.
  let attempts = 0
  calls.beforeOpen = async (path) => {
    if (path !== active || renamed || (attempts += 1) < 2)
      return
    renamed = true
    await rename(active, active.replace('.active.', '.interrupted.'))
  }

  const { code, stdout } = await runCommand(['history', '--recording', directory, '--json'])

  expect(renamed).toBe(true)
  expect(code).toBe(0)
  const output = JSON.parse(stdout)
  expect(output.entries).toHaveLength(2)
  expect(output.notices).toEqual([{ code: 'interrupted-segment', session: FIXTURE_SESSION, segment: 1 }])
})

it.each([
  { arrives: 'the next segment', segment: 2, notices: [] },
  { arrives: 'a segment that a clear left behind a gap', segment: 3, notices: [{ code: 'missing-segments', session: FIXTURE_SESSION, first: 2, last: 2 }] },
])('reads $arrives when it comes after the look for the next one and the folder time stays the same', async ({ segment, notices }) => {
  // A file system with coarse times gives two changes in one tick the same time.
  const folderTime = new Date('2026-12-20T10:00:00.000Z')
  await writeSegment(directory, 1, [HEADER_LINE, BASELINE_LINE])
  await utimes(directory, folderTime, folderTime)
  let missed = false
  let arrived = false
  calls.beforeOpen = async (path) => {
    if (missed && !arrived) {
      arrived = true
      await writeSegment(directory, segment, [headerLine(segment), BASELINE_LINE], { state: 'active' })
      await utimes(directory, folderTime, folderTime)
    }
    missed ||= path.endsWith('-000002.active.jsonl')
  }

  const { code, stdout } = await runCommand(['history', '--recording', directory, '--json'])

  expect(arrived).toBe(true)
  expect(code).toBe(0)
  const output = JSON.parse(stdout)
  expect(output.entries.map((entry: { segment: number }) => entry.segment)).toEqual([1, 1, segment, segment])
  expect(output.notices).toEqual(notices)
})
