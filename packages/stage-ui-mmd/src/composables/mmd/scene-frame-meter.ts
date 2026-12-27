import { useMMDMotionDiagnostics } from '../../stores/motion-diagnostics'
import { MMDFrameMetrics } from './frame-metrics'

/** The diagnostics store calls a scene meter needs. */
export type SceneFrameMeterDiagnostics = Pick<ReturnType<typeof useMMDMotionDiagnostics>, 'setMetrics' | 'publish'>

export interface SceneFrameMeterOptions {
  /**
   * Whether this meter publishes the snapshot with its model key, at most ten times a second. The VRM window stage
   * does; on the desktop stage the travel host publishes, so the meter must not.
   */
  publishes: () => boolean
  /** The scene's stage ids that are renderer internals and do not count as AIRI work, such as `VRM_RENDERER_STAGES`. */
  engineStages: ReadonlySet<string>
  now?: () => number
}

/**
 * Frame measurement for a scene outside the MMD frame pipeline, such as a VRM model, on the motion diagnostics store.
 *
 * Each loaded model instance gets its own metrics: a frame with another model key or instance, as a reload of the same
 * model gives, replaces the store's metrics, so a measurement that ran on the previous instance ends without a result
 * instead of carrying its frames over. Steps and frames are recorded
 * only while a measurement runs, so a scene that is not measured adds no frames to the store's usage totals.
 */
export class SceneFrameMeter {
  private metrics: MMDFrameMetrics | null = null
  private modelKey: string | null = null
  private instance: object | null = null
  private lastPublishMs = Number.NEGATIVE_INFINITY

  constructor(private readonly diagnostics: SceneFrameMeterDiagnostics, private readonly options: SceneFrameMeterOptions) {}

  beginFrame(modelKey: string, instance: object): boolean {
    if (this.metrics === null || modelKey !== this.modelKey || instance !== this.instance) {
      this.modelKey = modelKey
      this.instance = instance
      this.metrics = new MMDFrameMetrics(this.options.engineStages)
      this.diagnostics.setMetrics(this.metrics)
      this.publish(true)
    }
    else {
      this.publish(false)
    }
    return this.metrics.running
  }

  recordStage(id: string, ms: number): void {
    if (this.metrics?.running)
      this.metrics.recordStage(id, ms)
  }

  recordFrame(deltaSeconds: number): void {
    if (this.metrics?.running)
      this.metrics.recordFrame(deltaSeconds)
  }

  /** The scene showed no model or went away: its measurement ends without a result. */
  unload(): void {
    if (this.metrics === null)
      return
    this.metrics = null
    this.modelKey = null
    this.instance = null
    this.diagnostics.setMetrics(new MMDFrameMetrics())
    this.publish(true)
  }

  private publish(force: boolean): void {
    if (!this.options.publishes())
      return
    const now = (this.options.now ?? (() => performance.now()))()
    if (!force && now - this.lastPublishMs < 100)
      return
    this.lastPublishMs = now
    this.diagnostics.publish({ loadedModelKey: this.modelKey })
  }
}

/**
 * A {@link SceneFrameMeter} on the app's motion diagnostics store. Load it with a dynamic import, as the VRM stage does.
 * The store is looked up on the meter's first write, when a model is shown, not when the import resolves, so a meter
 * created after its scene and Pinia went away touches neither.
 */
export function createSceneFrameMeter(options: SceneFrameMeterOptions): SceneFrameMeter {
  return new SceneFrameMeter({
    setMetrics: metrics => useMMDMotionDiagnostics().setMetrics(metrics),
    publish: snapshot => useMMDMotionDiagnostics().publish(snapshot),
  }, options)
}
