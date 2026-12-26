import type { IncomingMessage, ServerResponse } from 'node:http'

import type { Logger, Plugin, WebSocketClient } from 'vite'

import type { BenchCommand, BenchHello, BenchReading, BenchResult } from '../src/bench/protocol'
import type { BenchSummary } from './summary'

import { Buffer } from 'node:buffer'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { appendFileSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { env } from 'node:process'
import { pipeline } from 'node:stream'

import { errorMessageFrom } from '@moeru/std'
import { loadEnv } from 'vite'

import * as v from 'valibot'

import {
  BENCH_TOKEN_PARAM,
  benchEvents,
  BenchHelloSchema,
  BenchLogSchema,
  BenchReadingSchema,
  BenchResultSchema,
  BenchRunSchema,
  LOAD_TIMEOUT_MS,
  SETTLE_MS,
} from '../src/bench/protocol'
import { summarize } from './summary'

/**
 * Time a run may take beyond its measured seconds. The page gives up on a model after its load limit, so the page
 * answers first, with its reason; the rest covers the screenshot and the way there and back.
 */
const RUN_GRACE_MS = LOAD_TIMEOUT_MS + SETTLE_MS + 20_000

const RunRequestSchema = v.object({
  ...BenchRunSchema.entries,
  /** Name of the page to run on. Optional while one page is connected. */
  client: v.optional(v.string()),
})

export interface BenchClientInfo extends Omit<BenchHello, 'token'> {
  id: number
  connectedAt: string
  /** The last reading the page sent, for a quick look without a run. */
  last?: BenchReading
}

export interface BenchRunResponse {
  client: BenchClientInfo
  summary: BenchSummary
  result: BenchResult
}

interface Connected {
  info: BenchClientInfo
  client: WebSocketClient
}

const LOOPBACK_ADDRESSES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])
/** Headers a reverse proxy adds. `x-forwarded-` is a family: for, host, proto, port, and more. */
const PROXY_HEADER = /^(?:forwarded|via|x-real-ip|x-forwarded-.+)$/

/**
 * Whether the request was made on this machine, to this machine.
 *
 * The socket address alone does not say so: a reverse proxy on this machine connects from the loopback address for
 * every visitor. A proxied request names the proxy's host, and most proxies add a forwarding header. A proxy on this
 * machine that rewrites the host to a loopback name and adds no such header is not told apart.
 */
function isLocal(request: IncomingMessage) {
  if (!LOOPBACK_ADDRESSES.has(request.socket.remoteAddress ?? ''))
    return false
  if (Object.keys(request.headers).some(header => PROXY_HEADER.test(header)))
    return false
  const host = request.headers.host ?? ''
  return LOOPBACK_HOSTS.has(host.replace(/:\d+$/, ''))
}

/** Whether `path` is `folder` or lies inside it. */
function isInside(folder: string, path: string) {
  const fromFolder = relative(folder, path)
  return !fromFolder.startsWith('..') && !isAbsolute(fromFolder)
}

function sendJson(response: ServerResponse, status: number, body: unknown) {
  response.statusCode = status
  response.setHeader('Content-Type', 'application/json')
  response.end(JSON.stringify(body))
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of request)
    chunks.push(chunk as Buffer)
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
}

