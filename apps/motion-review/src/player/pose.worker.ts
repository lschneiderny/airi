import type { MMD } from '@moeru/three-mmd'

import { defineInvokeHandler } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/webworkers/worker'
import { MMDLoader } from '@moeru/three-mmd'
import { prepareMMDSecondaryMotion } from '@proj-airi/stage-ui-mmd/composables/mmd/body'
import { createMMDSecondaryPhysics } from '@proj-airi/stage-ui-mmd/composables/mmd/secondary'
import { LoadingManager, Texture, TextureLoader } from 'three'

import { MotionPlayer } from './motion-player'
import { loadPoseWorker, poseWorkerModel } from './pose-worker-events'
import { readSkeletonPose } from './skeleton-pose'

/** A Worker has no DOM to decode an image with, and a model that is only posed needs no image. */
class NoTextures extends TextureLoader {
  override load(): Texture<HTMLImageElement> {
    return new Texture<HTMLImageElement>()
  }
}

/**
 * The model with the secondary solver at the hang setting `hangDegrees`, its default when absent, and without its
 * textures: this copy is posed, never drawn.
 */
async function loadPosedModel(url: string, hangDegrees: number | undefined): Promise<MMD> {
  const manager = new LoadingManager()
  manager.addHandler(/.*/, new NoTextures(manager))
  const mmd = await new MMDLoader(manager).loadAsync(url)
  // The garments must yield to the arms before physics reads the bodies, as in the app's animation manager.
  prepareMMDSecondaryMotion(mmd)
  mmd.setPhysics(model => createMMDSecondaryPhysics(model, { hangDegrees }))
  return mmd
}

const player = new MotionPlayer()
let model: MMD | undefined
const { context } = createContext()

defineInvokeHandler(context, loadPoseWorker, async ({ modelUrl, recording, held, hangDegrees }) => {
  model?.dispose()
  model = await loadPosedModel(modelUrl, hangDegrees)
  player.load(model, recording, held)
})

defineInvokeHandler(context, poseWorkerModel, ({ timeSeconds, hidden }) => {
  if (!model)
    throw new Error('The pose Worker has no model; load one first')
  player.pose(timeSeconds, hidden)
  return readSkeletonPose(model.mesh)
})
