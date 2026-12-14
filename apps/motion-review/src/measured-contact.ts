import { SECONDARY_REPORT_FILE, SECONDARY_REPORT_KIND, SECONDARY_REPORT_VERSION } from '@proj-airi/qa-tools/t2-3d/contact/report'

import * as v from 'valibot'

/** The optional file of a replay side: the `qa:motion3d run --secondary-report` report of the same run. */
export const REPLAY_REPORT_FILE = SECONDARY_REPORT_FILE

const intervalSchema = v.object({ from: v.number(), to: v.number(), seconds: v.number(), peakDepth: v.number() })

/**
 * The parts of a `motion3d-secondary-report` the inspector reads: the run it measured and the arm crossings of
 * the deformed mesh (`armGarment`). Other fields, the surface crossings among them, are left as the report holds them.
 */
export const MeasuredReportSchema = v.object({
  kind: v.literal(SECONDARY_REPORT_KIND),
  version: v.literal(SECONDARY_REPORT_VERSION),
  recipe: v.object({
    hz: v.literal(60),
    scenario: v.string(),
    scenarioVersion: v.number(),
    seed: v.number(),
    seconds: v.number(),
    warmupSeconds: v.number(),
    solver: v.picklist(['bullet', 'secondary']),
  }),
  revision: v.object({ harness: v.object({ gitSha: v.string(), dirty: v.boolean() }) }),
  rig: v.object({ assetSha256: v.string() }),
  frames: v.object({ warmup: v.number(), scored: v.number(), measured: v.number() }),
  digests: v.object({ performer: v.string(), poseRecording: v.string() }),
  armGarment: v.object({
    status: v.picklist(['crossed', 'clean', 'missing']),
    missing: v.array(v.string()),
    garments: v.array(v.object({ piece: v.string(), anchor: v.string(), bones: v.number(), pinched: v.boolean(), collidesWithArm: v.number(), tested: v.number(), materials: v.array(v.string()) })),
    contact: v.nullable(v.object({
      frames: v.number(),
      crossedFrames: v.number(),
      cases: v.array(v.object({
        side: v.picklist(['left', 'right']),
        segment: v.picklist(['upperArm', 'forearm', 'hand']),
        piece: v.string(),
        frames: v.number(),
        longest: intervalSchema,
        triangles: v.array(v.object({ triangle: v.number(), material: v.string(), frames: v.number(), intervals: v.array(intervalSchema) })),
      })),
    })),
  }),
})
export type MeasuredReport = v.InferOutput<typeof MeasuredReportSchema>

/** One triangle the run's deformed mesh measured crossed by an arm's centreline on one scored frame. */
export interface MeasuredCrossing {
  readonly side: 'left' | 'right'
  readonly segment: 'upperArm' | 'forearm' | 'hand'
  /** `garment-<index>` of the body model, or the clearance class of a triangle on no garment. */
  readonly piece: string
  readonly triangle: number
  readonly material: string
  /** The uninterrupted interval of this triangle the frame lies in, scored seconds, with the deepest crossing in it. */
  readonly interval: v.InferOutput<typeof intervalSchema>
}

/**
 * The report's crossings by scored frame. A report stores each triangle's crossed frames as intervals of scored
 * seconds at 60 Hz, so a frame lies in an interval when it lies between the interval's first and last frame.
 */
export class MeasuredCrossings {
  private readonly byFrame = new Map<number, MeasuredCrossing[]>()

  constructor(readonly report: MeasuredReport) {
    for (const entry of report.armGarment.contact?.cases ?? []) {
      for (const triangle of entry.triangles) {
        for (const interval of triangle.intervals) {
          for (let frame = Math.round(interval.from * 60); frame <= Math.round(interval.to * 60); frame++) {
            const list = this.byFrame.get(frame) ?? []
            list.push({ side: entry.side, segment: entry.segment, piece: entry.piece, triangle: triangle.triangle, material: triangle.material, interval })
            this.byFrame.set(frame, list)
          }
        }
      }
    }
  }

