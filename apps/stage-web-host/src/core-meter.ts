/** What the Cubism Core did since the last reading. */
export interface CoreReading {
  /** Model updates since the last reading. */
  updates: number
  /** Time inside those updates, in milliseconds. */
  updateMs: number
  /** Size of the model that updated last; zero before the first update. */
  drawables: number
  vertices: number
  parameters: number
}

/** The part of a Cubism Core model that the meter reads. */
interface CoreModel {
  update: () => void
  drawables: { count: number, vertexCounts: Int32Array }
  parameters: { count: number }
}

interface CoreGlobal {
  Live2DCubismCore?: { Model: { prototype: CoreModel } }
}

/**
 * Times every model update of the Cubism Core on this page.
 *
 * The core computes the model's deformed meshes in `update`, once per drawn frame. That cost grows with the rig and
 * not with the texture size, so it separates a slow rig from a slow renderer.
 *
 * Returns `null` when the core script did not load.
 */
export function installCoreMeter() {
  const core = (globalThis as CoreGlobal).Live2DCubismCore
  if (!core)
    return null

  const prototype = core.Model.prototype
  const update = prototype.update
  let updates = 0
  let updateMs = 0
  let last: CoreModel | undefined

  prototype.update = function (this: CoreModel) {
    const startedAt = performance.now()
    update.call(this)
    updateMs += performance.now() - startedAt
    updates += 1
    last = this
  }

  function read(): CoreReading {
    const reading: CoreReading = {
      updates,
      updateMs,
      drawables: last?.drawables.count ?? 0,
      vertices: last ? last.drawables.vertexCounts.reduce((sum, count) => sum + count, 0) : 0,
      parameters: last?.parameters.count ?? 0,
    }
    updates = 0
    updateMs = 0
    return reading
  }

  return { read }
}
