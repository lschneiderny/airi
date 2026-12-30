import { mkdir, rename, rm } from 'node:fs/promises'

import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'

import { FIXTURE_SESSION, MARKER_SEGMENT_LINES } from '../../../../shared/window-history/recording.fixtures'
import { FIXTURE_NOW_MS, headerLine, temporaryDirectory, writeSegment } from '../../../diagnostics/command.test-helper'
import { WindowMarkers } from './markers'

let directory: string
let markers: WindowMarkers

function marked(segment: number, state: 'active' | 'completed' = 'completed') {
  return writeSegment(directory, segment, [
    headerLine(segment, { startedBy: 'marker', seq: segment * 10 }),
    MARKER_SEGMENT_LINES[1]!.replace('"seq":21', `"seq":${segment * 10 + 1}`),
  ], { state })
}
const idOf = (segment: number) => ({ id: `${FIXTURE_SESSION}-${segment * 10 + 1}` })

/** Lets a read begin. It needs many more turns of the event loop than this one to end. */
const begun = () => new Promise(resolve => setImmediate(resolve))

beforeEach(async () => {
  vi.useFakeTimers({ now: FIXTURE_NOW_MS, toFake: ['Date'] })
  directory = await temporaryDirectory()
  markers = new WindowMarkers(directory)
  onTestFinished(async () => {
    vi.useRealTimers()
    await rm(directory, { recursive: true, force: true })
  })
})

it('lists nothing from a segment that is deleted while a read is under way', async () => {
  await marked(1)
  await marked(2)
  const reading = markers.list()
  await begun()
  // The file stays, so the read finds it, as it does when it opened the file before the deletion.
  markers.remove({ session: FIXTURE_SESSION, segment: 1 })
  expect(await reading).toMatchObject({ markers: [idOf(2)], total: 1, incomplete: false })
  expect(await markers.list({ ifChanged: true })).toMatchObject({ total: 1 })
})

it('reads once more for the markers that are saved during a read, and not for a removal', async () => {
  await marked(1)
  const reading = markers.list()
  await begun()
  await marked(2)
  markers.expectNew()
  expect(await markers.list({ ifChanged: true })).toMatchObject({ total: 2 })
  await reading

  // Only a read could find this one.
  await marked(3)
  expect(markers.remove({ session: FIXTURE_SESSION, segment: 1 })).toBe(true)
  expect(await markers.list({ ifChanged: true })).toMatchObject({ markers: [idOf(2)], total: 1 })
})

it('keeps the markers that are still there when a later read fails, and says that some can be missing', async () => {
  await marked(1)
  await marked(2)
  await markers.list()
  markers.remove({ session: FIXTURE_SESSION, segment: 1 })
  // Nothing can be read there for now.
  await rename(directory, `${directory}-away`)
  onTestFinished(() => rm(`${directory}-away`, { recursive: true, force: true }))
  await mkdir(directory, { mode: 0o000 })
  expect(await markers.list()).toMatchObject({ markers: [idOf(2)], total: 1, incomplete: true })
  await rm(directory, { recursive: true })
  await rename(`${directory}-away`, directory)
  expect(await markers.list({ ifChanged: true })).toMatchObject({ total: 2, incomplete: false })
})

it('lists nothing from before a clear, also when a read is under way or the next one fails', async () => {
  await marked(1)
  const reading = markers.list()
  await begun()
  // The files stay, as they do when the read opened them before they were moved away.
  expect(markers.removeAll()).toBe(false)
  expect(await reading).toEqual({ markers: [], total: 0, incomplete: false })

  expect(await markers.list()).toMatchObject({ total: 1 })
  expect(markers.removeAll()).toBe(true)
  await rename(directory, `${directory}-away`)
  onTestFinished(() => rm(`${directory}-away`, { recursive: true, force: true }))
  await mkdir(directory, { mode: 0o000 })
  markers.expectNew()
  expect(await markers.list({ ifChanged: true })).toEqual({ markers: [], total: 0, incomplete: true })
})

it('takes the warning back when the damaged segment goes', async () => {
  await marked(1)
  await writeSegment(directory, 2, ['damaged'])
  expect(await markers.list()).toMatchObject({ total: 1, incomplete: true })
  expect(markers.remove({ session: FIXTURE_SESSION, segment: 2 })).toBe(true)
  expect(await markers.list({ ifChanged: true })).toMatchObject({ total: 1, incomplete: false })
})
