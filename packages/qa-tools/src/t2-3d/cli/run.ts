import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { RunHandle } from '../../evidence/run'

import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'

import { errorMessageFrom } from '@moeru/std'

import { createRun, readGitStateFromRepo } from '../../evidence/run'
import { analyseClearanceModel, MMDClearanceRecorder } from '../clearance/mmd'
import { POSE_RECORDING_FILES } from '../pose-recording'
import { parseRunArguments } from '../runner/arguments'
import { hasLocalCapturedLibrary, LOCAL_CAPTURED_LIBRARY_PATH } from '../runner/captured'
import { Motion3dUsageError } from '../runner/recipe'
import { runMotion3dScenario } from '../runner/run'

/** Owns preflight and the standard QA evidence lifecycle. */
export async function runMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  let run: RunHandle | undefined
  try {
    const options = parseRunArguments(args, context.cwd)
    context.signal.throwIfAborted()
    // A development build of the app plays the local library, so a run that reads the built-in one says so.
    if (options.captured !== 'local' && hasLocalCapturedLibrary())
      console.error(`qa:motion3d run: playing the built-in captured library; the app's development build plays ${LOCAL_CAPTURED_LIBRARY_PATH} (--captured local)`)
    const git = readGitStateFromRepo(context.repoRoot)
    run = createRun({
      tool: 'motion3d',
      label: `${options.scenario.id}-s${options.seed}`,
      repoRoot: context.repoRoot,
      outDir: options.out,
      readGitState: () => git,
    })
    const input = { ...options, git, signal: context.signal }
    // The measure reads each frame through the read-only hook; the determinism replay runs without it, so a measure that
    // wrote to the run would fail that check.
    const clearance = options.clearance ? new MMDClearanceRecorder(await analyseClearanceModel(options.model), Math.round(options.warmupSeconds * 60)) : null
    const result = await runMotion3dScenario({ ...input, onFrame: clearance?.onFrame, recordPose: true })
    const blockHash = (trace: typeof result.trace) => createHash('sha256').update(JSON.stringify([trace.rot, trace.root, trace.channels])).digest('hex')
    const hash = blockHash(result.trace)
    if (options.verifyDeterminism) {
      const replay = await runMotion3dScenario(input)
      const replayHash = blockHash(replay.trace)
      if (hash !== replayHash)
        throw new Error(`determinism mismatch: ${hash} != ${replayHash}`)
    }
    result.summary.provenance.blockSha256 = hash
    result.summary.provenance.determinismVerified = options.verifyDeterminism
    if (clearance)
      result.summary.clearance = clearance.finish()
    writeFileSync(run.path('trace.json'), `${JSON.stringify(result.trace)}\n`)
    run.addArtifact('trace.json', 'motion-trace')
    if (result.pose) {
      writeFileSync(run.path(POSE_RECORDING_FILES.header), `${JSON.stringify(result.pose.header)}\n`)
      run.addArtifact(POSE_RECORDING_FILES.header, 'pose-recording')
      writeFileSync(run.path(POSE_RECORDING_FILES.data), result.pose.data)
      run.addArtifact(POSE_RECORDING_FILES.data, 'pose-recording-data')
    }
    writeFileSync(run.path('summary.json'), `${JSON.stringify(result.summary, null, 2)}\n`)
    run.addArtifact('summary.json', 'motion3d-run-summary')
    const { collisions } = result.summary
    if (collisions.count > 0) {
      const message = `${collisions.count} performer ticks without a clear arm pose; last ${JSON.stringify(collisions.last)}`
      run.finish({ exitCode: 1, summary: message })
      console.error(`qa:motion3d run: ${message}`)
      return 1
    }
    run.finish({ exitCode: 0, summary: `${result.trace.frames} frames; ${options.scenario.id}; seed ${options.seed}` })
    console.info(JSON.stringify({
      ok: true,
      runDir: run.dir,
      frames: result.trace.frames,
      wallMs: result.summary.timing.wallMs,
      realtime: result.summary.timing.realtime,
    }))
    return 0
  }
  catch (error) {
    const message = errorMessageFrom(error) ?? 'unknown run failure'
    const exitCode = context.signal.aborted ? 130 : error instanceof Motion3dUsageError ? 2 : 1
    run?.finish({ exitCode, summary: message })
    console.error(`qa:motion3d run: ${message}`)
    return exitCode
  }
}
