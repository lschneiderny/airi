import type { RunCommand } from '../shared/diagnostics-command'

import process, { stderr, stdout } from 'node:process'

import { sha } from '~build/git'

import { runDiagnosticsCommand } from './diagnostics/command'

/**
 * The `airi-diagnostics` command of this bundle. The installed wrapper in `src/diagnostics-wrapper` verifies this file
 * and calls it. Nothing it imports may load `electron` or a package that the bundle leaves out, see
 * `scripts/diagnostics-imports.ts`.
 */
export const run: RunCommand = invocation => runDiagnosticsCommand({ ...invocation, cwd: process.cwd(), nowMs: Date.now(), commit: sha || null, stdout, stderr })
