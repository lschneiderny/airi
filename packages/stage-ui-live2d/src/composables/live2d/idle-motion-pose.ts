import type { Cubism4InternalModel, Cubism4MotionManager } from 'pixi-live2d-display/cubism4'

type CubismModel = ReturnType<Cubism4InternalModel['coreModel']['getModel']>
type MotionCurve = Pick<ReturnType<Cubism4MotionManager['createMotion']>['_motionData']['curves'][number], 'id' | 'type'>
interface PoseValues {
  parameters: Pick<CubismModel['parameters'], 'ids' | 'values'>
  parts: Pick<CubismModel['parts'], 'ids' | 'opacities'>
}

// Numeric Cubism curve targets from the SDK declarations.
const parameterCurve = 1
const partOpacityCurve = 2

class MotionChannels {
  private readonly indices: Map<string, number>
  private readonly owned = new Map<number, { base: number, lastFrame: number }>()

  constructor(ids: string[], private readonly values: Float32Array) {
    this.indices = new Map(ids.map((id, index) => [id, index]))
  }

  /** `underneath` holds, by index, the values below a writer that covers this frame's; a release updates it. */
  replace(ids: ReadonlySet<string>, underneath?: Map<number, number>) {
    const retained = new Set<number>()
    for (const id of ids) {
      const index = this.indices.get(id)
      if (index === undefined)
        continue
      retained.add(index)
      const value = this.values[index]
      if (!this.owned.has(index))
        this.owned.set(index, { base: underneath?.get(index) ?? value, lastFrame: value })
    }

    for (const [index, state] of this.owned) {
      if (retained.has(index))
        continue
      if (this.values[index] === state.lastFrame)
        this.values[index] = state.base
      if (underneath?.has(index))
        underneath.set(index, state.base)
      this.owned.delete(index)
    }
  }

  observeInput() {
    // Changes between frames can come from the model's manual parameter controls.
    for (const [index, state] of this.owned) {
      const value = this.values[index]
      if (value !== state.lastFrame)
        state.base = value
    }
  }

  observeOutput() {
    for (const [index, state] of this.owned)
      state.lastFrame = this.values[index]
  }
}

/** Tracks the values a selected idle motion is responsible for on one rendered model. */
export class IdleMotionPose {
  private readonly parameters: MotionChannels
  private readonly parts: MotionChannels

  constructor(model: PoseValues) {
    this.parameters = new MotionChannels(model.parameters.ids, model.parameters.values)
    this.parts = new MotionChannels(model.parts.ids, model.parts.opacities)
  }

  /**
   * Hands ownership to the parameters and parts of `curves`; an empty list releases the idle.
   *
   * `rigAnimationBase` holds, by parameter index, the values below a rig animation, which the scene writes back
   * before each motion step. While one plays, the model shows its output: a parameter the idle takes over has its
   * base there, and a parameter it releases leaves its own base there.
   */
  select(curves: readonly MotionCurve[], writePartOpacity: boolean, rigAnimationBase?: Map<number, number>) {
    this.observeInput()
    const parameters = new Set<string>()
    const parts = new Set<string>()
    for (const curve of curves) {
      if (curve.type === parameterCurve)
        parameters.add(curve.id)
      else if (curve.type === partOpacityCurve)
        (writePartOpacity ? parts : parameters).add(curve.id)
    }
    this.parameters.replace(parameters, rigAnimationBase)
    this.parts.replace(parts)
  }

  observeInput() {
    this.parameters.observeInput()
    this.parts.observeInput()
  }

  observeOutput() {
    this.parameters.observeOutput()
    this.parts.observeOutput()
  }
}
