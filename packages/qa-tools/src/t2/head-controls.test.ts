import type { Cubism4Module, T2Runtime } from './runner'

import { describe, expect, it } from 'vitest'

import { T2SetupError } from './errors'
import { measureHeadCoverage } from './head-controls'

type CoreModel = ReturnType<ReturnType<Cubism4Module['CubismMoc']['create']>['createModel']>

/** A model with no parameters that draws nothing, as a rig whose parts are all hidden at their defaults. */
function blankModel(): CoreModel {
  const model = {
    parameters: { ids: [], values: new Float32Array(0), minimumValues: [], maximumValues: [], defaultValues: [] },
    drawables: { count: 0, opacities: [], vertexPositions: [] },
  }
  return {
    getModel: () => model,
    getParameterValueByIndex: () => 0,
    setParameterValueByIndex: () => {},
    getParameterValueById: () => 0,
    setParameterValueById: () => {},
    getParameterIndex: () => -1,
    getParameterMinimumValue: () => 0,
    getParameterMaximumValue: () => 0,
    update: () => {},
    release: () => {},
  }
}

/** A Cubism runtime whose moc builds models with `createModel`; the profile uses no other part of the SDK. */
function runtimeWith(createModel: () => CoreModel): T2Runtime {
  return {
    cubism4: {
      CubismFramework: { isStarted: () => true, startUp: () => true, initialize: () => {} },
      Cubism4ModelSettings: class {},
      CubismMoc: { create: () => ({ createModel, release: () => {} }) },
      Cubism4InternalModel: class {
        coreModel = blankModel()
        motionManager = {}
        updateFocus() {}
        update() {}
        destroy() {}
        on() {}
      },
      CubismPhysics: { create: () => { throw new Error('the blank rig has no physics') } },
      CubismPose: { create: () => undefined },
    },
    rig: { dir: '/home/user/rig', modelJsonPath: '/home/user/rig/blank.model3.json', modelUrl: 'file:///home/user/rig/blank.model3.json', modelJson: {}, moc: new ArrayBuffer(0), physicsJson: null, poseJson: null, displayInfoJson: null },
    core: { version: 'test', shims: [] },
  }
}

describe('measureHeadCoverage', () => {
  it('turns a rig whose profile cannot be measured into a coverage gap and returns the setup error', () => {
    const measure = measureHeadCoverage(runtimeWith(blankModel), 60)

    expect(measure.profile).toBeUndefined()
    expect(measure.coverage).toEqual({ measured: false, gaps: ['the rig has no head marker: The rig draws nothing at its default parameters: /home/user/rig/blank.model3.json'], controls: [] })
    expect('setupError' in measure && measure.setupError).toBeInstanceOf(T2SetupError)
  })

  it('rethrows an error that is not a setup error', () => {
    const broken = runtimeWith(() => {
      throw new Error('the moc is corrupt')
    })

    expect(() => measureHeadCoverage(broken, 60)).toThrow('the moc is corrupt')
  })
})
