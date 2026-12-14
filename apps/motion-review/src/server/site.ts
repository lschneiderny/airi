import type { IncomingMessage, ServerResponse } from 'node:http'

import type { Example, ReviewStore, SceneFile, StoredFixReview, StoredScene } from '@proj-airi/lab-tools/t2-3d/review/store'

import type { FixReviewView } from '../fix-review-view'
import type { ReplayView } from '../replay-view'
import type { ModelIndex } from './model-index'
import type { ReplayFolder } from './replays'

import { Buffer } from 'node:buffer'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'

import { errorMessageFrom } from '@moeru/std'
import { EXAMPLE_FILES, FixReviewEntrySchema, recordingOn, ReviewEntrySchema, ReviewRefusal, SCENE_FILES, SIDES } from '@proj-airi/lab-tools/t2-3d/review/store'
import { parsePoseRecording } from '@proj-airi/qa-tools/t2-3d/pose-recording'

import * as v from 'valibot'

import { fixReviewView } from '../fix-review-view'
import { REPLAY_REPORT_FILE } from '../measured-contact'
import { meanPose } from '../player/mean-pose'
import { REPLAY_FILES, REPLAY_SIDES } from '../replay-view'

/** What the page reads once, before it lists the scenes. */
export interface SiteState {
  judge: string
}

/** Where the page finds a model: the file to load, under `/models/<hash>/`. */
export interface ModelLocation {
  file: string
}

export interface ReviewSiteOptions {
  store: ReviewStore
  models: Pick<ModelIndex, 'byHash'>
  judge: string
  /** The directory of the built page, which holds its `index.html`. */
  page: string
  /** The replays of captured runs; none are listed without it. */
  replays?: Pick<ReplayFolder, 'list' | 'file'>
}

/** The types the browser must be told. Everything else, a model or a texture included, is sent as bytes. */
const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
}

/** The longest body of an entry the site reads. A mark with a long note is a few hundred bytes. */
const ENTRY_LIMIT_BYTES = 64 * 1024

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

/**
 * A fix review recording's header without what tells its side: the commit and the dirty flag of the run it came from.
 * The page plays a recording by its rig, tracks and frames and reads neither; the store keeps the full header, and
 * `review answers` reads it there.
 */
function blindHeader(bytes: Uint8Array): Uint8Array {
  const header = JSON.parse(Buffer.from(bytes).toString('utf8')) as { source: Record<string, unknown> }
  return new TextEncoder().encode(JSON.stringify({ ...header, source: { ...header.source, gitSha: null, dirty: null } }))
}

/**
 * The motion review site's server: the built page, the scenes, the fix reviews and the word examples of the review
 * store, the replays of captured runs, and the models they name. It holds no listing of its own. Every request reads the store again, so a scene made while it runs shows
 * on the next reload.
 *
 * A fix review reaches the page without the names of its sides: its recordings are served as `left` and `right`, the
 * pose a hidden part holds is worked out here, and the listing says which side is which only once the store holds an
 * answer. So the page cannot show the owner a name before the answer is saved.
 *
 * NOTICE:
 * The page talks to this server over plain HTTP, not `@moeru/eventa`.
 * Spec #174 sets this exception to the root rule: a browser on the network fetches files and posts what the judge
 * says, as `lab:model judge serve` does (`packages/lab-tools/src/judging/server.ts`).
 * Remove it only if the site moves into the app, where the eventa contracts are.
 */
export class ReviewSite {
  private readonly server = createServer((request, response) => {
    void this.handle(request, response)
  })

  constructor(private readonly options: ReviewSiteOptions) {}

  /** Starts listening and returns the site's URL. Port 0 takes a free port. */
  async listen(port: number, host: string): Promise<string> {
    this.server.listen(port, host)
    await once(this.server, 'listening')
    const address = this.server.address()
    if (!address || typeof address === 'string')
      throw new Error('Expected a TCP listening address')
    return `http://${host.includes(':') ? `[${host}]` : host}:${address.port}/`
  }

