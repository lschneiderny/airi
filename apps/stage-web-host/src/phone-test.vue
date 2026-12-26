<script setup lang="ts">
import type { CoreReading } from './core-meter'
import type { FrameReading } from './frame-meter'

import { errorMessageFrom } from '@moeru/std'
import { Live2DScene } from '@proj-airi/stage-ui-live2d/components/scenes'
import { useSettingsLive2d } from '@proj-airi/stage-ui-live2d/composables/live2d'
import { storeToRefs } from 'pinia'
import { onMounted, onUnmounted, ref } from 'vue'

import { connectBench } from './bench/client'
import { LOAD_TIMEOUT_MS } from './bench/protocol'
import { installCoreMeter } from './core-meter'
import { createFrameMeter } from './frame-meter'

/** One reading per this many milliseconds. */
const READING_WINDOW_MS = 2000

/** The sample model that the desktop app also downloads at build time. */
const STOCK_MODEL_URL = '/assets/live2d/models/hiyori_free_zh.zip'

const { live2dMotionDriver, live2dShadowEnabled, live2dRenderScale } = storeToRefs(useSettingsLive2d())

const scene = ref<InstanceType<typeof Live2DScene>>()

const modelSrc = ref<string>()
const modelId = ref<string>()
const reading = ref<FrameReading>()
const core = ref<CoreReading>()
const errors = ref<string[]>([])
const device = ref('')

let frameHandle = 0
let blobUrl: string | undefined
/** Counts model loads. A download that ends after a newer load, or after a bench run began, is dropped. */
let loads = 0

// The dev server's bench drives this page and collects its readings; a built page has no bench.
const bench = connectBench({
  device: describeDevice,
  settings: { driver: live2dMotionDriver, scale: live2dRenderScale, shadow: live2dShadowEnabled },
  showZip,
  showStockModel,
  dropPendingLoads: () => { loads += 1 },
  captureFrame: async () => scene.value?.captureFrame(),
})

function show(id: string, src: string) {
  errors.value = []
  reading.value = undefined
  core.value = undefined
  modelId.value = id
  modelSrc.value = src
}

/**
 * Shows a ZIP file from memory. A model from a plain URL goes through the model cache, which needs a secure page,
 * and the test page is opened over plain HTTP on the local network.
 */
function showZip(name: string, zip: Blob) {
  loads += 1
  if (blobUrl)
    URL.revokeObjectURL(blobUrl)
  blobUrl = URL.createObjectURL(zip)
  show(name, `zip://${blobUrl}`)
}

function chooseModel(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0]
  if (file)
    showZip(file.name, file)
}

async function showStockModel() {
  loads += 1
  const load = loads
  try {
    const response = await fetch(STOCK_MODEL_URL, { signal: AbortSignal.timeout(LOAD_TIMEOUT_MS) })
    if (!response.ok)
      throw new Error(`The stock model did not download: HTTP ${response.status}`)
    const zip = await response.blob()
    if (load === loads)
      showZip('hiyori_free_zh.zip', zip)
  }
  catch (error) {
    if (load === loads)
      report(error)
  }
}

function report(error: unknown) {
  // A window error without an error object arrives as its message text.
  const message = typeof error === 'string' ? error : errorMessageFrom(error) ?? 'Unknown error'
  errors.value = [...errors.value, message]
  bench?.error(message)
}

function reportWindowError(event: ErrorEvent) {
  report(event.error ?? event.message)
}

function reportRejection(event: PromiseRejectionEvent) {
  report(event.reason)
}

function describeDevice() {
  const gl = document.createElement('canvas').getContext('webgl2')
  const maxTexture = gl ? gl.getParameter(gl.MAX_TEXTURE_SIZE) as number : 0
  return `${window.innerWidth}x${window.innerHeight} at ${window.devicePixelRatio}x, largest texture ${maxTexture || 'unknown'}`
}

onMounted(() => {
  device.value = describeDevice()
  window.addEventListener('error', reportWindowError)
  window.addEventListener('unhandledrejection', reportRejection)

  const meter = createFrameMeter(READING_WINDOW_MS)
  const coreMeter = installCoreMeter()
  const tick = (nowMs: number) => {
    const frames = meter.frame(nowMs)
    if (frames) {
      const updates = coreMeter?.read()
      // Animation frames follow the display, which can run faster than the scene's frame cap. While a model draws,
      // the frame rate is the rate of its core updates, one per drawn frame.
      const next = updates?.updates ? { ...frames, fps: updates.updates * 1000 / frames.windowMs } : frames
      reading.value = next
      core.value = updates
      bench?.reading(next, updates)
    }
    frameHandle = requestAnimationFrame(tick)
  }
  frameHandle = requestAnimationFrame(tick)
})

onUnmounted(() => {
  cancelAnimationFrame(frameHandle)
  window.removeEventListener('error', reportWindowError)
  window.removeEventListener('unhandledrejection', reportRejection)
  bench?.dispose()
  if (blobUrl)
    URL.revokeObjectURL(blobUrl)
})
</script>

<template>
  <main :class="['fixed inset-0 flex flex-col', 'bg-neutral-100 text-neutral-900 dark:bg-neutral-950 dark:text-neutral-100']">
    <div :class="['relative min-h-0 flex-1']">
      <Live2DScene
        v-if="modelSrc"
        ref="scene"
        :key="modelSrc"
        :model-src="modelSrc"
        :model-id="modelId"
        @error="report"
      />
      <p v-else :class="['absolute inset-0 flex items-center justify-center p-6 text-center text-sm']">
        Choose a Live2D model ZIP file. It stays on this device.
      </p>
    </div>

    <footer :class="['flex flex-col gap-1 p-3 text-xs font-mono', 'pb-[max(0.75rem,env(safe-area-inset-bottom))]']">
      <fieldset :disabled="bench?.busy.value" :class="['contents']">
        <div :class="['flex flex-wrap items-center gap-2 text-sm']">
          <input type="file" accept=".zip,application/zip" @change="chooseModel">
          <button type="button" :class="['underline']" @click="showStockModel">
            Stock model
          </button>
        </div>
        <div :class="['flex flex-wrap items-center gap-3']">
          <label>
            Driver
            <select v-model="live2dMotionDriver" :class="['bg-transparent']">
              <option value="natural">natural</option>
              <option value="universal">universal</option>
            </select>
          </label>
          <label>
            Scale
            <select v-model.number="live2dRenderScale" :class="['bg-transparent']">
              <option :value="1">1</option>
              <option :value="2">2</option>
              <option :value="3">3</option>
            </select>
          </label>
          <label>
            <input v-model="live2dShadowEnabled" type="checkbox">
            Shadow
          </label>
        </div>
      </fieldset>
      <p>{{ device }}</p>
      <p v-if="reading">
        {{ reading.fps.toFixed(1) }} fps, worst frame {{ reading.worstFrameMs.toFixed(0) }} ms, {{ reading.longFrames }} long frames
      </p>
      <p v-if="core && core.updates">
        core {{ (core.updateMs / core.updates).toFixed(1) }} ms per update, {{ (core.updateMs / READING_WINDOW_MS * 100).toFixed(0) }}% of the time
      </p>
      <p v-if="core && core.drawables">
        rig {{ core.drawables }} drawables, {{ core.vertices }} vertices, {{ core.parameters }} parameters
      </p>
      <p v-for="(message, index) in errors" :key="index" :class="['text-red-600 dark:text-red-400']">
        {{ message }}
      </p>
    </footer>
  </main>
</template>
