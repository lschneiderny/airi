import type { ProfileHost } from '../../shared/diagnostics-profile'
import type { DiagnosticsCommandOptions } from './command'

import { Buffer } from 'node:buffer'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'

import { selectProfile } from '../../shared/diagnostics-profile'
import { segmentFileName } from '../../shared/window-history/recording'
import { FIXTURE_SESSION, HEADER_LINE } from '../../shared/window-history/recording.fixtures'
import { runDiagnosticsCommand } from './command'

export const FIXTURE_NOW_MS = Date.parse('2026-12-21T00:00:00.000Z')

function collect(): { stream: Writable, text: () => string } {
  const chunks: Buffer[] = []
  const stream = new Writable({
    write(chunk: Buffer, _encoding, done) {
      chunks.push(chunk)
      done()
    },
  })
  return { stream, text: () => Buffer.concat(chunks).toString('utf8') }
}

/** Runs the command as the wrapper and the entry do, on a home folder that does not exist unless the test names another one. */
export async function runCommand(args: string[], { cwd = '/', env = {}, homedir = '/nonexistent/home', platform = 'linux', ...options }: Partial<DiagnosticsCommandOptions & ProfileHost> = {}): Promise<{ code: number, stdout: string, stderr: string }> {
  const stdout = collect()
  const stderr = collect()
  // The wrapper starts no command when `--profile` lacks its directory, but the command refuses it too.
  const profile = selectProfile(args, { cwd, env, homedir, platform }) ?? { path: '/nonexistent/profile', source: 'option' }
  const code = await runDiagnosticsCommand({
    args,
    profileDir: profile.path,
    profileSource: profile.source,
    selection: { fromInstaller: true, releaseId: 7, version: '2026.12.0', rejected: [], uncertain: false },
    cwd,
    nowMs: FIXTURE_NOW_MS,
    commit: null,
    stdout: stdout.stream,
    stderr: stderr.stream,
    ...options,
  })
  return { code, stdout: stdout.text(), stderr: stderr.text() }
}

export function temporaryDirectory(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'airi-diagnostics-'))
}

/** A header for another segment or session, made from the documented line. */
export function headerLine(segment: number, changes: { session?: string, at?: string, seq?: number, startedBy?: string } = {}): string {
  return JSON.stringify({ ...JSON.parse(HEADER_LINE), segment, startedBy: segment === 1 ? 'recording-enabled' : 'size-limit', ...changes })
}

export async function writeSegment(directory: string, segment: number, lines: string[], file: { session?: string, state?: 'active' | 'completed' | 'interrupted', tail?: string } = {}): Promise<string> {
  const path = join(directory, segmentFileName({ session: file.session ?? FIXTURE_SESSION, segment, state: file.state ?? 'completed' }))
  await writeFile(path, lines.map(line => `${line}\n`).join('') + (file.tail ?? ''))
  return path
}