  async close(): Promise<void> {
    const closed = new Promise<void>((done, fail) => this.server.close(error => error ? fail(error) : done()))
    this.server.closeAllConnections()
    await closed
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const json = (status: number, value: unknown) => {
      response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      response.end(JSON.stringify(value))
    }
    try {
      const { store, judge } = this.options
      const segments = segmentsOf(request.url ?? '/')
      const [first, second, third, fourth, fifth] = segments
      const items = first === 'api' && (second === 'scenes' || second === 'fix-reviews') ? second : undefined
      const entries = items !== undefined && fourth === 'entries' && segments.length === 4
      if (request.method !== (entries ? 'POST' : 'GET'))
        throw new HttpError(405, `This address answers ${entries ? 'POST' : 'GET'} only, not ${request.method}`)

      if (entries) {
        const sent = await readEntry(request)
        // The address names the kind of item, so an entry for a scene is never appended to a fix review of the same id.
        if (!(items === 'scenes' ? await this.scene(third) : await this.fixReview(third)))
          throw new HttpError(400, `The review store holds no ${items === 'scenes' ? 'scene' : 'fix review'} ${third}`)
        // The site's clock dates every entry, so entries from two devices are read in the order they arrived. Nothing
        // is awaited between the date and the append: the store appends in the order of the dates it reads back by.
        const entry = v.safeParse(items === 'scenes' ? ReviewEntrySchema : FixReviewEntrySchema, { ...sent, at: new Date().toISOString() })
        if (!entry.success)
          throw new HttpError(400, `${items === 'scenes' ? 'Not a mark, a rating or a retraction' : 'Not a mark with its side, a retraction, an answer or an answer\'s retraction'}: ${v.summarize(entry.issues)}`)
        await store.append(third, entry.output)
        const stored = items === 'scenes' ? await this.scene(third) satisfies StoredScene | undefined : await this.fixReview(third).then(found => found && fixReviewView(found)) satisfies FixReviewView | undefined
        if (!stored)
          throw new Error(`${third} is gone after an entry was appended to it`)
        json(200, stored)
      }
      else if (first === 'api' && second === 'state' && segments.length === 2) {
        json(200, { judge } satisfies SiteState)
      }
      else if (items === 'scenes' && segments.length === 2) {
        json(200, await store.scenes())
      }
      else if (items === 'scenes' && fourth === 'files' && segments.length === 5) {
        const name = SCENE_FILES.find(file => file === fifth)
        const bytes = name && await store.file(third, name)
        if (!bytes)
          throw new HttpError(404, `The scene ${third} has no file ${fifth}`)
        response.writeHead(200, { 'Content-Type': contentType(name satisfies SceneFile), 'Content-Length': String(bytes.byteLength), 'Cache-Control': 'no-store' })
        response.end(bytes)
      }
      else if (items === 'fix-reviews' && segments.length === 2) {
        json(200, (await store.fixReviews()).map(fixReviewView) satisfies FixReviewView[])
      }
      else if (items === 'fix-reviews' && fourth === 'files' && segments.length === 5) {
        const [, side, extension] = /^(.+)\.pose\.(json|bin)$/.exec(fifth) ?? []
        const stored = await this.fixReview(third)
        const shown = SIDES.find(known => known === side)
        const file = stored && shown && await store.file(third, `${recordingOn(stored.fixReview, shown)}.pose.${extension === 'json' ? 'json' : 'bin'}`)
        if (!file)
          throw new HttpError(404, `The fix review ${third} has no file ${fifth}`)
        const bytes = extension === 'json' ? blindHeader(file) : file
        response.writeHead(200, { 'Content-Type': contentType(fifth), 'Content-Length': String(bytes.byteLength), 'Cache-Control': 'no-store' })
        response.end(bytes)
      }
      else if (items === 'fix-reviews' && fourth === 'held-pose' && segments.length === 4) {
        const [header, block] = await Promise.all([store.file(third, 'before.pose.json'), store.file(third, 'before.pose.bin')])
        if (!header || !block)
          throw new HttpError(404, `The fix review ${third} has no recording before the fix`)
        // A hidden part holds its mean pose of the recording before the fix on both sides. The page cannot work that
        // out without learning which side shows that recording.
        const held = meanPose(parsePoseRecording(JSON.parse(Buffer.from(header).toString('utf8')), block))
        response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(held.byteLength), 'Cache-Control': 'no-store' })
        response.end(Buffer.from(held.buffer, held.byteOffset, held.byteLength))
      }
      else if (first === 'api' && second === 'examples' && segments.length === 2) {
        json(200, await store.examples() satisfies Example[])
      }
      else if (first === 'api' && second === 'examples' && fourth === 'files' && segments.length === 5) {
        // Examples teach the mark words and take no entry, so the store lists them on their own, never as scenes.
        const name = EXAMPLE_FILES.find(file => file === fifth)
        const bytes = name && (await store.examples()).some(example => example.id === third) && await store.file(third, name)
        if (!bytes)
          throw new HttpError(404, `The word example ${third} has no file ${fifth}`)
        response.writeHead(200, { 'Content-Type': contentType(fifth), 'Content-Length': String(bytes.byteLength), 'Cache-Control': 'no-store' })
        response.end(bytes)
      }
      else if (first === 'api' && second === 'replays' && segments.length === 2) {
        json(200, (await this.options.replays?.list() ?? []) satisfies ReplayView[])
      }
      else if (first === 'api' && second === 'replays' && fourth === 'files' && segments.length === 5) {
        // `a.simulated.bin`: the side, then one of its run's four files, or its optional secondary report.
        const side = REPLAY_SIDES.find(known => fifth.startsWith(`${known}.`))
        const file = side && [...REPLAY_FILES, REPLAY_REPORT_FILE as typeof REPLAY_REPORT_FILE].find(known => fifth === `${side}.${known}`)
        const bytes = side && file && await this.options.replays?.file(third, side, file)
        if (!bytes)
          throw new HttpError(404, `The replay ${third} has no file ${fifth}`)
        response.writeHead(200, { 'Content-Type': contentType(fifth), 'Content-Length': String(bytes.byteLength), 'Cache-Control': 'no-store' })
        response.end(bytes)
      }
      else if (first === 'api' && second === 'models' && segments.length === 3) {
        json(200, { file: basename(await this.model(third)) } satisfies ModelLocation)
      }
      else if (first === 'models' && segments.length >= 3) {
        // A model names its textures by paths relative to its own file, so its directory is served as it is.
        await sendFile(response, within(dirname(await this.model(second)), segments.slice(2)), 'private, max-age=3600')
      }
      else {
        // Everything else is the page: its files, and `index.html` for the root.
        await sendFile(response, within(this.options.page, segments.length ? segments : ['index.html']), 'no-cache')
      }
    }
    catch (error) {
      if (response.headersSent) {
        response.destroy()
        return
      }
      // The store refuses what cannot be appended: an unknown scene, a rating on another commit, a mark that is not listed.
      const status = error instanceof HttpError ? error.status : error instanceof ReviewRefusal ? 400 : 500
      json(status, { error: errorMessageFrom(error) ?? 'The motion review site failed' })
    }
  }

  private async scene(id: string): Promise<StoredScene | undefined> {
    return (await this.options.store.scenes()).find(({ scene }) => scene.id === id)
  }

  private async fixReview(id: string): Promise<StoredFixReview | undefined> {
    return (await this.options.store.fixReviews()).find(({ fixReview }) => fixReview.id === id)
  }

  private async model(hash: string): Promise<string> {
    const file = /^[a-f0-9]{64}$/i.test(hash) ? await this.options.models.byHash(hash) : undefined
    if (!file)
      throw new HttpError(404, `No model with the hash ${hash} is under the configured model folders`)
    return file
  }
}

