import type { Mark, Rating, Retraction, SceneSource } from './store'

import { describe, expect, it } from 'vitest'

import { MemoryReviewStore, ReviewRefusal, sceneOf, standingRating } from './store'
import { poseHeader, TEST_RIG } from './test-recording'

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
