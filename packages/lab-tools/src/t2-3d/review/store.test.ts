import type { Answer, Example, Fault, Mark, Rating, Retraction, SceneSource, SideMark } from './store'

import { describe, expect, it } from 'vitest'

import { fixReviewOf, MemoryReviewStore, recordingOn, ReviewRefusal, sceneOf, standingRating } from './store'
import { poseHeader, TEST_POSE_DATA, TEST_RIG } from './test-recording'

const ELLEN = 'b'.repeat(64)
const FIRST_SESSION = '2026-01-02T23:50:00.000Z'

const source = (over: Parameters<typeof poseHeader>[0] = {}): SceneSource => ({ header: poseHeader(over), run: '/home/user/run' })
const walk = (id: string, createdAt: string) => sceneOf({ id, createdAt, recording: source(), reference: source({ gitSha: 'captured00', seed: 2 }) })
const mark = (order: number, over: Partial<Mark> = {}): Mark => ({ kind: 'mark', at: '2026-01-03T00:00:00.000Z', session: FIRST_SESSION, order, time: 12.5, part: 'head', word: null, note: null, ...over })
const rating = (over: Partial<Rating> = {}): Rating => ({ kind: 'rating', at: '2026-01-03T00:10:00.000Z', rating: 'not-there', commit: 'c0ffee00aa', ...over })
const retraction = (order: number, at: string): Retraction => ({ kind: 'retraction', at, session: FIRST_SESSION, order })

describe('sceneOf', () => {
  it('names the scenario, the rig and both runs', () => {
    const scene = walk('walk-1', '2026-01-01T00:00:00.000Z')

    expect(scene.scenario).toBe('walk')
    expect(scene.rig.assetSha256).toBe(TEST_RIG)
    expect(scene.recording).toEqual({ commit: 'c0ffee00aa', dirty: false, seed: 1, run: '/home/user/run' })
    expect(scene.reference).toEqual({ commit: 'captured00', dirty: false, seed: 2, run: '/home/user/run' })
  })

  it('needs no reference', () => {
    expect(sceneOf({ id: 'talk-1', createdAt: '2026-01-01T00:00:00.000Z', recording: source({ scenario: 'speak' }) }).reference).toBeNull()
  })

  it('refuses a reference recorded on another rig', () => {
    expect(() => sceneOf({ id: 'x', createdAt: '2026-01-01T00:00:00.000Z', recording: source(), reference: source({ assetSha256: ELLEN }) })).toThrow(ReviewRefusal)
  })

  it('refuses a reference of another scenario', () => {
    expect(() => sceneOf({ id: 'x', createdAt: '2026-01-01T00:00:00.000Z', recording: source(), reference: source({ scenario: 'idle' }) })).toThrow(ReviewRefusal)
  })

  it('refuses a recording that names no model', () => {
    expect(() => sceneOf({ id: 'x', createdAt: '2026-01-01T00:00:00.000Z', recording: source({ assetSha256: null }) })).toThrow(ReviewRefusal)
  })
})

