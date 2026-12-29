import { requestKeepAbove } from '../../services/electron/coordinates'
import { askHost, beginWindowOperation } from './window-operation'

/**
 * Asks Electron through `pin`, and KWin where it owns the pin, to keep `window` above others or not. `pin` sets the
 * level that the window needs.
 */
export function requestPin(window: object, enabled: boolean, pin: () => void): void {
  const operation = beginWindowOperation(window, { action: 'pin', target: { property: 'always-on-top', enabled } })
  askHost(operation, pin)
  requestKeepAbove(window, enabled, operation)
}
