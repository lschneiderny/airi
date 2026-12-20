/**
 * The timed steps of a VRM frame, in frame order. `three-vrm.*` steps and `render` are renderer internals; every other
 * step is AIRI work: the stage host's travel answer, Natural's pose and attention, the frame hooks, the foot measure and
 * placement of the desktop stage, blink, lip sync and emotes.
 */
export const VRM_FRAME_STAGES = [
  'vrm.travel',
  'vrm.motion',
  'three-vrm.materials',
  'vrm.frameHooks',
  'vrm.runtimeHook',
  'three-vrm.humanoid',
  'vrm.footMeasure',
  'vrm.placement',
  'three-vrm.lookAt',
  'vrm.blink',
  'vrm.lipSync',
  'vrm.emote',
  'three-vrm.expression',
  'three-vrm.nodeConstraint',
  'three-vrm.springBone',
  'render',
] as const

export type VrmFrameStage = typeof VRM_FRAME_STAGES[number]

/** The renderer-internal steps of {@link VRM_FRAME_STAGES}, which do not count toward AIRI work. */
export const VRM_RENDERER_STAGES: ReadonlySet<VrmFrameStage> = new Set(VRM_FRAME_STAGES.filter(id => id === 'render' || id.startsWith('three-vrm.')))

/**
 * Where a VRM model reports its frame cost. The model calls `beginFrame` once a frame and times its steps only when it
 * returns true, so without a running measurement a frame costs what it did before.
 */
export interface VrmFrameMeter {
  /**
   * Called before the frame's update with the shown model's id and its loaded instance; true while a measurement runs
   * on that instance. A new instance, also of the same model, ends a running measurement without a result.
   */
  beginFrame: (modelId: string, instance: object) => boolean
  recordStage: (id: VrmFrameStage, ms: number) => void
  /** The frame interval in seconds, called after the frame's render on a frame `beginFrame` answered true. */
  recordFrame: (deltaSeconds: number) => void
}
