import type { AlertTone } from '@proj-airi/ui'

import type { WindowReportFileCopy } from '../../../../shared/eventa'
import type { WindowReportOutcome } from './use-window-report'

import { useI18n } from 'vue-i18n'

import { fileKinds } from './file-kinds'

const results: Record<WindowReportOutcome['status'] | 'partial', { tone: Exclude<AlertTone, 'info'>, textKey: string }> = {
  saved: { tone: 'success', textKey: 'tamagotchi.settings.devtools.pages.window-history.report.late.result.saved' },
  partial: { tone: 'warning', textKey: 'tamagotchi.settings.devtools.pages.window-history.report.late.result.partial' },
  failed: { tone: 'danger', textKey: 'tamagotchi.settings.devtools.pages.window-history.report.late.result.failed' },
  source: { tone: 'warning', textKey: 'tamagotchi.settings.devtools.pages.window-history.report.late.result.source' },
  gone: { tone: 'warning', textKey: 'tamagotchi.settings.devtools.pages.window-history.report.late.result.gone' },
}
/** Unlike the list of an open report, these offer no other try, because the approvals went with the report. */
const fileResults: Record<WindowReportFileCopy['status'], { textKey: string }> = {
  saved: { textKey: 'tamagotchi.settings.devtools.pages.window-history.report.files.result.saved' },
  changed: { textKey: 'tamagotchi.settings.devtools.pages.window-history.report.late.file-result.changed' },
  unreadable: { textKey: 'tamagotchi.settings.devtools.pages.window-history.report.late.file-result.unreadable' },
  failed: { textKey: 'tamagotchi.settings.devtools.pages.window-history.report.late.file-result.failed' },
  gone: { textKey: 'tamagotchi.settings.devtools.pages.window-history.report.late.file-result.gone' },
}

/** Says what a save did once its report is gone: the result, and a line for each private file. */
export function useLateOutcomeText() {
  const { t } = useI18n()
  return ({ status, files }: WindowReportOutcome) => {
    const { tone, textKey } = results[files.some(({ copy }) => copy.status !== 'saved') ? 'partial' : status]
    const lines = files.map(({ number, kind, copy }) => t('tamagotchi.settings.devtools.pages.window-history.report.late.file', {
      number,
      kind: t(fileKinds[kind].labelKey),
      result: t(fileResults[copy.status].textKey, { name: copy.status === 'saved' ? copy.name : '' }),
    }))
    return { tone, title: t(textKey), lines }
  }
}
