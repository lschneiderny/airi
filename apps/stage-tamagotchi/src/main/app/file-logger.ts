/**
 * File Logger for Electron Main Process
 *
 * Sets up file-based logging by creating timestamped log files in the userData directory.
 *
 * Log file naming: airi-tamagotchi-{timestamp}.log
 * - No rotation needed due to unique timestamp per session
 * - Unique timestamp per session avoids cross-process log file sharing
 * - Easy to identify and debug specific sessions
 *
 * @example
 * ```typescript
 * setupGlobalLog()
 * const fileLog = new FileLog()
 * await fileLog.start()
 * // At quit, after everything that still logs has stopped:
 * await fileLog.close()
 * ```
 */

import { mkdir, open, readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'

import { Format, LogLevel, setGlobalFormat, setGlobalHookPostLog, setGlobalLogLevel } from '@guiiai/logg'
import { errorMessageFrom } from '@moeru/std'
import { app } from 'electron'

// ============================================================================
// Constants
// ============================================================================

const LOG_FILE_PREFIX = 'airi-tamagotchi'

/** How long a session log stays on disk. Each start removes older ones. Tuning: the perf records keep 14 days too. */
export const LOG_RETENTION_MS = 14 * 24 * 60 * 60 * 1000

// ============================================================================
// Public Types
// ============================================================================

/**
 * Handle for the file logger, providing access to the log file and append operations.
 */
export interface FileLoggerHandle {
  /** Path to the current session's log file, or null if initialization failed */
  logFilePath: string | null
  /** File descriptor for the current session's log file, or null if initialization failed */
  logFileFd: number | null
  /**
   * Appends a log entry to the file.
   * @param content - The formatted log content to append
   */
  appendLog: (content: string) => Promise<void>
  /**
   * Empties the current session's log file. Later entries are appended to the emptied file.
   */
  clear: () => Promise<void>
  /**
   * Closes the log file and releases resources.
   */
  close: () => Promise<void>
}

export const nullFileLoggerHandle: FileLoggerHandle = {
  logFilePath: null,
  logFileFd: null,
  appendLog: async () => {},
  clear: async () => {},
  close: async () => {},
}

// ============================================================================
// Internal Functions
// ============================================================================

/**
 * Generates the log file path for the current session.
 * Format: {userData}/logs/airi-tamagotchi-{timestamp}.log
 */
function createLogFilePath(logsDir: string, timestamp: number): string {
  return join(logsDir, `${LOG_FILE_PREFIX}-${timestamp}.log`)
}

/**
 * Ensures the logs directory exists.
 * Returns the logs directory path if successful, null otherwise.
 */
async function ensureLogsDirectory(): Promise<string | null> {
  try {
    const logsDir = join(app.getPath('userData'), 'logs')
    await mkdir(logsDir, { recursive: true })
    return logsDir
  }
  catch (error) {
    const message = errorMessageFrom(error)
    console.error(`[FileLogger] Failed to create logs directory: ${message}`)
    return null
  }
}

/**
 * Removes the session logs in `logsDir` that were last written more than {@link LOG_RETENTION_MS} before `nowMs`.
 * Files that are not session logs stay. A folder that cannot be listed and a file that cannot be read or removed
 * are skipped, so a failure here never keeps the session log from opening.
 */
export async function pruneExpiredLogs(logsDir: string, nowMs: number): Promise<void> {
  const cutoff = nowMs - LOG_RETENTION_MS
  let names: string[]
  try {
    names = await readdir(logsDir)
  }
  catch (error) {
    console.error(`[FileLogger] Failed to list logs for pruning: ${errorMessageFrom(error)}`)
    return
  }
  for (const name of names) {
    if (!name.startsWith(`${LOG_FILE_PREFIX}-`) || !name.endsWith('.log'))
      continue
    const path = join(logsDir, name)
    try {
      if ((await stat(path)).mtimeMs < cutoff)
        await rm(path)
    }
    catch (error) {
      console.error(`[FileLogger] Failed to prune ${name}: ${errorMessageFrom(error)}`)
    }
  }
}

/**
 * Checks if the current log file exists and returns its size.
 */
async function getLogFileSize(filePath: string): Promise<number | null> {
  try {
    const stats = await stat(filePath)
    return stats.size
  }
  catch {
    return null
  }
}

// ============================================================================
// Public API
// ============================================================================

/**
 * Sets up the file logger by creating a timestamped log file.
 *
 * Returns a {@link FileLoggerHandle} that provides:
 * - `logFilePath`: Path to the log file (null if failed)
 * - `logFileFd`: File descriptor (null if failed)
 * - `appendLog(content)`: Async function to append logs to the file
 * - `close()`: Async function to close the file
 *
 * Note: This function only creates the file. {@link FileLog} sends the log entries to it.
 */
export async function setupFileLogger(): Promise<FileLoggerHandle> {
  const timestamp = Date.now()

  const logsDir = await ensureLogsDirectory()
  if (!logsDir) {
    return nullFileLoggerHandle
  }

  const logFilePath = createLogFilePath(logsDir, timestamp)

  try {
    await pruneExpiredLogs(logsDir, timestamp)
    const fileHandle = await open(logFilePath, 'a')
    const logFileFd = fileHandle.fd
    let isFileClosed = false

    // Write initialization message
    const sessionStartMessage = `[FileLogger] Initialized - logging to: ${logFilePath}\n`
    await fileHandle.appendFile(sessionStartMessage)

    console.info(`[FileLogger] Session logs: ${logFilePath}`)

    async function appendLog(content: string) {
      if (isFileClosed) {
        return
      }

      const normalizedContent = content.endsWith('\n') ? content : `${content}\n`

      try {
        await fileHandle.appendFile(normalizedContent)
      }
      catch (error) {
        const message = errorMessageFrom(error)
        console.error(`[FileLogger] Failed to write log: ${message}`)
      }
    }

    async function clear() {
      if (isFileClosed) {
        return
      }

      // The handle is open for appending, so the next entry lands at the start of the emptied file.
      await fileHandle.truncate(0)
    }

    async function close() {
      if (isFileClosed) {
        return
      }

      try {
        await fileHandle.close()
        console.info('[FileLogger] File closed successfully')
      }
      catch (error) {
        const message = errorMessageFrom(error)
        console.error(`[FileLogger] Failed to close log file: ${message}`)
      }
      finally {
        isFileClosed = true
      }

      const size = await getLogFileSize(logFilePath)
      const sizeInfo = size !== null ? ` (${(size / 1024).toFixed(2)} KB)` : ''
      console.info(`[FileLogger] Session log file: ${logFilePath}${sizeInfo}`)
    }

    return { logFilePath, logFileFd, appendLog, clear, close }
  }
  catch (error) {
    const message = errorMessageFrom(error)
    console.error(`[FileLogger] Failed to create log file - logging to console only: ${message}`)
    return nullFileLoggerHandle
  }
}

/** The format and level of every logger that uses the global config. The session log file gets the same text. */
export function setupGlobalLog(): void {
  setGlobalFormat(Format.Pretty)
  setGlobalLogLevel(LogLevel.Log)
}

/** Copies every global log entry to the session's log file, from `start` until `close`. */
export class FileLog {
  /** The session's file logger, which has no open file before `start` or when the file could not be opened. */
  handle: FileLoggerHandle = nullFileLoggerHandle
  #closing = false

  async start(): Promise<void> {
    this.handle = await setupFileLogger()
    setGlobalHookPostLog((_, formatted) => {
      if (this.#closing || this.handle.logFileFd === null)
        return
      void this.handle.appendLog(formatted)
    })
  }

  /** Flushes and closes the file. */
  close(): Promise<void> {
    // Stop the hook from writing to the file after close() is called on it,
    // which would cause a recursive failure if close() itself throws.
    this.#closing = true
    return this.handle.close()
  }
}
