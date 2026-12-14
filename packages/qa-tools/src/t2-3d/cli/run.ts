import type { SkinnedMesh } from 'three'

import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { RunHandle } from '../../evidence/run'
import type { ClearanceAnalysis } from '../clearance/analysis'
import type { Motion3dSecondaryReport } from '../contact/report'

import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'

import { errorMessageFrom } from '@moeru/std'

import { createRun, readGitStateFromRepo } from '../../evidence/run'
import { ClearanceUnmeasurable } from '../clearance/analysis'
import { analyseClearanceModel, MMDClearanceRecorder } from '../clearance/mmd'
import { garmentOfTriangles } from '../contact/arm-contact'
import { baselineRuntimeDiff } from '../contact/baseline'
import { describeGarments, MMDArmContactRecorder, movingMorphs, sdefVertices } from '../contact/mmd'
import { appliedTimeline, armGarmentMissing, armGarmentStatus, centrelineComparison, clipSpans, SECONDARY_REPORT_FILE, SECONDARY_REPORT_KIND, SECONDARY_REPORT_VERSION, surfaceStatus } from '../contact/report'
import { analyseSurfaceModel, MMDSurfaceContactRecorder } from '../contact/surface-mmd'
import { loadMovementSource, MMDMovementRecorder } from '../movement/mmd'
import { movementBlock } from '../movement/report'
import { performerSha256 } from '../performer-digest'
import { parsePoseRecording, POSE_RECORDING_FILES } from '../pose-recording'
import { parseRunArguments } from '../runner/arguments'
import { cueFrame, runFrames } from '../runner/cues'
import { Motion3dUsageError, runRecipeDetail } from '../runner/recipe'
import { omitted, runMotion3dScenario } from '../runner/run'
import { loadSecondarySource, MMDSecondaryRecorder, SimulatedRotationDigest } from '../secondary/mmd'

