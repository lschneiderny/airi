import type { CdpClient } from '@proj-airi/scenarios-stage-tamagotchi-electron/runtime/remote-debug'

import { waitFor } from '@proj-airi/scenarios-stage-tamagotchi-electron/runtime/remote-debug'
import { writeClientSettingsExpression } from '@proj-airi/stage-shared/client-rows'

/**
 * Marks onboarding complete in the fresh profile and reloads the stage page so it starts without the onboarding flow.
 * The caller waits for the bridge afterwards.
 */
export async function completeOnboarding(stage: CdpClient, timeoutMs = 60_000): Promise<void> {
  await waitFor('stage page ready for onboarding flags', async () => {
    return await stage.evaluate<boolean>(`document.readyState !== 'loading'`, 10_000) || undefined
  }, timeoutMs, 250)
  await stage.evaluate(writeClientSettingsExpression({
    profile: { 'onboarding.legacy-completed': true, 'onboarding.legacy-skipped': false },
  }), timeoutMs)
  await stage.send('Page.reload', { ignoreCache: false }, 30_000)
}
