import type { WindowReportFileKind } from '../../../../shared/eventa'

export const fileKinds: Record<WindowReportFileKind, { labelKey: string }> = {
  image: { labelKey: 'tamagotchi.settings.devtools.pages.window-history.report.files.kind.image' },
  log: { labelKey: 'tamagotchi.settings.devtools.pages.window-history.report.files.kind.log' },
  trace: { labelKey: 'tamagotchi.settings.devtools.pages.window-history.report.files.kind.trace' },
}
