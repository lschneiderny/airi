import type { InspectionRenewRefusal, InspectionStartRefusal } from '../eventa'

/** Why AIRI did not start or renew a live inspection, and what the user can do. Developers and the tray say the same. */
export const inspectionRefusals: Record<InspectionStartRefusal | InspectionRenewRefusal, { textKey: string }> = {
  'unsupported-platform': { textKey: 'tamagotchi.settings.devtools.pages.window-inspection.refusal.unsupported-platform' },
  'no-runtime-directory': { textKey: 'tamagotchi.settings.devtools.pages.window-inspection.refusal.no-runtime-directory' },
  'runtime-directory-not-private': { textKey: 'tamagotchi.settings.devtools.pages.window-inspection.refusal.runtime-directory-not-private' },
  'socket-path-too-long': { textKey: 'tamagotchi.settings.devtools.pages.window-inspection.refusal.socket-path-too-long' },
  'listen-failed': { textKey: 'tamagotchi.settings.devtools.pages.window-inspection.refusal.listen-failed' },
  'profile-not-private': { textKey: 'tamagotchi.settings.devtools.pages.window-inspection.refusal.profile-not-private' },
  'screen-locked': { textKey: 'tamagotchi.settings.devtools.pages.window-inspection.refusal.screen-locked' },
  'quitting': { textKey: 'tamagotchi.settings.devtools.pages.window-inspection.refusal.quitting' },
  'no-session': { textKey: 'tamagotchi.settings.devtools.pages.window-inspection.refusal.no-session' },
}
