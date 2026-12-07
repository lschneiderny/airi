import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { pipeline } from 'node:stream/promises'

/** The model formats a recording can name. */
const MODEL_EXTENSIONS = new Set(['.pmx', '.pmd'])

interface HashedFile {
  sha256: string
  sizeBytes: number
  modifiedMs: number
}

/**
 * Finds a model file by the hash a recording names, under the configured folders. Models stay where they are: nothing
 * is copied, and nothing is written.
 *
 * A model file is hashed at most once while its size and modification time stay the same. A lookup hashes only until it
 * finds its model, so the first scene opens without reading every model in a large folder.
 */
export class ModelIndex {
  private readonly hashed = new Map<string, HashedFile>()
  /** Lookups run one after another, so two requests for one model hash each file once. */
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly folders: readonly string[]) {}

  /** The path of the model file whose bytes hash to `sha256`, or undefined when no configured folder holds it. */
  byHash(sha256: string): Promise<string | undefined> {
    const found = this.queue.then(() => this.find(sha256.toLowerCase()))
    this.queue = found.catch(() => undefined)
    return found
  }

  private async find(sha256: string): Promise<string | undefined> {
    const files = (await Promise.all(this.folders.map(folder => modelFiles(folder)))).flat()
    // A file hashed before answers first, so a known model costs one `stat` and no read.
    const known = files.filter(file => this.hashed.get(file)?.sha256 === sha256)
    for (const file of [...known, ...files.filter(file => !known.includes(file))]) {
      if (await this.hashOf(file) === sha256)
        return file
    }
    return undefined
  }

  private async hashOf(file: string): Promise<string | undefined> {
    const info = await stat(file).catch(() => undefined)
    if (!info?.isFile()) {
      this.hashed.delete(file)
      return undefined
    }
    const before = this.hashed.get(file)
    if (before && before.sizeBytes === info.size && before.modifiedMs === info.mtimeMs)
      return before.sha256
    const digest = createHash('sha256')
    await pipeline(createReadStream(file), digest)
    const sha256 = digest.digest('hex')
    this.hashed.set(file, { sha256, sizeBytes: info.size, modifiedMs: info.mtimeMs })
    return sha256
  }
}

/** Every model file under `folder`, in path order. A folder that does not exist holds none. */
async function modelFiles(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true }).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      return []
    throw error
  })
  return entries
    .filter(entry => entry.isFile() && MODEL_EXTENSIONS.has(extname(entry.name).toLowerCase()))
    .map(entry => join(entry.parentPath, entry.name))
    .sort()
}
