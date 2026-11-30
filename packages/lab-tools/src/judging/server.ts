import type { IncomingMessage, ServerResponse } from 'node:http'

import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { appendFile, mkdir, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { dirname, extname } from 'node:path'
import { pipeline } from 'node:stream/promises'

import { errorMessageFrom } from '@moeru/std'

import * as v from 'valibot'

/** Verdict bodies are a few hundred bytes; anything larger is not from the page. */
const MAX_BODY_BYTES = 64 * 1024

const skipBody = v.strictObject({ pairId: v.string() })

const MEDIA_TYPES: Record<string, string> = { '.mp4': 'video/mp4', '.webm': 'video/webm', '.png': 'image/png' }

export interface PairwiseSession {
  judgmentId: string
  sessionId: string
  at: string
}

export interface PairwiseServerOptions<Pair extends { id: string }, Input extends { pairId: string }> {
  pairs: readonly Pair[]
  page: string
  /** Pairs judged before this session, for the progress count. */
  judgedBefore?: number
  /** What `GET /api/state` returns beside the progress: the page's tags, verdicts, and judge. */
  state: Record<string, unknown>
  /** The blind view of a pair: everything the judge needs, and nothing that says which side is which. */
  view: (pair: Pair) => unknown
  /** The body `POST /api/judgment` accepts. */
  input: v.GenericSchema<unknown, Input>
  /** The line to append for a verdict, already validated by the caller's own record schema. */
  record: (pair: Pair, input: Input, session: PairwiseSession) => unknown
  /** The JSONL file that receives a pair's verdicts. Earlier lines are kept. */
  out: (pair: Pair) => string
  /** What the page learns after the verdict is saved. */
  reveal: (pair: Pair) => unknown
  /** A file the page may load for a queued pair, served at `/media/<pair id>/<name>`; undefined for an unknown name. */
  media?: (pair: Pair, name: string) => string | undefined
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

/**
 * Serves one blind pairwise judging session on loopback.
 *
 * The server owns the session's queue: `GET /api/next` returns its head without removing it, so a reload shows the
 * same pair, and a verdict or a skip for that pair removes it. What the comparison hides leaves the server only in the
 * answer to a saved verdict. Each verdict is appended to its file before the answer is sent, so a closed tab loses
 * nothing that was saved.
 */
export class PairwiseServer<Pair extends { id: string }, Input extends { pairId: string }> {
  readonly sessionId = randomUUID()
  private readonly queue: Pair[]
  private done: number
  private readonly server = createServer((request, response) => {
    void this.handle(request, response)
  })

  constructor(private readonly options: PairwiseServerOptions<Pair, Input>) {
    this.queue = [...options.pairs]
    this.done = options.judgedBefore ?? 0
  }

  async listen(port = 0, host = '127.0.0.1'): Promise<string> {
    this.server.listen(port, host)
    await once(this.server, 'listening')
    const address = this.server.address()
    if (!address || typeof address === 'string')
      throw new Error('Expected a TCP listening address')
    return `http://${host.includes(':') ? `[${host}]` : host}:${address.port}/`
  }

  async close(): Promise<void> {
    const closed = new Promise<void>((resolve, reject) => this.server.close(error => error ? reject(error) : resolve()))
    this.server.closeAllConnections()
    await closed
  }

  private progress() {
    return { done: this.done, remaining: this.queue.length }
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const json = (status: number, value: unknown) => {
      response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      response.end(JSON.stringify(value))
    }
    try {
      const path = new URL(request.url ?? '/', 'http://localhost').pathname
      if (request.method === 'GET' && path === '/') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' })
        response.end(this.options.page)
        return
      }
      if (request.method === 'GET' && path === '/api/state') {
        json(200, { ...this.options.state, progress: this.progress() })
        return
      }
      if (request.method === 'GET' && path === '/api/next') {
        const head = this.queue[0]
        json(200, { pair: head ? this.options.view(head) : null, progress: this.progress() })
        return
      }
      if (request.method === 'GET' && path.startsWith('/media/')) {
        await this.media(request, response, path)
        return
      }
      if (request.method === 'POST' && (path === '/api/judgment' || path === '/api/skip')) {
        // A page on another origin could post to loopback; only the page this server served may write.
        const origin = request.headers.origin
        if (origin !== undefined && origin !== `http://${request.headers.host}`)
          throw new HttpError(403, `Refusing a write from origin ${origin}`)
        const body = await readJson(request)
        if (path === '/api/skip') {
          const { pairId } = parse(skipBody, body)
          this.take(pairId)
          json(200, { progress: this.progress() })
          return
        }
        const input = parse(this.options.input, body)
        const pair = this.take(input.pairId, false)
        const record = this.options.record(pair, input, { judgmentId: randomUUID(), sessionId: this.sessionId, at: new Date().toISOString() })
        const out = this.options.out(pair)
        await mkdir(dirname(out), { recursive: true })
        await appendFile(out, `${JSON.stringify(record)}\n`, 'utf8')
        // Remove the pair only after the line is written, so a failed write leaves it to judge again.
        this.take(pair.id)
        this.done++
        json(200, { reveal: this.options.reveal(pair), progress: this.progress() })
        return
      }
      throw new HttpError(404, `Unknown route: ${request.method} ${path}`)
    }
    catch (error) {
      if (response.headersSent) {
        response.destroy()
        return
      }
      json(error instanceof HttpError ? error.status : 500, { error: errorMessageFrom(error) ?? 'Judging server failure' })
    }
  }

  /** Streams a queued pair's file, honouring one byte range so a video player can seek. */
  private async media(request: IncomingMessage, response: ServerResponse, path: string): Promise<void> {
    const [, , pairId, name] = path.split('/').map(decodeURIComponent)
    const pair = this.queue.find(queued => queued.id === pairId)
    const file = pair && name ? this.options.media?.(pair, name) : undefined
    if (!file)
      throw new HttpError(404, `No media ${name ?? ''} for that pair`)
    const { size } = await stat(file)
    const match = /^bytes=(\d*)-(\d*)$/.exec(request.headers.range ?? '')
    const range = match && (match[1] || match[2]) ? match : null
    let start = 0
    let end = size - 1
    if (range) {
      start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
      end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
      if (start > end) {
        response.writeHead(416, { 'Content-Range': `bytes */${size}` })
        response.end()
        return
      }
    }
    response.writeHead(range ? 206 : 200, {
      'Content-Type': MEDIA_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'Content-Length': String(end - start + 1),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      ...(range ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
    })
    await pipeline(createReadStream(file, { start, end }), response)
  }

  /** Finds a queued pair by id, removing it unless `remove` is false. A stale id from another tab is a 409. */
  private take(pairId: string, remove = true): Pair {
    const index = this.queue.findIndex(pair => pair.id === pairId)
    if (index === -1)
      throw new HttpError(409, 'That pair is no longer queued; reload to get the next one')
    const [pair] = remove ? this.queue.splice(index, 1) : [this.queue[index]!]
    return pair!
  }
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const buffers: Buffer[] = []
  let bytes = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    bytes += buffer.length
    if (bytes > MAX_BODY_BYTES)
      throw new HttpError(413, 'Request body too large')
    buffers.push(buffer)
  }
  try {
    return JSON.parse(Buffer.concat(buffers).toString('utf8'))
  }
  catch (error) {
    throw new HttpError(400, `Malformed JSON body: ${errorMessageFrom(error) ?? 'parse error'}`)
  }
}

function parse<T extends v.GenericSchema>(schema: T, body: unknown): v.InferOutput<T> {
  const parsed = v.safeParse(schema, body)
  if (!parsed.success)
    throw new HttpError(400, `Invalid body: ${parsed.issues.map(issue => `${v.getDotPath(issue) ?? '(root)'} ${issue.message}`).join('; ')}`)
  return parsed.output
}
