import type { ElectronApplication, Page } from 'playwright'

import { completedOnboardingSettings, writeClientSettingsExpression } from '@proj-airi/stage-shared/client-rows'

/**
 * Marks onboarding complete in the capture profile, reloads the main page, and closes the onboarding window.
 *
 * The first page can ask for the window just before it reloads, and the window then opens after the reload. So the
 * windows are watched until none has opened for two seconds after the controls of the new page are visible.
 */
export async function skipOnboarding(electronApp: ElectronApplication, mainPage: Page): Promise<void> {
  await mainPage.evaluate(writeClientSettingsExpression({ profile: completedOnboardingSettings() }))
  await mainPage.reload({ waitUntil: 'domcontentloaded' })
  await mainPage.getByTestId('controls-island-chat').waitFor({ state: 'visible', timeout: 30_000 })

  let quietSince = Date.now()
  while (Date.now() - quietSince < 2_000) {
    const open = electronApp.windows().filter(page => page.url().includes('#/onboarding'))
    if (open.length > 0) {
      await Promise.all(open.map(page => page.close().catch(() => undefined)))
      quietSince = Date.now()
    }
    await mainPage.waitForTimeout(100)
  }
}
