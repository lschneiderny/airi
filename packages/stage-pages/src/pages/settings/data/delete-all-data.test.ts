import type { HostDataDeletion } from '@proj-airi/stage-ui/composables/host-data-deletion'

import { HostDataLeftError } from '@proj-airi/stage-ui/composables/host-data-deletion'
import { expect, it } from 'vitest'

import { deleteAllDataForPage } from './delete-all-data'

/** What the page says about data that a host names, for a deletion that runs every part and throws the first failure. */
async function run(all: HostDataDeletion['all'] | undefined, rendererFailure?: Error) {
  const failure = await deleteAllDataForPage(async (deleteHost) => {
    const hostFailure = await deleteHost?.all().catch((error: unknown) => error)
    if (rendererFailure ?? hostFailure)
      throw rendererFailure ?? hostFailure
  }, all && { endAccess: async () => {}, providerKeys: async () => {}, all })
  return failure && { error: failure.error, messages: failure.messages.map(({ textKey }) => textKey.replace('settings.pages.data.status.', '')) }
}

it('names the window history that is left, and keeps another failure visible', async () => {
  const history = new HostDataLeftError(['window-history'], [])
  const both = new HostDataLeftError(['window-history', 'window-history-recording'], [])
  const withAnotherStep = new HostDataLeftError(['window-history-recording'], [new Error('activity left')])
  const renderer = new Error('Model storage unavailable')

  expect(await run(() => Promise.reject(history))).toEqual({ error: history, messages: ['window_history_left'] })
  expect(await run(() => Promise.reject(both))).toEqual({ error: both, messages: ['window_history_left', 'window_history_can_resume'] })
  expect(await run(() => Promise.reject(withAnotherStep))).toEqual({ error: withAnotherStep, messages: ['window_history_can_resume', 'other_data_left'] })
  expect(await run(() => Promise.reject(history), renderer)).toEqual({ error: renderer, messages: ['window_history_left', 'other_data_left'] })
})

it('names nothing for another failure, a success, or a host without data of its own', async () => {
  const failure = new Error('activity left')

  expect(await run(async () => {})).toBeNull()
  expect(await run(undefined)).toBeNull()
  expect(await run(() => Promise.reject(failure))).toEqual({ error: failure, messages: [] })
  expect(await run(undefined, failure)).toEqual({ error: failure, messages: [] })
})
