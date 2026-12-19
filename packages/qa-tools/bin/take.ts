import process from 'node:process'

import { statSync } from 'node:fs'
import { extname, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'

import { assertQaDisplaySession } from '../../../scripts/dev-tools/qa-display-guard'
import { takeAllowHostSession } from '../../../scripts/dev-tools/qa-display-plan'
import { loadQaEnv } from '../src/env/load'
import { runTake } from '../src/take/run'

const repoRoot = resolve(import.meta.dirname, '../../..')
loadQaEnv(repoRoot)

const usage = 'Usage: pnpm qa:take --model <path> --out <new dir> [--watch 300] [--idle 300] [--seed 1] [--kind live2d|mmd|vrm]'

function seconds(value: string, flag: string) {
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1800)
    throw new Error(`${flag} must be between 0 and 1800 seconds`)
  return parsed
}

async function main(): Promise<number> {
  const { argv, allowHostSession } = takeAllowHostSession(process.argv.slice(2))
  const { values } = parseArgs({
    args: argv,
    options: {
      model: { type: 'string' },
      out: { type: 'string' },
      watch: { type: 'string', default: '300' },
      idle: { type: 'string', default: '300' },
      seed: { type: 'string', default: '1' },
      kind: { type: 'string' },
    },
  })
  if (!values.model || !values.out)
    throw new Error(usage)
  const cwd = process.env.INIT_CWD ?? process.cwd()
  const model = resolve(cwd, values.model)
  const out = resolve(cwd, values.out)
  statSync(model)
  try {
    statSync(out)
    throw new Error(`${out} exists; a take never overwrites an earlier one`)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      throw error
  }
  const extension = extname(model).toLowerCase()
  const kind = values.kind ?? (extension === '.vrm' ? 'vrm' : ['.pmx', '.pmd'].includes(extension) ? 'mmd' : 'live2d')
  if (kind !== 'live2d' && kind !== 'mmd' && kind !== 'vrm')
    throw new Error(usage)
  const seed = Number(values.seed)
  if (!Number.isInteger(seed))
    throw new Error('--seed must be an integer')
  assertQaDisplaySession('qa:take', allowHostSession)

  const controller = new AbortController()
  const stop = () => controller.abort(new Error('interrupted'))
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  try {
    const result = await runTake({ model, kind, out, seed, watchSeconds: seconds(values.watch, '--watch'), idleSeconds: seconds(values.idle, '--idle') }, repoRoot, controller.signal)
    process.stdout.write(`${JSON.stringify(result.ok ? { ok: true, out, phases: result.timeline?.phases } : result)}\n`)
    return controller.signal.aborted ? 130 : result.ok ? 0 : 1
  }
  finally {
    process.off('SIGINT', stop)
    process.off('SIGTERM', stop)
  }
}

main().then((code) => {
  process.exitCode = code
}, (error) => {
  process.stderr.write(`qa:take: ${errorMessageFrom(error) ?? 'invalid setup'}\n`)
  process.exitCode = 2
})
