import type { WindowReportFileCopy, WindowReportFileKind, WindowReportFileReview } from '../../../../shared/eventa'

import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { ref, shallowRef } from 'vue'

import { windowReportChooseFile, windowReportDecideFile } from '../../../../shared/eventa'

export type ReviewedFile = Extract<WindowReportFileReview, { status: 'review' }>

/** A file that the user approved. */
export interface ReportFile {
  id: string
  kind: WindowReportFileKind
  sizeBytes: number
  /** What the last save did with it. */
  copy: WindowReportFileCopy | null
}

/** The private files of the report with the ID `report`. Main drops them with the report. */
export function useReportFiles(report: () => string) {
  const requestFile = useElectronEventaInvoke(windowReportChooseFile)
  const requestDecision = useElectronEventaInvoke(windowReportDecideFile)

  /** The file that waits for a decision. */
  const reviewed = shallowRef<ReviewedFile | null>(null)
  const files = ref<ReportFile[]>([])
  const refusal = shallowRef<Exclude<WindowReportFileReview['status'], 'review' | 'cancelled'> | null>(null)
  /** Main has not answered yet, for example because the file dialog is open. */
  const waiting = ref(false)

  async function choose(): Promise<void> {
    if (waiting.value || reviewed.value)
      return
    waiting.value = true
    refusal.value = null
    const answer = await requestFile({ id: report() }).catch(() => ({ status: 'failed' as const }))
    waiting.value = false
    if (answer.status === 'review')
      reviewed.value = answer
    else if (answer.status !== 'cancelled')
      refusal.value = answer.status
  }

  async function decide(approved: boolean): Promise<void> {
    const file = reviewed.value
    if (!file || waiting.value)
      return
    waiting.value = true
    const held = await requestDecision({ id: file.id, approved }).catch(() => false)
    waiting.value = false
    reviewed.value = null
    // Main never saves a file without an approval, so a rejection that did not reach it changes nothing.
    if (!approved)
      return
    if (held)
      files.value.push({ id: file.id, kind: file.kind, sizeBytes: file.bytes.length, copy: null })
    else
      refusal.value = 'gone'
  }

  async function remove(id: string): Promise<void> {
    const removed = await requestDecision({ id, approved: false }).catch(() => false)
    if (removed)
      files.value = files.value.filter(file => file.id !== id)
    else
      refusal.value = 'failed'
  }

  /** Takes over what a save did. */
  function settle(copies: WindowReportFileCopy[]): void {
    for (const file of files.value)
      file.copy = copies.find(({ id }) => id === file.id) ?? file.copy
  }

  return { reviewed, files, refusal, waiting, choose, decide, remove, settle }
}
