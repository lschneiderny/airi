import { extname, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { MotionQaEventSchema } from '@proj-airi/stage-shared/motion-scenario'
import { parse, picklist } from 'valibot'

class AppUsageError extends Error {}

export function parseAppArgs(argv: readonly string[], cwd: string) {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      'model': { type: 'string' },
      'kind': { type: 'string' },
      'stage-host': { type: 'string', default: 'window' },
      'say': { type: 'string', multiple: true },
      'script': { type: 'string' },
      'set': { type: 'string' },
      'expect': { type: 'string', default: 'turn' },
      'timeout': { type: 'string', default: '60' },
      'out': { type: 'string' },
      'perf-dir': { type: 'string' },
      'record': { type: 'string' },
      'keep-open': { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
  })
  if (positionals.length !== 1 || positionals[0] !== 'run' || !values.model?.trim() || !values.say?.length)
    throw new AppUsageError('Usage: pnpm qa:app run --model <path> --say <text> [--say <text>] [--kind live2d|mmd|vrm] [--stage-host window|desktop] [--script file|--set id] [--expect act,tts] [--timeout seconds] [--out dir] [--perf-dir dir] [--record seconds] [--keep-open] [--dry-run]')
  if (values.script !== undefined && values.set !== undefined)
    throw new AppUsageError('--script and --set are mutually exclusive')
  for (const value of [...values.say, values.script, values.set, values.out, values['perf-dir']]) {
    if (value !== undefined && !value.trim())
      throw new AppUsageError('Text and paths must not be empty')
  }
  const timeout = Number(values.timeout)
  if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 3600)
    throw new AppUsageError('--timeout must be greater than zero and at most 3600 seconds')
  const record = values.record === undefined ? undefined : Number(values.record)
  if (record !== undefined && (!Number.isFinite(record) || record <= 0 || record > 600))
    throw new AppUsageError('--record must be greater than zero and at most 600 seconds')
  const extension = extname(values.model).toLowerCase()
  const inferred = extension === '.vrm' ? 'vrm' : ['.pmx', '.pmd'].includes(extension) ? 'mmd' : 'live2d'
  const kind = parse(picklist(['live2d', 'mmd', 'vrm']), values.kind ?? inferred)
  const stageHost = parse(picklist(['window', 'desktop']), values['stage-host'])
  // The desktop stage renders MMD and Live2D characters only.
  if (stageHost === 'desktop' && kind === 'vrm')
    throw new AppUsageError('--stage-host desktop needs an MMD or a Live2D --model')
  const expect = [...new Set(values.expect.split(',').map(kind => parse(MotionQaEventSchema.entries.kind, kind.trim())))]
  return {
    model: resolve(cwd, values.model),
    kind,
    stageHost,
    say: values.say,
    script: values.script ? resolve(cwd, values.script) : undefined,
    set: values.set,
    expect,
    timeoutMs: timeout * 1000,
    out: values.out ? resolve(cwd, values.out) : undefined,
    perfDir: values['perf-dir'] ? resolve(cwd, values['perf-dir']) : undefined,
    recordSeconds: record,
    keepOpen: values['keep-open'],
    dryRun: values['dry-run'],
  }
}

export type AppOptions = ReturnType<typeof parseAppArgs>