describe('review store in memory', () => {
  it('lists scenes oldest first', async () => {
    const store = new MemoryReviewStore([{ scene: walk('later', '2026-01-02T00:00:00.000Z') }, { scene: walk('earlier', '2026-01-01T00:00:00.000Z') }])

    expect((await store.scenes()).map(stored => stored.scene.id)).toEqual(['earlier', 'later'])
  })

  it('gives back a scene\'s marks and ratings in the order they were appended', async () => {
    const store = new MemoryReviewStore([{ scene: walk('walk-1', '2026-01-01T00:00:00.000Z') }, { scene: walk('walk-2', '2026-01-02T00:00:00.000Z') }])
    const worst = mark(1, { word: 'too-much', note: 'bobs like a chicken' })
    const second = mark(2, { part: 'left-arm', time: 30 })

    await store.append('walk-1', worst)
    await store.append('walk-1', rating())
    await store.append('walk-1', second)
    await store.append('walk-1', rating({ at: '2026-01-04T00:00:00.000Z', rating: 'close' }))
    const [first, other] = await store.scenes()

    expect(first.marks).toEqual([worst, second])
    expect(first.ratings.map(given => given.rating)).toEqual(['not-there', 'close'])
    expect(other.marks).toEqual([])
    expect(other.ratings).toEqual([])
  })

  it('serves a scene\'s files, and nothing for a file or a scene it does not hold', async () => {
    const bytes = new Uint8Array([1, 2, 3])
    const store = new MemoryReviewStore([{ scene: walk('walk-1', '2026-01-01T00:00:00.000Z'), files: { 'recording.pose.bin': bytes } }])

    expect(await store.file('walk-1', 'recording.pose.bin')).toEqual(bytes)
    expect(await store.file('walk-1', 'reference.pose.bin')).toBeUndefined()
    expect(await store.file('missing', 'recording.pose.bin')).toBeUndefined()
  })

  it('refuses an entry for a scene it does not hold', async () => {
    const store = new MemoryReviewStore([{ scene: walk('walk-1', '2026-01-01T00:00:00.000Z') }])

    await expect(store.append('missing', mark(1))).rejects.toThrow(ReviewRefusal)
  })

  it('refuses a mark before the recording\'s first frame, and keeps nothing of it', async () => {
    const store = new MemoryReviewStore([{ scene: walk('walk-1', '2026-01-01T00:00:00.000Z') }])

    await expect(store.append('walk-1', mark(1, { time: -1 }))).rejects.toThrow(ReviewRefusal)
    expect((await store.scenes())[0].marks).toEqual([])
  })

  it('refuses a rating that names another commit than the scene\'s recording', async () => {
    const store = new MemoryReviewStore([{ scene: walk('walk-1', '2026-01-01T00:00:00.000Z') }])

    await expect(store.append('walk-1', rating({ commit: 'captured00' }))).rejects.toThrow(ReviewRefusal)
  })

  it('lists a mark as last revised, in the place it was first made', async () => {
    const store = new MemoryReviewStore([{ scene: walk('walk-1', '2026-01-01T00:00:00.000Z') }])
    const revised = mark(1, { at: '2026-01-03T00:02:00.000Z', word: 'jerky', note: 'on every step' })

    await store.append('walk-1', mark(1))
    await store.append('walk-1', mark(2, { at: '2026-01-03T00:01:00.000Z', part: 'left-arm' }))
    await store.append('walk-1', revised)

    expect((await store.scenes())[0].marks).toEqual([revised, mark(2, { at: '2026-01-03T00:01:00.000Z', part: 'left-arm' })])
  })

  it('keeps a mark that was taken back apart from the listed ones, and lists it again once it is put back', async () => {
    const store = new MemoryReviewStore([{ scene: walk('walk-1', '2026-01-01T00:00:00.000Z') }])
    const kept = mark(2, { part: 'hips' })
    const putBack = mark(1, { at: '2026-01-03T00:02:00.000Z' })

    await store.append('walk-1', mark(1))
    await store.append('walk-1', kept)
    await store.append('walk-1', retraction(1, '2026-01-03T00:01:00.000Z'))
    expect(await store.scenes()).toMatchObject([{ marks: [kept], takenBack: [mark(1)] }])

    await store.append('walk-1', putBack)
    expect(await store.scenes()).toMatchObject([{ marks: [putBack, kept], takenBack: [] }])
  })

  it('refuses to take back a mark the scene does not list', async () => {
    const store = new MemoryReviewStore([{ scene: walk('walk-1', '2026-01-01T00:00:00.000Z') }])
    await store.append('walk-1', mark(1))
    await store.append('walk-1', retraction(1, '2026-01-03T00:01:00.000Z'))

    // Neither a mark that was never made nor one that is already taken back.
    await expect(store.append('walk-1', retraction(2, '2026-01-03T00:02:00.000Z'))).rejects.toThrow(ReviewRefusal)
    await expect(store.append('walk-1', retraction(1, '2026-01-03T00:02:00.000Z'))).rejects.toThrow(ReviewRefusal)
  })
})