function sameToken(given: string, expected: string) {
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * The phone bench of the dev server.
 *
 * A bench page connects over Vite's dev connection, sends its readings, and runs the measurements this plugin asks
 * for. The plugin serves model ZIP files from `AIRI_QA_WEB_HOST_MODELS` to a page that holds the bench token, and
 * answers the bench command line on the loopback address only:
 *
 * - `GET /__bench/clients` lists the connected pages.
 * - `POST /__bench/run` runs one measurement on a page and returns its result.
 *
 * It runs in the dev server only. A built app holds none of it.
 */
export function Bench(): Plugin {
  const repoRoot = resolve(join(import.meta.dirname, '..', '..', '..'))
  const logDir = join(repoRoot, '.temp', 'web-host-bench')
  // The dev server answers a request for any file under the repository, from any device that reaches it. The token
  // and the models therefore live outside the repository.
  const tokenFile = join(env.XDG_STATE_HOME?.trim() || join(homedir(), '.local', 'state'), 'airi-web-host-bench', 'token')
  const modelsDir = env.AIRI_QA_WEB_HOST_MODELS ?? loadEnv('qa', repoRoot, 'AIRI_').AIRI_QA_WEB_HOST_MODELS

  const connected = new Map<WebSocketClient, Connected>()
  /** Runs that wait for their page. A run resolves with the page's result, or with why none will come. */
  const pending = new Map<string, { page: WebSocketClient, resolve: (result: BenchResult | 'left' | 'silent') => void }>()
  let nextId = 1
  let logger: Logger | undefined

  function token() {
    const saved = existsSync(tokenFile) ? readFileSync(tokenFile, 'utf8').trim() : ''
    // An empty file would make a request without a token match, so it counts as no file.
    if (saved)
      return saved
    const created = randomBytes(18).toString('hex')
    mkdirSync(join(tokenFile, '..'), { recursive: true, mode: 0o700 })
    writeFileSync(tokenFile, created, { mode: 0o600 })
    return created
  }

  function record(kind: string, name: string, entry: object) {
    try {
      mkdirSync(logDir, { recursive: true })
      appendFileSync(join(logDir, 'readings.jsonl'), `${JSON.stringify({ at: new Date().toISOString(), kind, client: name, ...entry })}\n`)
    }
    catch (error) {
      // The log is a convenience. A run still returns its result when the log cannot be written.
      logger?.warnOnce(`[bench] readings.jsonl was not written: ${errorMessageFrom(error) ?? 'unknown error'}`)
    }
  }

  function models() {
    if (!modelsDir || !existsSync(modelsDir) || isInside(repoRoot, resolve(modelsDir)))
      return []
    return readdirSync(modelsDir)
      .filter(name => name.endsWith('.zip') && statSync(join(modelsDir, name), { throwIfNoEntry: false })?.isFile())
      .sort()
  }

  function serveModel(request: IncomingMessage, response: ServerResponse, url: URL) {
    if (!sameToken(url.searchParams.get(BENCH_TOKEN_PARAM) ?? '', token()))
      return sendJson(response, 403, { error: 'The bench token is missing or wrong.' })

    // Only a name in the listing is served, so a name with a folder in it finds nothing.
    const name = decodeURIComponent(url.pathname.slice('/__bench/models/'.length))
    if (!models().includes(name))
      return sendJson(response, 404, { error: `No model ${name} in AIRI_QA_WEB_HOST_MODELS.`, models: models() })

    const file = join(modelsDir!, name)
    response.statusCode = 200
    response.setHeader('Content-Type', 'application/zip')
    response.setHeader('Content-Length', statSync(file).size)
    response.setHeader('Cache-Control', 'no-store')
    // `pipeline` closes the file when the page leaves mid-download, and ends the response when the file cannot be read.
    pipeline(createReadStream(file), response, (error) => {
      if (error)
        logger?.warn(`[bench] ${name} was not sent in full: ${errorMessageFrom(error) ?? 'unknown error'}`)
    })
  }

  async function run(request: IncomingMessage, response: ServerResponse) {
    const parsed = v.safeParse(RunRequestSchema, await readJson(request))
    if (!parsed.success)
      return sendJson(response, 400, { error: parsed.issues.map(issue => issue.message).join('; ') })

    const { client: wanted, ...command } = parsed.output
    const pages = [...connected.values()].filter(page => !wanted || page.info.name === wanted)
    // The newest page of a name wins: a reload leaves the old connection open for a moment.
    const page = pages.at(-1)
    if (!page || (!wanted && pages.length > 1))
      return sendJson(response, 409, { error: wanted ? `No page named ${wanted} is connected.` : 'Several pages are connected; name one with "client".', clients: [...connected.values()].map(entry => entry.info) })

    const runId = randomBytes(6).toString('hex')
    const result = await new Promise<BenchResult | 'left' | 'silent'>((resolveRun) => {
      const timer = setTimeout(() => pending.get(runId)?.resolve('silent'), command.seconds * 1000 + RUN_GRACE_MS)
      pending.set(runId, {
        page: page.client,
        resolve: (value) => {
          clearTimeout(timer)
          pending.delete(runId)
          resolveRun(value)
        },
      })
      page.client.send(benchEvents.command, { ...command, runId } satisfies BenchCommand)
    })

    if (result === 'left')
      return sendJson(response, 504, { error: `The page ${page.info.name} closed or reloaded during the run.`, client: page.info })
    if (result === 'silent')
      return sendJson(response, 504, { error: `The page ${page.info.name} did not answer. It may be hidden or locked.`, client: page.info })

    const summary = summarize(result.readings)
    record('run', page.info.name, { command, error: result.error, summary, errors: result.errors })
    sendJson(response, 200, { client: page.info, summary, result } satisfies BenchRunResponse)
  }

  return {
    name: 'airi:web-host-bench',
    apply: 'serve',
    configureServer(server) {
      logger = server.config.logger
      if (modelsDir && isInside(repoRoot, resolve(modelsDir)))
        logger.warn('[bench] AIRI_QA_WEB_HOST_MODELS is inside the repository, where the dev server serves every file to any device. The bench hands out no model until the folder is elsewhere.')

      /**
       * Listens for one event of a page. Any page of the dev server can send any event with any data, and Vite calls
       * the listener where a throw ends the dev server, so the data is checked and a failure is only logged.
       */
      function listen<TSchema extends v.GenericSchema>(event: string, schema: TSchema, handle: (data: v.InferOutput<TSchema>, client: WebSocketClient) => void) {
        server.ws.on(event, (data: unknown, client: WebSocketClient) => {
          try {
            const parsed = v.safeParse(schema, data)
            if (parsed.success)
              handle(parsed.output, client)
          }
          catch (error) {
            server.config.logger.warn(`[bench] ${event} failed: ${errorMessageFrom(error) ?? 'unknown error'}`)
          }
        })
      }

      listen(benchEvents.hello, BenchHelloSchema, ({ token: given, ...hello }, client) => {
        if (!sameToken(given, token()))
          return
        // A page says hello again when it mounts again on the same connection.
        if (!connected.has(client)) {
          client.socket.once('close', () => {
            connected.delete(client)
            // A page that is gone sends no result, so its runs end now and not at their time limit.
            for (const run of [...pending.values()].filter(run => run.page === client))
              run.resolve('left')
          })
        }
        const info: BenchClientInfo = { ...hello, id: nextId++, connectedAt: new Date().toISOString() }
        connected.set(client, { info, client })
        record('hello', info.name, { device: info.device, secure: info.secure, userAgent: info.userAgent })
        server.config.logger.info(`[bench] ${info.name} connected: ${info.device}`)
      })

      listen(benchEvents.reading, BenchReadingSchema, (reading, client) => {
        const page = connected.get(client)
        if (!page)
          return
        page.info.last = reading
        record('reading', page.info.name, reading)
      })

      listen(benchEvents.log, BenchLogSchema, (log, client) => {
        const page = connected.get(client)
        if (page)
          record('error', page.info.name, log)
      })

      listen(benchEvents.result, BenchResultSchema, (result, client) => {
        const run = pending.get(result.runId)
        if (run?.page === client)
          run.resolve(result)
      })

      server.middlewares.use((request, response, next) => {
        const url = new URL(request.url ?? '/', 'http://bench.invalid')
        if (!url.pathname.startsWith('/__bench/'))
          return next()

        if (url.pathname.startsWith('/__bench/models/'))
          return serveModel(request, response, url)

        if (!isLocal(request))
          return sendJson(response, 403, { error: 'The bench is driven from the machine that runs the dev server.' })

        if (request.method === 'GET' && url.pathname === '/__bench/clients')
          return sendJson(response, 200, { clients: [...connected.values()].map(page => page.info), models: models(), token: token() })

        if (request.method === 'POST' && url.pathname === '/__bench/run') {
          run(request, response).catch(error => sendJson(response, 500, { error: errorMessageFrom(error) ?? 'The run failed.' }))
          return
        }

        sendJson(response, 404, { error: 'Unknown bench route.' })
      })
    },
  }
}
