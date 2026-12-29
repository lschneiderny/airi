<script setup lang="ts">
import type { WindowHistoryNoticeAction } from './notice'
import type { WindowReportSubject } from './use-window-report'

import { Bar, CheckBar } from '@proj-airi/stage-ui/components'
import { Alert, Badge, Button, DoubleCheckButton } from '@proj-airi/ui'
import { intlFormat } from 'date-fns'
import { computed, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'

import WindowMarkers from './window-markers.vue'
import WindowReport from './window-report.vue'

import { windowHistoryLabel, windowHistoryNotice, windowHistorySwitch } from './notice'
import { useWindowHistory } from './use-window-history'

const { t, locale } = useI18n()
const { state, unreachable, run } = useWindowHistory()

const switchedOn = computed(() => windowHistorySwitch(state.value))
const label = computed(() => windowHistoryLabel(state.value))
const notice = computed(() => windowHistoryNotice(state.value, unreachable.value))

/** What the open report dialog is about. */
const reportSubject = shallowRef<WindowReportSubject>()

const range = computed(() => {
  const loss = notice.value?.loss
  if (!loss)
    return {}
  const time = ({ at }: { at: string }) => intlFormat(at, { dateStyle: 'short', timeStyle: 'medium' }, { locale: locale.value })
  return { from: time(loss.from), to: time(loss.to) }
})

const noticeActions: Record<WindowHistoryNoticeAction, { labelKey: string }> = {
  'start': { labelKey: 'tamagotchi.settings.devtools.pages.window-history.action.start' },
  'reload': { labelKey: 'tamagotchi.settings.devtools.pages.window-history.action.try-again' },
  'retry': { labelKey: 'tamagotchi.settings.devtools.pages.window-history.action.try-now' },
  'stop': { labelKey: 'tamagotchi.settings.devtools.pages.window-history.action.stop' },
  'save-off': { labelKey: 'tamagotchi.settings.devtools.pages.window-history.action.save-off' },
}
</script>

<template>
  <section
    :class="['mb-2 p-2', 'rounded-2xl', 'bg-neutral-100/60 dark:bg-neutral-800/40']"
    data-testid="window-history-section"
  >
    <div :class="['mb-2 px-2', 'flex items-center justify-between gap-2', 'text-sm text-neutral-600 dark:text-neutral-300']">
      <h2 :class="['font-medium']">
        {{ t('tamagotchi.settings.devtools.pages.window-history.section') }}
      </h2>
      <span role="status" :class="['flex items-center gap-1.5']">
        <Badge v-if="state?.state === 'recording'" dot />
        {{ t(label.labelKey) }}
      </span>
    </div>

    <div :class="['flex flex-col gap-2']">
      <CheckBar
        :model-value="switchedOn"
        :disabled="state === undefined"
        text="tamagotchi.settings.devtools.pages.window-history.title"
        description="tamagotchi.settings.devtools.pages.window-history.description"
        @update:model-value="enabled => run(enabled ? 'start' : 'stop')"
      />
      <Alert
        v-if="notice"
        :tone="notice.tone"
        :title="t(notice.titleKey, notice.loss?.dropped ?? 1)"
        live="polite"
      >
        <p v-for="{ textKey } in notice.body" :key="textKey">
          {{ t(textKey, range) }}
        </p>
        <template v-if="notice.actions.length" #actions>
          <Button
            v-for="action in notice.actions"
            :key="action"
            size="sm"
            color="neutral"
            variant="secondary"
            @click="run(action)"
          >
            {{ t(noticeActions[action].labelKey) }}
          </Button>
        </template>
      </Alert>
      <p
        v-if="state?.lost && !notice?.loss"
        :class="['px-4', 'text-xs', 'text-amber-700 dark:text-amber-300']"
      >
        {{ t('tamagotchi.settings.devtools.pages.window-history.lost', state.lost) }}
      </p>
      <WindowMarkers :state="state" @mark="run('mark')" @report="marker => reportSubject = { marker }" />
      <Bar
        text="tamagotchi.settings.devtools.pages.window-history.report.title"
        description="tamagotchi.settings.devtools.pages.window-history.report.description"
      >
        <Button
          color="neutral"
          variant="secondary"
          :class="['ml-4 shrink-0']"
          @click="reportSubject = 'range'"
        >
          {{ t('tamagotchi.settings.devtools.pages.window-history.report.button') }}
        </Button>
      </Bar>
      <WindowReport v-model="reportSubject" />
      <Bar
        text="tamagotchi.settings.devtools.pages.window-history.clear.title"
        :description="switchedOn
          ? 'tamagotchi.settings.devtools.pages.window-history.clear.description-recording'
          : 'tamagotchi.settings.devtools.pages.window-history.clear.description-off'"
      >
        <DoubleCheckButton
          color="neutral"
          variant="secondary"
          :class="['ml-4 shrink-0']"
          :disabled="state === undefined || state.state === 'clearing'"
          @confirm="run('clear')"
        >
          {{ t('tamagotchi.settings.devtools.pages.window-history.clear.button') }}
          <template #confirm>
            <span :class="['flex items-center gap-1.5', 'font-bold', 'text-red-600 dark:text-red-400']">
              <span aria-hidden="true" :class="['i-solar:trash-bin-trash-bold', 'size-4']" />
              {{ t('tamagotchi.settings.devtools.pages.window-history.clear.confirm') }}
            </span>
          </template>
          <template #cancel>
            {{ t('tamagotchi.settings.devtools.pages.window-history.clear.cancel') }}
          </template>
        </DoubleCheckButton>
      </Bar>
      <p :class="['px-4 pb-1', 'text-xs', 'text-neutral-500 dark:text-neutral-400']">
        {{ t('tamagotchi.settings.devtools.pages.window-history.storage') }}
      </p>
    </div>
  </section>
</template>
