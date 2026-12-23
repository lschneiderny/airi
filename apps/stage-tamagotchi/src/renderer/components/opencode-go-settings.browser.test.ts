import type { ElectronRendererEmitOptions } from '@moeru/eventa/adapters/electron/renderer'

import { createContext, defineInvokeHandler } from '@moeru/eventa'
import { PiniaColada } from '@pinia/colada'
import { flushAllClientStorage, getBootProfileId, getProfileSettingValue, profileDatabase, resetClientStorageForTesting, seedProfileSetting } from '@proj-airi/stage-shared/storage'
import { createOpenCodeGoDesktopProvider } from '@proj-airi/stage-ui/libs/providers/providers/opencode-go/index'
import { defineProvider } from '@proj-airi/stage-ui/libs/providers/providers/registry'
import { useProviderConfigStore } from '@proj-airi/stage-ui/stores/providers/config'
import { createPinia, disposePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-vue'
import { page } from 'vitest/browser'
import { createI18n } from 'vue-i18n'
import { createMemoryHistory, createRouter } from 'vue-router'

import GoSettings from './opencode-go-settings.vue'

import { goCancelRequest, goGetConfiguration, goOpenRequest, goReadChunk, goSetConfiguration } from '../../shared/eventa/opencode-go'
import { GoClient } from '../bridges/opencode-go-client'

import '@unocss/reset/tailwind.css'
import '@proj-airi/ui/main.css'
import 'virtual:uno.css'

const boundary = vi.hoisted(() => ({ client: vi.fn<() => GoClient>() }))
// Only the native IPC connection is replaced. The form, provider, stores, SDK,
// and validation composable remain the production implementations.
vi.mock('../bridges/opencode-go', () => ({ getGoClient: boundary.client }))

beforeEach(async () => {
  localStorage.clear()
  await resetClientStorageForTesting()
})

let mounted: ReturnType<typeof createPinia>[] = []

afterEach(() => {
  // The page validates a saved key half a second later, also after it closed. Its store must not write into the next test.
  mounted.forEach(disposePinia)
  mounted = []
  vi.restoreAllMocks()
  localStorage.clear()
})

/** Every provider setting as the database holds it, read past the memory of the page. */
async function storedProviders() {
  await flushAllClientStorage()
  return JSON.stringify(await profileDatabase(getBootProfileId()).settings.where('namespace').equals('providers').toArray())
}

async function mountSettings(retainedKey?: string) {
  if (retainedKey) {
    seedProfileSetting('providers.configured', {
      'opencode-go': { id: 'opencode-go', definitionId: 'opencode-go', config: { apiKey: retainedKey }, status: 'unconfigured' },
    })
  }
  const context = createContext<undefined, ElectronRendererEmitOptions>()
  const client = new GoClient(context)
  boundary.client.mockReturnValue(client)
  defineProvider(createOpenCodeGoDesktopProvider(client))
  let configured = false
  let revision = 0
  const updated = Promise.withResolvers<void>()
  const set = vi.fn(({ apiKey }: { apiKey: string }) => {
    configured = Boolean(apiKey.trim())
    revision++
    updated.resolve()
    return { configured, revision, keyPreview: configured ? '****1234' : '' }
  })
  defineInvokeHandler(context, goSetConfiguration, set)
  defineInvokeHandler(context, goGetConfiguration, () => ({ configured, revision, keyPreview: '' }))
  const bodies = new Map<string, Uint8Array>()
  defineInvokeHandler(context, goOpenRequest, ({ requestId }) => {
    bodies.set(requestId, new TextEncoder().encode(JSON.stringify({ data: [{ id: 'glm-5.3' }] })))
    return { status: 200, statusText: 'OK', headers: [] }
  })
  defineInvokeHandler(context, goReadChunk, ({ requestId }) => {
    const data = bodies.get(requestId)
    bodies.delete(requestId)
    return data ? { done: false as const, data } : { done: true as const }
  })
  defineInvokeHandler(context, goCancelRequest, ({ requestId }) => {
    bodies.delete(requestId)
  })
  const pinia = createPinia()
  mounted.push(pinia)
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<div />' } }] })
  await router.push('/')
  await router.isReady()
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: {} }, missingWarn: false, fallbackWarn: false })
  await page.viewport(1100, 900)
  const view = await render(GoSettings, {
    props: { providerId: 'opencode-go' },
    global: { plugins: [pinia, PiniaColada, i18n, router], directives: { motion: {} } },
  })
  return { view, pinia, set, updated, context, client }
}

