import type { ClipMaskGroup } from '@proj-airi/motion-driver-humanoid/clip-mask'

import type { ClearanceAnalysis, ClearanceUnmeasurable, Side } from '../clearance/analysis'
import type { SecondaryReportMovement } from '../movement/report'
import type { Motion3dCue } from '../scenarios'
import type { ArmContactResult } from './arm-contact'
import type { SurfaceCase, SurfaceContactResult } from './surface-contact'

import { cueFrame } from '../runner/cues'

export const SECONDARY_REPORT_KIND = 'motion3d-secondary-report'
export const SECONDARY_REPORT_VERSION = 4
export const SECONDARY_REPORT_FILE = 'secondary-report.json'

/** A garment of the body model as the report describes it, so a reader can tell which piece `garment-<index>` is. */
export interface SecondaryReportGarment {
  readonly piece: string
  /** The canonical bone it hangs from. */
  readonly anchor: string
  readonly bones: number
  /** The body model found a resting arm inside it, so the host keeps it from colliding with the arms. */
  readonly pinched: boolean
  /** Its bones whose collision filter lets them touch an arm body, out of `bones`. */
  readonly collidesWithArm: number
  /** Its triangles under test, and the materials that hold most of them. */
  readonly tested: number
  readonly materials: readonly string[]
}

/**
 * Why a measurement is missing. A report with any reason has `status: 'missing'` and passes nothing, whatever it
 * counted: a clean reading is only one that measured every scored frame of both arms against at least one garment.
 */
export type SecondaryReportMissing
  = | 'no-body-model'
    | 'no-garment-under-test'
    | `no-arm:${'left' | 'right'}`
    | 'no-body-triangle'
    | 'frames-short'
    | 'non-finite-pose'

export interface SecondaryReportArmGarment {
  readonly status: 'crossed' | 'clean' | 'missing'
  readonly missing: readonly SecondaryReportMissing[]
  readonly garments: readonly SecondaryReportGarment[]
  /** Null when the clearance analysis found no arm or no body triangle to test, so nothing was measured. */
  readonly contact: ArmContactResult | null
}

/** The vertex morphs that move a vertex of a triangle tested below the neck or crossed: the headless run drives no morph. */
export interface SecondaryReportMorphs {
  /** Vertex morphs of the model, group morphs that resolve to vertex morphs included. */
  readonly vertexMorphs: number
  readonly movingTested: readonly string[]
  readonly movingCrossed: readonly string[]
}

/** Why the surface reading is missing. A missing reading passes nothing, whatever it counted. */
export type SecondaryReportSurfaceMissing = 'frames-short' | 'non-finite-pose' | 'no-rest-pose' | 'non-finite-rest-pose'

/** A span of scored frames, first and last inclusive. */
export interface SecondaryReportClipSpan {
  readonly side: Side
  readonly from: number
  readonly to: number
}

/** How many frames of an `arm-clothing` crossing the arm centreline of `armGarment` did not also cross that garment. */
export interface SecondaryReportCentreline {
  readonly a: string
  readonly b: string
  readonly frames: number
  readonly withoutCentreline: number
}

export interface SecondaryReportSurface {
  readonly status: 'crossed' | 'clean' | 'missing'
  readonly missing: readonly SecondaryReportSurfaceMissing[]
  /** Depths and evidence lengths are model units; MMD models are drawn at about 8 cm to the unit. */
  readonly units: { readonly length: 'model-unit', readonly centimetresPerUnit: 8 }
  /** Where causes come from: the secondary solver's own tables, or none under Bullet, which leaves cloth crossings uncertain. */
  readonly causes: 'secondary-solver-tables' | 'untraced'
  /** The scored frames in which a clip owned an arm, from the run's per-frame ownership (`summary.json` `owned`). */
  readonly clip: readonly SecondaryReportClipSpan[]
  /**
   * Vertices of the tested triangles that the model skins with SDEF, which the measure skins with linear blend weights:
   * crossings on them are approximate. Null without an analysis.
   */
  readonly sdefVertices: number | null
  readonly contact: SurfaceContactResult | null
  /** Null when either measure has no reading, so no comparison was made. */
  readonly centreline: readonly SecondaryReportCentreline[] | null
}

