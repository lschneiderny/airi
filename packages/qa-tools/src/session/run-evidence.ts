import type { CdpClient } from '@proj-airi/scenarios-stage-tamagotchi-electron/runtime/remote-debug'

import type { RunHandle } from '../evidence/run'

import { existsSync } from 'node:fs'

import { errorMessageFrom } from '@moeru/std'

import { captureStagePng } from '../t3/screenshot'

/** A failure screenshot waits at most this long, so evidence never holds up the teardown. */
const failureCaptureTimeoutMs = 5_000

/**
 * Captures the stage after a run failed, when a stage exists and the run was not interrupted. The capture is best
 * effort: its error is returned, never thrown. Each command decides what the failure means.
 */
export async function captureFailureEvidence(session: { readonly stage?: Pick<CdpClient, 'send'> }, path: string, signal: AbortSignal): Promise<{ screenshot: string | null, captureError?: string }> {
  const stage = session.stage
  if (!stage || signal.aborted)
    return { screenshot: null }
  try {
    await captureStagePng(stage, path, failureCaptureTimeoutMs)
    return { screenshot: path }
  }
  catch (error) {
    return { screenshot: null, captureError: errorMessageFrom(error) }
  }
}

/** Adds each named file of the run directory that exists to the run's manifest: a `.png` as a screenshot, any other as diagnostics. */
export function addExistingArtifacts(run: Pick<RunHandle, 'path'> & { addArtifact: (relPath: string, kind: string) => unknown }, names: readonly string[]): void {
  for (const name of names) {
    if (existsSync(run.path(name)))
      run.addArtifact(name, name.endsWith('.png') ? 'screenshot' : 'diagnostics')
  }
}
