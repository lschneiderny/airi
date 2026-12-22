import {
  bootstrapClientStorage,
  flushAllClientStorage,
  getProfileSettingValue,
  resetClientStorageForTesting,
  setActiveDisplayModelForSettings,
  useModelScopedSetting,
} from '@proj-airi/stage-shared/storage'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { effectScope } from 'vue'

import { stateRegistry, sweepLocations } from './state-registry'
import { moveUnscopedModelSettings } from './unscoped-model-settings'

async function clearStorage() {
  localStorage.clear()
  await resetClientStorageForTesting({ bootstrap: false })
}

beforeEach(clearStorage)
afterEach(clearStorage)

/** Starts the app again on the stored databases, as far as the settings go. */
async function start() {
  await flushAllClientStorage()
  await resetClientStorageForTesting({ deleteDatabases: false, bootstrap: false })
  const { profile } = await bootstrapClientStorage()
  await moveUnscopedModelSettings(profile.id)
}

/** The scale setting as its renderer reads it, with the default 1. */
function scaleOf(modelId: string) {
  setActiveDisplayModelForSettings('live2d', modelId)
  return effectScope(true).run(() => useModelScopedSetting('live2d', 'live2d.scale', 1))!
}

it('gives the unscoped value of an older release to the first model without a value of its own', async () => {
  localStorage.setItem('settings/live2d/scale', '1.4')
  localStorage.setItem('settings/live2d/position', '{"x":3,"y":-2}')
  localStorage.setItem('settings/models/model-a/live2d/scale', '0.8')
  await start()

  expect(getProfileSettingValue('avatar-default.live2d.position')).toEqual({ x: 3, y: -2 })
  expect(scaleOf('model-a').value).toBe(0.8)
  expect(scaleOf('model-b').value).toBe(1.4)
  expect(scaleOf('model-c').value).toBe(1)
  expect(localStorage.getItem('settings/live2d/scale')).toBe('1.4')
})

it('does not bring the value back after a model took it and the user reset it', async () => {
  localStorage.setItem('settings/live2d/scale', '1.4')
  await start()
  scaleOf('model-b').reset()
  await start()

  expect(getProfileSettingValue('avatar-default.live2d.scale')).toBeUndefined()
  expect(scaleOf('model-b').value).toBe(1)
  expect(scaleOf('model-c').value).toBe(1)
})

it('keeps a default that the user changed since, and brings nothing back after the display settings are reset', async () => {
  localStorage.setItem('settings/live2d/scale', '1.4')
  await start()
  scaleOf('').value = 2
  await start()
  expect(getProfileSettingValue('avatar-default.live2d.scale')).toBe(2)

  await sweepLocations(stateRegistry.flatMap(registration => registration.locations.filter(location => 'perModel' in location)))
  await start()
  expect(getProfileSettingValue('avatar-default.live2d.scale')).toBeUndefined()
})

it('covers every per-model setting that a renderer reads', () => {
  const perModel = stateRegistry.flatMap(registration => registration.locations.flatMap(
    location => 'perModel' in location && (location.area !== 'client' || !('legacy' in location)) ? [{ area: location.area, name: location.perModel }] : [],
  ))
  const old = new Set<string>(perModel.filter(({ area }) => area === 'localStorage').map(({ name }) => name))
  const unpaired = perModel.filter(({ area, name }) => area === 'client' && !old.has(`settings/${name.replaceAll('.', '/')}`))
  expect(unpaired).toEqual([])
})
