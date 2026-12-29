import type { WindowMarkerList, WindowReportFileCopy, WindowReportPreview, WindowReportRequest, WindowReportSaved } from '../../../../shared/eventa'

import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { onScopeDispose, shallowRef } from 'vue'

import { windowReportDiscard, windowReportPreview, windowReportSave } from '../../../../shared/eventa'

export type WindowReportSubject = { marker: WindowMarkerList['markers'][number] } | 'range'

export type WindowReportView
  = | { state: 'empty' }
    | { state: 'reading' }
  /** `saved` is what the last save did, and `copies` what it did with the private files. */
    | Omit<Extract<WindowReportPreview, { status: 'ready' }>, 'status'> & { state: 'ready', saving: boolean, saved: Exclude<WindowReportSaved['status'], 'gone'> | null, copies: WindowReportFileCopy[] }
  /** `failed`: main did not answer. */
    | { state: 'refused', reason: Exclude<WindowReportPreview['status'], 'ready' | 'superseded'> | 'gone' | 'failed' }

/**
 * The report that the user reviews. Main holds the content, and a save sends only its ID and the IDs of the private files
 * to copy, so the file always has the text that `view` shows.
 */
export function useWindowReport() {
  const requestPreview = useElectronEventaInvoke(windowReportPreview)
  const requestSave = useElectronEventaInvoke(windowReportSave)
  const discard = useElectronEventaInvoke(windowReportDiscard)

  const view = shallowRef<WindowReportView>({ state: 'empty' })

  async function preview(request: WindowReportRequest): Promise<void> {
    const reading: WindowReportView = { state: 'reading' }
    view.value = reading
    const answer = await requestPreview(request).catch(() => null)
    // The user changed the choice, closed the report or asked again.
    if (view.value !== reading)
      return
    if (answer?.status === 'ready') {
      const { id, json, events, incomplete } = answer
      view.value = { state: 'ready', id, json, events, incomplete, saving: false, saved: null, copies: [] }
      return
    }
    if (!answer)
      view.value = { state: 'refused', reason: 'failed' }
    else
      view.value = { state: 'refused', reason: answer.status === 'superseded' ? 'gone' : answer.status }
  }

  /** `files` are the IDs of the private files that the user sees as approved. */
  async function save(files: string[]): Promise<void> {
    const reviewed = view.value
    if (reviewed.state !== 'ready' || reviewed.saving)
      return
    const saving = { ...reviewed, saving: true, saved: null, copies: [] }
    view.value = saving
    const { status: saved, files: copies } = await requestSave({ id: reviewed.id, files }).catch(() => ({ status: 'failed' as const, files: [] }))
    if (view.value !== saving)
      return
    view.value = saved === 'gone' ? { state: 'refused', reason: 'gone' } : { ...reviewed, saved, copies }
  }

  /** Drops the report, here and in main. */
  function reset(): void {
    if (view.value.state === 'empty')
      return
    view.value = { state: 'empty' }
    // Main also drops it with the page and with the next request.
    void discard().catch(() => {})
  }

  onScopeDispose(reset)
  return { view, preview, save, reset }
}
