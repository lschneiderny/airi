import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { setGlobalHookPostLog, useLogg } from '@guiiai/logg'
import { app } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { FileLog, LOG_RETENTION_MS, pruneExpiredLogs } from './file-logger'

vi.mock('electron', async () => (await import('../libs/electron/testing/electron-host')).createElectronHost())

describe('pruneExpiredLogs', () => {
  const nowMs = Date.UTC(2026, 10, 15)
  let logsDir: string

  async function writeAged(name: string, ageMs: number) {
    const path = join(logsDir, name)
    await writeFile(path, 'log')
    const writtenAt = new Date(nowMs - ageMs)
    await utimes(path, writtenAt, writtenAt)
  }

  beforeEach(async () => {
    logsDir = await mkdtemp(join(tmpdir(), 'airi-logs-'))
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await rm(logsDir, { recursive: true, force: true })
  })

  it('removes session logs past the retention and keeps recent ones and files it does not own', async () => {
    await writeAged('airi-tamagotchi-1.log', LOG_RETENTION_MS + 60_000)
    await writeAged('airi-tamagotchi-2.log', LOG_RETENTION_MS - 60_000)
    await writeAged('notes.txt', LOG_RETENTION_MS + 60_000)

    await pruneExpiredLogs(logsDir, nowMs)

    expect((await readdir(logsDir)).sort()).toEqual(['airi-tamagotchi-2.log', 'notes.txt'])
  })

  it('resolves when the folder cannot be listed, so the session log still opens', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})

    await expect(pruneExpiredLogs(join(logsDir, 'missing'), nowMs)).resolves.toBeUndefined()
  })
})

describe('fileLog', () => {
  let userData: string
  let errors: string[]
  const log = useLogg('file-log-test').useGlobalConfig()

  beforeEach(async () => {
    userData = await mkdtemp(join(tmpdir(), 'airi-file-log-'))
    vi.mocked(app.getPath).mockImplementation(() => userData)
    errors = []
    for (const method of ['debug', 'log', 'info', 'warn'] as const)
      vi.spyOn(console, method).mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation((...args) => errors.push(args.join(' ')))
  })

  afterEach(async () => {
    setGlobalHookPostLog(undefined)
    vi.restoreAllMocks()
    await rm(userData, { recursive: true, force: true })
  })

  it('writes each entry from start until close, and none while the file closes', async () => {
    const fileLog = new FileLog()
    log.log('before start')
    await fileLog.start()
    const append = vi.spyOn(fileLog.handle, 'appendLog')
    log.log('session entry')
    await append.mock.results[0].value

    const closed = fileLog.close()
    log.log('while closing')
    await closed
    log.log('after close')

    const text = await readFile(fileLog.handle.logFilePath ?? '', 'utf8')
    expect(text).toContain('session entry')
    expect(text).not.toMatch(/before start|while closing|after close/)
    expect(append).toHaveBeenCalledOnce()
    expect(errors).toEqual([])
  })

  it('drops entries when no log file could be opened', async () => {
    await writeFile(join(userData, 'logs'), 'a file where the folder belongs')
    const fileLog = new FileLog()
    await fileLog.start()
    const append = vi.spyOn(fileLog.handle, 'appendLog')
    log.log('session entry')

    expect(fileLog.handle.logFilePath).toBeNull()
    expect(append).not.toHaveBeenCalled()
    await expect(fileLog.close()).resolves.toBeUndefined()
  })
})
