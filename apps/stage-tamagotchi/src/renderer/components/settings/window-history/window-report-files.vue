<script setup lang="ts">
import type { WindowReportFileCopy } from '../../../../shared/eventa'
import type { ApprovedFile } from './use-window-report'

import { formatBytes } from '@proj-airi/stage-ui/libs/inference/format-bytes'
import { Alert, Button, GhostButton } from '@proj-airi/ui'
import { computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import WindowReportFileReview from './window-report-file-review.vue'

import { fileKinds } from './file-kinds'
import { useReportFiles } from './use-report-files'

/** The files of one report. Give the component the ID of the report as its key. */
const props = defineProps<{
  report: string
  saving: boolean
  /** What the last save did with the approved files. */
  copies: WindowReportFileCopy[]
}>()
/** The files that a save copies, or `null` while one waits for the dialog or for a decision. */
const approved = defineModel<ApprovedFile[] | null>('approved', { required: true })

const { t } = useI18n()
const { reviewed, files, approved: shownAsApproved, refusal, waiting, choose, decide, remove, settle } = useReportFiles(() => props.report)

watch(() => props.copies, settle)
watch(shownAsApproved, value => approved.value = value, { immediate: true, flush: 'sync' })

const refusals: Record<NonNullable<typeof refusal.value>, { textKey: string }> = {
  'gone': { textKey: 'tamagotchi.settings.devtools.pages.window-history.report.refused.gone' },
  'too-large': { textKey: 'tamagotchi.settings.devtools.pages.window-history.report.files.refused.too-large' },
  'unreadable': { textKey: 'tamagotchi.settings.devtools.pages.window-history.report.files.refused.unreadable' },
  'changed': { textKey: 'tamagotchi.settings.devtools.pages.window-history.report.files.refused.changed' },
  'unsupported': { textKey: 'tamagotchi.settings.devtools.pages.window-history.report.files.refused.unsupported' },
  'failed': { textKey: 'tamagotchi.settings.devtools.pages.window-history.report.files.refused.failed' },
}
const outcomes: Record<WindowReportFileCopy['status'], { textKey: string }> = {
  saved: { textKey: 'tamagotchi.settings.devtools.pages.window-history.report.files.result.saved' },
  changed: { textKey: 'tamagotchi.settings.devtools.pages.window-history.report.files.result.changed' },
  unreadable: { textKey: 'tamagotchi.settings.devtools.pages.window-history.report.files.result.unreadable' },
  failed: { textKey: 'tamagotchi.settings.devtools.pages.window-history.report.files.result.failed' },
  gone: { textKey: 'tamagotchi.settings.devtools.pages.window-history.report.files.result.gone' },
}
const rows = computed(() => files.value.map(({ id, number, kind, sizeBytes, copy }) => ({
  id,
  number,
  kind: t(fileKinds[kind].labelKey),
  size: formatBytes(sizeBytes),
  saved: copy?.status === 'saved',
  failed: copy !== null && copy.status !== 'saved',
  text: copy
    ? t(outcomes[copy.status].textKey, { name: copy.status === 'saved' ? copy.name : '' })
    : t('tamagotchi.settings.devtools.pages.window-history.report.files.approved'),
})))
</script>

<template>
  <section :class="['flex flex-col gap-2']" data-testid="window-report-files">
    <div :class="['flex items-center justify-between gap-4']">
      <div>
        <h3 :class="['text-sm font-medium']">
          {{ t('tamagotchi.settings.devtools.pages.window-history.report.files.title') }}
        </h3>
        <p :class="['text-xs text-neutral-500 dark:text-neutral-400']">
          {{ t('tamagotchi.settings.devtools.pages.window-history.report.files.description') }}
        </p>
      </div>
      <Button
        size="sm"
        color="neutral"
        variant="secondary"
        :class="['shrink-0']"
        :disabled="saving || reviewed !== null"
        :loading="waiting && !reviewed"
        @click="choose"
      >
        {{ t('tamagotchi.settings.devtools.pages.window-history.report.files.add') }}
      </Button>
    </div>

    <ul v-if="rows.length" :class="['flex flex-col gap-1', 'text-sm']">
      <li v-for="row in rows" :key="row.id" :class="['flex items-center justify-between gap-4', 'min-h-7']">
        <span>
          {{ t('tamagotchi.settings.devtools.pages.window-history.report.files.label', { number: row.number }) }}
          <span :class="['ml-1', 'text-xs text-neutral-500 dark:text-neutral-400']">{{ row.kind }}, {{ row.size }}</span>
          <span
            role="status"
            :class="['block', 'text-xs', row.failed ? 'text-amber-700 dark:text-amber-300' : 'text-neutral-500 dark:text-neutral-400']"
          >{{ row.text }}</span>
        </span>
        <GhostButton
          v-if="!row.saved"
          size="sm"
          :aria-label="t('tamagotchi.settings.devtools.pages.window-history.report.files.remove-label', { number: row.number })"
          :disabled="saving"
          @click="remove(row.id)"
        >
          {{ t('tamagotchi.settings.devtools.pages.window-history.report.files.remove') }}
        </GhostButton>
      </li>
    </ul>

    <Alert v-if="refusal" tone="danger" live="polite">
      {{ t(refusals[refusal].textKey) }}
    </Alert>
    <WindowReportFileReview v-if="reviewed" :key="reviewed.id" :file="reviewed" :deciding="waiting" @decide="decide" />
  </section>
</template>