/** Owns preflight and the standard QA evidence lifecycle. */
export async function runMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  let run: RunHandle | undefined
  try {
    const options = parseRunArguments(args, context.cwd)
    context.signal.throwIfAborted()
    const git = readGitStateFromRepo(context.repoRoot)
    // A report that claims a baseline's runtime is refused before the run when anything outside the harness differs.
    const baseline = options.baseline === null ? null : baselineRuntimeDiff(context.repoRoot, options.baseline)
    if (baseline?.runtimeDiff.length)
      throw new Motion3dUsageError(`--baseline ${options.baseline}: the runtime differs from it in ${baseline.runtimeDiff.join(', ')}`)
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
    const { warmupFrames, frames } = runFrames(options.warmupSeconds, options.seconds)
    // The report records a model the clearance analysis refuses as missing and fails the run once it is written; that
    // refusal alone is caught, and a run without the report refuses the model before it starts, as before.
    let analysis: ClearanceAnalysis | null = null
    let unmeasurable: ClearanceUnmeasurable | null = null
    if (options.clearance || options.secondaryReport) {
      try {
        analysis = await analyseClearanceModel(options.model, options.solver)
      }
      catch (error) {
        if (!(error instanceof ClearanceUnmeasurable) || !options.secondaryReport)
          throw error
        unmeasurable = error
      }
    }
    const clearance = analysis && options.clearance ? new MMDClearanceRecorder(analysis, warmupFrames) : null
    const contact = analysis && options.secondaryReport ? new MMDArmContactRecorder(analysis, warmupFrames) : null
    // The surface measure needs no arm chain, so it measures a model the clearance analysis refuses too.
    const surfaceAnalysis = options.secondaryReport ? await analyseSurfaceModel(options.model, options.solver) : null
    const surface = surfaceAnalysis && new MMDSurfaceContactRecorder(surfaceAnalysis, warmupFrames)
    // The determinism replay of a secondary solver run compares the simulated bones too, with or without the measures.
    // The secondary report holds their digest, so it always takes it.
    const digested = (options.verifyDeterminism && (options.secondary || options.solver === 'secondary')) || options.secondaryReport
    const secondarySource = options.secondary || digested ? await loadSecondarySource(options.model, options.solver) : null
    const timeline = options.scenario.timeline(options.seed, options.seconds)
    const jumps = timeline.flatMap(cue => cue.kind === 'hold-turn' ? [{ degrees: cue.degrees, frame: cueFrame(cue.at, options.warmupSeconds) - warmupFrames }] : [])
    const secondary = secondarySource && options.secondary
      ? new MMDSecondaryRecorder(secondarySource, warmupFrames, frames - warmupFrames, timeline.some(cue => cue.kind === 'hold'), jumps)
      : null
    // The trace does not hold the simulated bones, so the determinism replay compares them by digest.
    const digests = secondarySource && digested ? [new SimulatedRotationDigest(secondarySource), new SimulatedRotationDigest(secondarySource)] : null
    // The movement measure reads its own copy of the model, and writes any injected fault into its own copy of the pose.
    const movement = options.secondaryReport
      ? new MMDMovementRecorder(await loadMovementSource(options.model, options.solver, options.trackBones), warmupFrames, frames - warmupFrames, 60, jumps, options.faults)
      : null
    const recorders = [clearance, contact, surface, secondary, movement, digests?.[0] ?? null].filter(recorder => recorder !== null)
    const onFrame = recorders.length ? (frame: number, mesh: SkinnedMesh) => recorders.forEach(recorder => recorder.onFrame(frame, mesh)) : undefined
    const result = await runMotion3dScenario({ ...input, onFrame, recordPose: true })
    const blockHash = (trace: typeof result.trace) => createHash('sha256').update(JSON.stringify([trace.rot, trace.root, trace.channels])).digest('hex')
    const hash = blockHash(result.trace)
    const poseHash = (pose: NonNullable<typeof result.pose>) => createHash('sha256').update(`${JSON.stringify(pose.header)}\n`).update(pose.data).digest('hex')
    if (options.verifyDeterminism) {
      // The replay runs without any measure. With the secondary report it also records its pose, so the report can show
      // that taking it changed neither the pose recording nor the performer.
      const replay = await runMotion3dScenario({ ...input, onFrame: digests?.[1].onFrame, recordPose: options.secondaryReport })
      const replayHash = blockHash(replay.trace)
      if (hash !== replayHash)
        throw new Error(`determinism mismatch: ${hash} != ${replayHash}`)
      if (digests && digests[0].digest() !== digests[1].digest())
        throw new Error('determinism mismatch in the simulated bone rotations')
      if (options.secondaryReport && (!result.pose || !replay.pose || poseHash(result.pose) !== poseHash(replay.pose)))
        throw new Error('determinism mismatch in the pose recording')
    }
    result.summary.provenance.blockSha256 = hash
    result.summary.provenance.determinismVerified = options.verifyDeterminism
    if (clearance)
      result.summary.clearance = clearance.finish()
    if (result.summary.solver && digests)
      result.summary.solver.rotationSha256 = digests[0].digest()
    if (secondary)
      result.summary.secondary = { ...secondary.finish(), ...digests ? { rotationSha256: digests[0].digest() } : {}, ...result.boneStretch !== null ? { boneStretch: result.boneStretch } : {} }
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
    if (options.secondaryReport && result.pose && digests && movement) {
      const garmentOf = analysis && garmentOfTriangles(analysis, result.bodyModel?.garments ?? [])
      const armContact = contact && garmentOf && contact.measure.finish(garmentOf)
      const missing = armGarmentMissing({
        unmeasurable: unmeasurable?.reason ?? null,
        arms: analysis?.arms ?? null,
        bodyModel: result.bodyModel !== null,
        garmentTriangles: garmentOf?.filter(garment => garment >= 0).length ?? 0,
        measured: armContact?.frames ?? 0,
        scored: frames - warmupFrames,
        nonFinite: contact?.nonFinite ?? false,
      })
      const applied = appliedTimeline(timeline, options.warmupSeconds, frames)
      // The analysis copy's body model must have built the garments the run's body built, or the parts would differ.
      const runGarments = JSON.stringify((result.bodyModel?.garments ?? []).map(garment => [garment.bones, garment.anchor]))
      if (surfaceAnalysis && runGarments !== JSON.stringify(surfaceAnalysis.garments.map(garment => [garment.bones, garment.anchor])))
        throw new Error('the surface analysis built other garments than the run\'s body model')
      const clip = clipSpans(result.summary.owned)
      const surfaceContact = surface && surface.measure.finish(scored => ({
        left: clip.some(span => span.side === 'left' && scored >= span.from && scored <= span.to),
        right: clip.some(span => span.side === 'right' && scored >= span.from && scored <= span.to),
      }))
      const surfaceMissing = [
        ...(surfaceContact?.frames ?? 0) === frames - warmupFrames ? [] : ['frames-short' as const],
        ...surface?.nonFinite ? ['non-finite-pose' as const] : [],
        ...surfaceAnalysis?.restNonFinite ? ['non-finite-rest-pose' as const] : [],
        ...surfaceContact && surfaceContact.rest.frames > 0 ? [] : ['no-rest-pose' as const],
      ]
      const report: Motion3dSecondaryReport = {
        kind: SECONDARY_REPORT_KIND,
        version: SECONDARY_REPORT_VERSION,
        recipe: {
          scenario: options.scenario.id,
          scenarioVersion: options.scenario.version,
          seed: options.seed,
          seconds: options.seconds,
          warmupSeconds: options.warmupSeconds,
          hz: 60,
          solver: options.solver,
          knobs: runRecipeDetail(options),
          timeline: applied,
          discontinuities: applied.flatMap(cue => cue.kind === 'hold-turn' ? [{ kind: 'hold-turn' as const, frame: cue.frame, degrees: cue.degrees }] : []),
        },
        revision: { harness: { gitSha: git.gitSha, dirty: git.dirty }, baseline },
        rig: { assetSha256: result.pose.header.rig.assetSha256 ?? '', bones: result.pmx.bones.length, vertices: result.pmx.vertices.length },
        observations: {
          posed: 'pose.json and pose.bin: local bone transforms once grants and IK are solved and before physics, every frame with the warm-up',
          deformed: 'every scored frame after the pipeline step: the final bone transforms, physics-owned and after-physics bones included, skinned with linear blend weights into buffers the measure owns',
          omitted: [...omitted],
          sdefVertices: analysis && sdefVertices(result.geometry, analysis),
          morphs: analysis && armContact && movingMorphs(result.pmx, result.geometry, analysis, armContact),
        },
        frames: { warmup: warmupFrames, scored: frames - warmupFrames, measured: armContact?.frames ?? 0 },
        digests: {
          traceBlocks: hash,
          performer: performerSha256(parsePoseRecording(result.pose.header, result.pose.data)),
          poseRecording: poseHash(result.pose),
          simulatedRotations: digests[0].digest(),
        },
        equivalence: { checked: options.verifyDeterminism },
        armGarment: {
          status: armGarmentStatus(missing, armContact),
          missing,
          garments: result.bodyModel && analysis && garmentOf ? describeGarments(result.bodyModel, analysis, garmentOf) : [],
          contact: armContact,
        },
        surface: {
          status: surfaceStatus(surfaceMissing, surfaceContact),
          missing: surfaceMissing,
          units: { length: 'model-unit', centimetresPerUnit: 8 },
          causes: surfaceAnalysis?.solverRig ? 'secondary-solver-tables' : 'untraced',
          clip,
          sdefVertices: surfaceAnalysis && sdefVertices(result.geometry, surfaceAnalysis.parts),
          contact: surfaceContact,
          centreline: surfaceContact && armContact ? centrelineComparison(surfaceContact.cases, armContact) : null,
        },
        movement: movementBlock(movement.finish(), frames - warmupFrames, movement.nonFinite, options.faults),
      }
      writeFileSync(run.path(SECONDARY_REPORT_FILE), `${JSON.stringify(report, null, 2)}\n`)
      run.addArtifact(SECONDARY_REPORT_FILE, SECONDARY_REPORT_KIND)
    }
    if (unmeasurable)
      throw unmeasurable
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