describe('standingRating', () => {
  const older = walk('walk-older', '2026-01-01T00:00:00.000Z')
  const newer = sceneOf({ id: 'walk-newer', createdAt: '2026-01-05T00:00:00.000Z', recording: source({ gitSha: 'fixed00bb' }) })

  it('carries a rating forward to a later recording of the same scenario and rig until the owner rates again', async () => {
    const store = new MemoryReviewStore([{ scene: older }, { scene: newer }])
    const first = rating()
    await store.append(older.id, first)

    expect(standingRating(await store.scenes(), newer)).toEqual({ rating: first, given: older })

    const again = rating({ at: '2026-01-06T00:00:00.000Z', rating: 'close', commit: 'fixed00bb' })
    await store.append(newer.id, again)

    expect(standingRating(await store.scenes(), newer)).toEqual({ rating: again, given: newer })
    expect(standingRating(await store.scenes(), older)).toEqual({ rating: again, given: newer })
  })

  it('carries nothing to another scenario or another rig', async () => {
    const stand = sceneOf({ id: 'stand', createdAt: '2026-01-02T00:00:00.000Z', recording: source({ scenario: 'idle' }) })
    const otherRig = sceneOf({ id: 'walk-ellen', createdAt: '2026-01-02T00:00:00.000Z', recording: source({ assetSha256: ELLEN }) })
    const store = new MemoryReviewStore([{ scene: older }, { scene: stand }, { scene: otherRig }])
    await store.append(older.id, rating())

    expect(standingRating(await store.scenes(), stand)).toBeUndefined()
    expect(standingRating(await store.scenes(), otherRig)).toBeUndefined()
  })
})

const FAULT: Fault = {
  issue: { number: 181, title: 'Walk: head looks jerky', url: 'https://example.com/issues/181' },
  parts: ['head'],
  marks: [{ scene: 'walk-1', part: 'head', time: 12.5, word: 'jerky', note: 'bobs like a chicken' }],
  words: null,
}
const fixOf = (id: string, createdAt: string, after: Parameters<typeof poseHeader>[0] = {}) => fixReviewOf({ id, createdAt, before: source(), after: source({ gitSha: 'fixed00bb', ...after }), beforeSide: 'right', fault: FAULT })
const headFix = fixOf('fix-181', '2026-01-04T00:00:00.000Z')
const sideMark = (order: number, over: Partial<SideMark> = {}): SideMark => ({ ...mark(order), part: 'left-arm', side: 'left', ...over })
const answer = (over: Partial<Answer> = {}): Answer => ({ kind: 'answer', at: '2026-01-05T00:00:00.000Z', gone: 'yes', goneSide: 'left', worse: false, ...over })
const answerRetraction = (at: string) => ({ kind: 'answer-retraction' as const, at })

describe('fixReviewOf', () => {
  it('names the scenario, the rig, both runs, the side of the recording before the fix and the fault', () => {
    expect(headFix).toMatchObject({
      scenario: 'walk',
      rig: { assetSha256: TEST_RIG },
      before: { commit: 'c0ffee00aa', seed: 1 },
      after: { commit: 'fixed00bb', seed: 1 },
      beforeSide: 'right',
      fault: FAULT,
    })
    expect(recordingOn(headFix, 'right')).toBe('before')
    expect(recordingOn(headFix, 'left')).toBe('after')
  })

  it('refuses runs that differ in scenario, in seed, in rig or in warm-up, and a run that names no model', () => {
    expect(() => fixOf('x', '2026-01-04T00:00:00.000Z', { scenario: 'idle' })).toThrow(/two scenarios/)
    expect(() => fixOf('x', '2026-01-04T00:00:00.000Z', { seed: 2 })).toThrow(/two seeds/)
    expect(() => fixOf('x', '2026-01-04T00:00:00.000Z', { assetSha256: ELLEN })).toThrow(/two rigs/)
    // A mark's time must be the same moment of both recordings.
    expect(() => fixReviewOf({ id: 'x', createdAt: '2026-01-04T00:00:00.000Z', before: source(), after: { ...source(), header: { ...poseHeader(), scoredFrom: 5 } }, beforeSide: 'left', fault: FAULT })).toThrow(/two warm-ups/)
    expect(() => fixReviewOf({ id: 'x', createdAt: '2026-01-04T00:00:00.000Z', before: source({ assetSha256: null }), after: source(), beforeSide: 'left', fault: FAULT })).toThrow(ReviewRefusal)
  })
})

