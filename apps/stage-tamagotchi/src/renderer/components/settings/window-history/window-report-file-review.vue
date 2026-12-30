<script setup lang="ts">
import type { ReviewedFile } from './use-report-files'

import { formatBytes } from '@proj-airi/stage-ui/libs/inference/format-bytes'
import { Alert, Button, GhostButton } from '@proj-airi/ui'
import { useObjectUrl } from '@vueuse/core'
import { computed, ref } from 'vue'
import { useI18n } from 'vue-i18n'

import WindowReportFileText from './window-report-file-text.vue'

import { fileKinds } from './file-kinds'

/** One file for the life of the component. Give it the ID of the file as its key. */
const props = defineProps<{ file: ReviewedFile, deciding: boolean }>()
const emit = defineEmits<{ decide: [approved: boolean] }>()

const { t } = useI18n()

const picture = useObjectUrl(() => props.file.kind === 'image' ? new Blob([props.file.bytes], { type: 'image/png' }) : undefined)
const pictureState = ref<'loading' | 'shown' | 'broken'>('loading')
const actualSize = ref(false)
/** Keeps a byte order mark, which a decoder drops by default. */
const text = computed(() => props.file.kind === 'image' ? '' : new TextDecoder('utf-8', { ignoreBOM: true }).decode(props.file.bytes))
const hidden = computed(() => props.file.hidden.map(({ type, text }) => `${type}\n${text}`).join('\n\n'))
const canApprove = computed(() => props.file.kind !== 'image' || pictureState.value === 'shown')
</script>

<template>
  <div
    :class="['flex flex-col gap-2 p-3', 'rounded-lg', 'bg-neutral-50 dark:bg-neutral-950']"
    data-testid="window-report-file-review"
  >
    <p :class="['text-sm']">
      {{ t('tamagotchi.settings.devtools.pages.window-history.report.files.label', { number: file.number }) }}
      <span :class="['ml-1', 'text-xs text-neutral-500 dark:text-neutral-400']">{{ t(fileKinds[file.kind].labelKey) }}, {{ formatBytes(file.bytes.length) }}</span>
    </p>
    <p :class="['text-xs text-neutral-500 dark:text-neutral-400']">
      {{ t('tamagotchi.settings.devtools.pages.window-history.report.files.review') }}
    </p>

    <template v-if="file.kind === 'image'">
      <Alert v-if="pictureState === 'broken'" tone="danger" live="polite">
        {{ t('tamagotchi.settings.devtools.pages.window-history.report.files.broken') }}
      </Alert>
      <template v-else>
        <div tabindex="0" :class="['max-h-[40dvh] overflow-auto', 'rounded-lg', 'bg-neutral-100 dark:bg-neutral-800']">
          <img
            v-if="picture"
            :src="picture"
            :alt="t('tamagotchi.settings.devtools.pages.window-history.report.files.content')"
            :class="[actualSize ? 'max-w-none' : 'max-w-full']"
            @load="pictureState = 'shown'"
            @error="pictureState = 'broken'"
          >
        </div>
        <GhostButton size="sm" :class="['self-end']" :active="actualSize" :aria-pressed="actualSize" @click="actualSize = !actualSize">
          {{ t('tamagotchi.settings.devtools.pages.window-history.report.files.actual-size') }}
        </GhostButton>
      </template>
      <template v-if="hidden">
        <p :class="['text-xs text-amber-700 dark:text-amber-300']">
          {{ t('tamagotchi.settings.devtools.pages.window-history.report.files.hidden') }}
        </p>
        <WindowReportFileText :text="hidden" :label="t('tamagotchi.settings.devtools.pages.window-history.report.files.hidden-content')" />
      </template>
    </template>
    <WindowReportFileText v-else :text="text" :label="t('tamagotchi.settings.devtools.pages.window-history.report.files.content')" />

    <div :class="['flex justify-end gap-2']">
      <Button size="sm" color="neutral" variant="secondary" :disabled="deciding" @click="emit('decide', false)">
        {{ t('tamagotchi.settings.devtools.pages.window-history.report.files.reject') }}
      </Button>
      <Button size="sm" color="primary" variant="secondary" :disabled="deciding || !canApprove" @click="emit('decide', true)">
        {{ t('tamagotchi.settings.devtools.pages.window-history.report.files.approve') }}
      </Button>
    </div>
  </div>
</template>
