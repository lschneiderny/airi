import type { AudioInputSession } from '../../../src/types'

import { readClientSettingsExpression } from '@proj-airi/stage-shared/client-rows'

import { configureStorage } from './storage'

/** Provider values stored by one case preflight callback. */
export interface ProviderConfiguration {
  config: Record<string, unknown>
  definitionId: string
  id: string
  model: string
}

/** Adds one Provider without replacing Providers configured by earlier callbacks. */
export async function configureProvider(runtime: AudioInputSession, provider: ProviderConfiguration): Promise<void> {
  const settings = await runtime.runtimePage.evaluate<Record<string, Record<string, unknown> | undefined>>(readClientSettingsExpression())
  await configureStorage(runtime, {
    profile: {
      'providers.legacy-credentials': { ...settings['providers.legacy-credentials'], [provider.id]: provider.config },
      'providers.configured': {
        ...settings['providers.configured'],
        [provider.id]: { id: provider.id, definitionId: provider.definitionId, config: provider.config, status: 'configured' },
      },
      'providers.added': { ...settings['providers.added'], [provider.id]: true },
    },
  })
}
