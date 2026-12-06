import type { Mark, Rating, SceneSource } from './store'

import { describe, expect, it } from 'vitest'

import { MemoryReviewStore, ReviewRefusal, sceneOf } from './store'
import { poseHeader, TEST_RIG } from './test-recording'

const ELLEN = 'b'.repeat(64)

const source = (over: Parameters<typeof poseHeader>[0] = {}): SceneSource => ({ header: poseHeader(over), run: '/home/user/run' })
const walk = (id: string, createdAt: string) => sceneOf({ id, createdAt, recording: source(), reference: source({ gitSha: 'captured00', seed: 2 }) })
const mark = (order: number, over: Partial<Mark> = {}): Mark => ({ kind: 'mark', at: '2026-01-03T00:00:00.000Z', session: 'first', order, time: 12.5, part: 'head', word: null, note: null, ...over })
const rating = (over: Partial<Rating> = {}): Rating => ({ kind: 'rating', at: '2026-01-03T00:10:00.000Z', rating: 'not-there', commit: 'c0ffee00aa', ...over })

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
})
