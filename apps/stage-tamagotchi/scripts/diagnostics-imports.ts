import type { Plugin } from 'vite'

import { isBuiltin } from 'node:module'

/**
 * Stops the main build when the diagnostic command would need more than Node.js and the `.mjs` files of its own bundle.
 *
 * The installed wrapper refuses any other import when the user runs the command. Code that the command shares with the
 * app can add such an import without a change to the command itself.
 */
export function diagnosticsImports(): Plugin {
  return {
    name: 'airi-diagnostics-imports',
    apply: 'build',
    generateBundle(_, output) {
      const entry = Object.values(output).find(file => file.type === 'chunk' && file.isEntry && /(?:^|\/)diagnostics$/.test(file.name))
      if (!entry)
        throw new Error('[diagnostics-imports] the main build has no diagnostics entry')

      const files = new Set([entry.fileName])
      // A set also visits what is added during the loop.
      for (const file of files) {
        const chunk = output[file]
        if (chunk?.type !== 'chunk')
          continue
        for (const path of [...chunk.imports, ...chunk.dynamicImports]) {
          if (path in output && path.endsWith('.mjs'))
            files.add(path)
          // Electron as Node.js offers `electron` as a built-in, and the wrapper refuses it.
          else if (!isBuiltin(path) || /^electron(?:\/|$)/.test(path))
            throw new Error(`[diagnostics-imports] the diagnostic command cannot import ${path}, which ${file} needs. Only Node.js built-ins and code in the bundle work there.`)
        }
      }
    },
  }
}
