<script setup lang="ts">
import type { VRMMotionMode } from '@proj-airi/stage-ui-three/stores/vrm-motion'
import type { SelectTabOption } from '@proj-airi/ui'

import type { ModelSettingsRuntimeSnapshot } from './runtime'

import { useModelStore } from '@proj-airi/stage-ui-three/stores/model-store'
import { useVRMMotionSettings, useVRMMotionStatus } from '@proj-airi/stage-ui-three/stores/vrm-motion'
import { Alert, Button, Callout, GhostButton, SelectTab } from '@proj-airi/ui'
import { storeToRefs } from 'pinia'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'

import LibraryStyleControls from './library-style.vue'
import TravelNote from './travel-note.vue'

import { useSettingsStageModel } from '../../../../stores/settings/stage-model'
import { Container, PropertyColor, PropertyNumber, PropertyPoint } from '../../../data-pane'
import { ColorPalette } from '../../../widgets'

const props = withDefaults(defineProps<{
  palette: string[]
  allowExtractColors?: boolean
  runtimeSnapshot: ModelSettingsRuntimeSnapshot
}>(), {
  allowExtractColors: true,
})

defineEmits<{
  (e: 'extractColorsFromModel'): void
}>()

const { t } = useI18n()

const modelStore = useModelStore()
const {
  modelSize,
  maxFps,
  modelOffset,
  cameraFOV,
  modelRotationY,
  cameraDistance,
  trackingMode,

  directionalLightRotation,
  directionalLightIntensity,
  directionalLightColor,

  ambientLightIntensity,
  ambientLightColor,

  hemisphereLightIntensity,
  hemisphereSkyColor,
  hemisphereGroundColor,

  envSelect,
  skyBoxIntensity,
} = storeToRefs(modelStore)
const controlsLocked = computed(() => props.runtimeSnapshot.controlsLocked)

const motionSettings = useVRMMotionSettings()
const motionStatusStore = useVRMMotionStatus()
// The stage keys motion by the selected model; a settings window without a preview has no runtime model id.
const { stageModelSelected: motionModelId } = storeToRefs(useSettingsStageModel())
const motionMode = computed(() => motionSettings.modeFor(motionModelId.value))
/** The stage's status for the model these settings show; another model's status does not apply. */
const motionStatus = computed(() => motionStatusStore.status?.modelId === motionModelId.value ? motionStatusStore.status : null)
const motionModeOptions = computed<SelectTabOption<VRMMotionMode>[]>(() => [
  { value: 'natural', label: t('settings.vrm.motion.mode.options.natural.title'), description: t('settings.vrm.motion.mode.options.natural.description') },
  { value: 'animation', label: t('settings.vrm.motion.mode.options.animation.title'), description: t('settings.vrm.motion.mode.options.animation.description') },
])
const motionFailure = computed(() => {
  const failure = motionStatus.value?.state === 'failed' ? motionStatus.value.failure : null
  if (!failure)
    return null
  if (failure.reason === 'rig')
    return t('settings.vrm.motion.failed.rig')
  return failure.reason === 'unreachable'
    ? t('settings.vrm.motion.failed.unreachable')
    : t('settings.vrm.motion.failed.library', { message: failure.message })
})
const motionTravel = computed(() => {
  const travel = motionStatus.value?.mode === 'natural' ? motionStatus.value.travel : null
  return travel && !travel.available ? travel : null
})

async function setMotionMode(mode: VRMMotionMode) {
  if (motionModelId.value)
    await motionSettings.setMotionMode(motionModelId.value, mode)
}
// Bare numbers and an i18n'd unlimited label, matching the Live2D and Spine frame-rate controls.
const fpsOptions = computed(() => [
  { value: 0, label: t('settings.vrm.fps.options.unlimited') },
  { value: 60, label: '60' },
  { value: 30, label: '30' },
])
const canExtractColors = computed(() => props.runtimeSnapshot.canCapturePreview)
const trackingOptions = computed<{
  value: 'camera' | 'mouse' | 'none'
  label: string
  class: string
}[]>(() => [
  { value: 'camera', label: t('settings.vrm.scale-and-position.eye-tracking-mode.options.option.camera'), class: 'col-start-3' },
  { value: 'mouse', label: t('settings.vrm.scale-and-position.eye-tracking-mode.options.option.mouse'), class: 'col-start-4' },
  { value: 'none', label: t('settings.vrm.scale-and-position.eye-tracking-mode.options.option.disabled'), class: 'col-start-5' },
])

// switch between hemisphere light and sky box
const settingsLockClass = computed(() => {
  return controlsLocked.value ? ['pointer-events-none', 'opacity-60'] : []
})

