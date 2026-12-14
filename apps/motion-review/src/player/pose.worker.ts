import type { MMD } from '@moeru/three-mmd'

import type { PhysicsBackend } from './motion-player'

import { defineInvokeHandler } from '@moeru/eventa'
import { createContext } from '@moeru/eventa/adapters/webworkers/worker'
import { MMDLoader } from '@moeru/three-mmd'
import { prepareMMDSecondaryMotion } from '@proj-airi/stage-ui-mmd/composables/mmd/body'
import { createMMDSecondaryPhysics } from '@proj-airi/stage-ui-mmd/composables/mmd/secondary'
import { ensureAmmo } from '@proj-airi/stage-ui-mmd/utils/ammo'
import { LoadingManager, Texture, TextureLoader } from 'three'

import { BULLET, MotionPlayer } from './motion-player'
import { loadPoseWorker, poseWorkerModel } from './pose-worker-events'
import { readSkeletonPose } from './skeleton-pose'

/** A Worker has no DOM to decode an image with, and a model that is only posed needs no image. */
class NoTextures extends TextureLoader {
  override load(): Texture<HTMLImageElement> {
    return new Texture<HTMLImageElement>()
  }
}

/**
 * The model with the physics `backend` names, and without its textures: this copy is posed, never drawn. Bullet is the
 * physics the app gives it. A recorded backend gets none.
 */
async function loadPosedModel(url: string, backend: PhysicsBackend): Promise<MMD> {
  const manager = new LoadingManager()
  manager.addHandler(/.*/, new NoTextures(manager))
  const mmd = await new MMDLoader(manager).loadAsync(url)
  // A recorded side shows the hair and cloth its run's physics left, and simulates nothing.
  if (backend.solver === 'recorded')
    return mmd
  const createPhysics = backend.solver === 'bullet'
    ? await ensureAmmo()
    : (model: MMD) => createMMDSecondaryPhysics(model, { hangDegrees: backend.hangDegrees })
  // The garments must yield to the arms before physics reads the bodies, as in the app's animation manager.
  prepareMMDSecondaryMotion(mmd)
  mmd.setPhysics(createPhysics)
  return mmd
}

const player = new MotionPlayer()
let model: MMD | undefined
const { context } = createContext()

defineInvokeHandler(context, loadPoseWorker, async ({ modelUrl, recording, held, backend = BULLET }) => {
  model?.dispose()
  model = await loadPosedModel(modelUrl, backend)
  player.load(model, recording, held, backend)
})

defineInvokeHandler(context, poseWorkerModel, ({ timeSeconds, hidden }) => {
  if (!model)
    throw new Error('The pose Worker has no model; load one first')
  player.pose(timeSeconds, hidden)
  return readSkeletonPose(model.mesh)
})
