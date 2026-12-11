import type { Mark, Rating } from './store'

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { reviewSceneMotion3d } from '../cli/review-scene'
import { FolderReviewStore, writeScene } from './folder-store'
import { REVIEW_DIRECTORY } from './pair'
import { poseHeader, TEST_POSE_DATA } from './test-recording'

describe('review store on a folder', () => {
  let root: string | undefined
  afterEach(async () => {
    vi.restoreAllMocks()
    if (root)
      await rm(root, { recursive: true, force: true })
  })

  async function writeRun(name: string, over: Parameters<typeof poseHeader>[0] = {}): Promise<string> {
    const run = join(root!, 'runs', name)
    await mkdir(run, { recursive: true })
    await writeFile(join(run, 'pose.json'), JSON.stringify(poseHeader(over)))
    await writeFile(join(run, 'pose.bin'), TEST_POSE_DATA)
    return run
  }

  it('lists the scene the command makes from a walk run and its reference, and keeps what is appended to it', async () => {
    root = await mkdtemp(join(tmpdir(), 'motion-review-'))
    const context = { repoRoot: root, cwd: root, signal: new AbortController().signal }
    const reviewDirectory = join(root, 'store', 'linux', 'main', REVIEW_DIRECTORY)
    const run = await writeRun('walk')
    const reference = await writeRun('walk-captured', { gitSha: 'captured00', seed: 2 })
    const stand = await writeRun('stand-captured', { scenario: 'idle' })
    const printed = vi.spyOn(console, 'info').mockImplementation(() => {})
    const refused = vi.spyOn(console, 'error').mockImplementation(() => {})

    expect(await reviewSceneMotion3d([run, '--reference', stand, '--store', reviewDirectory], context)).toBe(2)
    expect(refused).toHaveBeenLastCalledWith(expect.stringContaining('scenario idle'))
    // A folder of another name would be written and never listed.
    expect(await reviewSceneMotion3d([run, '--store', join(root, 'scenes')], context)).toBe(2)
    expect(refused).toHaveBeenLastCalledWith(expect.stringContaining('not a motion-review directory'))
    expect(await reviewSceneMotion3d([run, '--reference', reference, '--store', reviewDirectory], context)).toBe(0)
    expect(printed).toHaveBeenCalledWith(expect.stringContaining('lists 1 scene.'))
    // The same two recordings are the same scene, which is never written over.
    expect(await reviewSceneMotion3d([run, '--reference', reference, '--store', reviewDirectory], context)).toBe(2)

    // Read from the QA store's root, as the site reads every machine's and checkout's scenes.
    const store = new FolderReviewStore([join(root, 'store')])
    const [{ scene }] = await store.scenes()
    expect(scene.scenario).toBe('walk')
    expect(scene.recording).toEqual({ commit: 'c0ffee00aa', dirty: false, seed: 1, run })
    expect(scene.reference).toEqual({ commit: 'captured00', dirty: false, seed: 2, run: reference })
    expect(await store.file(scene.id, 'recording.pose.bin')).toEqual(await readFile(join(run, 'pose.bin')))
    expect(await store.file(scene.id, 'reference.pose.json')).toEqual(await readFile(join(reference, 'pose.json')))

    const mark: Mark = { kind: 'mark', at: '2026-01-03T00:00:00.000Z', session: '2026-01-02T23:50:00.000Z', order: 1, time: 12.5, part: 'head', word: 'too-much', note: null }
    const rating: Rating = { kind: 'rating', at: '2026-01-03T00:10:00.000Z', rating: 'not-there', commit: 'c0ffee00aa' }
    await store.append(scene.id, mark)
    await store.append(scene.id, rating)

    // Named twice, by the root and by its own directory, the scene's entries are still read once.
    const [reopened] = await new FolderReviewStore([reviewDirectory, join(root, 'store')]).scenes()
    expect(reopened.marks).toEqual([mark])
    expect(reopened.ratings).toEqual([rating])
  })

  it('lists a scene that two checkouts made once, with the marks of both', async () => {
    root = await mkdtemp(join(tmpdir(), 'motion-review-'))
    const run = await writeRun('walk')
    const checkouts = ['main', 'other'].map(checkout => join(root!, 'store', 'linux', checkout, REVIEW_DIRECTORY))
    // Two review sessions, the first held before the second checkout made the scene.
    const [before, after] = ['2026-01-02T23:50:00.000Z', '2026-01-03T00:04:00.000Z']
    const mark = (session: string, order = 1): Mark => ({ kind: 'mark', at: '2026-01-03T00:00:00.000Z', session, order, time: 12.5, part: 'head', word: null, note: null })
    const { scene } = await writeScene(checkouts[1], { recording: run })
    const first = new FolderReviewStore([checkouts[1]])
    await first.append(scene.id, mark(before))
    await first.append(scene.id, mark(before, 2))
    await writeScene(checkouts[0], { recording: run })

    const store = new FolderReviewStore([join(root, 'store')])
    await store.append(scene.id, mark(after))
    // The retraction lands in the first directory by path, the mark it takes back is in the other one.
    await store.append(scene.id, { kind: 'retraction', at: '2026-01-03T00:05:00.000Z', session: before, order: 2 })
    const listed = await store.scenes()

    expect(listed).toHaveLength(1)
    expect(listed[0].marks.map(made => [made.session, made.order]).sort()).toEqual([[before, 1], [after, 1]])
    expect(await readFile(join(checkouts[0], scene.id, 'review.jsonl'), 'utf8')).toContain('"retraction"')
  })
})
