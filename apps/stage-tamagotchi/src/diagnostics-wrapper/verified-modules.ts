import type { BundleComponent } from 'virtual:airi-diagnostics/updater'

import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import { isBuiltin, registerHooks } from 'node:module'
import { join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

import { isSafeManifestPath } from 'virtual:airi-diagnostics/updater'

import { diagnosticsCommandPath } from '../shared/diagnostics-command'
import { Refusal } from './refusal'

/** The verified code of one bundle, by file URL. */
export type VerifiedModules = ReadonlyMap<string, Uint8Array>

/**
 * Reads every main-process file of a bundle and compares it with the hash that the bundle lists. The updater does this
 * for downloaded bundles only, and for a downloaded one the files could change after its check.
 *
 * It refuses a file that a link places outside the bundle. Links above `root` are fine, such as a linked profile, but
 * one between `root` and `dir` would move the bundle itself.
 */
export async function readVerifiedModules({ components, dir, root }: { components: BundleComponent[], dir: string, root: string }): Promise<VerifiedModules> {
  const files = components.filter(component => component.type === 'electron-main').flatMap(component => component.files)
  if (!files.some(file => file.path === diagnosticsCommandPath))
    throw new Refusal('command-missing')
  if (!files.every(file => isSafeManifestPath(file.path)))
    throw new Refusal('path-unsafe')

  const missing = () => {
    throw new Refusal('code-missing')
  }
  const realDir = join(await realpath(root).catch(missing), relative(root, dir))
  const modules = new Map<string, Uint8Array>()
  for (const { path, sha256 } of files) {
    const file = join(dir, ...path.split('/'))
    const realFile = await realpath(file).catch(missing)
    if (!realFile.startsWith(realDir + sep))
      throw new Refusal('path-unsafe')
    const content = await readFile(realFile).catch(missing)
    if (createHash('sha256').update(content).digest('hex') !== sha256)
      throw new Refusal('code-altered')
    if (path.endsWith('.mjs'))
      modules.set(pathToFileURL(file).href, content)
  }
  return modules
}

/**
 * Imports the command. From here on, this process loads only Node.js built-ins and the bytes that were verified, so a
 * file that changes on disk, a link, or an import that the bundle does not list cannot bring in other code.
 */
export async function importCommand(modules: VerifiedModules, dir: string): Promise<Record<string, unknown>> {
  registerHooks({
    resolve(specifier, context, nextResolve) {
      // Electron as Node.js offers `electron` as a built-in.
      if (isBuiltin(specifier) && !/^electron(?:\/|$)/.test(specifier))
        return nextResolve(specifier, context)

      const url = URL.canParse(specifier, context.parentURL) ? new URL(specifier, context.parentURL).href : ''
      if (!modules.has(url))
        throw new Refusal('import-refused')
      return { format: 'module', shortCircuit: true, url }
    },
    load(url, context, nextLoad) {
      const source = modules.get(url)
      return source ? { format: 'module', shortCircuit: true, source } : nextLoad(url, context)
    },
  })
  return import(pathToFileURL(join(dir, ...diagnosticsCommandPath.split('/'))).href)
}
