<script setup lang="ts">
import type { LibraryStyle } from '@proj-airi/motion-driver-humanoid/acting'

import { DEFAULT_STYLE, STYLE_LIMITS } from '@proj-airi/motion-driver-humanoid/acting'
import { Button, Collapsible, FieldRange } from '@proj-airi/ui'
import { isEqual } from 'es-toolkit'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

/**
 * The optional acting style of one model, for any renderer whose Natural plays the motion library. The renderer's
 * settings store owns the value; `null` returns the model to its calibrated defaults. MMD Natural keeps its own resting
 * arms, so it hides the arm carriage.
 */
const props = withDefaults(defineProps<{
  modelValue: LibraryStyle
  armCarry?: boolean
}>(), { armCarry: true })

const emit = defineEmits<{
  'update:modelValue': [style: LibraryStyle | null]
}>()

const { t } = useI18n()

const customized = computed(() => !isEqual(props.modelValue, DEFAULT_STYLE))

function set(patch: Partial<LibraryStyle>) {
  emit('update:modelValue', { ...props.modelValue, ...patch })
}

function formatEnergy(value: number) {
  return `${value > 0 ? '+' : ''}${value.toFixed(2)}`
}

function formatDegrees(value: number) {
  return `${value > 0 ? '+' : ''}${value.toFixed(1)}°`
}
</script>

<template>
  <Collapsible>
    <template #trigger="slotProps">
      <button
        type="button"
        :class="['w-full flex items-center gap-2 text-left']"
        :aria-expanded="slotProps.visible"
        @click="slotProps.setVisible(!slotProps.visible)"
      >
        <div :class="['flex-1']">
          <div :class="['flex items-center gap-1 text-sm font-medium']">
            {{ t('settings.natural.style.title') }}
          </div>
          <div :class="['text-xs text-neutral-500 dark:text-neutral-400']">
            {{ t('settings.natural.style.description') }}
          </div>
        </div>
        <div
          :class="[
            'i-solar:alt-arrow-down-linear',
            'shrink-0 text-neutral-500 dark:text-neutral-400',
            'transition-transform duration-250',
            slotProps.visible ? 'rotate-180' : '',
          ]"
        />
      </button>
    </template>
    <div :class="['mt-4 flex flex-col gap-4']">
      <FieldRange
        :model-value="modelValue.energy"
        :min="-STYLE_LIMITS.energy"
        :max="STYLE_LIMITS.energy"
        :step="0.05"
        :label="t('settings.natural.style.energy')"
        :description="t('settings.natural.style.energy-description')"
        :format-value="formatEnergy"
        data-testid="library-style-energy"
        @update:model-value="set({ energy: $event })"
      />
      <FieldRange
        v-if="armCarry"
        :model-value="modelValue.armCarry"
        :min="-STYLE_LIMITS.armCarry"
        :max="STYLE_LIMITS.armCarry"
        :step="0.5"
        :label="t('settings.natural.style.arm-carry')"
        :description="t('settings.natural.style.arm-carry-description')"
        :format-value="formatDegrees"
        data-testid="library-style-arm-carry"
        @update:model-value="set({ armCarry: $event })"
      />
      <Button
        :class="['w-full']"
        :disabled="!customized"
        data-testid="library-style-reset"
        @click="emit('update:modelValue', null)"
      >
        {{ t('settings.natural.style.reset') }}
      </Button>
    </div>
  </Collapsible>
</template>