/**
 * `motion3d-secondary-report` v3: what hair, cloth and the arms did in one headless run, beside the run's own
 * `summary.json`. Version 1 held the arm and garment contact of the arm centreline (#332); version 2 adds `surface`,
 * crossings of the deformed surfaces (#333); version 3 adds `movement`, how hair and cloth move (#334).
 */
export interface Motion3dSecondaryReport {
  readonly kind: typeof SECONDARY_REPORT_KIND
  readonly version: typeof SECONDARY_REPORT_VERSION
  readonly recipe: {
    readonly scenario: string
    readonly scenarioVersion: number
    readonly seed: number
    readonly seconds: number
    readonly warmupSeconds: number
    readonly hz: 60
    /** Always named, Bullet included. */
    readonly solver: 'bullet' | 'secondary'
    /** The recipe's other knobs, as the trace source records them. */
    readonly knobs: Record<string, string | number>
    /**
     * The input timeline the run applied: each scenario cue as the scenario resolved it for this seed and length, with
     * `frame`, the run frame (warm-up included) on which the runner applied it. Every update advances 1/60 s.
     */
    readonly timeline: readonly (Motion3dCue & { readonly frame: number })[]
    /** The pose discontinuities in the input: the frames of one-frame turns of the held skeleton (`hold-turn` cues). */
    readonly discontinuities: readonly { readonly kind: 'hold-turn', readonly frame: number, readonly degrees: number }[]
  }
  readonly revision: {
    /** The checkout that ran and measured: the harness. */
    readonly harness: { readonly gitSha: string, readonly dirty: boolean }
    /**
     * With `--baseline`: the commit whose runtime the run claims, and the files outside the harness that differ from it.
     * The run is refused unless that list is empty, so a stored report always holds an empty one.
     */
    readonly baseline: { readonly revision: string, readonly runtimeDiff: readonly string[] } | null
  }
  readonly rig: { readonly assetSha256: string, readonly bones: number, readonly vertices: number }
  /** What each reading observed, and the stages the headless run leaves out. */
  readonly observations: {
    readonly posed: string
    readonly deformed: string
    readonly omitted: readonly string[]
    /** Tested vertices the model skins with SDEF, which the measure skins with linear blend weights; null without a reading. */
    readonly sdefVertices: number | null
    readonly morphs: SecondaryReportMorphs | null
  }
  readonly frames: { readonly warmup: number, readonly scored: number, readonly measured: number }
  /** Digests of the run, warm-up included. */
  readonly digests: {
    /** SHA-256 of the trace's rotation, root and channel blocks, as `--verify-determinism` hashes them. */
    readonly traceBlocks: string
    readonly performer: string
    /** SHA-256 of `pose.json` and `pose.bin`. */
    readonly poseRecording: string
    /** Every frame's simulated bone rotations. */
    readonly simulatedRotations: string
  }
  /**
   * With `--verify-determinism`: a second run of the recipe without any measure gave the same four digests, so taking
   * the report did not change the run. Without it, `checked` is false.
   */
  readonly equivalence: { readonly checked: boolean }
  readonly armGarment: SecondaryReportArmGarment
  readonly surface: SecondaryReportSurface
  readonly movement: SecondaryReportMovement
}

/** The status of an arm and garment reading: missing for any reason, else crossed or clean. */
export function armGarmentStatus(missing: readonly SecondaryReportMissing[], contact: ArmContactResult | null): SecondaryReportArmGarment['status'] {
  if (missing.length || !contact)
    return 'missing'
  return contact.crossedFrames > 0 ? 'crossed' : 'clean'
}

/**
 * Why an arm and garment reading is missing. `unmeasurable` is the clearance analysis's refusal of the model, which
 * leaves nothing to measure; otherwise the reasons come from the measured analysis and run.
 */
