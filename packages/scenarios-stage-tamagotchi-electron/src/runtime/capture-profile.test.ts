import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { afterEach, beforeEach, expect, it } from 'vitest'

import { ensureCaptureProfile } from './capture-profile'

let tempDir: string

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'capture-profile-'))
})
afterEach(() => {
  rmSync(tempDir, { recursive: true })
})

it.each([undefined, '', ' '])('gives each capture an empty profile of its own when the path is %j', (path) => {
  const first = { APP_USER_DATA_PATH: path }
  const second = { APP_USER_DATA_PATH: path }
  ensureCaptureProfile(first, tempDir)
  ensureCaptureProfile(second, tempDir)

  expect(dirname(first.APP_USER_DATA_PATH ?? '')).toBe(tempDir)
  expect(readdirSync(first.APP_USER_DATA_PATH ?? '')).toEqual([])
  expect(second.APP_USER_DATA_PATH).not.toBe(first.APP_USER_DATA_PATH)
})

it('keeps a profile that the caller chose', () => {
  const environment = { APP_USER_DATA_PATH: '/home/user/capture' }
  ensureCaptureProfile(environment, tempDir)

  expect(environment.APP_USER_DATA_PATH).toBe('/home/user/capture')
  expect(readdirSync(tempDir)).toEqual([])
})
