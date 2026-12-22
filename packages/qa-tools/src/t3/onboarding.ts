import type { CdpClient, DebugTarget } from '@proj-airi/scenarios-stage-tamagotchi-electron/runtime/remote-debug'

import { fetchJson, waitFor } from '@proj-airi/scenarios-stage-tamagotchi-electron/runtime/remote-debug'
import { completedOnboardingSettings, writeClientSettingsExpression } from '@proj-airi/stage-shared/client-rows'

/**
 * Marks onboarding complete in the fresh profile, reloads the stage page so it starts without the onboarding flow, and
 * closes the onboarding window that the first start opened. The caller waits for the bridge afterwards.
 */
export async function completeOnboarding(stage: CdpClient, debugPort: number, timeoutMs = 60_000): Promise<void> {
  await waitFor('stage page ready for onboarding records', async () => {
    return await stage.evaluate<boolean>(`document.readyState !== 'loading'`, 10_000) || undefined
  }, timeoutMs, 250)
  await stage.evaluate(writeClientSettingsExpression({ profile: completedOnboardingSettings() }), timeoutMs)
  const firstStart = await stage.evaluate<number>('performance.timeOrigin', 10_000)
  await stage.send('Page.reload', { ignoreCache: false }, 30_000)
  await waitFor('stage page reloaded after onboarding', async () => {
    return await stage.evaluate<boolean>(`performance.timeOrigin !== ${firstStart} && document.readyState === 'complete'`, 10_000) || undefined
  }, timeoutMs, 250)
  // The page before the reload can still have asked for the window, and the window then opens after the reload. So the
  // windows are watched until none has opened for two seconds.
  let quietSince = Date.now()
  await waitFor('onboarding window closed', async (signal) => {
    const targets = await fetchJson<DebugTarget[]>(`http://127.0.0.1:${debugPort}/json/list`, signal)
    const open = targets.filter(target => target.type === 'page' && target.url.includes('#/onboarding'))
    if (open.length > 0) {
      // The endpoint answers with text.
      await Promise.all(open.map(target => fetch(`http://127.0.0.1:${debugPort}/json/close/${target.id}`, { signal })))
      quietSince = Date.now()
    }
    return Date.now() - quietSince >= 2_000 || undefined
  }, timeoutMs, 250)
}