export function armGarmentMissing(input: {
  readonly unmeasurable: ClearanceUnmeasurable['reason'] | null
  readonly arms: ClearanceAnalysis['arms'] | null
  readonly bodyModel: boolean
  readonly garmentTriangles: number
  readonly measured: number
  readonly scored: number
  readonly nonFinite: boolean
}): SecondaryReportMissing[] {
  if (input.unmeasurable === 'no-arm')
    return ['no-arm:left', 'no-arm:right']
  if (input.unmeasurable === 'no-body-triangle')
    return ['no-body-triangle']
  return [
    ...input.bodyModel ? [] : ['no-body-model' as const],
    ...input.garmentTriangles > 0 ? [] : ['no-garment-under-test' as const],
    ...(['left', 'right'] as const).flatMap(side => input.arms?.[side] ? [] : [`no-arm:${side}` as const]),
    ...input.measured === input.scored ? [] : ['frames-short' as const],
    ...input.nonFinite ? ['non-finite-pose' as const] : [],
  ]
}

/** The cues the runner applies in a run of `frames` frames, with the frame it applies each on: a cue due later is left out. */
export function appliedTimeline(timeline: readonly Motion3dCue[], warmupSeconds: number, frames: number): (Motion3dCue & { readonly frame: number })[] {
  return timeline.flatMap((cue) => {
    const frame = cueFrame(cue.at, warmupSeconds)
    return frame < frames ? [{ ...cue, frame }] : []
  })
}

/** The runs of scored frames in which a clip owned each arm with any weight, from the run's per-frame `owned` rows. */
export function clipSpans(owned: { readonly groups: readonly ClipMaskGroup[], readonly perFrame: readonly (readonly number[])[] }): SecondaryReportClipSpan[] {
  const spans: SecondaryReportClipSpan[] = []
  for (const side of ['left', 'right'] as const) {
    const column = owned.groups.indexOf(`${side}Arm`)
    let from = -1
    owned.perFrame.forEach((row, frame) => {
      const held = column >= 0 && row[column] > 0
      if (held && from < 0)
        from = frame
      if (from >= 0 && (!held || frame === owned.perFrame.length - 1)) {
        spans.push({ side, from, to: held ? frame : frame - 1 })
        from = -1
      }
    })
  }
  return spans
}

/**
 * The status of a surface reading: missing for any reason, else crossed when any case remains, a new crossing or a
 * crossing deeper than at rest, else clean.
 */
export function surfaceStatus(missing: readonly SecondaryReportSurfaceMissing[], contact: SurfaceContactResult | null): SecondaryReportSurface['status'] {
  if (missing.length || !contact)
    return 'missing'
  return contact.cases.length ? 'crossed' : 'clean'
}

/** The scored frames an interval list covers. */
function framesOf(intervals: readonly { readonly from: number, readonly to: number }[]): Set<number> {
  const frames = new Set<number>()
  for (const { from, to } of intervals) {
    for (let frame = Math.round(from * 60); frame <= Math.round(to * 60); frame++)
      frames.add(frame)
  }
  return frames
}

/**
 * For each `arm-clothing` crossing case of a garment, the frames in which the arm's centreline did not cross that
 * garment: the surface crossings the centreline measure misses. Loose cloth is left out: the centreline measure names
 * it by clearance class, not by the surface part.
 */
export function centrelineComparison(cases: readonly SurfaceCase[], arm: ArmContactResult): SecondaryReportCentreline[] {
  return cases.filter(entry => entry.check === 'arm-clothing' && entry.kind === 'crossing' && entry.b.part.startsWith('garment-')).map((entry) => {
    const surface = framesOf(entry.intervals)
    const centre = framesOf(arm.cases.filter(other => other.side === entry.a.side && other.piece === entry.b.part).flatMap(other => other.intervals))
    return { a: entry.a.part, b: entry.b.part, frames: surface.size, withoutCentreline: [...surface].filter(frame => !centre.has(frame)).length }
  })
}
