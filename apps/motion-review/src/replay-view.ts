import * as v from 'valibot'

/** The two sides of a replay, in the order the page shows them. */
export const REPLAY_SIDES = ['a', 'b'] as const
export type ReplaySideKey = typeof REPLAY_SIDES[number]

/** The files of one side: its run's pose recording and simulated capture. */
export const REPLAY_FILES = ['pose.json', 'pose.bin', 'simulated.json', 'simulated.bin'] as const
export type ReplayFile = typeof REPLAY_FILES[number]

const sideSchema = v.strictObject({
  key: v.picklist(REPLAY_SIDES),
  gitSha: v.nullable(v.string()),
  dirty: v.nullable(v.boolean()),
  solver: v.picklist(['bullet', 'secondary']),
  hangDegrees: v.nullable(v.number()),
  capturedAt: v.string(),
  /** The production stages this side's run left out, so it lacks their effect. */
  omitted: v.array(v.string()),
  /** The faults `qa:motion3d run --secondary-fault` wrote into this side's skeleton after physics, or null. */
  secondaryFault: v.nullable(v.string()),
  /**
   * The arm crossings a secondary report of the same run measured on its deformed mesh, or null without a report.
   * `crossedFrames` is null when the report measured nothing.
   */
  measured: v.nullable(v.strictObject({ status: v.picklist(['crossed', 'clean', 'missing']), crossedFrames: v.nullable(v.number()), scoredFrames: v.number() })),
})

/**
 * A replay as the server lists it: two captured runs of one recipe on one model, with what tells them apart. A replay
 * whose files are missing, corrupt or do not belong together is listed with the reason in `problem` and nothing else,
 * so the page names it and plays nothing.
 */
export const ReplayViewSchema = v.union([
  v.strictObject({ id: v.string(), createdAt: v.string(), problem: v.string() }),
  v.strictObject({
    id: v.string(),
    createdAt: v.string(),
    problem: v.null(),
    scenario: v.strictObject({ id: v.string(), class: v.string(), seed: v.nullable(v.number()) }),
    assetSha256: v.string(),
    hz: v.number(),
    frames: v.number(),
    scoredFrom: v.number(),
    sides: v.tuple([sideSchema, sideSchema]),
  }),
])
export type ReplayView = v.InferOutput<typeof ReplayViewSchema>
export type ReplaySideView = v.InferOutput<typeof sideSchema>
