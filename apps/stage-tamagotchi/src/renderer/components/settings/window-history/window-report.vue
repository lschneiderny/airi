<script setup lang="ts">
import type { WindowReportRequest } from '../../../../shared/eventa'
import type { ApprovedFile, WindowReportSubject, WindowReportView } from './use-window-report'

import { Alert, Button, Dialog, FieldCheckbox, FieldInput, FieldSelect, Skeleton } from '@proj-airi/ui'
import { addMinutes, format, intlFormat, isValid, parseISO, startOfMinute, subHours } from 'date-fns'
import { computed, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'

import WindowReportFiles from './window-report-files.vue'
import WindowReportLateOutcomes from './window-report-late-outcomes.vue'

import { useLateOutcomeText } from './late-outcome'
import { useWindowReport } from './use-window-report'

const subject = defineModel<WindowReportSubject>()

const { t, locale } = useI18n()
const { view, lateOutcomes, preview, save, reset, dismiss } = useWindowReport()
const lateOutcomeText = useLateOutcomeText()

const minutes = ref(5)
/** Local times, in the form that the browser's time field uses. */
const from = ref<string>()
const to = ref<string>()
const utc = ref(false)
/** The private files that a save copies, or `null` while one still needs a decision. */
const approvedFiles = ref<ApprovedFile[] | null>(null)

const MINUTES = [1, 5, 30, 120]
const FIELD_TIME = 'yyyy-MM-dd\'T\'HH:mm'

const marker = computed(() => typeof subject.value === 'object' ? subject.value.marker : undefined)
const open = computed({
  get: () => subject.value !== undefined,
  set: (isOpen) => {
    if (!isOpen)
      subject.value = undefined
  },
})

/** `null` while the range makes no sense. */
const request = computed<WindowReportRequest | null>(() => {
  if (marker.value)
    return { marker: marker.value.id, minutes: minutes.value, utc: utc.value }
  const since = parseISO(from.value ?? '')
  const until = parseISO(to.value ?? '')
  return isValid(since) && isValid(until) && since < until
    ? { sinceMs: since.getTime(), untilMs: until.getTime(), utc: utc.value }
    : null
})

watch(subject, (next) => {
  if (!next)
    return
  const now = new Date()
  minutes.value = 5
  from.value = format(subHours(now, 1), FIELD_TIME)
  // The end is exclusive, so the minute that has begun counts too.
  to.value = format(addMinutes(startOfMinute(now), 1), FIELD_TIME)
  utc.value = false
})
// A shown report always belongs to the choice above it.
watch([subject, request], reset, { flush: 'sync' })

const markerTime = computed(() => marker.value && intlFormat(marker.value.at, { dateStyle: 'short', timeStyle: 'medium' }, { locale: locale.value }))
const minuteOptions = computed(() => MINUTES.map(value => ({ value, label: t('tamagotchi.settings.devtools.pages.window-history.report.minutes.option', value) })))

let pageLeft = false
onUnmounted(() => pageLeft = true)

async function saveReport(): Promise<void> {
  if (!approvedFiles.value)
    return
  await save(approvedFiles.value)
  if (!pageLeft)
    return
  // The save can have written files, and the page can no longer say so.
  for (const outcome of lateOutcomes.value) {
    const { tone, title, lines } = lateOutcomeText(outcome)
    const show = { success: toast.success, warning: toast.warning, danger: toast.error }[tone]
    show(title, { description: lines.join('\n'), classes: { description: 'max-h-[40dvh] overflow-y-auto whitespace-pre-line' }, duration: Number.POSITIVE_INFINITY, closeButton: true })
    dismiss(outcome)
  }
}

const refusals: Record<Extract<WindowReportView, { state: 'refused' }>['reason'], { textKey: string }> = {
  'marker-gone': { textKey: 'tamagotchi.settings.devtools.pages.window-history.report.refused.marker-gone' },
  'too-large': { textKey: 'tamagotchi.settings.devtools.pages.window-history.report.refused.too-large' },
  'unreadable': { textKey: 'tamagotchi.settings.devtools.pages.window-history.report.refused.unreadable' },
  'future-range': { textKey: 'tamagotchi.settings.devtools.pages.window-history.report.refused.future-range' },
  'gone': { textKey: 'tamagotchi.settings.devtools.pages.window-history.report.refused.gone' },
  'failed': { textKey: 'tamagotchi.settings.devtools.pages.window-history.report.refused.failed' },
}
const results: Record<NonNullable<Extract<WindowReportView, { state: 'ready' }>['saved']> | 'partial', { tone: 'success' | 'info' | 'warning' | 'danger', textKey: string }> = {
  saved: { tone: 'success', textKey: 'tamagotchi.settings.devtools.pages.window-history.report.result.saved' },
  partial: { tone: 'warning', textKey: 'tamagotchi.settings.devtools.pages.window-history.report.result.partial' },
  cancelled: { tone: 'info', textKey: 'tamagotchi.settings.devtools.pages.window-history.report.result.cancelled' },
  failed: { tone: 'danger', textKey: 'tamagotchi.settings.devtools.pages.window-history.report.result.failed' },
  source: { tone: 'warning', textKey: 'tamagotchi.settings.devtools.pages.window-history.report.result.source' },
}
const result = computed(() => {
  if (view.value.state !== 'ready' || !view.value.saved)
    return null
  return results[view.value.copies.some(({ status }) => status !== 'saved') ? 'partial' : view.value.saved]
})
</script>

<template>
  <WindowReportLateOutcomes v-if="!open" :outcomes="lateOutcomes" @dismiss="dismiss" />
  <Dialog
    v-model="open"
    :title="t('tamagotchi.settings.devtools.pages.window-history.report.title')"
    :hide-title="false"
    content-test-id="window-report"
  >
    <div :class="['min-h-0', 'flex flex-col gap-4', 'overflow-y-auto']">
      <WindowReportLateOutcomes :outcomes="lateOutcomes" @dismiss="dismiss" />
      <template v-if="marker">
        <p :class="['text-sm']">
          {{ t('tamagotchi.settings.devtools.pages.window-history.report.marker', { time: markerTime ?? '' }) }}
        </p>
        <FieldSelect
          v-model="minutes"
          :label="t('tamagotchi.settings.devtools.pages.window-history.report.minutes.label')"
          :options="minuteOptions"
        />
      </template>
      <div v-else :class="['grid grid-cols-1 sm:grid-cols-2 gap-4']">
        <FieldInput v-model="from" type="datetime-local" :label="t('tamagotchi.settings.devtools.pages.window-history.report.from')" />
        <FieldInput v-model="to" type="datetime-local" :label="t('tamagotchi.settings.devtools.pages.window-history.report.to')" />
      </div>
      <FieldCheckbox
        v-model="utc"
        :label="t('tamagotchi.settings.devtools.pages.window-history.report.utc.label')"
        :description="t('tamagotchi.settings.devtools.pages.window-history.report.utc.description')"
      />

      <Alert v-if="subject && !request" tone="warning">
        {{ t('tamagotchi.settings.devtools.pages.window-history.report.invalid-range') }}
      </Alert>
      <Alert v-if="view.state === 'refused'" tone="danger" live="polite">
        {{ t(refusals[view.reason].textKey) }}
      </Alert>
      <Skeleton v-else-if="view.state === 'reading'" :class="['h-48 w-full shrink-0', 'rounded-lg']" />
      <template v-else-if="view.state === 'ready'">
        <Alert v-if="view.incomplete" tone="warning">
          {{ t('tamagotchi.settings.devtools.pages.window-history.report.incomplete') }}
        </Alert>
        <p :class="['text-xs text-neutral-500 dark:text-neutral-400']">
          {{ t('tamagotchi.settings.devtools.pages.window-history.report.events', view.events) }}
        </p>
        <pre
          tabindex="0"
          role="region"
          :aria-label="t('tamagotchi.settings.devtools.pages.window-history.report.content')"
          :class="['max-h-[40dvh] min-h-24 shrink-0 overflow-auto p-3', 'rounded-lg', 'select-text font-mono text-xs', 'bg-neutral-100 dark:bg-neutral-800']"
          v-text="view.json"
        />
        <WindowReportFiles
          :key="view.id"
          v-model:approved="approvedFiles"
          :report="view.id"
          :saving="view.saving"
          :copies="view.copies"
        />
        <Alert v-if="result" :tone="result.tone" live="polite">
          {{ t(result.textKey) }}
        </Alert>
      </template>
    </div>

    <div :class="['mt-4', 'flex shrink-0 justify-end gap-2']">
      <Button
        color="neutral"
        variant="secondary"
        :disabled="!request"
        :loading="view.state === 'reading'"
        @click="request && preview(request)"
      >
        {{ t('tamagotchi.settings.devtools.pages.window-history.report.preview') }}
      </Button>
      <Button
        color="primary"
        variant="primary"
        :disabled="view.state !== 'ready' || !approvedFiles"
        :loading="view.state === 'ready' && view.saving"
        @click="saveReport"
      >
        {{ t('tamagotchi.settings.devtools.pages.window-history.report.save') }}
      </Button>
    </div>
  </Dialog>
</template>
