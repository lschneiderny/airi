import type { CapturableRole } from '../../../../shared/window-inspection/capturable-roles'

/** The fixed name of each window. Never show the title of a window here, because a title can hold private text. */
export const windowRoles: Record<CapturableRole, { labelKey: string }> = {
  'about': { labelKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.role.about' },
  'caption': { labelKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.role.caption' },
  'chat': { labelKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.role.chat' },
  'controls-menu': { labelKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.role.controls-menu' },
  'dashboard': { labelKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.role.dashboard' },
  'devtools': { labelKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.role.devtools' },
  'editor': { labelKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.role.editor' },
  'floating-chat': { labelKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.role.floating-chat' },
  'inlay': { labelKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.role.inlay' },
  'main': { labelKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.role.main' },
  'notice': { labelKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.role.notice' },
  'onboarding': { labelKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.role.onboarding' },
  'settings': { labelKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.role.settings' },
  'spotlight': { labelKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.role.spotlight' },
  'stage': { labelKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.role.stage' },
  'widget': { labelKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.role.widget' },
  'workspace': { labelKey: 'tamagotchi.settings.devtools.pages.window-inspection.capture.role.workspace' },
}
