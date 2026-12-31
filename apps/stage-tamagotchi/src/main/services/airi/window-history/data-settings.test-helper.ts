import type { EventContext } from '@moeru/eventa'
import type { ElectronMainContextExtensions, ElectronMainEmitOptions } from '@moeru/eventa/adapters/electron/main'

import type { PageReport } from '../../../../shared/window-history/page-report'
import type { FakeBrowserWindow } from '../../../libs/electron/testing/electron-host'

import { windowHistoryPageReport } from '../../../../shared/eventa'
import { messageFrom } from '../../../libs/electron/testing/electron-host'

/** Pages number their reports, and main drops one that is not newer. */
let sequence = 0

/** The page of `window` arrives at `route`, as Electron and the page itself say it. The default is where the user can delete all data. */
export function arriveAt(
  context: EventContext<ElectronMainContextExtensions, ElectronMainEmitOptions>,
  window: FakeBrowserWindow,
  route = '/settings/data',
  destination: Extract<PageReport, { type: 'navigation' }>['destination'] = 'settings',
): void {
  window.webContents.getURL.mockReturnValue(`http://localhost/index.html?synced-leader=false#${route}`)
  sequence += 1
  void context.emit(windowHistoryPageReport, { sequence, type: 'navigation', destination, outcome: 'succeeded' }, messageFrom(window))
}
