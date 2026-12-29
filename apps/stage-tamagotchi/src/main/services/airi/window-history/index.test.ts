import { readdirSync, readFileSync } from 'node:fs'
import { chmod, mkdir, readdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

import { createContext, defineInvoke } from '@moeru/eventa'
import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { app, BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { setupWindowHistory } from '.'
import { windowHistoryClear, windowHistoryErase, windowHistoryGet, windowHistorySetEnabled } from '../../../../shared/eventa'
import { storedDataDeleteActivity } from '../../../../shared/eventa/stored-data'
import { MARKER_SEGMENT_LINES } from '../../../../shared/window-history/recording.fixtures'
import { createWindowHistoryConfig } from '../../../configs/window-history'
import { runCommand, temporaryDirectory, writeSegment } from '../../../diagnostics/command.test-helper'
import { FakeBrowserWindow } from '../../../libs/electron/testing/electron-host'
import { registerWindowRole } from '../../../windows/shared/identity'
import { setupStoredData } from '../stored-data'

vi.mock('electron', async () => (await import('../../../libs/electron/testing/electron-host')).createElectronHost())
vi.mock('../../electron/host-capabilities', () => ({
  getCurrentHostCapabilities: () => capabilitiesForHost('linux-x11'),
  onHostCapabilitiesChange: () => () => {},
}))
vi.mock('@ergosphere-it/electron/main', () => ({ activeBundle: { version: '2026.12.0', releaseId: 7 } }))

const published = vi.hoisted(() => [] as unknown[])
vi.mock('../../../libs/electron/window-broadcast', () => ({
  createWindowBroadcast: () => (_windows: unknown, _event: unknown, state: unknown) => published.push(state),
}))

let profile: string
let history: string
let settings: FakeBrowserWindow
let running: Awaited<ReturnType<typeof startApp>>

/** Holds each save of the choice until it is resolved. */
let heldSaves: Promise<void> | undefined
/** Runs once, after the next save that worked. */
let afterSave: (() => Promise<void>) | undefined

/** One start of the app on the test profile, with the invokes that a settings window sends. */
function startApp() {
  const context = createContext()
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
  const service = setupWindowHistory({ context, config, stageMode: 'window' })
  service.restore()
  return {
    context,
    service,
    get: defineInvoke(context, windowHistoryGet),
    setEnabled: defineInvoke(context, windowHistorySetEnabled),
    clear: defineInvoke(context, windowHistoryClear),
    erase: defineInvoke(context, windowHistoryErase),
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
  running = startApp()
})

afterEach(async () => {
  await acceptSettings()
  await running.service.shutdown()
  for (const window of BrowserWindow.getAllWindows())
    window.close()
  await rm(profile, { recursive: true, force: true })
})

describe('window history choice', () => {
  it('records nothing before the user turns it on, then goes on after a restart until it is turned off', async () => {
    settings.focus()
    await restartApp()
    expect(await running.get()).toEqual({ state: 'off', enabled: false, failure: null, unreported: [], lost: 0, choice: 'saved', startNotSaved: false })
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
    await vi.waitFor(() => expect(published.at(-1)).toEqual({ state: 'off', enabled: false, failure: null, unreported: [], lost: 0, choice: 'saved', startNotSaved: false }))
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
    expect(await running.get()).toMatchObject({ state: 'recording', choice: 'saved', startNotSaved: false })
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
