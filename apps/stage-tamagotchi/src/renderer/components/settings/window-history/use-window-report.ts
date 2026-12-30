import type { WindowMarkerList, WindowReportFileCopy, WindowReportPreview, WindowReportRequest, WindowReportSaved } from '../../../../shared/eventa'
import type { ReportFile } from './use-report-files'

import { useElectronEventaContext, useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { onScopeDispose, shallowRef } from 'vue'

import { windowReportDiscard, windowReportPreview, windowReportRevoked, windowReportSave } from '../../../../shared/eventa'

export type WindowReportSubject = { marker: WindowMarkerList['markers'][number] } | 'range'

export type WindowReportView
  = | { state: 'empty' }
    | { state: 'reading' }
  /**
   * `saved` is what the last save did, and `copies` what it did with the private files. `written` has the result of each
   * save that wrote this report.
   */
    | Omit<Extract<WindowReportPreview, { status: 'ready' }>, 'status'> & { state: 'ready', saving: boolean, saved: Exclude<WindowReportSaved['status'], 'gone'> | null, copies: WindowReportFileCopy[], written: WindowReportOutcome[] }
  /** `failed`: main did not answer. */
    | { state: 'refused', reason: Exclude<WindowReportPreview['status'], 'ready' | 'superseded'> | 'gone' | 'failed' }

/** A private file for a save to copy. */
export type ApprovedFile = Pick<ReportFile, 'id' | 'number' | 'kind'>

/** What a save did, with all that the page needs to say so once the report and its files are gone. */
export interface WindowReportOutcome {
  status: Exclude<WindowReportSaved['status'], 'cancelled'>
  files: (Omit<ApprovedFile, 'id'> & { copy: WindowReportFileCopy })[]
}

/**
 * The report that the user reviews. Main holds the content, and a save sends only its ID and the IDs of the private files
 * to copy, so the file always has the text that `view` shows.
 */
export function useWindowReport() {
  const requestPreview = useElectronEventaInvoke(windowReportPreview)
  const requestSave = useElectronEventaInvoke(windowReportSave)
  const discard = useElectronEventaInvoke(windowReportDiscard)

  const view = shallowRef<WindowReportView>({ state: 'empty' })
  /**
   * The results that `view` cannot show, because the user left the report before its save ended, or main revoked it. The
   * save can have written files by then. They stay until the user dismisses them or the page goes.
   */
  const lateOutcomes = shallowRef<WindowReportOutcome[]>([])

  /** The report that main revoked last. It holds one at a time, so an older one cannot arrive any more. */
  let revokedId: string | undefined

  /** Drops the shown report and its files, because main no longer has it. The user did not choose that, so the results stay. */
  function lose(): void {
    if (view.value.state === 'ready')
      lateOutcomes.value = [...lateOutcomes.value, ...view.value.written]
    view.value = { state: 'refused', reason: 'gone' }
  }

  onScopeDispose(useElectronEventaContext().value.on(windowReportRevoked, ({ body }) => {
    revokedId = body?.id
    if (view.value.state === 'ready' && view.value.id === revokedId)
      lose()
  }))

  async function preview(request: WindowReportRequest): Promise<void> {
    const reading: WindowReportView = { state: 'reading' }
    view.value = reading
    const answer = await requestPreview(request).catch(() => null)
    // The user changed the choice, closed the report or asked again.
    if (view.value !== reading)
      return
    if (answer?.status === 'ready' && answer.id !== revokedId) {
      const { id, json, events, incomplete } = answer
      view.value = { state: 'ready', id, json, events, incomplete, saving: false, saved: null, copies: [], written: [] }
      return
    }
    if (!answer)
      view.value = { state: 'refused', reason: 'failed' }
    else
      view.value = { state: 'refused', reason: answer.status === 'superseded' || answer.status === 'ready' ? 'gone' : answer.status }
  }

  /** `files` are the private files that the user sees as approved. */
  async function save(files: ApprovedFile[]): Promise<void> {
    const reviewed = view.value
    if (reviewed.state !== 'ready' || reviewed.saving)
      return
    const saving = { ...reviewed, saving: true, saved: null, copies: [] }
    view.value = saving
    const { status: saved, files: copies } = await requestSave({ id: reviewed.id, files: files.map(({ id }) => id) }).catch(() => ({ status: 'failed' as const, files: [] }))
    const outcomes = saved === 'cancelled' ? [] : [{ status: saved, files: labelCopies(files, copies) }]
    if (view.value !== saving) {
      lateOutcomes.value = [...lateOutcomes.value, ...outcomes]
      return
    }
    if (saved === 'gone')
      lose()
    else
      view.value = { ...reviewed, saved, copies, written: saved === 'saved' ? [...reviewed.written, ...outcomes] : reviewed.written }
  }

  /** Drops the report, here and in main. */
  function reset(): void {
    if (view.value.state === 'empty')
      return
    view.value = { state: 'empty' }
    // Main also drops it with the page and with the next request.
    void discard().catch(() => {})
  }

  function dismiss(outcome: WindowReportOutcome): void {
    lateOutcomes.value = lateOutcomes.value.filter(late => late !== outcome)
  }

  onScopeDispose(() => {
    reset()
    // The page showed these. Only a save that ends from here on adds one that the user did not see.
    lateOutcomes.value = []
  })
  return { view, lateOutcomes, preview, save, reset, dismiss }
}

/** Joins what main did with each file with the name that the user knows it by. */
function labelCopies(files: ApprovedFile[], copies: WindowReportFileCopy[]): WindowReportOutcome['files'] {
  return files.flatMap(({ id, number, kind }) => {
    const copy = copies.find(copy => copy.id === id)
    return copy ? [{ number, kind, copy }] : []
  })
}
