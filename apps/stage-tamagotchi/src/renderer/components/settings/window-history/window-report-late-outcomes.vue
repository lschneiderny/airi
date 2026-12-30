<script setup lang="ts">
import type { WindowReportOutcome } from './use-window-report'

import { Alert } from '@proj-airi/ui'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { useLateOutcomeText } from './late-outcome'

const props = defineProps<{ outcomes: WindowReportOutcome[] }>()
const emit = defineEmits<{ dismiss: [outcome: WindowReportOutcome] }>()

const { t } = useI18n()
const textOf = useLateOutcomeText()
const alerts = computed(() => props.outcomes.map(outcome => ({ outcome, ...textOf(outcome) })))
</script>

<template>
  <Alert
    v-for="({ outcome, tone, title, lines }, index) in alerts"
    :key="index"
    :tone="tone"
    :title="title"
    live="polite"
    dismissible
    :dismiss-label="t('tamagotchi.settings.devtools.pages.window-history.report.late.dismiss')"
    @dismiss="emit('dismiss', outcome)"
  >
    <ul v-if="lines.length">
      <li v-for="line in lines" :key="line">
        {{ line }}
      </li>
    </ul>
  </Alert>
</template>
