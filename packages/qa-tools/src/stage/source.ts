import type { InferOutput } from 'valibot'

import process from 'node:process'

import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { dirname, extname, join, relative, sep } from 'node:path'

import { boolean, number, object, string } from 'valibot'

import { sha256Buffer } from '../evidence/run'

/** What one measured run, attached record or scenario record was measured on. */
export const stageRecordSourceSchema = object({
  /** The commit of the checkout the tool ran from. */
  gitSha: string(),
  /** Whether tracked files differed from that commit. Untracked files do not count, so a record written into the checkout does not change it. */
  dirty: boolean(),
  platform: string(),
  arch: string(),
  cores: number(),
  /** `sha256:<digest>` of the content when the tool imported the model, else `key:<loaded model key>`. */
  model: string(),
})

export type StageRecordSource = InferOutput<typeof stageRecordSourceSchema>

/** The source before a model has mounted: `model` is null unless the tool imports the model itself. */
export type StageCollectionSource = Omit<StageRecordSource, 'model'> & { model: string | null }

/** Reads the checkout and host identity; `model` is the `stageModelDigest` of an imported model, or null. */
export function readCollectionSource(repoRoot: string, model: string | null): StageCollectionSource {
  const git = (...args: string[]) => execFileSync('git', ['-C', repoRoot, ...args], { encoding: 'utf8' }).trim()
  return {
    gitSha: git('rev-parse', 'HEAD'),
    dirty: git('status', '--porcelain', '--untracked-files=no') !== '',
    platform: process.platform,
    arch: process.arch,
    cores: availableParallelism(),
    model,
  }
}

/** The source of a run whose model has mounted. An imported model keeps its digest, because each import gets a new random key. */
export function withMountedModel(source: StageCollectionSource, loadedModelKey: string): StageRecordSource {
  return { ...source, model: source.model ?? `key:${loadedModelKey}` }
}

/**
 * The content identity of a `--model`: the digest of a single file, and for a model that `AppSessionCore.importModel`
 * zips as its folder (a folder, `.pmx` or `.pmd`), the digest of one `<relative path>\0<file digest>\n` line per file
 * in sorted path order. The session's archive has no stable digest: its bytes differ between builds.
 */
export function stageModelDigest(model: string): string {
  const isDirectory = statSync(model).isDirectory()
  if (!isDirectory && !['.pmx', '.pmd'].includes(extname(model).toLowerCase()))
    return `sha256:${sha256Buffer(readFileSync(model))}`
  const folder = isDirectory ? model : dirname(model)
  const lines = readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => relative(folder, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .sort()
    .map(path => `${path}\0${sha256Buffer(readFileSync(join(folder, path)))}\n`)
  return `sha256:${sha256Buffer(new TextEncoder().encode(lines.join('')))}`
}
