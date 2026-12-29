import type { ElectronServerChannelConfig } from '../../shared/eventa'

import { HostDataLeftError } from '@proj-airi/stage-ui/composables/host-data-deletion'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ref } from 'vue'

import { electronApplyServerChannelConfig, electronGetServerChannelConfig, windowHistoryErase } from '../../shared/eventa'
import { homeAssistantSetConfig } from '../../shared/eventa/home-assistant'
import { goClearConfigurations } from '../../shared/eventa/opencode-go'
import { storedDataDeleteActivity } from '../../shared/eventa/stored-data'
import { useServerChannelSettingsStore } from '../stores/settings/server-channel'
import { createMainProcessDataDeletion } from './main-process-data-deletion'

/** The main process's server channel config, which applying an empty token gives a new one. */
const main = vi.hoisted(() => ({
  config: { authToken: 'old-token', hostname: '192.0.2.10', tlsConfig: null } as ElectronServerChannelConfig,
  /** Answers of main that a test replaces, by the invoke. */
  answers: new Map<unknown, () => Promise<unknown>>(),
}))

vi.mock('@proj-airi/electron-vueuse', () => ({
  useElectronEventaInvoke: (event: unknown) => {
    const answer = main.answers.get(event)
    if (answer)
      return answer
    if (event === electronGetServerChannelConfig)
      return async () => main.config
    if (event === electronApplyServerChannelConfig) {
      return async (config: Partial<ElectronServerChannelConfig>) => {
        main.config = { hostname: config.hostname ?? main.config.hostname, tlsConfig: config.tlsConfig ?? null, authToken: config.authToken || 'new-token' }
        return main.config
      }
    }
    if (event === windowHistoryErase)
      return async () => ({ historyDeleted: true, offSaved: true })
    return async () => {}
  },
}))

// The node project has no localStorage; the settings keep their values in memory.
vi.mock('@vueuse/core', () => ({ useLocalStorage: <T>(_key: string, initialValue: T) => ref(initialValue) }))

vi.mock('vue-sonner', () => ({ toast: { error: vi.fn() } }))

let pinia: ReturnType<typeof createPinia>

beforeEach(() => {
  main.answers.clear()
  pinia = createPinia()
  setActivePinia(pinia)
})

afterEach(() => {
  disposePinia(pinia)
})

// ROOT CAUSE:
// "Delete all data" removed the renderer's copy of the desktop server channel token, but the main process kept the
// token, and this window's settings kept it in memory, so the old token still opened the channel.
it('replaces the desktop server channel token and shows the new one in this window', async () => {
  const settings = useServerChannelSettingsStore()
  await vi.waitFor(() => expect(settings.authToken).toBe('old-token'))

  await createMainProcessDataDeletion().all()

  expect(main.config).toEqual({ authToken: 'new-token', hostname: '127.0.0.1', tlsConfig: null })
  expect(settings.authToken).toBe('new-token')
  expect(settings.hostname).toBe('127.0.0.1')
})

it.each([
  ['Home Assistant', homeAssistantSetConfig],
  ['server channel', electronApplyServerChannelConfig],
  ['provider key', goClearConfigurations],
  ['activity', storedDataDeleteActivity],
])('erases window history when the %s step fails', async (_, event) => {
  const erase = vi.fn(async () => ({ historyDeleted: true, offSaved: true }))
  main.answers.set(windowHistoryErase, erase)
  main.answers.set(event, () => Promise.reject(new Error('unrelated')))

  await expect(createMainProcessDataDeletion().all()).rejects.toThrow('unrelated')
  expect(erase).toHaveBeenCalledOnce()
})

it('erases window history while another step never ends', async () => {
  const erased = Promise.withResolvers<void>()
  main.answers.set(windowHistoryErase, async () => erased.resolve())
  main.answers.set(homeAssistantSetConfig, () => new Promise(() => {}))

  void createMainProcessDataDeletion().all()
  await expect(erased.promise).resolves.toBeUndefined()
})

it.each([
  ['the history', async () => ({ historyDeleted: false, offSaved: true }), ['window-history']],
  ['the choice', async () => ({ historyDeleted: true, offSaved: false }), ['window-history-recording']],
  // Main did not answer, so neither is known to be gone.
  ['an unknown part', () => Promise.reject(new Error('no answer')), ['window-history', 'window-history-recording']],
])('names %s of window history that is left, also when another step fails', async (_, erase, left) => {
  main.answers.set(windowHistoryErase, erase)
  const deleteActivity = vi.fn(async () => {})
  main.answers.set(storedDataDeleteActivity, deleteActivity)
  const error: unknown = await createMainProcessDataDeletion().all().catch(error => error)
  expect(error).toBeInstanceOf(HostDataLeftError)
  expect(error).toMatchObject({ left, errors: [] })

  deleteActivity.mockRejectedValue(new Error('activity left'))
  await expect(createMainProcessDataDeletion().all()).rejects.toMatchObject({ left, errors: [{ message: 'activity left' }] })
  expect(deleteActivity).toHaveBeenCalledTimes(2)
})
