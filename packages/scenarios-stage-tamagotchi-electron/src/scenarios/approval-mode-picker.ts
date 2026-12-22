import type { ElectronApplication, Page } from 'playwright'

import { defineStageTamagotchiScenario } from '../context'
import { skipOnboarding } from '../runtime/onboarding'

export default defineStageTamagotchiScenario({
  id: 'approval-mode-picker',
  async run({ capture, electronApp, stageWindows }) {
    await skipOnboarding(electronApp, await waitForMainRenderer(electronApp))

    const mainWindow = await stageWindows.waitFor('main')
    // The loading screen covers the button at first, so the click must wait until the button receives it.
    await mainWindow.page.getByTestId('controls-island-chat').click()
    const chatPage = await waitForChatRenderer(electronApp)
    const menuButton = chatPage.getByTestId('approval-menu-trigger')
    await menuButton.waitFor({ state: 'visible' })
    await menuButton.click()

    const commandAuto = chatPage.getByTestId('approval-terminal-auto')
    await commandAuto.waitFor({ state: 'visible' })
    await chatPage.waitForFunction(() => {
      const button = document.querySelector('[data-testid="approval-terminal-auto"]')
      return button instanceof HTMLButtonElement && (button.title !== '' || !button.disabled)
    })
    await capture('approval-mode-picker', chatPage)

    if (!(await commandAuto.isEnabled()))
      return

    await commandAuto.click()
    // Auto shows its note, or an alert when the scope cannot start it.
    await chatPage.getByRole('alert').or(chatPage.getByTestId('approval-terminal-consent')).first().waitFor({ state: 'visible', timeout: 10_000 })
    await capture('approval-auto-result', chatPage)
  },
})

async function waitForMainRenderer(electronApp: ElectronApplication, timeout = 30_000): Promise<Page> {
  const deadline = Date.now() + timeout

  while (Date.now() < deadline) {
    for (const page of electronApp.windows()) {
      if (hashRoute(page.url()) === '/')
        return page
    }

    await new Promise(resolve => setTimeout(resolve, 250))
  }

  throw new Error('Timed out waiting for the AIRI main renderer')
}

async function waitForChatRenderer(electronApp: ElectronApplication, timeout = 30_000): Promise<Page> {
  const deadline = Date.now() + timeout

  while (Date.now() < deadline) {
    const page = electronApp.windows().find((window) => {
      const route = hashRoute(window.url())
      return route === '/chat' || route === '/chat-floating'
    })
    if (page)
      return page

    await new Promise(resolve => setTimeout(resolve, 250))
  }

  throw new Error('Timed out waiting for the AIRI chat renderer')
}

function hashRoute(url: string): string {
  const hashIndex = url.indexOf('#')
  if (hashIndex === -1)
    return ''

  return url.slice(hashIndex + 1) || '/'
}