const envOptions = computed(() => [
  {
    value: 'hemisphere',
    label: t('settings.vrm.environment.hemisphere'),
    icon: envSelect.value === 'hemisphere'
      ? 'i-solar:forbidden-circle-bold rotate-45'
      : 'i-solar:forbidden-circle-linear rotate-45',
  },
  {
    value: 'skyBox',
    label: t('settings.vrm.environment.skybox'),
    icon: envSelect.value === 'skyBox'
      ? 'i-solar:gallery-circle-bold'
      : 'i-solar:gallery-circle-linear',
  },
])
</script>

<template>
  <Container :title="t('settings.vrm.fps.title')" icon="i-solar:speedometer-bold-duotone">
    <p :class="['text-xs', 'text-neutral-500 dark:text-neutral-400']">
      {{ t('settings.vrm.fps.description') }}
    </p>
    <SelectTab v-model="maxFps" :options="fpsOptions" size="sm" :class="['shrink-0']" />
  </Container>
  <Container :title="t('settings.vrm.motion.title')" icon="i-solar:walking-round-bold-duotone">
    <p :class="['text-xs', 'text-neutral-500 dark:text-neutral-400']">
      {{ t('settings.vrm.motion.mode.description') }}
    </p>
    <SelectTab
      :model-value="motionMode"
      :options="motionModeOptions"
      :disabled="!motionModelId"
      size="sm"
      :class="['shrink-0']"
      data-testid="vrm-motion-mode"
      @update:model-value="setMotionMode"
    />
    <Alert v-if="motionFailure" tone="danger" live="assertive" actions-placement="end" data-testid="vrm-motion-failed">
      {{ motionFailure }}
      <template #actions>
        <Button size="sm" variant="primary" @click="motionStatusStore.retry(motionModelId)">
          {{ t('settings.vrm.motion.failed.retry') }}
        </Button>
        <Button size="sm" @click="setMotionMode(motionMode === 'natural' ? 'animation' : 'natural')">
          {{ motionMode === 'natural' ? t('settings.vrm.motion.failed.use-animation') : t('settings.vrm.motion.failed.use-natural') }}
        </Button>
      </template>
    </Alert>
    <TravelNote v-if="motionTravel" :travel="motionTravel" />
    <LibraryStyleControls
      v-if="motionModelId && motionMode === 'natural'"
      :model-value="motionSettings.styleFor(motionModelId)"
      @update:model-value="motionSettings.setStyle(motionModelId, $event)"
    />
  </Container>
  <Container
    :title="t('settings.pages.models.sections.section.scene')"
    icon="i-solar:people-nearby-bold-duotone"
    :class="[
      'rounded-xl',
      'bg-white/80  dark:bg-black/75',
      'backdrop-blur-lg',
    ]"
  >
    <template v-if="allowExtractColors">
      <ColorPalette class="mb-4 mt-2" :colors="palette.map(hex => ({ hex, name: hex }))" mx-auto />
      <Button :disabled="controlsLocked || !canExtractColors" @click="$emit('extractColorsFromModel')">
        {{ t('settings.vrm.theme-color-from-model.button-extract.title') }}
      </Button>
    </template>

    <div grid="~ cols-5 gap-1" p-2 :class="settingsLockClass">
      <PropertyPoint
        v-model:x="modelOffset.x"
        v-model:y="modelOffset.y"
        v-model:z="modelOffset.z"
        :disabled="controlsLocked"
        :label="t('settings.vrm.scale-and-position.position')"
        :x-config="{ min: -modelSize.x * 2, max: modelSize.x * 2, step: modelSize.x / 10000, label: 'X', formatValue: val => val?.toFixed(4) }"
        :y-config="{ min: -modelSize.y * 2, max: modelSize.y * 2, step: modelSize.y / 10000, label: 'Y', formatValue: val => val?.toFixed(4) }"
        :z-config="{ min: -modelSize.z * 2, max: modelSize.z * 2, step: modelSize.z / 10000, label: 'Z', formatValue: val => val?.toFixed(4) }"
      />
      <PropertyNumber
        v-model="cameraFOV"
        :config="{ min: 1, max: 180, step: 1, label: t('settings.vrm.scale-and-position.fov'), disabled: controlsLocked }"
        :label="t('settings.vrm.scale-and-position.fov')"
      />
      <PropertyNumber
        v-model="cameraDistance"
        :config="{ min: modelSize.z, max: modelSize.z * 20, step: modelSize.z / 100, label: t('settings.vrm.scale-and-position.camera-distance'), formatValue: val => val?.toFixed(4), disabled: controlsLocked }"
        :label="t('settings.vrm.scale-and-position.camera-distance')"
      />
      <PropertyNumber
        v-model="modelRotationY"
        :config="{ min: -180, max: 180, step: 1, label: t('settings.vrm.scale-and-position.rotation-y'), disabled: controlsLocked }"
        :label="t('settings.vrm.scale-and-position.rotation-y')"
      />

      <!-- Set eye tracking mode -->
      <div class="text-xs">
        {{ t('settings.vrm.scale-and-position.eye-tracking-mode.title') }}:
      </div>
      <div />
      <template v-for="option in trackingOptions" :key="option.value">
        <GhostButton
          :class="[option.class, 'w-auto']"
          :disabled="controlsLocked"
          size="sm"
          :active="trackingMode === option.value"
          :label="option.label"
          @click="trackingMode = option.value"
        />
      </template>

      <PropertyNumber
        v-model="directionalLightRotation.x"
        :config="{ min: -180, max: 180, step: 1, label: 'RotationXDeg', formatValue: val => val?.toFixed(0), disabled: controlsLocked }"
        :label="t('settings.vrm.light.directional-rotation-x')"
      />
      <PropertyNumber
        v-model="directionalLightRotation.y"
        :config="{ min: -180, max: 180, step: 1, label: 'RotationYDeg', formatValue: val => val?.toFixed(0), disabled: controlsLocked }"
        :label="t('settings.vrm.light.directional-rotation-y')"
      />
      <PropertyColor
        v-model="directionalLightColor"
        :disabled="controlsLocked"
        :label="t('settings.vrm.light.directional-color')"
      />

      <PropertyNumber
        v-model="directionalLightIntensity"
        :config="{ min: 0, max: 10, step: 0.01, label: 'Intensity', disabled: controlsLocked }"
        :label="t('settings.vrm.light.directional-intensity')"
      />

      <PropertyNumber
        v-model="ambientLightIntensity"
        :config="{ min: 0, max: 10, step: 0.01, label: 'Intensity', disabled: controlsLocked }"
        :label="t('settings.vrm.light.ambient-intensity')"
      />
      <PropertyColor
        v-model="ambientLightColor"
        :disabled="controlsLocked"
        :label="t('settings.vrm.light.ambient-color')"
      />
    </div>
    <div>
      <div
        :class="[
          'px-2',
          'pt-2',
          'text-xs',
          'text-neutral-500',
          'dark:text-neutral-400',
        ]"
      >
        {{ t('settings.vrm.environment.title') }}
      </div>
      <div :class="['p-2', ...settingsLockClass]">
        <SelectTab v-model="envSelect" :options="envOptions" :disabled="controlsLocked" size="sm" />
      </div>
      <div v-if="envSelect === 'hemisphere'">
        <!-- hemisphere settings -->
        <div grid="~ cols-5 gap-1" p-2 :class="settingsLockClass">
          <PropertyNumber
            v-model="hemisphereLightIntensity"
            :config="{ min: 0, max: 10, step: 0.01, label: 'Intensity', disabled: controlsLocked }"
            :label="t('settings.vrm.light.hemisphere-intensity')"
          />
          <PropertyColor
            v-model="hemisphereSkyColor"
            :disabled="controlsLocked"
            :label="t('settings.vrm.light.hemisphere-sky-color')"
          />
          <PropertyColor
            v-model="hemisphereGroundColor"
            :disabled="controlsLocked"
            :label="t('settings.vrm.light.hemisphere-ground-color')"
          />
        </div>
      </div>
      <div v-else>
        <!-- skybox settings -->
        <div grid="~ cols-5 gap-1" p-2 :class="settingsLockClass">
          <PropertyNumber
            v-model="skyBoxIntensity"
            :config="{ min: 0, max: 1, step: 0.01, label: 'Intensity', disabled: controlsLocked }"
            :label="t('settings.vrm.skybox.skybox-intensity')"
          />
        </div>
      </div>
    </div>
  </Container>
  <Container
    :title="t('settings.vrm.change-model.title')"
    icon="i-solar:magic-stick-3-bold-duotone"
    inner-class="text-sm"
    :class="[
      'rounded-xl',
      'bg-white/80  dark:bg-black/75',
      'backdrop-blur-lg',
    ]"
  >
    <Callout :label="t('settings.vrm.scale-and-position.model-info-title')">
      <div>
        <div class="text-sm text-neutral-600 space-y-1 dark:text-neutral-400">
          <div class="flex justify-between">
            <span>{{ t('settings.vrm.scale-and-position.model-info-x') }}</span>
            <span>{{ modelSize.x.toFixed(4) }}</span>
          </div>
          <div class="flex justify-between">
            <span>{{ t('settings.vrm.scale-and-position.model-info-y') }}</span>
            <span>{{ modelSize.y.toFixed(4) }}</span>
          </div>
          <div class="flex justify-between">
            <span>{{ t('settings.vrm.scale-and-position.model-info-z') }}</span>
            <span>{{ modelSize.z.toFixed(4) }}</span>
          </div>
        </div>
      </div>
    </Callout>
    <Callout
      theme="lime"
      :label="t('settings.vrm.scale-and-position.tips-title')"
    >
      <div class="text-sm text-neutral-600 space-y-1 dark:text-neutral-400">
        {{ t('settings.vrm.scale-and-position.tips') }}
      </div>
    </Callout>
  </Container>
</template>
