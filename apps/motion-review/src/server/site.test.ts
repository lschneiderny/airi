import type { Mark, Rating, StoredScene } from '@proj-airi/lab-tools/t2-3d/review/store'

import type { FixReviewView } from '../fix-review-view'

import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { exampleOf, fixReviewOf, MemoryReviewStore, sceneOf } from '@proj-airi/lab-tools/t2-3d/review/store'
import { PoseRecorder } from '@proj-airi/qa-tools/t2-3d/pose-recording'
import { Bone, BufferGeometry, Skeleton, SkinnedMesh } from 'three'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ModelIndex } from './model-index'
import { ReviewSite } from './site'

const MODEL_BYTES = new TextEncoder().encode('a model file')
const MODEL_HASH = createHash('sha256').update(MODEL_BYTES).digest('hex')
const OTHER_HASH = 'b'.repeat(64)
/** A review session, named by the time it started. */
const SESSION = '2026-12-06T10:04:00.000Z'
const RECORDING = new Uint8Array(new Float32Array([0, 0, 0, 1, 0, 0, 0]).buffer)

/** The header of a one-frame recording of `MODEL_HASH`'s rig; a scene reads only its run, scenario and rig. */
function header(gitSha: string) {
  return {
    kind: 'motion3d-pose-recording' as const,
    version: 1 as const,
    source: { scenario: { id: 'walk', class: 'walk' as const, seed: 1 }, gitSha, dirty: false },
    rig: { assetSha256: MODEL_HASH, bones: [], morphs: [], physicsOwned: [] },
    hz: 60,
    frames: 1,
    scoredFrom: 0,
    tracks: { rotation: [], translation: [], afterPhysics: [], morph: [] },
  }
}

const scene = sceneOf({
  id: 'walk-s1-c0ffee00-abc123',
  createdAt: '2026-12-06T10:00:00.000Z',
  recording: { header: header('c0ffee00aa'), run: '/home/user/runs/walk' },
  reference: { header: header('decade00bb'), run: '/home/user/runs/reference-walk' },
})
const headerBytes = new TextEncoder().encode(JSON.stringify(header('c0ffee00aa')))

/** A two-frame recording of a rig with one bone, which stays `height` above its parent. */
function recordBone(gitSha: string, height: number) {
  const bone = new Bone()
  const mesh = new SkinnedMesh(new BufferGeometry())
  mesh.add(bone)
  mesh.bind(new Skeleton([bone]))
  const recorder = new PoseRecorder(mesh, { physicsOwned: [], afterPhysics: [] })
  for (let frame = 0; frame < 2; frame++) {
    bone.position.set(frame, height, 0)
    recorder.posed()
    recorder.stepped()
  }
  const { header, data } = recorder.finish({ source: { scenario: { id: 'walk', class: 'walk', seed: 1 }, gitSha, dirty: false }, assetSha256: MODEL_HASH, hz: 60, scoredFrom: 0 })
  return { header, data, headerBytes: new TextEncoder().encode(JSON.stringify(header)) }
}

const beforeFix = recordBone('c0ffee00aa', 1)
const afterFix = recordBone('f1bed000cc', 3)
/** A fix review whose recording before the fix is on the right. */
const fixReview = fixReviewOf({
  id: 'fix-181-walk-s1-c0ffee00-f1bed000-abc123',
  createdAt: '2026-12-06T11:00:00.000Z',
  before: { header: beforeFix.header, run: '/home/user/runs/walk' },
  after: { header: afterFix.header, run: '/home/user/runs/walk-fixed' },
  beforeSide: 'right',
  fault: { issue: { number: 181, title: 'Walk: head looks jerky', url: 'https://example.com/issues/181' }, parts: ['head'], marks: [], words: 'the head bobs like a chicken' },
})
const fixFiles = {
  'before.pose.json': beforeFix.headerBytes,
  'before.pose.bin': beforeFix.data,
  'after.pose.json': afterFix.headerBytes,
  'after.pose.bin': afterFix.data,
}

