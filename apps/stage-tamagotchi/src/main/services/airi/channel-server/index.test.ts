import type { ElectronServerChannelConfig } from '../../../../shared/eventa'

import { createContext, defineInvoke } from '@moeru/eventa'
import { expect, it, vi } from 'vitest'

import { electronApplyServerChannelConfig, electronGetServerChannelConfig } from '../../../../shared/eventa'
import { createServerChannelService } from './index'

const boundary = vi.hoisted(() => ({
  context: undefined as unknown,
  config: { authToken: 'old-token', hostname: '127.0.0.1', tlsConfig: null } as ElectronServerChannelConfig,
}))

vi.mock('electron', async () => ({ ...(await import('../../../libs/electron/testing/electron-host')).createElectronHost(), session: {} }))
vi.mock('../../../libs/electron/window-context', () => ({ createAppContext: () => ({ context: boundary.context }) }))
vi.mock('../../../libs/electron/persistence', () => ({
  createConfig: () => ({
    get: () => boundary.config,
    update: (config: ElectronServerChannelConfig) => {
      boundary.config = config
    },
  }),
}))

// ROOT CAUSE:
// Two applies ran at once. The second one read the config before the first had stored its new token, and then stored the
// old token again.
it('keeps the new token when another window changes the hostname during a reset, also after a failed apply', async () => {
  const context = createContext()
  boundary.context = context
  const restarting = Promise.withResolvers<void>()
  const restarted = Promise.withResolvers<void>()
  const restart = vi.fn(async () => {})
    .mockRejectedValueOnce(new Error('address already in use'))
    .mockResolvedValueOnce(undefined)
    .mockImplementationOnce(() => {
      restarting.resolve()
      return restarted.promise
    })
  await createServerChannelService({
    serverChannel: { getConnectionHost: () => [], start: async () => {}, stop: async () => {}, restart, updateConfig: async () => {} },
  })
  const apply = defineInvoke(context, electronApplyServerChannelConfig)
  await expect(apply({ hostname: '192.0.2.1' })).rejects.toThrow('address already in use')

  const reset = apply({ authToken: '', hostname: '127.0.0.1', tlsConfig: null })
  await restarting.promise
  const patch = apply({ hostname: '0.0.0.0' })
  // The patch has reached main when main has answered a later request.
  await defineInvoke(context, electronGetServerChannelConfig)()
  restarted.resolve()
  const { authToken } = await reset

  expect(authToken).not.toBe('old-token')
  expect(await patch).toEqual({ authToken, hostname: '0.0.0.0', tlsConfig: null })
  expect(boundary.config).toEqual({ authToken, hostname: '0.0.0.0', tlsConfig: null })
})
