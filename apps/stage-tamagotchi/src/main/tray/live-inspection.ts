import type { MenuItemConstructorOptions } from 'electron'

import type { InspectionSession } from '../services/airi/window-inspection/session'

import { intlFormat } from 'date-fns'

import { inspectionRefusals } from '../../shared/window-inspection/refusals'

/**
 * The tray's items for the live inspection. Main alone answers them, so they work without any window.
 *
 * Rebuild them on each change of the session. An open menu can still be older than the session, so each press says
 * through `notify` what came of it.
 */
export function liveInspectionMenuItems(params: {
  session: Pick<InspectionSession, 'state' | 'start' | 'renew' | 'end'>
  t: (key: string, named?: Record<string, unknown>) => string
  locale: string
  notify: (text: string) => void
}): MenuItemConstructorOptions[] {
  const { session, t, locale, notify } = params
  const time = (ms: number): string => intlFormat(ms, { timeStyle: 'medium' }, { locale })

  function notifyOn(): void {
    const { expiresAtMs, lockDetection } = session.state()
    if (expiresAtMs === null)
      return
    const until = { time: time(expiresAtMs) }
    notify(lockDetection === 'available'
      ? t('tamagotchi.electron.tray.live_inspection.on', until)
      : t('tamagotchi.electron.tray.live_inspection.on_without_lock_detection', until))
  }

  function start(): void {
    const refusal = session.start()
    if (refusal)
      notify(t('tamagotchi.electron.tray.live_inspection.not_started', { reason: t(inspectionRefusals[refusal].textKey) }))
    else
      notifyOn()
  }

  function renew(): void {
    const refusal = session.renew()
    if (refusal)
      notify(t('tamagotchi.electron.tray.live_inspection.not_renewed', { reason: t(inspectionRefusals[refusal].textKey) }))
    else
      notifyOn()
  }

  function stop(): void {
    session.end('stopped')
    notify(t('tamagotchi.electron.tray.live_inspection.off'))
  }

  const { expiresAtMs, lockDetection } = session.state()
  // The user has to see whom a start or a renewal gives access before the press.
  const trust: MenuItemConstructorOptions = { label: t('tamagotchi.electron.tray.live_inspection.trust'), enabled: false }
  const items: MenuItemConstructorOptions[] = expiresAtMs === null
    ? [trust, { label: t('tamagotchi.electron.tray.live_inspection.start'), click: start }]
    : [
        { label: t('tamagotchi.electron.tray.live_inspection.until', { time: time(expiresAtMs) }), enabled: false },
        trust,
        { label: t('tamagotchi.electron.tray.live_inspection.renew'), click: renew },
        { label: t('tamagotchi.electron.tray.live_inspection.stop'), click: stop },
      ]
  if (lockDetection === 'unavailable')
    items.push({ label: t('tamagotchi.electron.tray.live_inspection.no_lock_detection'), enabled: false })
  return items
}
