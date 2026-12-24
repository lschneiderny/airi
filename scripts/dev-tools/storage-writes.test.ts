import type { DynamicSite } from './lib/storage-writes'

import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { checkStorageWrites, findStorageWrites, readStateRegistry, repositoryReader, storageWritesScanned } from './lib/storage-writes'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')

/** `pnpm verify` runs this test when a scanned file or the registry changes (`fileGuards` in `verify-plan.ts`). */
const registryPath = 'packages/stage-ui/src/persistence/state-registry.ts'
const notScanned = [
  /\.test\.ts$/,
  /\.stories\.(?:ts|vue)$/,
  /\.story\.vue$/,
  /\/src\/test\//,
  // The helpers that the scan treats as write sites; their callers are the sites.
  /^packages\/stage-shared\/src\/composables\/use-[^/]*(?:storage|settings-document)[^/]*\//,
  /^packages\/stage-shared\/src\/storage\//,
  // The registry sweeps every location.
  new RegExp(`^${registryPath}$`),
  // Empties the client databases as a whole after the registry, also the rows that no registration owns.
  /^packages\/stage-ui\/src\/persistence\/client-storage-wipe\.ts$/,
  // QA drivers seed the app's storage from outside, through Playwright or CDP.
  /^packages\/(?:qa-tools|scenarios-[^/]+|vishot-[^/]+)\//,
]

/**
 * Sites whose key the scan cannot resolve, or whose prefix no single location covers, by file. A new entry needs the
 * registration it belongs to and a reason; a site that a constant can express should use one.
 */
const dynamicSites: DynamicSite[] = [
  { file: 'packages/stage-ui/src/stores/chat/task-contexts.ts', registration: 'task-contexts', reason: 'Writes `TASK_CONTEXT_STORAGE_PREFIX` with the owner, the id, and the creation time of a session.' },
  { file: 'packages/stage-ui-mmd/src/stores/mmd.ts', registration: 'mmd-motion-files', reason: 'Writes `device:<id>` for the id of the motion record, which starts with `mmd-motion-`.' },
  { file: 'packages/stage-ui/src/stores/modules/consciousness-settings.ts', registration: 'consciousness-settings', reason: 'Writes `consciousness.<setting>` for each setting that its caller hands it.' },
  { file: 'packages/stage-ui/src/stores/modules/gaming-module-factory.ts', registration: 'factorio', reason: 'Builds `<module>.<setting>` keys from the module name that the factory takes.' },
  { file: 'packages/stage-ui/src/persistence/unscoped-model-settings.ts', registration: 'live2d-settings', reason: 'Adds `avatar-default.<name>` rows, and takes each name from the `perModel` locations of every registration.' },
]

// Lists the whole repository, so `storageWritesScanned`, which `pnpm verify` also reads, alone decides what is scanned.
function scannedFiles(): string[] {
  const result = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (result.status !== 0)
    throw new Error(`git ls-files failed: ${result.stderr || result.error?.message}`)
  return result.stdout.split('\n').filter(path => storageWritesScanned.test(path) && !notScanned.some(pattern => pattern.test(path)))
}

describe('renderer storage writes', () => {
  // The scan parses every renderer source file, about 4 s alone, so the default 5 s fails under a loaded machine.
  it('writes only keys that a registration owns, from the files it names as writers', { timeout: 30_000 }, () => {
    const read = repositoryReader(repoRoot)
    const registry = readStateRegistry(readFileSync(join(repoRoot, registryPath), 'utf8'))
    const sites = scannedFiles().flatMap(path => findStorageWrites(path, read(path) ?? '', read))

    expect(sites.length).toBeGreaterThan(0)
    expect(checkStorageWrites(sites, registry, dynamicSites)).toEqual([])
  })
})