/** A word example: the run with the fault, and the run without it. */
const example = exampleOf({
  id: 'example-jerky-walk-s1-0000beef',
  createdAt: '2026-12-06T12:00:00.000Z',
  word: 'jerky',
  broken: { header: afterFix.header, run: '/home/user/runs/walk-arms-stepped' },
  unbroken: { header: beforeFix.header, run: '/home/user/runs/walk' },
  recipe: { fault: 'arms-stepped', broken: 'The arm generator\'s output is held between steps.', arguments: ['--scenario=walk', '--fault=arms-stepped'] },
})

let folder: string
let site: ReviewSite
let store: MemoryReviewStore
let url: string

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'motion-review-site-'))
  // A model in a folder of its own with a texture, beside a file that no model's directory holds.
  await mkdir(join(folder, 'models/rig/tex'), { recursive: true })
  await writeFile(join(folder, 'models/rig/rig.pmx'), MODEL_BYTES)
  await writeFile(join(folder, 'models/rig/tex/face.png'), 'a texture')
  await writeFile(join(folder, 'models/outside.txt'), 'not a part of the model')
  await mkdir(join(folder, 'page/assets'), { recursive: true })
  await writeFile(join(folder, 'page/index.html'), '<!doctype html><title>Motion review</title>')
  await writeFile(join(folder, 'page/assets/page.js'), 'export {}')

  store = new MemoryReviewStore([{ scene, files: { 'recording.pose.json': headerBytes, 'recording.pose.bin': RECORDING } }], [{ fixReview, files: fixFiles }], [{ example, files: { 'broken.pose.bin': afterFix.data, 'unbroken.pose.json': beforeFix.headerBytes } }])
  site = new ReviewSite({ store, models: new ModelIndex([join(folder, 'models')]), judge: 'owner', page: join(folder, 'page') })
  url = await site.listen(0, '127.0.0.1')
})

afterEach(async () => {
  await site.close()
  await rm(folder, { recursive: true })
})

const get = (path: string) => fetch(new URL(path, url))
function post(path: string, body: unknown, contentType = 'application/json') {
  return fetch(new URL(path, url), { method: 'POST', headers: { 'Content-Type': contentType }, body: JSON.stringify(body) })
}

