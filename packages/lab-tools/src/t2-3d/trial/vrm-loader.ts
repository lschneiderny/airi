import type { VRM } from '@pixiv/three-vrm'
import type { GLTFLoaderPlugin, GLTFParser } from 'three/examples/jsm/loaders/GLTFLoader.js'

import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

import { VRMLoaderPlugin } from '@pixiv/three-vrm'
import { Texture } from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

// NOTICE:
// Headless runs skip images, which Node cannot decode.
// Root cause: GLTFLoader loadImageSource needs createImageBitmap or an <img>.
// Source: GLTFParser.loadTexture, which asks each plugin's loadTexture before decoding.
// Remove when this tool judges materials or pixels, which needs a real browser renderer anyway.
class InertTextures implements GLTFLoaderPlugin {
  readonly name = 'airi_inert_textures'
  constructor(readonly parser: GLTFParser) {}
  loadTexture(): Promise<Texture> {
    return Promise.resolve(new Texture())
  }
}

/** Loads a VRM file in Node with its humanoid, constraints and spring bones, without textures, a DOM or a GPU. */
export async function loadHeadlessVRM(path: string): Promise<{ vrm: VRM, assetSha256: string }> {
  const bytes = await readFile(path)
  const loader = new GLTFLoader()
  loader.register(parser => new InertTextures(parser))
  loader.register(parser => new VRMLoaderPlugin(parser))
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
  const gltf = await loader.parseAsync(buffer, '')
  const vrm = gltf.userData.vrm as VRM | undefined
  if (!vrm)
    throw new Error(`${path} holds no VRM`)
  return { vrm, assetSha256: createHash('sha256').update(bytes).digest('hex') }
}
