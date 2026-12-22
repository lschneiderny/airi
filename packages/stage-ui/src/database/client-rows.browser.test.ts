import {
  readClientKeysExpression,
  readClientRowsExpression,
  readClientSettingsExpression,
  removeClientRowsExpression,
  writeClientRowsExpression,
  writeClientSettingsExpression,
} from '@proj-airi/stage-shared/client-rows'
import {
  blobsDatabase,
  bootstrapClientStorage,
  defineDeviceSetting,
  defineProfileSetting,
  getDeviceSettingValue,
  getProfileSettingValue,
  readCachedCharactersMap,
  resetClientStorageForTesting,
  setProfileSettingValue,
} from '@proj-airi/stage-shared/storage'
import { beforeEach, expect, it } from 'vitest'

const files = { database: 'blobs', store: 'files' } as const
const characters = { database: 'profile', store: 'characters' } as const

/** Runs the expression as the driver of a page does. */
function evaluate<T>(expression: string): Promise<T> {
  return globalThis.eval(expression)
}

beforeEach(async () => {
  defineDeviceSetting('example', 'device')
  defineProfileSetting('example', 'profile', { syncGroup: 'none' })
  await resetClientStorageForTesting()
})

it('writes settings and characters that the app reads at its next start', async () => {
  setProfileSettingValue('example.profile', 'before')

  await evaluate(writeClientSettingsExpression({ device: { 'example.device': { scale: 2 } }, profile: { 'example.profile': true } }))
  await evaluate(writeClientRowsExpression(characters, [{ id: 'card-a', card: { name: 'Luna' }, revision: 0, dirty: 0, updatedAt: 1, deletedAt: null }]))
  await resetClientStorageForTesting({ deleteDatabases: false, bootstrap: false })
  await bootstrapClientStorage()

  expect(getDeviceSettingValue('example.device')).toEqual({ scale: 2 })
  expect(getProfileSettingValue('example.profile')).toBe(true)
  expect(readCachedCharactersMap().get('card-a')).toMatchObject({ name: 'Luna' })
})

it('reads the rows and the settings that are not deleted, and removes rows by key', async () => {
  await blobsDatabase().files.bulkPut([{ key: 'device:a', value: 1 }, { key: 'device:b', value: 2 }])
  await evaluate(writeClientSettingsExpression({ profile: { 'example.profile': 'kept' } }))
  await evaluate(writeClientRowsExpression(characters, [{ id: 'gone', card: {}, revision: 0, dirty: 0, updatedAt: 1, deletedAt: 1 }]))

  expect(await evaluate(readClientSettingsExpression(['example.profile', 'example.device']))).toEqual({ 'example.profile': 'kept' })
  expect(await evaluate(readClientRowsExpression(characters))).toEqual([])

  await evaluate(removeClientRowsExpression(files, ['device:a']))
  expect(await evaluate(readClientKeysExpression(files))).toEqual(['device:b'])
})
