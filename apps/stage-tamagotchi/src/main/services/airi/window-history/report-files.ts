import type { BigIntStats } from 'node:fs'

import type { BrowserWindow } from 'electron'

import type { WindowReportFileCopy, WindowReportFileKind, WindowReportFileReview } from '../../../../shared/eventa'

import { Buffer } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { link, open, stat } from 'node:fs/promises'
import { join } from 'node:path'

import { dialog } from 'electron'

import { inspectReportFile, MAX_FILE_BYTES } from './report-file-content'
import { publishWhole } from './report-write'

/** The names of the copies. They say nothing about the original file. */
const COPY_NAMES: Record<WindowReportFileKind, { base: string, extension: string }> = {
  image: { base: 'airi-window-report-image', extension: '.png' },
  log: { base: 'airi-window-report-log', extension: '.txt' },
  trace: { base: 'airi-window-report-trace', extension: '.jsonl' },
}

interface ReportFile {
  kind: WindowReportFileKind
  path: string
  /** What the user reviews. A copy is written only from bytes with the same hash. */
  sha256: string
  approved: boolean
}

/** The files of one save. `file` is `null` when main holds no approval for that ID. */
interface SelectedFile { id: string, file: ReportFile | null }

type SourceRead = { status: 'read', bytes: Buffer } | { status: 'too-large' | 'unreadable' | 'changed' | 'unsupported' }

/**
 * The private files that the user adds to one report.
 *
 * Main chooses each file with the native dialog and keeps its path and the hash of what it sent to the page. It keeps no
 * content, so the page can neither name a file nor change one, and nothing stays in memory between a review and a save.
 */
export class WindowReportFiles {
  readonly #files = new Map<string, ReportFile>()
  /** Every file that the user chose, also a rejected, removed or saved one. Each is still the user's own. */
  readonly #sources = new Set<string>()
  /** The identity of every file that main found at those paths. It stays the same when the user moves the file. */
  readonly #identities = new Set<string>()
  #choosing: Promise<WindowReportFileReview> | null = null

  /** `signal` aborts when the report is gone. */
  constructor(private readonly owner: BrowserWindow, private readonly signal: AbortSignal) {}

