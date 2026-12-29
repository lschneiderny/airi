<script setup lang="ts">
import { GhostButton } from '@proj-airi/ui'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'

import { textParts, visibleText } from './file-text'

const props = defineProps<{
  text: string
  /** The accessible name of the text. */
  label: string
}>()

const { t } = useI18n()

const parts = computed(() => textParts(props.text))
const part = ref(0)
watch(parts, () => part.value = 0)
const shown = computed(() => visibleText(parts.value[part.value] ?? ''))
</script>

<template>
  <div :class="['flex flex-col gap-1']">
    <!-- The key puts a new part at its first line. -->
    <pre
      :key="part"
      tabindex="0"
      role="region"
      :aria-label="label"
      :class="['max-h-[40dvh] overflow-y-auto p-3', 'rounded-lg', 'select-text whitespace-pre-wrap break-all font-mono text-xs', 'bg-neutral-100 dark:bg-neutral-800']"
      v-text="shown"
    />
    <div v-if="parts.length > 1" :class="['flex items-center justify-end gap-2', 'text-xs text-neutral-500 dark:text-neutral-400']">
      <span role="status">{{ t('tamagotchi.settings.devtools.pages.window-history.report.files.part', { part: part + 1, total: parts.length }) }}</span>
      <GhostButton size="sm" :disabled="part === 0" @click="part -= 1">
        {{ t('tamagotchi.settings.devtools.pages.window-history.report.files.previous') }}
      </GhostButton>
      <GhostButton size="sm" :disabled="part === parts.length - 1" @click="part += 1">
        {{ t('tamagotchi.settings.devtools.pages.window-history.report.files.next') }}
      </GhostButton>
    </div>
  </div>
</template>
