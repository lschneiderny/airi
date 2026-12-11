import type { IncomingMessage, ServerResponse } from 'node:http'

import type { ReviewStore, SceneFile, StoredScene } from '@proj-airi/lab-tools/t2-3d/review/store'

import type { ModelIndex } from './model-index'

import { Buffer } from 'node:buffer'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { basename, dirname, extname, join, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'

import { errorMessageFrom } from '@moeru/std'
import { ReviewEntrySchema, ReviewRefusal, SCENE_FILES } from '@proj-airi/lab-tools/t2-3d/review/store'

import * as v from 'valibot'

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
 * The motion review site's server: the built page, the scenes of the review store, and the models the scenes name.
 * It holds no listing of its own. Every request reads the store again, so a scene made while it runs shows on the
 * next reload.
 *
 * NOTICE:
 * The page talks to this server over plain HTTP, not `@moeru/eventa`.
 * Spec #174 sets this exception to the root rule: a browser on the network fetches files and posts what the judge
 * says, as `lab:motion3d review serve` does (`packages/lab-tools/src/judging/server.ts`).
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
      const entries = first === 'api' && second === 'scenes' && fourth === 'entries' && segments.length === 4
      if (request.method !== (entries ? 'POST' : 'GET'))
        throw new HttpError(405, `This address answers ${entries ? 'POST' : 'GET'} only, not ${request.method}`)

      if (entries) {
        // The site's clock dates every entry, so entries from two devices are read in the order they arrived.
        const entry = v.safeParse(ReviewEntrySchema, { ...await readEntry(request), at: new Date().toISOString() })
        if (!entry.success)
          throw new HttpError(400, `Not a mark, a rating or a retraction: ${v.summarize(entry.issues)}`)
        await store.append(third, entry.output)
        const stored = (await store.scenes()).find(({ scene }) => scene.id === third)
        if (!stored)
          throw new Error(`The scene ${third} is gone after an entry was appended to it`)
        json(200, stored satisfies StoredScene)
      }
      else if (first === 'api' && second === 'state' && segments.length === 2) {
        json(200, { judge } satisfies SiteState)
      }
      else if (first === 'api' && second === 'scenes' && segments.length === 2) {
        json(200, await store.scenes())
      }
      else if (first === 'api' && second === 'scenes' && fourth === 'files' && segments.length === 5) {
        const name = SCENE_FILES.find(file => file === fifth)
        const bytes = name && await store.file(third, name)
        if (!bytes)
          throw new HttpError(404, `The scene ${third} has no file ${fifth}`)
        response.writeHead(200, { 'Content-Type': contentType(name satisfies SceneFile), 'Content-Length': String(bytes.byteLength), 'Cache-Control': 'no-store' })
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