describe('motion review site', () => {
  it('names the judge', async () => {
    const response = await get('/api/state')

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ judge: 'owner' })
  })

  it('lists the store\'s scenes with what the owner said about them', async () => {
    const mark: Mark = { kind: 'mark', at: '2026-12-06T10:05:00.000Z', session: SESSION, order: 1, time: 12.5, part: 'head', word: 'jerky', note: null }
    const rating: Rating = { kind: 'rating', at: '2026-12-06T10:06:00.000Z', rating: 'not-there', commit: 'c0ffee00aa' }
    await store.append(scene.id, mark)
    await store.append(scene.id, rating)

    const response = await get('/api/scenes')

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual([{ scene, marks: [mark], takenBack: [], ratings: [rating] }] satisfies StoredScene[])
  })

  it('serves a scene\'s recording files by name', async () => {
    const block = await get(`/api/scenes/${scene.id}/files/recording.pose.bin`)
    const head = await get(`/api/scenes/${scene.id}/files/recording.pose.json`)

    expect(block.status).toBe(200)
    expect(new Uint8Array(await block.arrayBuffer())).toEqual(RECORDING)
    expect(head.headers.get('content-type')).toBe('application/json')
    expect(await head.json()).toEqual(header('c0ffee00aa'))
  })

  it('answers 404 for a file the scene does not have, a name that is no scene file, and an unknown scene', async () => {
    for (const path of [`/api/scenes/${scene.id}/files/reference.pose.bin`, `/api/scenes/${scene.id}/files/scene.json`, '/api/scenes/nothing/files/recording.pose.bin']) {
      const response = await get(path)
      expect(response.status, path).toBe(404)
      expect(await response.json()).toEqual({ error: expect.any(String) })
    }
  })

  it('lists the word examples on their own and serves their recordings, never as a scene', async () => {
    expect(await (await get('/api/examples')).json()).toEqual([example])
    expect((await (await get('/api/scenes')).json() as StoredScene[]).map(stored => stored.scene.id)).toEqual([scene.id])
    expect(new Uint8Array(await (await get(`/api/examples/${example.id}/files/broken.pose.bin`)).arrayBuffer())).toEqual(afterFix.data)
    expect(await (await get(`/api/examples/${example.id}/files/unbroken.pose.json`)).json()).toEqual(beforeFix.header)
    for (const path of [`/api/examples/${example.id}/files/example.json`, `/api/examples/${scene.id}/files/recording.pose.bin`, `/api/scenes/${example.id}/files/broken.pose.bin`])
      expect((await get(path)).status, path).toBe(404)
    expect((await post(`/api/scenes/${example.id}/entries`, { kind: 'rating', rating: 'close', commit: 'f1bed000cc' })).status).toBe(400)
  })

  it('finds a model by its hash and serves its file and the files beside it', async () => {
    const located = await get(`/api/models/${MODEL_HASH}`)
    expect(await located.json()).toEqual({ file: 'rig.pmx' })

    const model = await get(`/models/${MODEL_HASH}/rig.pmx`)
    const texture = await get(`/models/${MODEL_HASH}/tex/face.png`)

    expect(new Uint8Array(await model.arrayBuffer())).toEqual(MODEL_BYTES)
    expect(await texture.text()).toBe('a texture')
  })

  it('answers 404 for a model that no configured folder holds', async () => {
    expect((await get(`/api/models/${OTHER_HASH}`)).status).toBe(404)
    expect((await get(`/models/${OTHER_HASH}/rig.pmx`)).status).toBe(404)
    expect((await get('/api/models/not-a-hash')).status).toBe(404)
  })

  it('serves nothing outside a model\'s directory', async () => {
    for (const path of [`/models/${MODEL_HASH}/..%2Foutside.txt`, `/models/${MODEL_HASH}/tex/..%2F..%2F..%2Foutside.txt`, `/models/${MODEL_HASH}/%2E%2E/outside.txt`]) {
      const response = await get(path)
      expect(response.status, path).toBe(404)
      expect(await response.text()).not.toContain('not a part of the model')
    }
  })

  it('serves the built page at the root and its files by path', async () => {
    const page = await get('/')
    const script = await get('/assets/page.js')

    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(await page.text()).toContain('<title>Motion review</title>')
    expect(script.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect((await get('/assets/missing.js')).status).toBe(404)
  })

  it('refuses a POST to a reading address and a GET of the address that appends', async () => {
    expect((await fetch(new URL('/api/scenes', url), { method: 'POST', body: '{}' })).status).toBe(405)
    expect((await get(`/api/scenes/${scene.id}/entries`)).status).toBe(405)
  })

  it('appends a mark, a revision of it, a rating and a retraction, dates each, and answers with the scene', async () => {
    const entries = `/api/scenes/${scene.id}/entries`
    const made = { kind: 'mark', session: SESSION, order: 1, time: 12.5, part: 'head', word: null, note: null }

    const marked: StoredScene = await (await post(entries, made)).json()
    // What the page sends as the time is not kept: the site's clock dates the entry.
    const revised: StoredScene = await (await post(entries, { ...made, word: 'jerky', note: 'on every step', at: '1999-01-01T00:00:00.000Z' })).json()
    const rated: StoredScene = await (await post(entries, { kind: 'rating', rating: 'close', commit: 'c0ffee00aa' })).json()
    const retracted = await post(entries, { kind: 'retraction', session: SESSION, order: 1 })

    expect(marked.marks).toEqual([{ ...made, at: expect.any(String) }])
    expect(revised.marks).toEqual([{ ...made, word: 'jerky', note: 'on every step', at: expect.any(String) }])
    expect(Date.parse(revised.marks[0].at)).toBeGreaterThanOrEqual(Date.parse(marked.marks[0].at))
    expect(rated.ratings).toEqual([{ kind: 'rating', rating: 'close', commit: 'c0ffee00aa', at: expect.any(String) }])
    expect(retracted.status).toBe(200)
    const takenBack = { scene, marks: [], takenBack: revised.marks, ratings: rated.ratings } satisfies StoredScene
    expect(await retracted.json()).toEqual(takenBack)
    expect(await store.scenes()).toEqual([takenBack])
  })

  it('appends nothing that the store refuses or that is not an entry', async () => {
    const entries = `/api/scenes/${scene.id}/entries`
    const refused = [
      await post(entries, { kind: 'rating', rating: 'close', commit: 'decade00bb' }),
      await post(entries, { kind: 'retraction', session: SESSION, order: 1 }),
      await post(entries, { kind: 'mark', session: SESSION, order: 1, time: 12.5, part: 'tail', word: null, note: null }),
      await post(entries, ['not', 'an', 'object']),
      await post('/api/scenes/nothing/entries', { kind: 'rating', rating: 'close', commit: 'c0ffee00aa' }),
    ]

    for (const response of refused) {
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: expect.any(String) })
    }
    expect(await store.scenes()).toEqual([{ scene, marks: [], takenBack: [], ratings: [] }])
  })

  it('reads an entry only as JSON, so a form on another site cannot append', async () => {
    const response = await post(`/api/scenes/${scene.id}/entries`, { kind: 'rating', rating: 'close', commit: 'c0ffee00aa' }, 'text/plain')

    expect(response.status).toBe(415)
    expect((await store.scenes())[0].ratings).toEqual([])
  })
})

