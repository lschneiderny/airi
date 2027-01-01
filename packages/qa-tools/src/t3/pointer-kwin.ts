import type { InferOutput } from 'valibot'

import process from 'node:process'

import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { array, boolean, finite, minValue, number, object, optional, parse, pipe, strictObject, string } from 'valibot'

import { assertQaScriptDisplay } from '../../../../scripts/dev-tools/qa-display-guard'

/**
 * The Linux pointer backend: a Python helper that talks to the `pnpm qa:display` session's private bus. It injects
 * absolute pointer input through KWin's EIS for `pnpm qa:display pointer`; the doctor runs its `probe` to report
 * whether that backend is available. It never runs outside a QA display.
 */
const kwinPointerHelper = fileURLToPath(new URL('../../scripts/linux/kwin-pointer.py', import.meta.url))

/** KWin 6 geometry is a QRectF in logical pixels; it is integral on a scale-1 output but typed as a real number. */
const RectSchema = strictObject({
  x: pipe(number(), finite()),
  y: pipe(number(), finite()),
  width: pipe(number(), finite(), minValue(0)),
  height: pipe(number(), finite(), minValue(0)),
})

const KwinProbeSchema = strictObject({
  ok: boolean(),
  missing: array(string()),
  screen: optional(RectSchema),
})
export type KwinProbe = InferOutput<typeof KwinProbeSchema>

export function parseKwinProbe(stdout: string): KwinProbe {
  return parse(KwinProbeSchema, JSON.parse(stdout.trim()))
}

export function runKwinHelper(command: 'probe' | 'query' | 'play', input: string, timeoutMs: number, signal?: AbortSignal): Promise<string> {
  return new Promise((resolveRun, reject) => {
    const child = execFile('python3', ['-I', kwinPointerHelper, command], { timeout: timeoutMs, signal }, (error, stdout, stderr) => {
      if (error)
        reject(new Error(`kwin-pointer ${command} failed: ${stderr.trim() || error.message}`))
      else
        resolveRun(stdout)
    })
    // An abort closes the pipe under a write in progress. Unhandled, that EPIPE would end the process before the teardown;
    // the callback above reports the failure.
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}

export function runKwinProbe(options: { timeoutMs?: number, signal?: AbortSignal } = {}): Promise<string> {
  return runKwinHelper('probe', '', options.timeoutMs ?? 20_000, options.signal)
}

/** Time from playback start, absolute display coordinates and left button phase (move, down, up or leave). */
export type KwinPointerStep = readonly [atMs: number, x: number, y: number, phase: 0 | 1 | 2 | 3]

const receiptSchema = object({ played: number(), x: number(), y: number(), maxTimingErrorMs: number() })

/** Play the whole path asynchronously so the script can keep receiving screencast frames. */
export async function playKwinPointer(steps: readonly KwinPointerStep[]) {
  if (process.platform !== 'linux')
    throw new Error('KWin pointer input requires a Linux QA display')
  assertQaScriptDisplay()

  const table = steps.map(step => step.map(Math.round).join(',')).join(';')
  // Give the helper 100 ms to connect and let hover settle for 80 ms before a press.
  const input = `${Date.now() + 100} 80\n${table}`
  const stdout = await runKwinHelper('play', input, (steps.at(-1)?.[0] ?? 0) + 30_000)
  return parse(receiptSchema, JSON.parse(stdout))
}
