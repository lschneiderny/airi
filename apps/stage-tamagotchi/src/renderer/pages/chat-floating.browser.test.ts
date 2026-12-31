import type { ChatFloatingState } from '../../shared/eventa'
import type { LayoutRegion } from '../../shared/window-inspection/page-layout'

import { createContext, defineInvoke } from '@moeru/eventa'
import { PiniaColada } from '@pinia/colada'
import { createPinia } from 'pinia'
import { expect, it, onTestFinished, vi } from 'vitest'
import { render } from 'vitest-browser-vue'
import { page } from 'vitest/browser'
import { createI18n } from 'vue-i18n'
import { createMemoryHistory, createRouter } from 'vue-router'

import ChatFloating from './chat-floating.vue'

import { windowLayoutPull } from '../../shared/eventa/window-layout'
import { installLayoutPulls } from '../bridges/window-layout'

import '@unocss/reset/tailwind.css'
import 'virtual:uno.css'

const host = vi.hoisted(() => ({ state: {} as unknown }))

vi.mock('@proj-airi/electron-vueuse', async (importOriginal) => {
  const { createContext } = await import('@moeru/eventa')
  const { ref, shallowRef } = await import('vue')
  const { electronChatFloatingGetState, electronMcpGetRuntimeStatus } = await import('../../shared/eventa')
  const { hostApprovalList } = await import('../../shared/eventa/terminal-approval')
  const context = createContext()
  const answers = new Map<unknown, () => unknown>([
    [electronChatFloatingGetState, () => host.state],
    [electronMcpGetRuntimeStatus, () => ({ path: '', servers: [], updatedAt: 0 })],
    [hostApprovalList, () => []],
  ])
  return {
    ...await importOriginal<typeof import('@proj-airi/electron-vueuse')>(),
    getElectronEventaContext: () => context,
    useElectronEventaContext: () => shallowRef(context),
    useElectronCursorAvailable: () => ref(true),
    useElectronMouseInElement: () => ({ isOutside: ref(false) }),
    useElectronMouseAroundWindowBorder: () => ({ isNearAnyBorder: ref(false) }),
    useElectronEventaInvoke: (event: unknown) => async () => answers.get(event)?.(),
  }
})

/** Opens the page as main has the window, and returns what a live inspection reads of it. */
async function openChat(state: Partial<ChatFloatingState>) {
  host.state = { placement: 'free', danmaku: false, side: 'left', resizeEdges: [], folded: false, pinned: false, ...state } satisfies ChatFloatingState
  // Composables of the electron packages take the bridge of the preload script themselves.
  vi.stubGlobal('electron', { ipcRenderer: { on: () => () => {}, send: () => {} } })
  await page.viewport(520, 640)
  const container = document.createElement('div')
  container.style.cssText = 'position: fixed; inset: 0'
  document.body.append(container)
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { render: () => null } }] })
  await router.push('/')
  const view = await render(ChatFloating, { container, global: { plugins: [createPinia(), PiniaColada, router, createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false })] } })
  onTestFinished(async () => {
    await view.unmount()
    container.remove()
    vi.unstubAllGlobals()
  })
  const context = createContext()
  installLayoutPulls(context)
  const pull = defineInvoke(context, windowLayoutPull)
  return async () => Object.fromEntries((await pull({ surface: 'floating-chat' }))!.regions.map((region): [string, LayoutRegion] => [region.region, region]))
}

// The two forms of the chat have their buttons in different places, and the feed can fold its composer away.
it.each<[name: string, state: Partial<ChatFloatingState>]>([
  ['panel', {}],
  ['message feed', { danmaku: true }],
])('offers the parts of the %s to a live inspection', async (_name, state) => {
  const read = await openChat(state)
  await vi.waitFor(async () => expect(await read()).toMatchObject({
    panel: { state: 'measured', visibility: 'visible', interaction: 'not-interactive' },
    toolbar: { state: 'measured' },
    composer: { state: 'measured' },
    send: { state: 'measured', interaction: 'disabled' },
    recording: { state: 'measured' },
  }))
})

it('tells a chat that folded away from one that is absent', async () => {
  const read = await openChat({ folded: true })
  await vi.waitFor(async () => expect(await read()).toMatchObject({
    panel: { state: 'measured', visibility: 'hidden' },
    composer: { visibility: 'hidden', stacking: 'unmeasured', interaction: 'blocked' },
  }))
})
