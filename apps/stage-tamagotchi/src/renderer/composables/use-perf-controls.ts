import type { PerfRecordingState, PerfTraceState } from '../../shared/eventa'

import { useElectronEventaContext, useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { computed, onMounted, onUnmounted, ref } from 'vue'

import { perfRecordingChanged, perfRecordingGet, perfRecordingSetEnabled, perfTraceCapture, perfTraceGet, perfTraceState } from '../../shared/eventa'

/**
 * The developer page's perf controls: the perf recording switch and the Chromium trace capture, kept current from
 * the main process. Call it once in the page's setup. The page reads the recording state with `readPerfRecording`
 * from its own mounted hook; the trace state is read from a mounted hook that this composable registers.
 */
export function usePerfControls() {
  const eventaContext = useElectronEventaContext()
  const getPerfRecording = useElectronEventaInvoke(perfRecordingGet)
  const setPerfRecordingEnabled = useElectronEventaInvoke(perfRecordingSetEnabled)
  const perfRecording = ref<PerfRecordingState>()
  const perfRecordingBusy = ref(false)
  // While AIRI_PERF_RECORD overrides, the toggle stores the choice for the next launch but cannot change this session.
  const perfRecordingEnvControlled = computed(() => perfRecording.value?.source === 'env')

  const stopPerfRecordingListener = eventaContext.value.on(perfRecordingChanged, (event) => {
    perfRecording.value = event.body
  })
  onUnmounted(stopPerfRecordingListener)

  async function readPerfRecording() {
    perfRecording.value = await getPerfRecording()
  }

  async function updatePerfRecording(enabled: boolean | undefined) {
    perfRecordingBusy.value = true
    try {
      perfRecording.value = await setPerfRecordingEnabled({ enabled: enabled === true })
    }
    finally {
      perfRecordingBusy.value = false
    }
  }

  const capturePerfTrace = useElectronEventaInvoke(perfTraceCapture)
  const getPerfTrace = useElectronEventaInvoke(perfTraceGet)
  const perfTrace = ref<PerfTraceState>()
  const perfTraceError = ref<string | null>(null)
  let perfTraceEventArrived = false
  const stopPerfTraceListener = eventaContext.value.on(perfTraceState, (event) => {
    perfTraceEventArrived = true
    perfTrace.value = event.body
  })
  // A window that opens during or after a capture asks for the state instead of waiting for the next change.
  // An event that arrives while the answer is in flight is newer than the answer, so the answer is dropped.
  onMounted(async () => {
    const state = await getPerfTrace()
    if (!perfTraceEventArrived)
      perfTrace.value = state
  })
  onUnmounted(stopPerfTraceListener)

  async function captureChromiumTrace() {
    const result = await capturePerfTrace({ seconds: 10 })
    perfTraceError.value = 'error' in result ? result.error : null
  }

  return {
    perfRecording,
    perfRecordingBusy,
    perfRecordingEnvControlled,
    readPerfRecording,
    updatePerfRecording,
    perfTrace,
    perfTraceError,
    captureChromiumTrace,
  }
}