  /** A second press while the dialog is open gets the result of the first one. Never rejects. */
  choose(): Promise<WindowReportFileReview> {
    this.#choosing ??= this.#choose().finally(() => {
      this.#choosing = null
    })
    return this.#choosing
  }

  async #choose(): Promise<WindowReportFileReview> {
    for (const [id, { approved }] of this.#files) {
      if (!approved)
        this.#files.delete(id)
    }
    try {
      const { canceled, filePaths: [path] } = await dialog.showOpenDialog(this.owner, {
        filters: [{ name: 'PNG, log, JSON Lines', extensions: ['png', 'log', 'txt', 'jsonl'] }],
        properties: ['openFile', 'dontAddToRecent'],
      })
      if (this.signal.aborted)
        return { status: 'gone' }
      if (canceled || !path)
        return { status: 'cancelled' }
      this.#sources.add(path)
      // Also of a file that main cannot open, because a later lookup can fail.
      const file = await identityOf(path).catch(() => null)
      if (file)
        this.#identities.add(file)
      const source = await readSource(path, this.#identities)
      if (this.signal.aborted)
        return { status: 'gone' }
      if (source.status !== 'read')
        return source
      const content = await inspectReportFile(path, source.bytes, this.signal)
      if (this.signal.aborted)
        return { status: 'gone' }
      if (content.status !== 'ok')
        return content
      const id = randomUUID()
      const { kind, hidden } = content
      this.#files.set(id, { kind, path, sha256: hashOf(source.bytes), approved: false })
      return { status: 'review', id, kind, bytes: new Uint8Array(source.bytes), hidden }
    }
    catch {
      // The error can name a path.
      return { status: 'failed' }
    }
  }

  /** Whether main now holds what the user decided. A rejection always does. */
  decide(id: string, approved: boolean): boolean {
    if (!approved) {
      this.#files.delete(id)
      return true
    }
    const file = this.#files.get(id)
    if (file)
      file.approved = true
    return file !== undefined
  }

  /**
   * Whether `path` is one of the files that the user chose, also through a link, under another name, or after a move.
   * Throws when main cannot tell what is at `path`.
   */
  async isSource(path: string): Promise<boolean> {
    const file = await identityOf(path)
    if (!file)
      return false
    if (this.#identities.has(file) || this.#sources.has(path))
      return true
    // Another file can be at a chosen path by now. That one is the user's own too. A chosen path that main cannot look up
    // any longer says nothing about `path`, and its copy fails on its own.
    for (const source of this.#sources) {
      if (await identityOf(source).catch(() => null) === file)
        return true
    }
    return false
  }

  /**
   * The files for one save, from the IDs that the page shows as approved. Take them when the user asks for the save: a
   * later decision can only take a file away, and an approval that the page does not show is never one of them.
   */
  select(ids: string[]): SelectedFile[] {
    return [...new Set(ids)].map((id) => {
      const file = this.#files.get(id)
      return { id, file: file?.approved ? file : null }
    })
  }

  /** Writes a new file into `folder` for each selected one. A saved or changed file is dropped. Never rejects. */
  async copyTo(folder: string, selected: SelectedFile[]): Promise<WindowReportFileCopy[]> {
    const copies: WindowReportFileCopy[] = []
    for (const { id, file } of selected) {
      const isHeld = (): boolean => !this.signal.aborted && this.#files.has(id)
      const result: CopyResult = file ? await copyFile(folder, file, this.#identities, isHeld) : { status: 'gone' }
      if (result.status === 'saved' || result.status === 'changed')
        this.#files.delete(id)
      copies.push({ id, ...result })
    }
    return copies
  }
}

type CopyResult = { status: 'saved', name: string } | { status: 'changed' | 'unreadable' | 'failed' | 'gone' }

async function copyFile(folder: string, { kind, path, sha256 }: ReportFile, identities: Set<string>, isHeld: () => boolean): Promise<CopyResult> {
  if (!isHeld())
    return { status: 'gone' }
  const source = await readSource(path, identities)
  if (!isHeld())
    return { status: 'gone' }
  if (source.status === 'unreadable')
    return { status: 'unreadable' }
  if (source.status !== 'read' || hashOf(source.bytes) !== sha256)
    return { status: 'changed' }
  try {
    const name = await writeNewFile(folder, COPY_NAMES[kind], source.bytes, isHeld)
    return name ? { status: 'saved', name } : { status: 'gone' }
  }
  catch {
    // The error can name a path.
    return { status: 'failed' }
  }
}

/**
 * Writes `bytes` under the first free name and returns that name, or `null` when the file was dropped first. A link takes
 * a name only when it is free, so this never replaces a file. A drive without hard links, such as one with FAT or exFAT,
 * takes no copy: Node has no other way that is as safe.
 */
async function writeNewFile(folder: string, { base, extension }: { base: string, extension: string }, bytes: Buffer, isHeld: () => boolean): Promise<string | null> {
  return publishWhole(folder, bytes, async (written) => {
    for (let number = 1; isHeld(); number += 1) {
      const name = `${base}${number === 1 ? '' : `-${number}`}${extension}`
      try {
        await link(written, join(folder, name))
        return name
      }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST')
          throw error
      }
    }
    return null
  })
}

/** Which file a path leads to, or `null` when there is none. */
async function identityOf(path: string): Promise<string | null> {
  try {
    return identityFrom(await stat(path, { bigint: true }))
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return null
    throw error
  }
}

function identityFrom({ dev, ino }: BigIntStats): string {
  return `${dev}:${ino}`
}

/**
 * Reads a whole regular file of at most {@link MAX_FILE_BYTES}, and notices a write in the meantime. Adds the identity of
 * the file to `identities`, also when it does not read it. Never rejects.
 */
async function readSource(path: string, identities: Set<string>): Promise<SourceRead> {
  try {
    // A link can point elsewhere by the next read, and opening a pipe would wait for its writer.
    const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const before = await handle.stat({ bigint: true })
      if (!before.isFile())
        return { status: 'unsupported' }
      identities.add(identityFrom(before))
      if (before.size > MAX_FILE_BYTES)
        return { status: 'too-large' }
      const size = Number(before.size)
      // One byte more shows a file that grew.
      const buffer = Buffer.alloc(size + 1)
      let length = 0
      while (length < buffer.length) {
        const { bytesRead } = await handle.read(buffer, length, buffer.length - length)
        if (!bytesRead)
          break
        length += bytesRead
      }
      const after = await handle.stat({ bigint: true })
      if (length !== size || after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs)
        return { status: 'changed' }
      return { status: 'read', bytes: buffer.subarray(0, size) }
    }
    finally {
      await handle.close()
    }
  }
  catch (error) {
    // `O_NOFOLLOW` refuses a link with ELOOP.
    return { status: (error as NodeJS.ErrnoException).code === 'ELOOP' ? 'unsupported' : 'unreadable' }
  }
}

function hashOf(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}
