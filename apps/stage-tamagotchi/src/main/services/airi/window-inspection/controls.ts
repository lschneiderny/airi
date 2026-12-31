import type { InvocableEventContext } from '@moeru/eventa'
import type { ElectronMainEmitOptions } from '@moeru/eventa/adapters/electron/main'

import type { InspectionView } from '../../../../shared/eventa'
import type { InspectionSession } from './session'

import { useLogg } from '@guiiai/logg'
import { defineInvokeHandler } from '@moeru/eventa'
import { BrowserWindow } from 'electron'

import { windowInspectionChanged, windowInspectionClearSelection, windowInspectionGet, windowInspectionRenew, windowInspectionSelect, windowInspectionShowReview, windowInspectionStart, windowInspectionStop } from '../../../../shared/eventa'
import { createWindowBroadcast } from '../../../libs/electron/window-broadcast'
import { showsRoute } from '../../../windows/settings/open-settings'
import { windowIdentityOf } from '../../../windows/shared/identity'
import { reportingWindowOf } from '../window-history/pages'
import { isShown } from '../window-history/windows'

/** The page with the controls. Window history also counts the devtools pages as Developers, and they have none. */
const DEVELOPERS_ROUTE = '/settings/system/developer'

/**
 * Lets the page of Settings > Developers control the live inspection, and tells every window its state.
 *
 * Each request to change the session or its selected windows is an authorization by the user, so main checks for itself where it comes from: the
 * main frame of a window with a role, while the window shows, settings show in it, and its page is Developers. The main
 * window only hides when the user closes it, so its page can still say Developers.
 */
export function setupInspectionControls<Extensions, EmitOptions extends ElectronMainEmitOptions>(options: {
  context: InvocableEventContext<Extensions, EmitOptions>
  session: InspectionSession
  /** Whether settings show in `window` now, and its current document last reported Developers. */
  showsDevelopers: (window: BrowserWindow) => boolean
}): void {
  const { context, session, showsDevelopers } = options
  const log = useLogg('window-inspection').useGlobalConfig()

  function requireDevelopers(emitOptions: unknown): void {
    const window = reportingWindowOf(emitOptions)
    if (!window || !isShown(window) || !showsDevelopers(window) || !showsRoute(window, DEVELOPERS_ROUTE))
      throw new Error('Only Settings > Developers can control the live inspection.')
  }

  const viewOf = (window: BrowserWindow | null): InspectionView => ({ ...session.state(), thisWindow: window && windowIdentityOf(window).id })

  defineInvokeHandler(context, windowInspectionGet, (_, emitOptions) => viewOf(reportingWindowOf(emitOptions)))
  defineInvokeHandler(context, windowInspectionStart, (_, emitOptions) => {
    requireDevelopers(emitOptions)
    return session.start()
  })
  defineInvokeHandler(context, windowInspectionRenew, (_, emitOptions) => {
    requireDevelopers(emitOptions)
    return session.renew()
  })
  defineInvokeHandler(context, windowInspectionStop, (_, emitOptions) => {
    requireDevelopers(emitOptions)
    session.end('stopped')
  })
  defineInvokeHandler(context, windowInspectionSelect, ({ window, page, selected }, emitOptions) => {
    requireDevelopers(emitOptions)
    if (selected)
      session.captures?.select(window, page)
    else
      session.captures?.deselect(window)
  })
  defineInvokeHandler(context, windowInspectionClearSelection, (_, emitOptions) => {
    requireDevelopers(emitOptions)
    session.captures?.clear()
  })
  defineInvokeHandler(context, windowInspectionShowReview, (_, emitOptions) => {
    requireDevelopers(emitOptions)
    session.captures?.showReview()
  })

  const reportUnsent = (): void => {
    log.warn('A window did not get a change of the live inspection')
  }
  const broadcast = createWindowBroadcast(reportUnsent)
  session.onChange(() => {
    // One window that cannot be told keeps neither the other windows nor the tray from the change.
    for (const window of BrowserWindow.getAllWindows()) {
      try {
        broadcast([window], windowInspectionChanged, viewOf(window))
      }
      catch {
        reportUnsent()
      }
    }
  })
}
