import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { RunHandle } from '../../evidence/run'

import { writeFileSync } from 'node:fs'

import { errorMessageFrom } from '@moeru/std'
import { DEFAULT_HANG_DEGREES } from '@proj-airi/motion-driver-humanoid/secondary-solver'

import { createRun, readGitStateFromRepo } from '../../evidence/run'
import { parsePoseRecording, POSE_RECORDING_FILES } from '../pose-recording'
import { parseRunArguments } from '../runner/arguments'
import { Motion3dUsageError, runRecipeDetail } from '../runner/recipe'
import { runMotion3dScenario } from '../runner/run'
import { SIMULATED_CAPTURE_FILES, SimulatedCaptureRecorder } from '../simulated-capture'
import { checkReplaySide, poseBinding, sealCapture } from '../simulated-capture-check'

/** The hang setting's range, degrees, as the secondary solver's spec sets it. */
const HANG_DEGREES = { min: 0, max: 30 } as const

/** Takes `--hang <degrees>` or `--hang=<degrees>` out of the arguments; the rest are a run's. */
export function takeHang(args: readonly string[]): { hangDegrees: number | undefined, rest: string[] } {
  const rest: string[] = []
  let text: string | undefined
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '--hang' || arg.startsWith('--hang=')) {
      if (text !== undefined)
        throw new Motion3dUsageError('--hang is given twice')
      text = arg === '--hang' ? args[++i] : arg.slice('--hang='.length)
      if (text === undefined || text.trim() === '')
        throw new Motion3dUsageError('--hang needs a value')
    }
    else {
      rest.push(arg)
    }
  }
  if (text === undefined)
    return { hangDegrees: undefined, rest }
  const hangDegrees = Number(text)
  if (!Number.isFinite(hangDegrees) || hangDegrees < HANG_DEGREES.min || hangDegrees > HANG_DEGREES.max)
    throw new Motion3dUsageError(`--hang must lie in [${HANG_DEGREES.min}, ${HANG_DEGREES.max}] degrees`)
  return { hangDegrees, rest }
}

/**
 * `qa:motion3d capture`: a run with the arguments of `qa:motion3d run`, plus `--hang` for the secondary solver, that
 * writes the run's pose recording and a simulated capture of its final skeleton on every frame, so the motion review site can
 * show what this checkout's physics did, frame by frame. The capture reads the runner's read-only `onFrame` hook; the
 * run, its trace and its pose recording are those `run` writes for the same arguments.
 */
export async function captureMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  let run: RunHandle | undefined
  try {
    const { hangDegrees, rest } = takeHang(args)
    const options = parseRunArguments(rest, context.cwd)
    if (hangDegrees !== undefined && options.solver !== 'secondary')
      throw new Motion3dUsageError('--hang needs --solver secondary')
    if (options.verifyDeterminism || options.clearance || options.secondary)
      throw new Motion3dUsageError('capture takes no measure: run --verify-determinism, --clearance and --secondary with qa:motion3d run')
    context.signal.throwIfAborted()
    const git = readGitStateFromRepo(context.repoRoot)
    run = createRun({
      tool: 'motion3d',
      label: `capture-${options.scenario.id}-s${options.seed}`,
      repoRoot: context.repoRoot,
      outDir: options.out,
      readGitState: () => git,
    })
    const recorder = new SimulatedCaptureRecorder()
    let mesh: Parameters<SimulatedCaptureRecorder['onFrame']>[1] | undefined
    const result = await runMotion3dScenario({
      ...options,
      git,
      signal: context.signal,
      recordPose: true,
      ...hangDegrees !== undefined ? { hangDegrees } : {},
      onFrame: (frame, posed) => {
        mesh = posed
        recorder.onFrame(frame, posed)
      },
    })
    if (!result.pose || !mesh)
      throw new Error('the run recorded no pose')
    const pose = result.pose
    const recording = parsePoseRecording(pose.header, pose.data)
    const capture = sealCapture(recorder.finish(mesh, {
      source: {
        scenario: { ...result.trace.source.scenario },
        scenarioVersion: options.scenario.version,
        seconds: options.seconds,
        warmupSeconds: options.warmupSeconds,
        recipe: runRecipeDetail(options),
        gitSha: git.gitSha,
        dirty: git.dirty,
      },
      solver: { backend: options.solver, hangDegrees: options.solver === 'secondary' ? hangDegrees ?? DEFAULT_HANG_DEGREES : null },
      assetSha256: recording.header.rig.assetSha256,
      pose: poseBinding(pose),
      hz: recording.header.hz,
      scoredFrom: recording.header.scoredFrom,
      capturedAt: new Date().toISOString(),
      omitted: [...result.trace.source.omitted ?? []],
    }))
    // The capture must read back as the replay reads it, so a run that cannot be replayed fails here and not at import.
    checkReplaySide({ poseHeader: JSON.parse(JSON.stringify(pose.header)), poseData: pose.data, captureHeader: JSON.parse(JSON.stringify(capture.header)), captureData: capture.data })
    writeFileSync(run.path(POSE_RECORDING_FILES.header), `${JSON.stringify(pose.header)}\n`)
    run.addArtifact(POSE_RECORDING_FILES.header, 'pose-recording')
    writeFileSync(run.path(POSE_RECORDING_FILES.data), pose.data)
    run.addArtifact(POSE_RECORDING_FILES.data, 'pose-recording-data')
    writeFileSync(run.path(SIMULATED_CAPTURE_FILES.header), `${JSON.stringify(capture.header)}\n`)
    run.addArtifact(SIMULATED_CAPTURE_FILES.header, 'simulated-capture')
    writeFileSync(run.path(SIMULATED_CAPTURE_FILES.data), capture.data)
    run.addArtifact(SIMULATED_CAPTURE_FILES.data, 'simulated-capture-data')
    writeFileSync(run.path('trace.json'), `${JSON.stringify(result.trace)}\n`)
    run.addArtifact('trace.json', 'motion-trace')
    writeFileSync(run.path('summary.json'), `${JSON.stringify(result.summary, null, 2)}\n`)
    run.addArtifact('summary.json', 'motion3d-run-summary')
    run.finish({ exitCode: 0, summary: `${capture.header.frames} frames captured; ${options.scenario.id}; seed ${options.seed}` })
    console.info(JSON.stringify({
      ok: true,
      runDir: run.dir,
      frames: capture.header.frames,
      rotationTracks: capture.header.tracks.rotation.length,
      translationTracks: capture.header.tracks.translation.length,
      captureBytes: capture.data.byteLength,
      performerSha256: capture.header.pose.performerSha256,
    }))
    return 0
  }
  catch (error) {
    const message = errorMessageFrom(error) ?? 'unknown capture failure'
    const exitCode = context.signal.aborted ? 130 : error instanceof Motion3dUsageError ? 2 : 1
    run?.finish({ exitCode, summary: message })
    console.error(`qa:motion3d capture: ${message}`)
    return exitCode
  }
}