describe('fix reviews on the motion review site', () => {
  const entries = `/api/fix-reviews/${fixReview.id}/entries`
  const listed = async (): Promise<FixReviewView> => (await (await get('/api/fix-reviews')).json())[0]

  it('lists a fix review with its fault and without a word on which side is which', async () => {
    const response = await get('/api/fix-reviews')
    const text = await response.text()

    expect(JSON.parse(text)).toEqual([{
      id: fixReview.id,
      createdAt: fixReview.createdAt,
      scenario: 'walk',
      rig: { assetSha256: MODEL_HASH },
      fault: fixReview.fault,
      sides: null,
      marks: [],
      takenBack: [],
      answer: null,
      blind: false,
    }] satisfies FixReviewView[])
    for (const told of ['c0ffee00aa', 'f1bed000cc', 'beforeSide', '/home/user/runs'])
      expect(text).not.toContain(told)
  })

  it('serves the recordings by side, and the recording before the fix by no other name', async () => {
    const left = await get(`/api/fix-reviews/${fixReview.id}/files/left.pose.bin`)
    const right = await get(`/api/fix-reviews/${fixReview.id}/files/right.pose.bin`)
    const rightHeader = await get(`/api/fix-reviews/${fixReview.id}/files/right.pose.json`)

    expect(new Uint8Array(await left.arrayBuffer())).toEqual(afterFix.data)
    expect(new Uint8Array(await right.arrayBuffer())).toEqual(beforeFix.data)
    // The header leaves out the run's commit and dirty flag, which would tell the sides apart in the network panel.
    expect(await rightHeader.json()).toEqual({ ...beforeFix.header, source: { ...beforeFix.header.source, gitSha: null, dirty: null } })
    const leftHeader = await (await get(`/api/fix-reviews/${fixReview.id}/files/left.pose.json`)).text()
    for (const told of ['c0ffee00aa', 'f1bed000cc'])
      expect(leftHeader).not.toContain(told)
    for (const path of [`/api/fix-reviews/${fixReview.id}/files/before.pose.bin`, `/api/fix-reviews/${fixReview.id}/files/fix-review.json`, '/api/fix-reviews/nothing/files/left.pose.bin', `/api/scenes/${fixReview.id}/files/recording.pose.bin`])
      expect((await get(path)).status, path).toBe(404)
  })

  it('serves the pose a hidden part holds: the mean pose of the recording before the fix', async () => {
    const response = await get(`/api/fix-reviews/${fixReview.id}/held-pose`)

    expect(response.status).toBe(200)
    // One bone: its rotation, then its mean position over the two frames, at the height it has before the fix.
    expect([...new Float32Array(await response.arrayBuffer())]).toEqual([0, 0, 0, 1, 0.5, 1, 0])
    expect((await get('/api/fix-reviews/nothing/held-pose')).status).toBe(404)
  })

  it('names the sides in its answer to the saved answer, and not before', async () => {
    const mark = { kind: 'mark', session: SESSION, order: 1, time: 3, part: 'left-arm', word: 'stiff', note: null, side: 'left' }
    const marked: FixReviewView = await (await post(entries, mark)).json()
    expect(marked.marks).toEqual([{ ...mark, at: expect.any(String) }])
    expect(marked.sides).toBeNull()
    expect((await listed()).sides).toBeNull()

    const answered: FixReviewView = await (await post(entries, { kind: 'answer', gone: 'yes', goneSide: 'left', worse: true })).json()

    expect((await store.fixReviews())[0].answer).toEqual({ kind: 'answer', at: expect.any(String), gone: 'yes', goneSide: 'left', worse: true })
    expect(answered.answer).toEqual((await store.fixReviews())[0].answer)
    expect(answered.blind).toBe(true)
    expect(answered.sides).toEqual({
      left: { recording: 'after', commit: 'f1bed000cc', dirty: false },
      right: { recording: 'before', commit: 'c0ffee00aa', dirty: false },
    })
  })

  it('keeps the sides named once an answer is taken back, and lists the next answer as not blind', async () => {
    await post(entries, { kind: 'answer', gone: 'no', goneSide: null, worse: false })

    const takenBack: FixReviewView = await (await post(entries, { kind: 'answer-retraction' })).json()
    expect(takenBack.answer).toBeNull()
    expect(takenBack.sides?.right.recording).toBe('before')

    const again: FixReviewView = await (await post(entries, { kind: 'answer', gone: 'partly', goneSide: 'left', worse: false })).json()
    expect(again.answer?.gone).toBe('partly')
    expect(again.blind).toBe(false)
  })

  it('appends nothing that the store refuses, and no entry of a scene', async () => {
    const refused = [
      await post(entries, { kind: 'answer', gone: 'yes', goneSide: null, worse: false }),
      await post(entries, { kind: 'answer', gone: 'no', goneSide: null, worse: true }),
      await post(entries, { kind: 'answer-retraction' }),
      await post(entries, { kind: 'mark', session: SESSION, order: 1, time: 3, part: 'left-arm', word: null, note: null }),
      await post(entries, { kind: 'rating', rating: 'close', commit: 'c0ffee00aa' }),
      await post(`/api/scenes/${fixReview.id}/entries`, { kind: 'rating', rating: 'close', commit: 'c0ffee00aa' }),
      await post(`/api/fix-reviews/${scene.id}/entries`, { kind: 'answer', gone: 'no', goneSide: null, worse: false }),
    ]

    for (const response of refused) {
      expect(response.status).toBe(400)
      expect(await response.json()).toEqual({ error: expect.any(String) })
    }
    expect(await listed()).toMatchObject({ marks: [], answer: null, sides: null })
    expect((await store.scenes())[0].ratings).toEqual([])
  })
})

describe('model index', () => {
  it('finds a model added after an earlier lookup missed it', async () => {
    const index = new ModelIndex([join(folder, 'models'), join(folder, 'no-such-folder')])
    const later = new TextEncoder().encode('a model added later')
    const laterHash = createHash('sha256').update(later).digest('hex')
    expect(await index.byHash(laterHash)).toBeUndefined()

    await writeFile(join(folder, 'models/later.PMX'), later)

    expect(await index.byHash(laterHash)).toBe(join(folder, 'models/later.PMX'))
    expect(await index.byHash(MODEL_HASH.toUpperCase())).toBe(join(folder, 'models/rig/rig.pmx'))
  })

  it('reads a model again when its file changed', async () => {
    const index = new ModelIndex([join(folder, 'models')])
    expect(await index.byHash(MODEL_HASH)).toBe(join(folder, 'models/rig/rig.pmx'))

    const changed = new TextEncoder().encode('the model, edited and longer')
    await writeFile(join(folder, 'models/rig/rig.pmx'), changed)

    expect(await index.byHash(MODEL_HASH)).toBeUndefined()
    expect(await index.byHash(createHash('sha256').update(changed).digest('hex'))).toBe(join(folder, 'models/rig/rig.pmx'))
  })
})