describe('fix reviews of the review store in memory', () => {
  const stored = async (store: MemoryReviewStore) => (await store.fixReviews())[0]

  it('lists fix reviews oldest first, apart from the scenes, and serves their files', async () => {
    const bytes = new Uint8Array([1, 2, 3])
    const store = new MemoryReviewStore(
      [{ scene: walk('walk-1', '2026-01-01T00:00:00.000Z') }],
      [{ fixReview: fixOf('later', '2026-01-06T00:00:00.000Z') }, { fixReview: headFix, files: { 'before.pose.bin': bytes } }],
    )

    expect((await store.fixReviews()).map(listed => listed.fixReview.id)).toEqual(['fix-181', 'later'])
    expect((await store.scenes()).map(listed => listed.scene.id)).toEqual(['walk-1'])
    expect(await store.file('fix-181', 'before.pose.bin')).toEqual(bytes)
    expect(await store.file('fix-181', 'after.pose.bin')).toBeUndefined()
  })

  it('starts without an answer, with no side seen', async () => {
    const store = new MemoryReviewStore([], [{ fixReview: headFix }])

    expect(await stored(store)).toEqual({ fixReview: headFix, marks: [], takenBack: [], answer: null, blind: false, revealed: false })
  })

  it('keeps the answer that the fault is gone on one side and nothing got worse, given blind', async () => {
    const store = new MemoryReviewStore([], [{ fixReview: headFix }])

    await store.append('fix-181', answer())

    expect(await stored(store)).toMatchObject({ answer: answer(), blind: true, revealed: true })
  })

  it('keeps the marks of what got worse with their sides, as last revised, and the answer given with them', async () => {
    const store = new MemoryReviewStore([], [{ fixReview: headFix }])
    const revised = sideMark(1, { at: '2026-01-03T00:02:00.000Z', word: 'stiff' })

    await store.append('fix-181', sideMark(1))
    await store.append('fix-181', sideMark(2, { at: '2026-01-03T00:01:00.000Z', part: 'hips', side: 'right' }))
    await store.append('fix-181', revised)
    await store.append('fix-181', retraction(2, '2026-01-03T00:03:00.000Z'))
    await store.append('fix-181', answer({ gone: 'partly', worse: true }))

    expect(await stored(store)).toMatchObject({
      marks: [revised],
      takenBack: [sideMark(2, { at: '2026-01-03T00:01:00.000Z', part: 'hips', side: 'right' })],
      answer: { gone: 'partly', goneSide: 'left', worse: true },
    })
  })

  it('refuses a mark without its side, and an answer or a rating where the item takes none', async () => {
    const store = new MemoryReviewStore([{ scene: walk('walk-1', '2026-01-01T00:00:00.000Z') }], [{ fixReview: headFix }])

    await expect(store.append('fix-181', mark(1))).rejects.toThrow(ReviewRefusal)
    await expect(store.append('fix-181', rating())).rejects.toThrow(ReviewRefusal)
    await expect(store.append('walk-1', answer())).rejects.toThrow(ReviewRefusal)
    await expect(store.append('walk-1', sideMark(1))).rejects.toThrow(ReviewRefusal)
  })

  it('refuses an answer that names no side for a fault that is gone, or a side for one that is not', async () => {
    const store = new MemoryReviewStore([], [{ fixReview: headFix }])

    await expect(store.append('fix-181', answer({ gone: 'yes', goneSide: null }))).rejects.toThrow(/names the side/)
    await expect(store.append('fix-181', answer({ gone: 'partly', goneSide: null }))).rejects.toThrow(/names the side/)
    await expect(store.append('fix-181', answer({ gone: 'no', goneSide: 'left' }))).rejects.toThrow(/names no side/)
    await store.append('fix-181', answer({ gone: 'no', goneSide: null }))
    expect((await stored(store)).answer?.gone).toBe('no')
  })

  it('refuses "something got worse" without a mark, and "nothing got worse" while a mark is listed', async () => {
    const store = new MemoryReviewStore([], [{ fixReview: headFix }])

    await expect(store.append('fix-181', answer({ worse: true }))).rejects.toThrow(/needs a mark/)
    await store.append('fix-181', sideMark(1))
    await expect(store.append('fix-181', answer({ worse: false }))).rejects.toThrow(/take them back/)

    // A mark that was taken back is not listed, so nothing got worse.
    await store.append('fix-181', retraction(1, '2026-01-03T00:01:00.000Z'))
    await store.append('fix-181', answer({ worse: false }))
    expect((await stored(store)).answer?.worse).toBe(false)
  })

  it('takes nothing but the answer\'s retraction while an answer stands', async () => {
    const store = new MemoryReviewStore([], [{ fixReview: headFix }])
    await store.append('fix-181', sideMark(1))
    await store.append('fix-181', answer({ worse: true }))

    await expect(store.append('fix-181', sideMark(2, { at: '2026-01-06T00:00:00.000Z' }))).rejects.toThrow(/take the answer back/)
    await expect(store.append('fix-181', retraction(1, '2026-01-06T00:00:00.000Z'))).rejects.toThrow(/take the answer back/)
    await expect(store.append('fix-181', answer({ at: '2026-01-06T00:00:00.000Z', gone: 'no', goneSide: null, worse: true }))).rejects.toThrow(/take the answer back/)
    expect((await stored(store)).marks).toEqual([sideMark(1)])
  })

  it('takes an answer back, keeps the sides seen, and lists a second answer as not blind', async () => {
    const store = new MemoryReviewStore([], [{ fixReview: headFix }])
    await expect(store.append('fix-181', answerRetraction('2026-01-05T00:00:00.000Z'))).rejects.toThrow(/no answer to take back/)

    await store.append('fix-181', answer())
    await store.append('fix-181', answerRetraction('2026-01-05T00:01:00.000Z'))
    expect(await stored(store)).toMatchObject({ answer: null, blind: false, revealed: true })
    await expect(store.append('fix-181', answerRetraction('2026-01-05T00:02:00.000Z'))).rejects.toThrow(/no answer to take back/)

    const second = answer({ at: '2026-01-05T00:03:00.000Z', gone: 'no', goneSide: null })
    await store.append('fix-181', second)
    expect(await stored(store)).toMatchObject({ answer: second, blind: false, revealed: true })
  })
})

