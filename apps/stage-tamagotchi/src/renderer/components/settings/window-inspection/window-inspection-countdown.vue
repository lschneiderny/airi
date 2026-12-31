<script setup lang="ts">
import { formatClockDuration } from '@proj-airi/stage-ui/utils'
import { useNow } from '@vueuse/core'
import { intlFormat, millisecondsToSeconds } from 'date-fns'
import { millisecondsInSecond } from 'date-fns/constants'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

const props = defineProps<{ expiresAtMs: number }>()

const { t, locale } = useI18n()
/** Runs only while this shows, which is during a session. Main ends the session by its own clock. */
const now = useNow({ interval: millisecondsInSecond })

const remaining = computed(() => formatClockDuration(millisecondsToSeconds(props.expiresAtMs - now.value.getTime())))
const end = computed(() => intlFormat(props.expiresAtMs, { timeStyle: 'medium' }, { locale: locale.value }))
</script>

<template>
  <p role="timer" :class="['text-sm tabular-nums', 'text-neutral-700 dark:text-neutral-200']">
    {{ t('tamagotchi.settings.devtools.pages.window-inspection.remaining', { remaining, end }) }}
  </p>
</template>
