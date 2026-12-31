import type { AlertTone } from '@proj-airi/ui'

import type { CaptureFailure, InspectionEnd, InspectionRenewRefusal, InspectionStartRefusal, InspectionState } from '../../../../shared/eventa'

import { inspectionRefusals } from '../../../../shared/window-inspection/refusals'

/** What main refused, and why. */
export type WindowInspectionRefusal = { action: 'start', reason: InspectionStartRefusal } | { action: 'renew', reason: InspectionRenewRefusal }

export interface WindowInspectionNotice {
  tone: Exclude<AlertTone, 'success'>
  titleKey: string
  textKey: string
  /** Nobody knows whether a session is on, so the notice itself has to offer a stop. */
  unreachable: boolean
}

/** `null` for the ends that the user knows about: a stop, and a quit, which no page sees. */
const ends: Record<InspectionEnd, { tone: 'info' | 'warning', textKey: string } | null> = {
  'stopped': null,
  'quitting': null,
  'expired': { tone: 'info', textKey: 'tamagotchi.settings.devtools.pages.window-inspection.ended.expired' },
  'screen-locked': { tone: 'info', textKey: 'tamagotchi.settings.devtools.pages.window-inspection.ended.screen-locked' },
  'screen-lock-unknown': { tone: 'warning', textKey: 'tamagotchi.settings.devtools.pages.window-inspection.ended.screen-lock-unknown' },
  'suspended': { tone: 'info', textKey: 'tamagotchi.settings.devtools.pages.window-inspection.ended.suspended' },
  'updating': { tone: 'info', textKey: 'tamagotchi.settings.devtools.pages.window-inspection.ended.updating' },
  'data-deleted': { tone: 'info', textKey: 'tamagotchi.settings.devtools.pages.window-inspection.ended.data-deleted' },
  'failed': { tone: 'warning', textKey: 'tamagotchi.settings.devtools.pages.window-inspection.ended.failed' },
}

/** The one notice of the section, the most important first, or `null`. */
export function windowInspectionNotice({ state, refusal, unreachable }: {
  state: InspectionState | undefined
  refusal: WindowInspectionRefusal | null
  unreachable: boolean
}): WindowInspectionNotice | null {
  if (unreachable) {
    return {
      tone: 'danger',
      titleKey: 'tamagotchi.settings.devtools.pages.window-inspection.unreachable.title',
      textKey: 'tamagotchi.settings.devtools.pages.window-inspection.unreachable.description',
      unreachable,
    }
  }
  if (refusal) {
    return {
      tone: 'danger',
      titleKey: refusal.action === 'start'
        ? 'tamagotchi.settings.devtools.pages.window-inspection.not-started'
        : 'tamagotchi.settings.devtools.pages.window-inspection.not-renewed',
      textKey: inspectionRefusals[refusal.reason].textKey,
      unreachable,
    }
  }
  const end = state?.ended && ends[state.ended]
  return end ? { ...end, titleKey: 'tamagotchi.settings.devtools.pages.window-inspection.ended.title', unreachable } : null
}

/** What the user reads about a request for a screenshot that failed. */
export const captureFailures: Record<CaptureFailure, { tone: 'info' | 'warning', titleKey: string, textKey: string }> = {
  'timeout': { tone: 'info', titleKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.failed.not-sent', textKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.failed.timeout' },
  'window-changed': { tone: 'info', titleKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.failed.not-sent', textKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.failed.window-changed' },
  'window-hidden': { tone: 'info', titleKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.failed.not-sent', textKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.failed.window-hidden' },
  'requester-left': { tone: 'info', titleKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.failed.not-sent', textKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.failed.requester-left' },
  'too-large': { tone: 'warning', titleKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.failed.not-made', textKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.failed.too-large' },
  'failed': { tone: 'warning', titleKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.failed.not-made', textKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.failed.failed' },
  'interrupted': { tone: 'warning', titleKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.failed.not-completed', textKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.failed.interrupted' },
}
