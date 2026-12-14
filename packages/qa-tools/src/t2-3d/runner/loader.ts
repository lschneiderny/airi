import type { MMDSecondaryPhysics } from '@proj-airi/stage-ui-mmd/composables/mmd/secondary'

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

import { MMDLoader } from '@moeru/three-mmd'
import { initAmmo, MMDAmmoPhysics } from '@moeru/three-mmd-physics-ammo'
import { prepareMMDSecondaryMotion } from '@proj-airi/stage-ui-mmd/composables/mmd/body'
import { createMMDSecondaryPhysics } from '@proj-airi/stage-ui-mmd/composables/mmd/secondary'
import { LoadingManager, Texture, TextureLoader } from 'three'

/** Which physics service simulates hair and cloth: the app's Bullet (Ammo), or the secondary solver, which only QA selects until the cutover. */
export type HeadlessMMDSolver = 'bullet' | 'secondary'

export function isHeadlessMMDSolver(value: string): value is HeadlessMMDSolver {
  return value === 'bullet' || value === 'secondary'
}

/**
 * Loads external PMX bytes and the physics service (by default the shipped Ammo backend) without a DOM or GPU.
 * The returned handle owns physics, mesh resources and inert texture objects. `secondaryOptions` sets the secondary solver's
 * options, its default hang when absent; Bullet ignores them. With `physics: false` the model gets no physics and its
 * rigid bodies keep the groups and masks its author gave them, as a model the review page draws does.
 */
export async function loadHeadlessMMD(path: string, solver: HeadlessMMDSolver = 'bullet', secondaryOptions: { readonly hangDegrees?: number, readonly physics?: boolean } = {}) {
  const bytes = await readFile(path)
  const textures: Texture[] = []
  const manager = new LoadingManager()
  // NOTICE:
  // Headless measurements omit images; image completion invokes DOM/canvas work.
  // three-mmd's loadTextureResource rotates toon images and inspects alpha.
  // Source: @moeru/three-mmd/dist/index.js, loadTextureResource.
  // Remove this boundary if this level begins judging materials or pixels.
  class HeadlessTextures extends TextureLoader {
    override load(): Texture<HTMLImageElement> {
      const texture = new Texture<HTMLImageElement>()
      textures.push(texture)
      return texture
    }
  }
  manager.addHandler(/.*/, new HeadlessTextures(manager))
  const progressDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'ProgressEvent')
  // NOTICE:
  // Node lacks the ProgressEvent that Three's streamed FileLoader constructs.
  // Source: three/src/loaders/FileLoader.js, streamed fetch progress.
  // Remove when Node provides ProgressEvent or Three owns a Node transport.
  if (typeof globalThis.ProgressEvent === 'undefined') {
    class NodeProgressEvent extends Event {
      readonly lengthComputable: boolean
      readonly loaded: number
      readonly total: number

      constructor(type: string, init: ProgressEventInit = {}) {
        super(type, init)
        this.lengthComputable = init.lengthComputable ?? false
        this.loaded = init.loaded ?? 0
        this.total = init.total ?? 0
      }
    }
    Object.defineProperty(globalThis, 'ProgressEvent', { value: NodeProgressEvent, configurable: true })
  }
  try {
    const mmd = await new MMDLoader(manager).loadAsync(`data:application/octet-stream;base64,${bytes.toString('base64')}`)
    const dispose = () => {
      mmd.dispose()
      mmd.mesh.geometry.dispose()
      const materials = Array.isArray(mmd.mesh.material) ? mmd.mesh.material : [mmd.mesh.material]
      materials.forEach(material => material.dispose())
      mmd.mesh.skeleton.dispose()
      textures.forEach(texture => texture.dispose())
    }
    let secondary: MMDSecondaryPhysics | null = null
    try {
      if (secondaryOptions.physics === false)
        return { mmd, assetSha256: createHash('sha256').update(bytes).digest('hex'), textureRequests: textures.length, secondary, dispose }
      if (solver === 'bullet')
        await initAmmo()
      // The scene's animation manager prepares the same collision groups before it installs physics.
      prepareMMDSecondaryMotion(mmd)
      if (solver === 'bullet') {
        mmd.setPhysics(MMDAmmoPhysics)
      }
      else {
        const service = createMMDSecondaryPhysics(mmd, secondaryOptions)
        secondary = service
        mmd.setPhysics(() => service)
      }
    }
    catch (error) {
      dispose()
      throw error
    }
    return {
      mmd,
      assetSha256: createHash('sha256').update(bytes).digest('hex'),
      textureRequests: textures.length,
      /** The secondary solver's service, when it simulates; null under Bullet. */
      secondary,
      dispose,
    }
  }
  finally {
    if (progressDescriptor)
      Object.defineProperty(globalThis, 'ProgressEvent', progressDescriptor)
    else
      Reflect.deleteProperty(globalThis, 'ProgressEvent')
  }
}
