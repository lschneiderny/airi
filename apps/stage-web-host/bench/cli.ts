import type { BenchClientInfo, BenchRunResponse } from './plugin'

import process, { argv, exit, stderr, stdout } from 'node:process'

import { Buffer } from 'node:buffer'
import { writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'

const usage = `Usage: pnpm -F @proj-airi/stage-web-host bench clients [--port 5190]
       pnpm -F @proj-airi/stage-web-host bench run [--client <name> | --headless] [--model <file.zip>|stock]
           [--seconds 10] [--driver natural|universal] [--scale 2] [--shadow true|false] [--screenshot <file.png>]
           [--port 5190]

Drives the bench pages that are connected to the dev server on this machine, which must be running.

clients  Prints the connected pages, the model files the dev server can hand out, and the page address.
run      Measures one page and prints its result as JSON: the settings used, a summary, and every reading.
         --client names the page; it is optional while one page is connected. --headless opens a page in a
         headless Chromium on this machine for the run, with a phone-sized viewport, and closes it afterwards.
         --model loads a ZIP file from
         AIRI_QA_WEB_HOST_MODELS, or the stock model, before it measures. Without --model the run measures
         what the page shows. --screenshot writes the drawn frame.

Exit codes: 0 the command ran, 1 the run failed or the dev server did not answer, 2 invalid arguments or no such page.
`

class UsageError extends Error {}

function parse() {
  try {
    return parseArgs({
      args: argv.slice(2),
      allowPositionals: true,
      options: {
        client: { type: 'string' },
        headless: { type: 'boolean', default: false },
        model: { type: 'string' },
        seconds: { type: 'string', default: '10' },
        driver: { type: 'string' },
        scale: { type: 'string' },
        shadow: { type: 'string' },
        screenshot: { type: 'string' },
        port: { type: 'string', default: '5190' },
        help: { type: 'boolean', default: false },
      },
    })
  }
  catch (error) {
    throw new UsageError(errorMessageFrom(error) ?? 'Invalid arguments.')
  }
}

function numberOption(name: string, value: string | undefined) {
  if (value === undefined)
    return undefined
  const parsed = Number(value)
  if (!Number.isFinite(parsed))
    throw new UsageError(`--${name} takes a number.`)
  return parsed
}

function booleanOption(name: string, value: string | undefined) {
  if (value === undefined)
    return undefined
  if (value !== 'true' && value !== 'false')
    throw new UsageError(`--${name} takes true or false.`)
  return value === 'true'
}

/**
 * Posts JSON and waits for the answer for as long as it takes. A run answers only when it ends, and Node's `fetch`
 * gives up when no response has started after 300 seconds.
 */
function postJson(url: string, body: unknown) {
  return new Promise<{ status: number, body: unknown }>((resolve, reject) => {
    const request = httpRequest(url, { method: 'POST', headers: { 'Content-Type': 'application/json' } }, (response) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => chunks.push(chunk))
      response.on('error', reject)
      response.on('end', () => {
        try {
          resolve({ status: response.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) })
        }
        catch (error) {
          reject(error)
        }
      })
    })
    request.on('error', reject)
    request.end(JSON.stringify(body))
  })
}

/** A phone-sized viewport, so a headless run draws as many pixels as the phone does. */
const HEADLESS_VIEWPORT = { width: 393, height: 852 }
const HEADLESS_PIXEL_RATIO = 3
/** Chromium draws with the machine's graphics card under these flags; without them a headless page draws in software. */
const HEADLESS_GPU_ARGS = ['--use-gl=angle', '--use-angle=gl', '--enable-gpu', '--ignore-gpu-blocklist']
/** How long a headless page may take to connect to the bench. */
const HEADLESS_CONNECT_MS = 30_000

/**
 * Printed with a run on a page that is not a secure context. Safari 27 on a Mac took 171 ms per core update on a
 * plain http network address and 2.6 ms on a secure page, with the same model, so such a run reads as a slow device.
 */
const INSECURE_PAGE_WARNING = 'This page is not secure. Safari runs such a page many times slower, so a speed reading from Safari here does not count.'

