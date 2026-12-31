import type { LayoutRegion } from '../../shared/window-inspection/page-layout'

import { createContext, defineInvoke } from '@moeru/eventa'
import { MotionPlugin } from '@vueuse/motion'
import { createPinia } from 'pinia'
import { expect, it, onTestFinished, vi } from 'vitest'
import { render } from 'vitest-browser-vue'
import { page } from 'vitest/browser'
import { h } from 'vue'
import { createI18n } from 'vue-i18n'
import { createMemoryHistory, createRouter } from 'vue-router'

import SettingsLayout from './settings.vue'

import { windowLayoutPull } from '../../shared/eventa/window-layout'
import { installLayoutPulls } from '../bridges/window-layout'

import '@unocss/reset/tailwind.css'
import 'virtual:uno.css'

vi.mock('../components/Window/TitleBar.vue', () => ({ default: () => null }))

// The devtools pages share the layout and the destination of Developers, so main asks them too.
it('offers Developers to a live inspection, and no other page of the settings layout', async () => {
  await page.viewport(500, 400)
  const router = createRouter({
    history: createMemoryHistory(),
    routes: ['/settings/system/developer', '/devtools/io-tracer'].map(path => ({ path, component: { render: () => h('div', { style: 'height: 2000px' }) } })),
  })
  await router.push('/settings/system/developer')
  const container = document.createElement('div')
  container.style.cssText = 'position: fixed; inset: 0'
  document.body.append(container)
  const view = await render(SettingsLayout, { container, global: { plugins: [createPinia(), router, MotionPlugin, createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false })] } })
  onTestFinished(async () => {
    await view.unmount()
    container.remove()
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
