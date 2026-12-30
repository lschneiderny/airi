import type { WindowReportFileCopy, WindowReportFileKind, WindowReportFileReview } from '../../../../shared/eventa'

import { useElectronEventaInvoke } from '@proj-airi/electron-vueuse'
import { computed, onScopeDispose, ref, shallowRef } from 'vue'

import { windowReportChooseFile, windowReportDecideFile } from '../../../../shared/eventa'

export type ReviewedFile = Extract<WindowReportFileReview, { status: 'review' }> & Pick<ReportFile, 'number'>

/** A file that the user approved. */
export interface ReportFile {
  id: string
  /**
   * Names the file to the user from its review to its result, because main never sends its real name. The files of a
   * report count from 1, and no other file gets the number of a rejected or removed one. Main does not know it.
   */
  number: number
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
  let lastNumber = 0
  /** The report is gone, so a late answer about a file means nothing. */
  let closed = false
  /** Main has not answered yet, for example because the file dialog is open. */
  const waiting = ref(false)
  /**
   * The files that a save copies, which are the ones that the list shows as approved. Main copies no other file. It is
   * `null` while a file waits for the dialog or for a decision.
   */
  const approved = computed(() => waiting.value || reviewed.value
    ? null
    : files.value.filter(({ copy }) => !copy || copy.status === 'unreadable' || copy.status === 'failed'))

  async function choose(): Promise<void> {
    if (waiting.value || reviewed.value)
      return
    waiting.value = true
    refusal.value = null
    const answer = await requestFile({ id: report() }).catch(() => ({ status: 'failed' as const }))
    if (closed)
      return
    waiting.value = false
    if (answer.status === 'review') {
      lastNumber += 1
      reviewed.value = { ...answer, number: lastNumber }
    }
    else if (answer.status !== 'cancelled') {
      refusal.value = answer.status
    }
  }

  async function decide(isApproved: boolean): Promise<void> {
    const file = reviewed.value
    if (!file || waiting.value)
      return
    waiting.value = true
    const held = await requestDecision({ id: file.id, approved: isApproved }).catch(() => null)
    if (closed)
      return
    waiting.value = false
    reviewed.value = null
    // Main never saves a file without an approval, so a rejection that did not reach it changes nothing.
    if (!isApproved)
      return
    if (held) {
      files.value.push({ id: file.id, number: file.number, kind: file.kind, sizeBytes: file.bytes.length, copy: null })
      return
    }
    refusal.value = held === null ? 'failed' : 'gone'
    // Without an answer, main can hold the approval. No save names the file, and main need not keep it.
    if (held === null)
      drop(file.id)
  }

  function remove(id: string): void {
    // No save names the file from here on, also when main does not hear of it.
    files.value = files.value.filter(file => file.id !== id)
    drop(id)
  }

  function drop(id: string): void {
    void requestDecision({ id, approved: false }).catch(() => {})
  }

  /** Takes over what a save did. */
  function settle(copies: WindowReportFileCopy[]): void {
    for (const file of files.value)
      file.copy = copies.find(({ id }) => id === file.id) ?? file.copy
  }

  onScopeDispose(() => {
    closed = true
    reviewed.value = null
    files.value = []
  })
  return { reviewed, files, approved, refusal, waiting, choose, decide, remove, settle }
}
