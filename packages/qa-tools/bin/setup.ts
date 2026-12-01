import { resolve } from 'node:path'
import { argv, env, exit, platform, stderr, stdout } from 'node:process'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'

import { loadQaEnv } from '../src/env/load'
import { setupBlender } from '../src/env/render-tools'
import { setupCubism } from '../src/env/setup'
import { linkQaStore, qaStoreVariable } from '../src/evidence/store'

const usage = `Usage: pnpm qa:setup cubism [--force]
       pnpm qa:setup store
       pnpm qa:setup blender

  cubism   download Cubism Core for the desktop app; --force downloads again
  store    link .temp/qa to <${qaStoreVariable}>/<machine>/<checkout>, or repair the link
  blender  install MMD Tools for the Blender on PATH, for lab:motion3d review render
`
const repoRoot = resolve(import.meta.dirname, '../../..')
const commands = ['cubism', 'store', 'blender'] as const
let command: typeof commands[number]
let force = false
try {
  const parsed = parseArgs({
    args: argv.slice(2),
    options: { force: { type: 'boolean' }, help: { type: 'boolean', short: 'h' } },
    allowPositionals: true,
    strict: true,
  })
  if (parsed.values.help) {
    stdout.write(usage)
    exit(0)
  }
  const [positional] = parsed.positionals
  const known = commands.find(name => name === positional)
  if (parsed.positionals.length !== 1 || !known || (known !== 'cubism' && parsed.values.force)) {
    stderr.write(usage)
    exit(2)
  }
  command = known
  force = parsed.values.force ?? false
}
catch (error) {
  stderr.write(`qa-tools setup: ${errorMessageFrom(error) ?? 'invalid arguments'}\n${usage}`)
  exit(2)
}

if (command === 'store') {
  loadQaEnv(repoRoot)
  try {
    stdout.write(`${linkQaStore(repoRoot, env[qaStoreVariable], platform)}\n`)
  }
  catch (error) {
    stderr.write(`qa-tools setup: ${errorMessageFrom(error) ?? 'could not link the QA store'}\n`)
    exit(1)
  }
}
else if (command === 'blender') {
  setupBlender().then((message) => {
    stdout.write(`${message}\n`)
  }).catch((error) => {
    stderr.write(`qa-tools setup: ${errorMessageFrom(error) ?? 'could not set up Blender'}\n`)
    exit(1)
  })
}
else {
  setupCubism(repoRoot, force).then((messages) => {
    stdout.write(`${messages.join('\n')}\n`)
  }).catch((error) => {
    stderr.write(`qa-tools setup: ${errorMessageFrom(error) ?? 'download failed'}\n`)
    exit(1)
  })
}