  /** The crossings on scored frame `frame`; none before the scored part or after it. */
  at(frame: number): readonly MeasuredCrossing[] {
    return this.byFrame.get(frame) ?? []
  }

  /** Each case's longest interval, longest first, so a reviewer can go to it. */
  longest(): { side: string, segment: string, piece: string, from: number, to: number, seconds: number, peakDepth: number }[] {
    return (this.report.armGarment.contact?.cases ?? []).map(entry => ({ side: entry.side, segment: entry.segment, piece: entry.piece, ...entry.longest })).sort((a, b) => b.seconds - a.seconds)
  }
}

/**
 * What a replay side needs to show a report beside its capture: the report must measure the run the capture recorded.
 * The two are separate runs of one recipe at one clean commit, so they agree when the pose recording beside the capture
 * is the one the report hashed, the model, the recipe, the solver and its default hang agree, and the commit is the
 * same. The headless run is deterministic at a commit (`--verify-determinism`), so these name one simulation.
 */
export interface ReportBinding {
  /** SHA-256 of the side's `pose.json` bytes followed by its `pose.bin` bytes, as the report hashes its recording. */
  readonly poseRecordingSha256: string
  readonly performerSha256: string
  readonly assetSha256: string | null
  readonly scenario: { readonly id: string, readonly seed: number | null }
  readonly scenarioVersion: number
  readonly hz: number
  readonly frames: number
  readonly seconds: number
  readonly warmupSeconds: number
  readonly solver: 'bullet' | 'secondary'
  /** The capture's hang, and the hang a run without `--hang` uses. */
  readonly hangDegrees: number | null
  readonly defaultHangDegrees: number
  readonly gitSha: string | null
  readonly dirty: boolean | null
}

/** Refuses a report that does not measure the captured run, naming the first thing that differs. */
export function checkReportBelongs(report: MeasuredReport, side: ReportBinding): void {
  const refuse = (what: string) => {
    throw new Error(`the secondary report does not measure the captured run: ${what}`)
  }
  if (report.digests.poseRecording !== side.poseRecordingSha256)
    refuse('it hashed another pose recording')
  if (report.digests.performer !== side.performerSha256)
    refuse('it names another performer digest')
  if (report.rig.assetSha256 !== side.assetSha256)
    refuse('it measured another model')
  const { recipe } = report
  if (recipe.scenario !== side.scenario.id || recipe.seed !== side.scenario.seed || recipe.scenarioVersion !== side.scenarioVersion || recipe.seconds !== side.seconds || recipe.warmupSeconds !== side.warmupSeconds)
    refuse('it ran another recipe')
  if (recipe.solver !== side.solver)
    refuse(`it ran ${recipe.solver}, the capture ${side.solver}`)
  if (side.solver === 'secondary' && side.hangDegrees !== side.defaultHangDegrees)
    refuse(`the capture ran hang ${side.hangDegrees}°, and a report runs the default ${side.defaultHangDegrees}°`)
  const { harness } = report.revision
  if (harness.dirty || side.dirty !== false || side.gitSha === null || harness.gitSha !== side.gitSha)
    refuse('it ran at another commit, or a dirty one')
  const { warmup, scored, measured } = report.frames
  if (recipe.hz !== side.hz || side.frames !== Math.round((recipe.warmupSeconds + recipe.seconds) * side.hz)
    || warmup !== Math.round(recipe.warmupSeconds * side.hz) || scored !== side.frames - warmup) {
    refuse('its frames do not match the capture')
  }
  const { status, contact } = report.armGarment
  if (status !== 'missing' && (measured !== scored || contact?.frames !== scored))
    refuse('its arm measurement is incomplete')
  const outside = (interval: v.InferOutput<typeof intervalSchema>) =>
    interval.from < 0 || interval.to < interval.from || Math.round(interval.to * side.hz) >= scored
  for (const entry of contact?.cases ?? []) {
    if (outside(entry.longest) || entry.triangles.some(triangle => triangle.intervals.some(outside)))
      refuse('a crossing lies outside the scored frames')
  }
}
