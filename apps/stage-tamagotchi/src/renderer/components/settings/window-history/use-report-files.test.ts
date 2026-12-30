import type { WindowReportFileReview } from '../../../../shared/eventa'

import { createContext, defineInvoke, defineInvokeHandler } from '@moeru/eventa'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { effectScope } from 'vue'

import { windowReportChooseFile, windowReportDecideFile } from '../../../../shared/eventa'
import { useReportFiles } from './use-report-files'

const openContext = () => createContext()
const main = vi.hoisted(() => ({}) as { context: ReturnType<typeof openContext> })

vi.mock('@proj-airi/electron-vueuse', async importOriginal => ({
  ...await importOriginal<typeof import('@proj-airi/electron-vueuse')>(),
  useElectronEventaInvoke: (event: Parameters<typeof defineInvoke>[1]) => defineInvoke(main.context, event),
}))

const decisions: { id: string, approved: boolean }[] = []
/** What happens to the answer of main after it took the decision. */
let answer: () => boolean

beforeEach(() => {
  main.context = openContext()
  decisions.length = 0
  answer = () => true
  let chosen = 0
  defineInvokeHandler(main.context, windowReportChooseFile, (): WindowReportFileReview => {
    chosen += 1
    return { status: 'review', id: `file-${chosen}`, kind: 'log', bytes: new TextEncoder().encode('canary'), hidden: [] }
  })
  defineInvokeHandler(main.context, windowReportDecideFile, (decision) => {
    decisions.push(decision)
    return answer()
  })
})

function openFiles() {
  const scope = effectScope()
  onTestFinished(() => scope.stop())
  return { ...scope.run(() => useReportFiles(() => 'report'))!, close: () => scope.stop() }
}

function lose(): never {
  throw new Error('no answer')
}

it('leaves a file out when the answer to its approval is lost, and takes the approval back', async () => {
  const { choose, decide, approved, files, reviewed, refusal } = openFiles()
  expect(approved.value).toEqual([])
  await choose()
  expect(approved.value).toBeNull()
  answer = lose
  await decide(true)

  expect(files.value).toEqual([])
  expect(approved.value).toEqual([])
  expect(reviewed.value).toBeNull()
  expect(refusal.value).toBe('failed')
  await vi.waitFor(() => expect(decisions).toEqual([{ id: 'file-1', approved: true }, { id: 'file-1', approved: false }]))
})

it('leaves a removed file out of the next save, also when main does not answer', async () => {
  const { choose, decide, remove, approved, files } = openFiles()
  const approvedIds = () => approved.value?.map(({ id }) => id)
  for (let count = 0; count < 2; count += 1) {
    await choose()
    await decide(true)
  }
  expect(approvedIds()).toEqual(['file-1', 'file-2'])
  answer = lose
  remove('file-1')
  expect(approvedIds()).toEqual(['file-2'])
  expect(files.value.map(({ id }) => id)).toEqual(['file-2'])
  await vi.waitFor(() => expect(decisions.at(-1)).toEqual({ id: 'file-1', approved: false }))
})

it('names each file by the number that its review had, and gives the number of a rejected or removed one to no other', async () => {
  const { choose, decide, remove, settle, reviewed, files } = openFiles()
  for (const [number, isApproved] of [[1, true], [2, false], [3, true], [4, true]] as const) {
    await choose()
    expect(reviewed.value?.number).toBe(number)
    await decide(isApproved)
    if (number === 3)
      remove('file-1')
  }
  settle([{ id: 'file-3', status: 'failed' }])
  expect(files.value.map(({ id, number }) => [id, number])).toEqual([['file-3', 3], ['file-4', 4]])
})

it('names the files that a save could not copy again, and no used or dropped approval', async () => {
  const { choose, decide, settle, approved } = openFiles()
  for (let count = 0; count < 5; count += 1) {
    await choose()
    await decide(true)
  }
  settle([
    { id: 'file-1', status: 'saved', name: 'airi-window-report-log.txt' },
    { id: 'file-2', status: 'changed' },
    { id: 'file-3', status: 'unreadable' },
    { id: 'file-4', status: 'failed' },
    { id: 'file-5', status: 'gone' },
  ])
  expect(approved.value?.map(({ id }) => id)).toEqual(['file-3', 'file-4'])
})

it('holds no file after its report is gone, also when the answer about one comes later', async () => {
  const { choose, decide, close, reviewed, files } = openFiles()
  await choose()
  await decide(true)
  await choose()
  expect(reviewed.value).not.toBeNull()
  const deciding = decide(true)
  close()
  expect(reviewed.value).toBeNull()
  await deciding
  expect(files.value).toEqual([])

  const other = openFiles()
  const choosing = other.choose()
  other.close()
  await choosing
  expect(other.reviewed.value).toBeNull()
})
