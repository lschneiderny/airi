import type { Motion3dCliContext } from '../../../bin/motion3d'

import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'

import * as v from 'valibot'

import { MotionTraceRefusal, readTrace } from '../read-trace'
import { PerFrameSeriesSchema, supportTimeline, TimelineRefusal } from '../timeline'

const usage = 'Usage: qa:motion3d timeline <run dir> [--from <scored s>] [--to <scored s>]'

/**
 * `qa:motion3d timeline`: a run's events and every heel strike's landing error and contact skate, on the scored clock.
 * Prints one JSON object. Exit 0, 2 on a usage error or an unreadable run.
 */
export async function timelineMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  let parsed
  try {
    parsed = parseArgs({ args: [...args], allowPositionals: true, options: { from: { type: 'string', default: '0' }, to: { type: 'string', default: 'Infinity' } } })
  }
  catch (error) {
    console.error(`qa:motion3d timeline: ${errorMessageFrom(error) ?? 'invalid arguments'}\n${usage}`)
    return 2
  }
  const window = { from: Number(parsed.values.from), to: Number(parsed.values.to) }
  if (parsed.positionals.length !== 1 || Number.isNaN(window.from) || Number.isNaN(window.to) || window.from > window.to) {
    console.error(usage)
    return 2
  }
  const dir = resolve(context.cwd, parsed.positionals[0])
  try {
    const { trace } = await readTrace(join(dir, 'trace.json'))
    const summary = v.parse(v.object({ perFrameSeries: PerFrameSeriesSchema }), JSON.parse(await readFile(join(dir, 'summary.json'), 'utf8')))
    console.info(JSON.stringify({ run: dir, scenario: trace.source.scenario, ...supportTimeline(trace, summary.perFrameSeries, window) }, null, 2))
    return 0
  }
  catch (error) {
    if (!(error instanceof MotionTraceRefusal) && !(error instanceof TimelineRefusal) && !(error instanceof v.ValiError) && !(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error
    console.error(`qa:motion3d timeline: ${dir}: ${errorMessageFrom(error) ?? 'unreadable run'}`)
    return 2
  }
}
