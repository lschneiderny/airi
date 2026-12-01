<script setup lang="ts">
import type { DesktopStageDisplay } from './desktop-stage'

import { useMMDPerformanceSettings } from '@proj-airi/stage-ui-mmd/stores'
import { Button, FieldCheckbox, FieldCombobox, FieldRange } from '@proj-airi/ui'
import { storeToRefs } from 'pinia'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import { Section } from '../../../layouts'
import { desktopStageNeedsRelaunch as needsRelaunch, useDesktopStageHost } from './desktop-stage'

/**
 * The Desktop stage section of a renderer's model settings: the host setting, the relaunch, the home display, and the
 * character height. It renders nothing without a provided `DesktopStageHost`.
 */
const props = withDefaults(defineProps<{
  /** Shows Follow me, which needs a character who walks to the new home display. */
  followMe?: boolean
}>(), {
  followMe: false,
})

const { t } = useI18n()

// The character height lives in the MMD performance settings; a Live2D frame on the desktop stage uses it as well.
const performanceSettings = useMMDPerformanceSettings()
const { stageCharacterHeight } = storeToRefs(performanceSettings)

const desktopStage = useDesktopStageHost()
const desktopStageState = computed(() => desktopStage?.state.value ?? null)
const desktopStageExperimental = computed<boolean>({
  get: () => desktopStageState.value?.experimental ?? false,
  set: (enabled) => { void desktopStage?.setExperimental(enabled) },
})
const desktopStageFollowMe = computed<boolean>({
  get: () => desktopStageState.value?.followMe ?? false,
  set: (enabled) => { void desktopStage?.setFollowMe(enabled) },
})
const desktopStageNeedsRelaunch = computed(() => desktopStageState.value !== null && needsRelaunch(desktopStageState.value))

function homeDisplayLabel(display: DesktopStageDisplay) {
  const label = t('settings.mmd.stage.home-display.option', {
    id: display.id,
    width: display.workArea.width,
    height: display.workArea.height,
  })
  return display.primary ? `${label} (${t('settings.mmd.stage.home-display.primary')})` : label
}

const homeDisplayOptions = computed(() => (desktopStageState.value?.displays ?? []).map(display => ({
  label: homeDisplayLabel(display),
  value: display.id,
  description: '',
})))

function setHomeDisplay(value: string | number | undefined) {
  if (typeof value !== 'string' || value === desktopStageState.value?.homeDisplayId)
    return
  void desktopStage?.setHomeDisplay(value)
}

function formatCharacterHeight(value: number) {
  return `${Math.round(value)} pt`
}
</script>

<template>
  <Section
    v-if="desktopStage"
    :title="t('settings.mmd.stage.title')"
    icon="i-solar:monitor-bold-duotone"
    inner-class="text-sm"
    :class="['rounded-xl', 'bg-white/80 dark:bg-black/75', 'backdrop-blur-lg']"
    size="sm"
    :expand="false"
  >
    <p :class="['mb-2', 'text-xs', 'text-neutral-500', 'dark:text-neutral-400']">
      {{ t('settings.mmd.stage.description') }}
    </p>
    <FieldCheckbox
      v-model="desktopStageExperimental"
      :disabled="desktopStageState === null"
      :label="t('settings.mmd.stage.experimental.title')"
      :description="t('settings.mmd.stage.experimental.description')"
    />
    <div
      v-if="desktopStageNeedsRelaunch"
      :class="['flex flex-wrap items-center gap-4']"
    >
      <Button variant="primary" color="primary" @click="desktopStage.relaunch()">
        {{ t('settings.mmd.stage.relaunch.button') }}
      </Button>
      <p :class="['min-w-0 flex-1 basis-full sm:basis-auto', 'text-xs text-neutral-500 dark:text-neutral-400']">
        {{ t('settings.mmd.stage.relaunch.description') }}
      </p>
    </div>
    <template v-if="desktopStageState?.experimental">
      <p
        v-if="desktopStageState.next === 'window'"
        :class="['text-xs text-neutral-500 dark:text-neutral-400']"
      >
        {{ t('settings.mmd.stage.classic-host-notice') }}
      </p>
      <FieldCombobox
        :model-value="desktopStageState?.homeDisplayId ?? ''"
        :options="homeDisplayOptions"
        :disabled="homeDisplayOptions.length < 2"
        :label="t('settings.mmd.stage.home-display.title')"
        :description="t('settings.mmd.stage.home-display.description')"
        @update:model-value="setHomeDisplay"
      />
      <FieldCheckbox
        v-if="props.followMe"
        v-model="desktopStageFollowMe"
        :disabled="homeDisplayOptions.length < 2"
        :label="t('settings.mmd.stage.follow-me.title')"
        :description="t('settings.mmd.stage.follow-me.description')"
      />
      <FieldRange
        :model-value="stageCharacterHeight"
        :min="200"
        :max="1200"
        :step="10"
        :label="t('settings.mmd.stage.character-height.title')"
        :description="t('settings.mmd.stage.character-height.description')"
        :format-value="formatCharacterHeight"
        @update:model-value="value => performanceSettings.update({ stageCharacterHeight: value })"
      />
      <!-- Renderer-specific fields, shown with the others while the setting is on. -->
      <slot />
    </template>
  </Section>
</template>
