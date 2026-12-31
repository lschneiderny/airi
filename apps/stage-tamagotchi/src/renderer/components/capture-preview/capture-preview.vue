<script setup lang="ts">
import type { CaptureReview } from '../../../shared/eventa'

import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { formatBytes } from '@proj-airi/stage-ui/libs/inference/format-bytes'
import { Alert, Button, GhostButton } from '@proj-airi/ui'
import { useDevicePixelRatio, useObjectUrl, useTitle } from '@vueuse/core'
import { computed, onMounted, ref, shallowRef, useTemplateRef } from 'vue'
import { useI18n } from 'vue-i18n'

import WindowTitleBar from '../Window/TitleBar.vue'
import CapturePreviewTimer from './capture-preview-timer.vue'

import { capturePreviewApprove, capturePreviewGet, capturePreviewReject } from '../../../shared/eventa'
import { windowRoles } from '../settings/window-inspection/window-roles'

const { t } = useI18n()
const get = useElectronEventaInvoke(capturePreviewGet)
const approve = useElectronEventaInvoke(capturePreviewApprove)
const reject = useElectronEventaInvoke(capturePreviewReject)
const { pixelRatio } = useDevicePixelRatio()

const review = shallowRef<CaptureReview>()
const imageState = ref<'loading' | 'shown' | 'broken'>('loading')
const actualSize = ref(false)
const imageArea = useTemplateRef<HTMLElement>('imageArea')
const url = useObjectUrl(() => review.value && new Blob([new Uint8Array(review.value.image)], { type: 'image/png' }))

const title = computed(() => t('tamagotchi.settings.devtools.pages.window-inspection.capture.review.window-title'))
useTitle(title)

const facts = computed(() => review.value && t('tamagotchi.settings.devtools.pages.window-inspection.capture.review.facts', {
  role: t(windowRoles[review.value.role].labelKey),
  id: review.value.window,
  width: review.value.width,
  height: review.value.height,
  size: formatBytes(review.value.image.length),
}))
/** One pixel of the image for one pixel of the screen, as in the window that it shows. */
const actualWidth = computed(() => review.value && { width: `${review.value.width / pixelRatio.value}px` })

onMounted(async () => {
  // Enter and Space do nothing here, so a key press that arrives as the window opens decides nothing.
  imageArea.value?.focus()
  try {
    review.value = await get()
  }
  catch {
    imageState.value = 'broken'
  }
})

/** Main closes the window with the review, so no answer comes. */
function decide(send: () => Promise<void>): void {
  send().catch(() => {})
}
</script>

<template>
  <WindowTitleBar
    :title="title"
    icon="i-solar:camera-square-bold"
    :class="['text-sm text-neutral-800 dark:text-neutral-100']"
  />
  <div
    :class="[
      'h-100dvh flex flex-col gap-3 overflow-y-auto px-4 pb-4 pt-13',
      'text-sm text-neutral-800 dark:text-neutral-100',
      'bg-neutral-100 dark:bg-neutral-900',
    ]"
  >
    <div :class="['flex flex-col gap-1']">
      <h1 :class="['text-base font-medium']">
        {{ t('tamagotchi.settings.devtools.pages.window-inspection.capture.review.title') }}
      </h1>
      <p :class="['min-h-5', 'text-neutral-500 dark:text-neutral-400']">
        {{ facts }}
      </p>
    </div>

    <Alert v-if="imageState === 'broken'" tone="danger" live="polite">
      {{ t('tamagotchi.settings.devtools.pages.window-inspection.capture.review.broken') }}
    </Alert>
    <div
      ref="imageArea"
      tabindex="0"
      role="group"
      :aria-label="t('tamagotchi.settings.devtools.pages.window-inspection.capture.review.image')"
      :class="[
        'min-h-40 flex flex-1',
        actualSize ? 'overflow-auto' : 'overflow-hidden',
        'rounded-lg',
        'bg-neutral-200/60 dark:bg-neutral-800',
        'outline-none focus-visible:outline-2 focus-visible:outline-primary-500',
      ]"
    >
      <img
        v-if="url && imageState !== 'broken'"
        :src="url"
        :alt="facts"
        :draggable="false"
        :style="actualSize ? actualWidth : undefined"
        :class="['transparent-parts m-auto shrink-0', actualSize ? 'max-w-none' : 'max-h-full max-w-full object-contain']"
        @load="imageState = 'shown'"
        @error="imageState = 'broken'"
        @contextmenu.prevent
      >
    </div>
    <div :class="['flex items-center justify-between gap-2', 'text-xs text-neutral-500 dark:text-neutral-400']">
      <p>
        {{ actualSize
          ? t('tamagotchi.settings.devtools.pages.window-inspection.capture.review.scroll')
          : t('tamagotchi.settings.devtools.pages.window-inspection.capture.review.whole') }}
      </p>
      <GhostButton size="sm" :class="['shrink-0']" :active="actualSize" :aria-pressed="actualSize" @click="actualSize = !actualSize">
        {{ t('tamagotchi.settings.devtools.pages.window-inspection.capture.review.actual-size') }}
      </GhostButton>
    </div>

    <p :class="['text-neutral-600 dark:text-neutral-300']">
      {{ t('tamagotchi.settings.devtools.pages.window-inspection.capture.review.text') }}
    </p>

    <div :class="['flex flex-col gap-3']">
      <CapturePreviewTimer v-if="review" :expires-at-ms="review.expiresAtMs" />
      <div :class="['flex flex-wrap justify-end gap-2']">
        <Button color="neutral" variant="secondary" @click="decide(reject)">
          {{ t('tamagotchi.settings.devtools.pages.window-inspection.capture.review.reject') }}
        </Button>
        <!-- Nothing puts the focus here, so an approval is always a press that was meant for this button. -->
        <Button color="primary" variant="secondary" :disabled="imageState !== 'shown'" @click="decide(approve)">
          {{ t('tamagotchi.settings.devtools.pages.window-inspection.capture.review.approve') }}
        </Button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Shows light and dark content on a transparent part of a window, so that nothing in the image stays unseen. */
.transparent-parts {
  background: repeating-conic-gradient(rgb(163 163 163) 0 25%, rgb(115 115 115) 0 50%) 0 0 / 16px 16px;
}
</style>
