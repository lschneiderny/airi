import type { RouteRecordRaw } from 'vue-router'

import { autoAnimatePlugin } from '@formkit/auto-animate/vue'
import { errorMessageFrom } from '@moeru/std'
import { PiniaColada } from '@pinia/colada'
import { electron } from '@proj-airi/electron-eventa'
import { getElectronEventaContext, useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { settingsSearchModules } from '@proj-airi/stage-pages/settings-search'
import { backdropSurfaceHostKey } from '@proj-airi/stage-ui/composables/backdrop-surface'
import { dialogLifecycleKey } from '@proj-airi/stage-ui/composables/dialog-lifecycle'
import { hostDataDeletionKey } from '@proj-airi/stage-ui/composables/host-data-deletion'
import { pushToTalkTriggerKey } from '@proj-airi/stage-ui/composables/push-to-talk-trigger'
import { trackButtonPlugin } from '@proj-airi/stage-ui/directives/track-button'
import { configureAnalyticsAdapter } from '@proj-airi/stage-ui/libs/product-signals'
import { settingsSearch } from '@proj-airi/stage-ui/libs/settings-search'
import { MotionPlugin } from '@vueuse/motion'
import { setupLayouts } from 'virtual:generated-layouts'
import { createApp } from 'vue'
import { createRouter, createWebHashHistory } from 'vue-router'
import { handleHotUpdate, routes } from 'vue-router/auto-routes'

import App from './App.vue'

import { electronAppGetLegacyArtistryConfig, electronWindowBackdropUpdate } from '../shared/eventa'
import { installGoNetwork } from './bridges/opencode-go'
import { installPageReports } from './bridges/window-history'
import { installLayoutPulls } from './bridges/window-layout'
import { openClientData } from './client-data'
import { nestFullscreenSurfaces } from './components/fullscreen/surfaces'
import { createMainProcessDataDeletion } from './composables/main-process-data-deletion'
import { createWindowBackdropHost } from './composables/window-backdrop'
import { i18n } from './modules/i18n'
import { mountRenderer } from './startup'
import { showStartupScreen } from './startup-screen'
import { resolveInitialRendererRoutePath, resolveRendererWindowContext } from './window-context'

import '@unocss/reset/tailwind.css'
import 'splitpanes/dist/splitpanes.css'
import 'vue-sonner/style.css'
import './styles/main.css'
import 'uno.css'
// Fonts
import '@proj-airi/font-chillroundm/index.css'
import '@proj-airi/font-cjkfonts-allseto/index.css'
import '@proj-airi/font-xiaolai/index.css'
import '@fontsource-variable/dm-sans/index.css'
import '@fontsource-variable/jura/index.css'
import '@fontsource-variable/quicksand/index.css'
import '@fontsource-variable/urbanist/index.css'
import '@fontsource-variable/comfortaa/index.css'
import '@fontsource/dm-serif-display/index.css'
import '@fontsource/gugi/index.css'
import '@fontsource/kiwi-maru/index.css'
import '@fontsource/m-plus-rounded-1c/index.css'
import '@fontsource/maple-mono/index.css'
import '@fontsource-variable/nunito/index.css'

configureAnalyticsAdapter(async (options) => {
  const { loadAnalyticsProviders } = await import('@proj-airi/stage-ui/libs/product-signals/providers')
  return loadAnalyticsProviders(options)
})

// The settings search lists only what these modules hold. Each module decides at runtime whether it is on.
for (const [name, source] of Object.entries({
  ...settingsSearchModules,
  'modules:home-assistant': () => import('./pages/settings/modules/home-assistant.search'),
  'modules:mcp': () => import('./pages/settings/modules/mcp.search'),
}))
  settingsSearch.provide(name, source)

const windowContext = resolveRendererWindowContext()

// The dev-only motion QA bridge. The flag is set synchronously, before `mount()`, so the stage's setup sees it;
// production builds drop this block, and with it the only import of the dispatcher module.
if (import.meta.env.DEV && windowContext.motionQaBridge) {
  Object.assign(globalThis, { __airiMotionQaEnabled: true })
  void import('./bridges/motion-qa')
    .then(module => module.installMotionQaDispatcher())
    .catch(error => console.error('[motion-qa] The dispatcher could not be installed:', errorMessageFrom(error) ?? 'unknown error'))
}

const goNetwork = installGoNetwork()
const getLegacyArtistryConfig = useElectronEventaInvoke(electronAppGetLegacyArtistryConfig)
const setIgnoreMouseEvents = useElectronEventaInvoke(electron.window.setIgnoreMouseEvents)

/** The app routes with layouts. A window that hosts the fullscreen mode also routes the surfaces under its own page. */
function windowRoutes(appRoutes: RouteRecordRaw[]) {
  const withLayouts = setupLayouts(appRoutes)
  return windowContext.fullscreenHost ? nestFullscreenSurfaces(withLayouts, windowContext.fullscreenHost) : withLayouts
}

const router = createRouter({
  history: createWebHashHistory(),
  // TODO: vite-plugin-vue-layouts is long deprecated, replace with another layout solution
  routes: windowRoutes(routes as RouteRecordRaw[]),
})

// Before the first navigation, so that window history knows the page of every window.
const dialogLifecycle = installPageReports(getElectronEventaContext(), router)
installLayoutPulls(getElectronEventaContext())

if (import.meta.hot) {
  handleHotUpdate(router, (updatedRoutes) => {
    router.clearRoutes()
    for (const route of windowRoutes(updatedRoutes))
      router.addRoute(route)
  })
}

async function mount(profileId: string) {
  const app = createApp(App)
  await mountRenderer(app, { leadership: windowContext.leadership, profileId }, () => {
    app
      .use(MotionPlugin)
      .use(autoAnimatePlugin)
      .use(router)
      .use(PiniaColada)
      .use(i18n)
      .use(trackButtonPlugin)
      // The stage window registers a global hold shortcut. Every window shares this app, so the settings window offers the mode too.
      .provide(pushToTalkTriggerKey, true)
      // Translucent surfaces in every window get native glass where the platform has it.
      .provide(backdropSurfaceHostKey, createWindowBackdropHost(useElectronEventaInvoke(electronWindowBackdropUpdate)))
      // "Delete all data" and "Reset provider settings" run these host steps after the renderer's own.
      .provide(hostDataDeletionKey, createMainProcessDataDeletion())
      .provide(dialogLifecycleKey, dialogLifecycle)
  }, '#app')
}

/**
 * The windows that main creates click-through. Their pages turn that off over what they draw. The desktop overlay is
 * not among them, because it must never take the pointer. A retry in any other window reloads it too.
 */
const clickThroughRoutes = ['/stage', '/chat-floating', '/inlay']

async function start() {
  const profile = await showStartupScreen(
    () => openClientData({ goClient: goNetwork, readLegacyArtistry: getLegacyArtistryConfig }),
    '#app',
    {
      reload: () => window.location.reload(),
      setClickThrough: clickThroughRoutes.includes(resolveInitialRendererRoutePath('/'))
        ? ignore => setIgnoreMouseEvents([ignore, { forward: true }])
        : undefined,
    },
  )
  await mount(profile.id)
}

void start().catch(error => console.error('[start] The window could not start:', errorMessageFrom(error) ?? 'unknown error'))
