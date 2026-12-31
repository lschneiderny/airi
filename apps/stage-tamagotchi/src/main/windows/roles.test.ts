import { readdir, readFile } from 'node:fs/promises'
import { join, relative } from 'node:path'

import { expect, it } from 'vitest'

// Nothing loads these modules. The glob makes `pnpm verify` run this test when a file of the main process changes,
// because Vitest finds related tests by imports and the test reads the sources as text.
import.meta.glob(['../**/*.ts', '!../**/*.test.ts', '!../**/testing/**'])

const main = join(import.meta.dirname, '..')

/** A window constructor with the variable that holds the window, up to the end of its statement, and what comes next. */
const constructions = /^( *)(?:(?:const|let) )?(\w+) = new \w*(?:Browser|Base)Window\((?:.*\)|[^\n]*\n(?:(?!\1[})]).*\n)*\1.*)\n(.*)$/gm

async function sources(): Promise<{ file: string, text: string }[]> {
  const entries = await readdir(main, { recursive: true, withFileTypes: true })
  return Promise.all(entries
    .filter(entry => entry.isFile() && entry.name.endsWith('.ts') && !/\.(?:test|test-helper)\.ts$/.test(entry.name) && !entry.parentPath.endsWith('testing'))
    .map(async (entry) => {
      const path = join(entry.parentPath, entry.name)
      return { file: relative(main, path).replaceAll('\\', '/'), text: await readFile(path, 'utf8') }
    }))
}

it('registers a fixed role in the statement after every window constructor', async () => {
  const roles: Record<string, string | undefined> = {}
  let constructors = 0
  for (const { file, text } of await sources()) {
    constructors += text.match(/\bnew \w*(?:Browser|Base)Window\(/g)?.length ?? 0
    for (const [, , variable, next] of text.matchAll(constructions))
      roles[file] = new RegExp(`^ *registerWindowRole\\(${variable}, '([a-z-]+)'\\)$`).exec(next!)?.[1]
  }

  expect(roles).toEqual({
    'windows/about/index.ts': 'about',
    'windows/beat-sync/index.ts': 'beat-sync',
    'windows/caption/index.ts': 'caption',
    'windows/capture-preview/index.ts': 'capture-preview',
    'windows/chat/floating.ts': 'floating-chat',
    'windows/chat/index.ts': 'chat',
    'windows/controls-menu/index.ts': 'controls-menu',
    'windows/dashboard/index.ts': 'dashboard',
    'windows/desktop-overlay/index.ts': 'desktop-overlay',
    'windows/devtools/index.ts': 'devtools',
    'windows/editor/index.ts': 'editor',
    'windows/inlay/index.ts': 'inlay',
    'windows/main/index.ts': 'main',
    'windows/notice/index.ts': 'notice',
    'windows/onboarding/index.ts': 'onboarding',
    'windows/settings/index.ts': 'settings',
    'windows/spotlight/index.ts': 'spotlight',
    'windows/stage/index.ts': 'stage',
    'windows/widgets/index.ts': 'widget',
    'windows/workspace/index.ts': 'workspace',
  })
  // A constructor that the pattern above cannot read, such as one that returns the window at once, must not pass.
  expect(constructors).toBe(Object.keys(roles).length)
})
