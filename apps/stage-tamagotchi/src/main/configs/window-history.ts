import { boolean, object } from 'valibot'

import { createConfig } from '../libs/electron/persistence'

/** Whether the user turned window history on. It is off in every build until then. */
export function createWindowHistoryConfig() {
  const config = createConfig('window-history', 'options.json', object({ enabled: boolean() }), {
    default: { enabled: false },
    autoHeal: true,
  })
  config.setup()
  return config
}
