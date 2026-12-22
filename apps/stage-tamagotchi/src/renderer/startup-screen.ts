import type { App } from 'vue'

import { createApp, h, shallowRef } from 'vue'

import StartupScreen from './components/startup-screen.vue'

/** Tells every window that shows the failure to try again, because all of them open the same databases. */
const RETRY_CHANNEL = 'airi:startup-retry'

export interface StartupScreenOptions {
  /** Starts the window again. A new page is needed: a database connection that failed to open stays failed. */
  reload: () => void
  /** Set in a window that passes clicks through to the desktop. It then takes the pointer over the failure message. */
  setClickThrough?: (ignore: boolean) => Promise<unknown>
}

/**
 * Shows that the window prepares its data until `open` settles. The screen is gone when this resolves, so the caller
 * can mount the app on the same target. When `open` fails, the screen stays with a retry, and this rejects.
 */
export async function showStartupScreen<T>(open: () => Promise<T>, target: Parameters<App['mount']>[0], { reload, setClickThrough }: StartupScreenOptions): Promise<T> {
  const failed = shallowRef(false)
  const channel = new BroadcastChannel(RETRY_CHANNEL)
  const retry = async () => {
    // The page of a click-through window expects to start click-through.
    await setClickThrough?.(true).catch(() => {})
    reload()
  }
  const screen = createApp({
    // NOTICE:
    // Hides this app from Vue DevTools, which development builds load into every window.
    // DevTools forgets its active app when the only app unmounts, and then throws at each plugin that registers.
    // Source: `setActiveAppRecord` and `setupDevtoolsPlugin` in `@vue/devtools-kit` 8.2.1. `pnpm qa:smoke` reports the errors.
    // Removal condition: DevTools accepts a page without an app.
    devtools: { hide: true },
    render: () => h(StartupScreen, {
      failed: failed.value,
      onRetry: () => {
        channel.postMessage('retry')
        void retry()
      },
      onHover: (over: boolean) => void setClickThrough?.(!over).catch(() => {}),
    }),
  })
  channel.onmessage = () => {
    if (failed.value)
      void retry()
  }
  screen.mount(target)

  try {
    const result = await open()
    channel.close()
    screen.unmount()
    return result
  }
  catch (error) {
    failed.value = true
    throw error
  }
}
