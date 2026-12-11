import type { MMD } from '@moeru/three-mmd'

import type { PoseWorkerLoad } from './pose-worker-events'

import { defineInvokeHandler } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/webworkers/worker'
import { MMDLoader } from '@moeru/three-mmd'
import { prepareMMDSecondaryMotion } from '@proj-airi/stage-ui-mmd/composables/mmd/body'
import { ensureAmmo } from '@proj-airi/stage-ui-mmd/utils/ammo'
import { LoadingManager, Texture, TextureLoader } from 'three'

import { prototypeSecondaryPhysics } from '../prototype-secondary-solver/mmd-physics'
import { MotionPlayer } from './motion-player'
import { loadPoseWorker, poseWorkerModel } from './pose-worker-events'
import { readSkeletonPose } from './skeleton-pose'

/** A Worker has no DOM to decode an image with, and a model that is only posed needs no image. */
class NoTextures extends TextureLoader {
  override load(): Texture<HTMLImageElement> {
    return new Texture<HTMLImageElement>()
  }
}

/** The model with the physics the app gives it, and without its textures: this copy is posed, never drawn. */
async function loadPosedModel(url: string, solver: 'ammo' | 'prototype' = 'ammo', solverOptions: PoseWorkerLoad['solverOptions'] = {}): Promise<MMD> {
  const manager = new LoadingManager()
  manager.addHandler(/.*/, new NoTextures(manager))
  const mmd = await new MMDLoader(manager).loadAsync(url)
  // The garments must yield to the arms before either solver reads the bodies, as in the app's animation manager.
  prepareMMDSecondaryMotion(mmd)
  // PROTOTYPE: the particle solver in place of Ammo.
  mmd.setPhysics(solver === 'prototype' ? prototypeSecondaryPhysics(solverOptions) : await ensureAmmo())
  return mmd
}

const player = new MotionPlayer()
let model: MMD | undefined
const { context } = createContext()

defineInvokeHandler(context, loadPoseWorker, async ({ modelUrl, recording, solver, solverOptions }) => {
  model?.dispose()
  model = await loadPosedModel(modelUrl, solver, solverOptions)
  player.load(model, recording)
})

defineInvokeHandler(context, poseWorkerModel, ({ timeSeconds }) => {
  if (!model)
    throw new Error('The pose Worker has no model; load one first')
  player.pose(timeSeconds)
  return readSkeletonPose(model.mesh)
})
