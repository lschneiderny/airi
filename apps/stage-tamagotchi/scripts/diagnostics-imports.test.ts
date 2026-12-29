import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { build } from 'vite'
import { afterAll, describe, expect, it } from 'vitest'

import { diagnosticsImports } from './diagnostics-imports'

const root = await mkdtemp(join(tmpdir(), 'airi-diagnostics-imports-'))
afterAll(() => rm(root, { recursive: true, force: true }))

/** Builds a command that shares `shared.js` with the app, so the shared code lands in a chunk of its own. */
async function buildCommand(name: string, shared: string) {
  const directory = join(root, name)
  await mkdir(directory)
  await Promise.all(Object.entries({
    'index.js': 'import { shared } from "./shared.js"\nimport { app } from "electron"\nconsole.log(app, shared)\n',
    'diagnostics.js': 'import { shared } from "./shared.js"\nexport const run = () => shared\n',
    'lazy.js': 'export { default } from "example-package"\n',
    'shared.js': shared,
  }).map(([file, code]) => writeFile(join(directory, file), code)))
  return build({
    configFile: false,
    logLevel: 'silent',
    root: directory,
    build: {
      ssr: true,
      write: false,
      rolldownOptions: {
        external: ['electron', 'example-package'],
        input: { 'bundle/main/index': join(directory, 'index.js'), 'bundle/main/diagnostics': join(directory, 'diagnostics.js') },
        output: { chunkFileNames: 'bundle/main/chunks/[name].mjs', entryFileNames: '[name].mjs' },
      },
    },
    plugins: [diagnosticsImports()],
  })
}

describe('diagnosticsImports', () => {
  it('accepts a command that needs only Node.js, beside an app that needs Electron', async () => {
    await expect(buildCommand('builtins', 'import { join } from "node:path"\nexport const shared = join("a", "b")\n')).resolves.toBeDefined()
  })

  it.each([
    { name: 'electron', shared: 'import { app } from "electron"\nexport const shared = app\n', refused: 'electron' },
    { name: 'package', shared: 'import value from "example-package"\nexport const shared = value\n', refused: 'example-package' },
    { name: 'lazy-package', shared: 'export const shared = () => import("./lazy.js")\n', refused: 'example-package' },
  ])('stops the build when a chunk of the command needs $refused ($name)', async ({ name, refused, shared }) => {
    await expect(buildCommand(name, shared)).rejects.toThrow(`cannot import ${refused}`)
  })
})