/** Opens a bench page in a headless Chromium and waits until the dev server lists it. Returns its name and a closer. */
async function openHeadlessPage(base: string, port: string) {
  const { chromium } = await import('playwright')
  const name = `headless-${process.pid}`
  const { token } = await (await fetch(`${base}/clients`)).json() as { token: string }
  const browser = await chromium.launch({ args: HEADLESS_GPU_ARGS })
  try {
    const page = await browser.newPage({ viewport: HEADLESS_VIEWPORT, deviceScaleFactor: HEADLESS_PIXEL_RATIO })
    await page.goto(`http://127.0.0.1:${port}/?bench=${token}&name=${name}`, { waitUntil: 'load' })

    const deadline = Date.now() + HEADLESS_CONNECT_MS
    for (;;) {
      const { clients } = await (await fetch(`${base}/clients`)).json() as { clients: BenchClientInfo[] }
      if (clients.some(client => client.name === name))
        return { name, close: () => browser.close() }
      if (Date.now() > deadline)
        throw new Error('The headless page did not connect to the bench.')
      await new Promise(resolve => setTimeout(resolve, 250))
    }
  }
  catch (error) {
    await browser.close()
    throw error
  }
}

async function main() {
  const { values, positionals } = parse()
  const [command] = positionals
  if (values.help || !command) {
    stdout.write(usage)
    return 0
  }

  const base = `http://127.0.0.1:${values.port}/__bench`

  if (command === 'clients') {
    const response = await fetch(`${base}/clients`)
    const body = await response.json() as { clients: BenchClientInfo[], models: string[], token: string }
    stdout.write(`${JSON.stringify({ clients: body.clients, models: body.models, pagePath: `/?bench=${body.token}` }, null, 2)}\n`)
    return response.ok ? 0 : 1
  }

  if (command !== 'run')
    throw new UsageError(`Unknown command ${command}.`)

  if (values.headless && values.client)
    throw new UsageError('--headless opens its own page; do not name a client with it.')

  const settings = {
    driver: values.driver,
    scale: numberOption('scale', values.scale),
    shadow: booleanOption('shadow', values.shadow),
  }
  const seconds = numberOption('seconds', values.seconds)
  const headless = values.headless ? await openHeadlessPage(base, values.port) : undefined
  let response: { status: number, body: unknown }
  try {
    response = await postJson(`${base}/run`, {
      client: headless?.name ?? values.client,
      model: values.model,
      seconds,
      screenshot: values.screenshot !== undefined,
      settings,
    })
  }
  finally {
    await headless?.close()
  }

  if (response.status !== 200) {
    stdout.write(`${JSON.stringify(response.body, null, 2)}\n`)
    return response.status === 400 || response.status === 409 ? 2 : 1
  }

  const { client, summary, result } = response.body as BenchRunResponse
  if (values.screenshot && result.screenshot)
    writeFileSync(values.screenshot, Buffer.from(result.screenshot.slice(result.screenshot.indexOf(',') + 1), 'base64'))

  stdout.write(`${JSON.stringify({
    client: { name: client.name, device: client.device, secure: client.secure },
    warning: client.secure ? undefined : INSECURE_PAGE_WARNING,
    error: result.error,
    settings: result.settings,
    summary,
    errors: result.errors,
    readings: result.readings.map(reading => ({
      atMs: reading.atMs,
      fps: Math.round(reading.frame.fps * 10) / 10,
      worstFrameMs: Math.round(reading.frame.worstFrameMs),
      coreMsPerUpdate: reading.core?.updates ? Math.round(reading.core.updateMs / reading.core.updates * 10) / 10 : null,
    })),
  }, null, 2)}\n`)
  return result.error ? 1 : 0
}

main().then(exit, (error) => {
  stderr.write(`${errorMessageFrom(error) ?? 'The bench command failed.'}\n`)
  if (error instanceof UsageError)
    stderr.write(usage)
  exit(error instanceof UsageError ? 2 : 1)
})
