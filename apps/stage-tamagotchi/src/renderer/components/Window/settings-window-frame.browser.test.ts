import type { LayoutRegion } from '../../../shared/window-inspection/page-layout'

import { createContext, defineInvoke } from '@moeru/eventa'
import { MotionPlugin } from '@vueuse/motion'
import { createPinia } from 'pinia'
import { setupLayouts } from 'virtual:generated-layouts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render } from 'vitest-browser-vue'
import { page } from 'vitest/browser'
import { defineComponent, h } from 'vue'
import { createI18n } from 'vue-i18n'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'

import SettingsWindowFrame from './settings-window-frame.vue'

import { windowLayoutPull } from '../../../shared/eventa/window-layout'
import { installLayoutPulls } from '../../bridges/window-layout'

import '@unocss/reset/tailwind.css'
import 'virtual:uno.css'

// NOTICE:
// The window state lives in the Electron main process. The double stands in for it, so the title bar can mount.
// Removal condition: browser tests running inside an Electron renderer.
vi.mock('@proj-airi/electron-vueuse', () => ({
  useElectronEventaContext: () => ({ value: { on: () => () => {} } }),
  useElectronEventaInvoke: () => vi.fn(async () => undefined),
}))

async function renderFrame(path: string, enabled: boolean) {
  const empty = defineComponent(() => () => null)
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/settings', component: empty, meta: { layout: 'settings' } },
      { path: '/about', component: empty, meta: { layout: 'plain' } },
    ],
  })
  await router.push(path)
  await router.isReady()
  const i18n = createI18n({ legacy: false, locale: 'en', messages: { en: { settings: { title: 'Settings' } } } })
  return render(defineComponent(() => () => h(SettingsWindowFrame, { enabled }, () => h('main', 'Page'))), {
    global: { plugins: [router, i18n] },
  })
}

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('settings window frame', () => {
  it('draws the title bar and moves the page below it on a settings route', async () => {
    await renderFrame('/settings', true)

    await expect.element(page.getByTestId('window-title-bar')).toBeVisible()
    await expect.element(page.getByText('Settings')).toBeVisible()
    await expect.element(page.getByText('Page')).toBeVisible()
    const pageTop = page.getByText('Page').element().getBoundingClientRect().top
    expect(pageTop).toBeGreaterThanOrEqual(44)
  })

  it('leaves other routes as they are', async () => {
    await renderFrame('/about', true)

    await expect.element(page.getByText('Page')).toBeVisible()
    expect(page.getByTestId('window-title-bar').elements()).toHaveLength(0)
  })

  it('draws no title bar in a window that hosts the fullscreen mode', async () => {
    await renderFrame('/settings', false)

    await expect.element(page.getByText('Page')).toBeVisible()
    expect(page.getByTestId('window-title-bar').elements()).toHaveLength(0)
  })

  // The app and the shared package each have a `settings` layout, and only the layout plugin decides which one renders.
  it('offers Developers in the layout that the app gives it to a live inspection, and no other settings page', async () => {
    vi.stubEnv('RUNTIME_ENVIRONMENT', 'electron')
    await page.viewport(500, 400)
    const tall = defineComponent(() => () => h('div', { style: 'height: 2000px' }))
    const router = createRouter({
      history: createMemoryHistory(),
      routes: setupLayouts(['/settings/system/developer', '/devtools/io-tracer'].map(path => ({ path, component: tall, meta: { layout: 'settings' } }))),
    })
    await router.push('/settings/system/developer')
    const i18n = createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false })
    await render(defineComponent(() => () => h('div', { style: 'position: fixed; inset: 0' }, h(SettingsWindowFrame, { enabled: true }, () => h(RouterView)))), {
      global: { plugins: [createPinia(), router, MotionPlugin, i18n] },
    })
    const context = createContext()
    installLayoutPulls(context)
    const pull = defineInvoke(context, windowLayoutPull)

    const regions = (await pull({ surface: 'developers' }))?.regions as LayoutRegion[]
    expect(regions[0]).toMatchObject({ region: 'panel', state: 'measured', visibility: 'visible', overflow: { y: true }, scrollable: { y: true } })
    expect(regions[1]).toMatchObject({ region: 'toolbar', state: 'measured' })
    expect(regions.slice(2).map(({ state }) => state)).toEqual(['absent', 'absent', 'absent'])

    await router.push('/devtools/io-tracer')
    await expect(pull({ surface: 'developers' })).resolves.toBeNull()
  })
})
