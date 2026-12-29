import type { Component } from 'vue'

import type { PageReport } from '../../shared/window-history/page-report'

import DeleteCardDialog from '@proj-airi/stage-pages/pages/settings/airi-card/components/DeleteCardDialog.vue'
import UnsavedChangesDialog from '@proj-airi/stage-pages/pages/settings/airi-card/components/UnsavedChangesDialog.vue'

import { BugReportDialog } from '@proj-airi/stage-ui/components/scenarios/dialogs/bug-report/index'
import { dialogLifecycleKey } from '@proj-airi/stage-ui/composables/dialog-lifecycle'
import { expect, it } from 'vitest'
import { render } from 'vitest-browser-vue'
import { createI18n } from 'vue-i18n'
import { createMemoryHistory, createRouter } from 'vue-router'

import { installPageReports } from './window-history'

// Catches a dialog of the app that lost its report, or reports another kind, and one that goes away open with its page.
it.each<[string, Component]>([
  ['bug-report', BugReportDialog],
  ['unsaved-changes', UnsavedChangesDialog],
  ['delete-confirmation', DeleteCardDialog],
])('reports the %s dialog as it opens and closes', async (dialog, component) => {
  const reports: PageReport[] = []
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '' } }] })
  const dialogs = installPageReports({ emit: (_event, report) => reports.push(report) }, router)
  const view = await render(component, {
    props: { modelValue: false },
    global: {
      plugins: [createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false })],
      provide: { [dialogLifecycleKey as symbol]: dialogs },
    },
  })
  expect(reports).toEqual([])

  await view.rerender({ modelValue: true })
  await view.rerender({ modelValue: false })
  await view.rerender({ modelValue: true })
  await view.unmount()

  expect(reports).toEqual(['opened', 'closed', 'opened', 'closed'].map((change, index) => ({ sequence: index + 1, type: 'dialog', dialog, change })))
})
