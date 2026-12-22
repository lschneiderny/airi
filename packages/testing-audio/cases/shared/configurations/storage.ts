import type { ClientSettings } from '@proj-airi/stage-shared/client-rows'

import type { AudioInputSession } from '../../../src/types'

import { writeClientSettingsExpression } from '@proj-airi/stage-shared/client-rows'

/** Writes AIRI settings into the storage of the current runtime. The page reads them when it reloads. */
export async function configureStorage(runtime: AudioInputSession, settings: ClientSettings): Promise<void> {
  await runtime.runtimePage.evaluate(writeClientSettingsExpression(settings))
}
