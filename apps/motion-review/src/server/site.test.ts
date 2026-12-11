import type { Mark, Rating, StoredScene } from '@proj-airi/lab-tools/t2-3d/review/store'

import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MemoryReviewStore, sceneOf } from '@proj-airi/lab-tools/t2-3d/review/store'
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

  store = new MemoryReviewStore([{ scene, files: { 'recording.pose.json': headerBytes, 'recording.pose.bin': RECORDING } }])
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
