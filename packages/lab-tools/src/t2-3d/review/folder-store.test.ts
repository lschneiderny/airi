import type { Answer, Fault, Mark, Rating, SideMark } from './store'

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { reviewSceneMotion3d } from '../cli/review-scene'
import { FolderReviewStore, writeExample, writeFixReview, writeScene } from './folder-store'
import { REVIEW_DIRECTORY } from './pair'
import { poseHeader, TEST_POSE_DATA } from './test-recording'

describe('review store on a folder', () => {
  let root: string | undefined
  afterEach(async () => {
    vi.restoreAllMocks()
    if (root)
      await rm(root, { recursive: true, force: true })
  })

  async function writeRun(name: string, over: Parameters<typeof poseHeader>[0] = {}, data = TEST_POSE_DATA): Promise<string> {
    const run = join(root!, 'runs', name)
    await mkdir(run, { recursive: true })
    await writeFile(join(run, 'pose.json'), JSON.stringify(poseHeader(over)))
    await writeFile(join(run, 'pose.bin'), data)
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

  it('lists the fix review made from two walk runs beside the scenes, and keeps its marks and its answer', async () => {
    root = await mkdtemp(join(tmpdir(), 'motion-review-'))
    const reviewDirectory = join(root, 'store', 'linux', 'main', REVIEW_DIRECTORY)
    const fault: Fault = { issue: { number: 181, title: 'Walk: head looks jerky', url: 'https://example.com/issues/181' }, parts: ['head'], marks: [], words: 'the head bobs like a chicken' }
    const before = await writeRun('walk')
    // The same mesh one unit to the side: other poses of the same scenario, seed and rig.
    const after = await writeRun('walk-fixed', { gitSha: 'fixed00bb' }, new Uint8Array(new Float32Array([0, 0, 0, 1, 1, 0, 0]).buffer))
    const unchanged = await writeRun('walk-unchanged', { gitSha: 'fixed00bb' })
    const otherSeed = await writeRun('walk-seed-2', { gitSha: 'fixed00bb', seed: 2 })
    const subjects: unknown[] = []
    const make = (runs: { before: string, after: string }) => writeFixReview(reviewDirectory, runs, (subject) => {
      subjects.push(subject)
      return fault
    }, '2026-01-04T00:00:00.000Z')

    await expect(make({ before, after: otherSeed })).rejects.toThrow(/two seeds/)
    await expect(make({ before, after: unchanged })).rejects.toThrow(/the same poses/)
    // A refused pair never asks what its fix answers.
    expect(subjects).toEqual([])
    await writeScene(reviewDirectory, { recording: before })
    const { fixReview } = await make({ before, after })
    expect(subjects).toEqual([{ scenario: 'walk', rig: { assetSha256: fixReview.rig.assetSha256 } }])
    // The same two recordings for the same issue are the same fix review.
    await expect(make({ before, after })).rejects.toThrow(/already holds this fix review/)
    // The page shows the id, so it names neither run's commit.
    expect(fixReview.id).toMatch(/^fix-181-walk-s1-[0-9a-f]{8}$/)
    // Another checkout that makes it draws the same side, and the store lists the two copies as one.
    const elsewhere = await writeFixReview(join(root, 'store', 'linux', 'other', REVIEW_DIRECTORY), { before, after }, () => fault, '2026-01-04T00:00:00.000Z')
    expect(elsewhere.fixReview).toEqual(fixReview)

    const store = new FolderReviewStore([join(root, 'store')])
    expect(await store.scenes()).toHaveLength(1)
    expect((await store.fixReviews()).map(stored => stored.fixReview)).toEqual([fixReview])
    expect(fixReview).toMatchObject({ before: { commit: 'c0ffee00aa', run: before }, after: { commit: 'fixed00bb', run: after }, fault })
    expect(await store.file(fixReview.id, 'before.pose.bin')).toEqual(await readFile(join(before, 'pose.bin')))
    expect(await store.file(fixReview.id, 'after.pose.bin')).toEqual(await readFile(join(after, 'pose.bin')))

    const mark: SideMark = { kind: 'mark', at: '2026-01-05T00:00:00.000Z', session: '2026-01-04T23:50:00.000Z', order: 1, time: 3, part: 'left-arm', word: 'stiff', note: null, side: 'left' }
    const answer: Answer = { kind: 'answer', at: '2026-01-05T00:01:00.000Z', gone: 'yes', goneSide: 'left', worse: true }
    await store.append(fixReview.id, mark)
    await store.append(fixReview.id, answer)

    const reopened = new FolderReviewStore([reviewDirectory])
    expect(await reopened.fixReviews()).toEqual([{ fixReview, marks: [mark], takenBack: [], answer, blind: true, revealed: true }])

    // Two entries sent together are checked one after the other: the answer stands, so the mark is refused.
    const lone = await writeFixReview(reviewDirectory, { before: after, after: before }, () => fault, '2026-01-04T00:00:00.000Z')
    const together = await Promise.allSettled([
      reopened.append(lone.fixReview.id, { ...answer, goneSide: null, gone: 'no', worse: false }),
      reopened.append(lone.fixReview.id, mark),
    ])
    expect(together.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
  })

  it('lists a word example apart from the scenes and the fix reviews, and takes no entry for it', async () => {
    root = await mkdtemp(join(tmpdir(), 'motion-review-'))
    const reviewDirectory = join(root, 'store', 'linux', 'main', REVIEW_DIRECTORY)
    const unbroken = await writeRun('walk')
    const broken = await writeRun('walk-arms-swing-x3', {}, new Uint8Array(new Float32Array([0, 0, 0, 1, 1, 0, 0]).buffer))
    const alike = await writeRun('walk-alike')
    const otherSeed = await writeRun('walk-seed-2', { seed: 2 }, new Uint8Array(new Float32Array([0, 0, 0, 1, 1, 0, 0]).buffer))
    const recipe = { fault: 'arms-swing-x3', broken: 'The arm generator\'s motion is three times as large.', arguments: ['--scenario=walk', '--seed=1', '--seconds=30', '--warmup=10', '--fault=arms-swing-x3'] }
    const make = (runs: { broken: string, unbroken: string }) => writeExample(reviewDirectory, { word: 'too-much', runs, recipe }, '2026-01-04T00:00:00.000Z')

    await expect(make({ broken: alike, unbroken })).rejects.toThrow(/broke nothing/)
    await expect(make({ broken: otherSeed, unbroken })).rejects.toThrow(/two seeds/)
    await writeScene(reviewDirectory, { recording: unbroken })
    const { example, written } = await make({ broken, unbroken })
    expect(written).toBe(true)
    // Made again, as by a build run a second time, the example the store holds is kept.
    expect(await make({ broken, unbroken })).toMatchObject({ example, written: false })
    expect(example).toMatchObject({ word: 'too-much', scenario: 'walk', broken: { run: broken }, unbroken: { run: unbroken }, recipe })
    expect(example.id).toMatch(/^example-too-much-walk-s1-[0-9a-f]{8}$/)

    const store = new FolderReviewStore([join(root, 'store')])
    expect(await store.examples()).toEqual([example])
    // An example is no review material: never a scene to rate or mark, nor a fix review to answer.
    expect((await store.scenes()).map(stored => stored.scene.id)).not.toContain(example.id)
    expect(await store.scenes()).toHaveLength(1)
    expect(await store.fixReviews()).toEqual([])
    expect(await store.file(example.id, 'broken.pose.bin')).toEqual(await readFile(join(broken, 'pose.bin')))
    expect(await store.file(example.id, 'unbroken.pose.json')).toEqual(await readFile(join(unbroken, 'pose.json')))
    const mark: Mark = { kind: 'mark', at: '2026-01-05T00:00:00.000Z', session: '2026-01-04T23:50:00.000Z', order: 1, time: 3, part: 'left-arm', word: 'too-much', note: null }
    await expect(store.append(example.id, mark)).rejects.toThrow(/word example, which takes no marks/)
  })
})