/** The decoded segments of a request path. A dot segment that survives decoding is refused, not resolved. */
function segmentsOf(url: string): string[] {
  let segments: string[]
  try {
    segments = new URL(url, 'http://localhost').pathname.split('/').filter(Boolean).map(decodeURIComponent)
  }
  catch {
    throw new HttpError(400, 'The request path is not valid')
  }
  if (segments.some(segment => segment === '..' || segment.includes('\0')))
    throw new HttpError(400, 'The request path is not valid')
  return segments
}

/** The file that `segments` name under `root`. A path that leaves `root`, as an encoded separator can, is not found. */
function within(root: string, segments: readonly string[]): string {
  const file = resolve(root, ...segments)
  if (!file.startsWith(resolve(root) + sep))
    throw new HttpError(404, 'No such file')
  return file
}

/**
 * The JSON object a request carries. Only `application/json` is read: a page of another site cannot send that type
 * without asking first, and this server never says yes, so no other site can append in the judge's name.
 */
async function readEntry(request: IncomingMessage): Promise<Record<string, unknown>> {
  if (!/^application\/json\b/i.test(request.headers['content-type'] ?? ''))
    throw new HttpError(415, 'Send the entry as application/json')
  const chunks: Buffer[] = []
  let sizeBytes = 0
  for await (const chunk of request) {
    sizeBytes += chunk.length
    if (sizeBytes > ENTRY_LIMIT_BYTES)
      throw new HttpError(413, `An entry is at most ${ENTRY_LIMIT_BYTES} bytes`)
    chunks.push(chunk)
  }
  let body: unknown
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  }
  catch {
    throw new HttpError(400, 'The entry is not JSON')
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body))
    throw new HttpError(400, 'The entry is not a JSON object')
  return { ...body }
}

function contentType(file: string): string {
  return CONTENT_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream'
}

async function sendFile(response: ServerResponse, file: string, cacheControl: string): Promise<void> {
  const info = await stat(file).catch(() => undefined)
  if (!info?.isFile())
    throw new HttpError(404, 'No such file')
  response.writeHead(200, { 'Content-Type': contentType(file), 'Content-Length': String(info.size), 'Cache-Control': cacheControl })
  await pipeline(createReadStream(file), response)
}

/** The default directory of the built page, beside this package's sources. */
export const BUILT_PAGE = join(import.meta.dirname, '../../dist')
