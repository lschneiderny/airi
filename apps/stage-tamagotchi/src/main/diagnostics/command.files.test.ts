import { rm } from 'node:fs/promises'

import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { BASELINE_LINE, FIXTURE_SESSION } from '../../shared/window-history/recording.fixtures'
import { headerLine, runCommand, temporaryDirectory, writeSegment } from './command.test-helper'

const calls = vi.hoisted(() => ({ listings: 0 }))

// The real files, with a count of the directory scans.
vi.mock('node:fs/promises', async (importOriginal) => {
  const files = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...files,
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
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

it('scans the folder of a copy once, however many sessions and gaps it has', async () => {
  const sessions = [FIXTURE_SESSION, 'aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb']
  for (const session of sessions) {
    for (const segment of [2, 4, 6])
      await writeSegment(directory, segment, [headerLine(segment, { session }), BASELINE_LINE], { session })
  }

  const { code, stdout } = await runCommand(['history', '--recording', directory, '--json'])

  expect(code).toBe(0)
  const output = JSON.parse(stdout)
  expect(output.entries).toHaveLength(18)
  expect(output.notices).toEqual(sessions.flatMap(session => [1, 3, 5].map(segment => ({ code: 'missing-segments', session, first: segment, last: segment }))))
  expect(calls.listings).toBe(1)
})
