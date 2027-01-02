import type { Page } from 'playwright'

import { resolve } from 'node:path'
import { env } from 'node:process'

import { defineStageTamagotchiScenario } from '../context'
import { skipOnboarding } from '../runtime/onboarding'
import { waitFor } from '../runtime/remote-debug'

export default defineStageTamagotchiScenario({
  id: 'chat-first-run',
  async run({ capture, electronApp, stageWindows }) {
    electronApp.context().setDefaultTimeout(30_000)
    const identity = await electronApp.evaluate(({ app }) => ({
      appPath: app.getAppPath(),
      profile: app.getPath('userData'),
    }))
    if (identity.appPath !== resolve('apps/stage-tamagotchi') || identity.profile !== env.APP_USER_DATA_PATH)
      throw new Error('Expected the desktop build and capture profile of this run')

    async function captureWindow(name: string, page: Page) {
      const window = await electronApp.browserWindow(page)
      try {
        await waitFor(name, async () => {
          const shown = await window.evaluate(win => win.isVisible() && !win.isMinimized())
          return shown || undefined
        }, 10_000, 100)
        await capture(name, page)
      }
      finally {
        await window.dispose()
      }
    }

    const { page: stage } = await stageWindows.waitFor('main')
    await skipOnboarding(electronApp, stage)
    const openChat = stage.getByTestId('controls-island-chat')
    await openChat.click({ trial: true, timeout: 30_000 })
    console.info('Ready to open Chat on the classic stage with the capture profile')

    await openChat.click()
    const chat = await waitFor('floating chat', () => electronApp.windows().find(page => page.url().endsWith('#/chat-floating')), 30_000, 100)
    const composer = chat.getByRole('textbox')
    const providers = chat.getByRole('button', { name: 'Open provider settings', exact: true })
    await providers.waitFor({ state: 'visible' })
    await composer.fill('Unsent draft')
    await captureWindow('chat-draft', chat)

    await chat.getByTestId('approval-menu-trigger').click()
    const command = chat.getByTestId('approval-terminal-ask')
    const desktop = chat.getByTestId('approval-computer_use-ask')
    await command.waitFor({ state: 'visible' })
    await desktop.waitFor({ state: 'visible' })
    await captureWindow('chat-approvals', chat)
    if (await command.getAttribute('aria-checked') !== 'true' || await desktop.getAttribute('aria-checked') !== 'true')
      throw new Error('Expected Each time for Command and Computer Use')

    await chat.keyboard.press('Escape')
    await command.waitFor({ state: 'hidden' })
    if (await composer.inputValue() !== 'Unsent draft')
      throw new Error('Closing Computer tools changed the draft')
    console.info('Escape closed Computer tools and preserved the draft')
    await composer.clear()
    await captureWindow('chat-cleared', chat)

    await providers.click()
    const settings = await waitFor('provider settings', () => electronApp.windows().find(page => page.url().endsWith('#/settings/providers')), 30_000, 100)
    const local = settings.getByText('Ollama', { exact: true })
    const cloud = settings.getByText('OpenRouter', { exact: true })
    await local.waitFor({ state: 'visible' })
    await cloud.waitFor({ state: 'visible' })
    await captureWindow('providers-all', settings)

    await settings.getByRole('button', { name: 'Local', exact: true }).click()
    await cloud.waitFor({ state: 'hidden' })
    await local.waitFor({ state: 'visible' })
    await captureWindow('providers-local', settings)
    await settings.getByRole('button', { name: 'Cloud', exact: true }).click()
    await local.waitFor({ state: 'hidden' })
    await cloud.waitFor({ state: 'visible' })
    await captureWindow('providers-cloud', settings)
  },
})