describe('word examples of the review store in memory', () => {
  const example: Example = {
    schema: 'airi.motion-review-example/v1',
    id: 'example-jerky-walk-s1-0000beef',
    createdAt: '2026-01-04T00:00:00.000Z',
    word: 'jerky',
    scenario: 'walk',
    rig: { assetSha256: TEST_RIG },
    broken: { commit: 'c0ffee00aa', dirty: false, seed: 1, run: '/home/user/runs/walk-arms-stepped' },
    unbroken: { commit: 'c0ffee00aa', dirty: false, seed: 1, run: '/home/user/runs/walk' },
    recipe: { fault: 'arms-stepped', broken: 'stepped', arguments: ['--scenario=walk', '--fault=arms-stepped'] },
  }

  it('lists examples apart from scenes and fix reviews, serves their files and refuses every entry', async () => {
    const store = new MemoryReviewStore([], [], [{ example, files: { 'broken.pose.bin': TEST_POSE_DATA } }])
    expect(await store.examples()).toEqual([example])
    expect(await store.scenes()).toEqual([])
    expect(await store.fixReviews()).toEqual([])
    expect(await store.file(example.id, 'broken.pose.bin')).toEqual(TEST_POSE_DATA)
    await expect(store.append(example.id, { kind: 'rating', at: '2026-01-05T00:00:00.000Z', rating: 'close', commit: 'c0ffee00aa' })).rejects.toThrow(ReviewRefusal)
  })
})