describe('go desktop credential settings', () => {
  it('keeps a typed key out of synchronized configuration until an explicit save', async () => {
    const state = await mountSettings()
    const input = page.getByLabelText('settings.pages.providers.common.fields.field.api-key.label', { exact: false })
    await input.fill('fixture-go-key-1234')

    expect(state.set).not.toHaveBeenCalled()
    expect(JSON.stringify(getProfileSettingValue('providers.configured') ?? {})).not.toContain('fixture-go-key-1234')
    await page.getByRole('button', { name: 'settings.common.save', exact: true }).click()
    await state.updated.promise
    await expect.element(input).toHaveValue('')
    expect(state.set).toHaveBeenCalledWith({ providerId: 'opencode-go', apiKey: 'fixture-go-key-1234' }, expect.anything())
    expect(useProviderConfigStore(state.pinia).getProviderConfig('opencode-go')).not.toHaveProperty('apiKey')
    expect(JSON.stringify(getProfileSettingValue('providers.configured') ?? {})).not.toContain('fixture-go-key-1234')
    await state.view.unmount()
  })

  it('preserves a key retained after a failed startup transfer when settings open', async () => {
    const state = await mountSettings('retained-fixture-key')
    await state.client.getConfiguration('opencode-go')

    await expect.element(page.getByLabelText('settings.pages.providers.common.fields.field.api-key.label', { exact: false })).toHaveValue('')
    expect(useProviderConfigStore(state.pinia).getProviderConfig('opencode-go')?.apiKey).toBe('retained-fixture-key')
    expect(JSON.stringify(getProfileSettingValue('providers.configured') ?? {})).toContain('retained-fixture-key')
    expect(state.set).not.toHaveBeenCalled()
    await state.view.unmount()
  })

  // An entry that is no object can be the key itself. Only that entry goes, not the providers beside it.
  it.each([
    ['save', 'the key of a custom endpoint', { apiKey: 'retained-fixture-key' }],
    ['clear', 'the key of a custom endpoint', { apiKey: 'retained-fixture-key' }],
    ['save', 'an entry that cannot be read', 'retained-fixture-key'],
    ['clear', 'an entry that cannot be read', 'retained-fixture-key'],
  ] as const)('on %s, removes %s from every place', async (action, _, entry) => {
    const oldKeys = ['settings/providers/configured', 'settings/credentials/providers']
    localStorage.setItem(oldKeys[0], JSON.stringify({ 'opencode-go': { definitionId: 'opencode-go', config: entry }, 'other': { definitionId: 'openai', config: { apiKey: 'other-key' } } }))
    localStorage.setItem(oldKeys[1], JSON.stringify({ 'opencode-go': entry, 'other': { apiKey: 'other-key' } }))
    seedProfileSetting('providers.legacy-credentials', { 'opencode-go': entry, 'other': { apiKey: 'other-key' } })
    // The provider store makes its record from the unreadable entry of the older format.
    const state = await mountSettings(typeof entry === 'string' ? undefined : entry.apiKey)
    const status = page.getByText('settings.pages.providers.provider.opencode-go.desktop.old-key-stored')
    const clear = page.getByRole('button', { name: 'settings.pages.providers.provider.opencode-go.desktop.clear', exact: true })
    await expect.element(status).toBeVisible()
    await expect.element(clear).toBeEnabled()
    await state.client.getConfiguration('opencode-go')
    expect(JSON.stringify(getProfileSettingValue('providers.configured'))).toContain('retained-fixture-key')

    if (action === 'clear') {
      await clear.click()
    }
    else {
      await page.getByLabelText('settings.pages.providers.common.fields.field.api-key.label', { exact: false }).fill('fixture-go-key-1234')
      await page.getByRole('button', { name: 'settings.common.save', exact: true }).click()
    }

    await expect.element(status).not.toBeInTheDocument()
    expect(state.set.mock.calls.map(([input]) => input.apiKey)).toEqual([action === 'clear' ? '' : 'fixture-go-key-1234'])
    const places = [getProfileSettingValue('providers.configured'), getProfileSettingValue('providers.legacy-credentials'), ...oldKeys.map(key => localStorage.getItem(key))]
    expect(JSON.stringify(places)).not.toContain('retained-fixture-key')
    expect(await storedProviders()).not.toContain('retained-fixture-key')
    // The text of an unreadable entry must not come back in pieces, one character per field.
    expect(getProfileSettingValue<Record<string, { config: object }>>('providers.configured')?.['opencode-go'].config).not.toHaveProperty('0')
    expect([getProfileSettingValue('providers.legacy-credentials'), ...oldKeys.map(key => localStorage.getItem(key))].map(place => JSON.stringify(place))).toEqual(Array.from({ length: 3 }, () => expect.stringContaining('other-key')))
    await state.view.unmount()
  })

  // ROOT CAUSE:
  // The page reported success as soon as the settings in memory had changed. A write that failed left the raw key in the
  // database, and the page no longer said so.
  it('shows an error while the database still holds the old key, also after the page opens again, and removes it on the next try', async () => {
    seedProfileSetting('providers.legacy-credentials', { 'opencode-go': { apiKey: 'retained-fixture-key' } })
    const state = await mountSettings('retained-fixture-key')
    expect(await storedProviders()).toContain('retained-fixture-key')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const put = IDBObjectStore.prototype.put
    const failing = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, ...args: Parameters<IDBObjectStore['put']>) {
      const request = put.apply(this, args)
      if (this.name === 'settings')
        this.transaction.abort()
      return request
    })
    const status = page.getByText('settings.pages.providers.provider.opencode-go.desktop.old-key-stored')
    const clear = page.getByRole('button', { name: 'settings.pages.providers.provider.opencode-go.desktop.clear', exact: true })

    await clear.click()

    await expect.element(page.getByRole('alert')).toHaveTextContent('old-key-kept')
    await expect.element(status).toBeVisible()
    // The memory of the window holds no key any more, so only the database can tell the page after it opens again.
    await state.view.unmount()
    const reopened = await mountSettings()
    await expect.element(status).toBeVisible()
    failing.mockRestore()
    await clear.click()

    await expect.element(status).not.toBeInTheDocument()
    await expect.element(page.getByRole('alert')).not.toBeInTheDocument()
    expect(await storedProviders()).not.toContain('retained-fixture-key')
    await reopened.view.unmount()
  })

  it('says that a damaged old copy may hold a key, and removes the copy on clear', async () => {
    const oldKeys = ['settings/providers/configured', 'settings/credentials/providers']
    oldKeys.forEach(key => localStorage.setItem(key, 'retained-fixture-key {'))
    // The storage migrator moves text that is no JSON as it is.
    seedProfileSetting('providers.legacy-credentials', 'retained-fixture-key {')
    const state = await mountSettings()
    const status = page.getByText('settings.pages.providers.provider.opencode-go.desktop.old-key-stored')
    await expect.element(status).toBeVisible()

    await page.getByRole('button', { name: 'settings.pages.providers.provider.opencode-go.desktop.clear', exact: true }).click()

    await expect.element(status).not.toBeInTheDocument()
    expect(oldKeys.map(key => localStorage.getItem(key))).toEqual([null, null])
    expect(await storedProviders()).not.toContain('retained-fixture-key')
    await state.view.unmount()
  })

  it('clears the main credential before resetting its public configuration', async () => {
    const state = await mountSettings()
    await page.getByLabelText('settings.pages.providers.common.fields.field.api-key.label', { exact: false }).fill('fixture-go-key-1234')
    await page.getByRole('button', { name: 'settings.common.save', exact: true }).click()
    const clear = page.getByRole('button', { name: 'settings.pages.providers.provider.opencode-go.desktop.clear', exact: true })
    await expect.element(clear).toBeEnabled()

    await clear.click()

    await expect.element(clear).toBeDisabled()
    expect(state.set.mock.calls.map(([input]) => input.apiKey)).toEqual(['fixture-go-key-1234', ''])
    expect(useProviderConfigStore(state.pinia).getProviderConfig('opencode-go')).not.toHaveProperty('apiKey')
    await state.view.unmount()
  })

  it('shows a save rejection without persisting the draft key', async () => {
    const state = await mountSettings()
    defineInvokeHandler(state.context, goSetConfiguration, () => {
      throw new Error('Credential storage unavailable')
    })
    const input = page.getByLabelText('settings.pages.providers.common.fields.field.api-key.label', { exact: false })
    await input.fill('unsaved-fixture-key')

    await page.getByRole('button', { name: 'settings.common.save', exact: true }).click()

    await expect.element(page.getByRole('alert')).toBeVisible()
    await expect.element(input).toHaveValue('unsaved-fixture-key')
    expect(JSON.stringify(getProfileSettingValue('providers.configured') ?? {})).not.toContain('unsaved-fixture-key')
    await state.view.unmount()
  })
})
