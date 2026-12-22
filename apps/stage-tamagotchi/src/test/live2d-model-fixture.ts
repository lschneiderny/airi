import type { Live2DItemRenderState } from '@proj-airi/stage-ui-live2d/composables/live2d/items/layer'
import type { Cubism4InternalModel } from 'pixi-live2d-display/cubism4'

import JSZip from 'jszip'

import { Application } from '@pixi/app'
import { BatchRenderer, extensions, Renderer } from '@pixi/core'
import { TickerPlugin } from '@pixi/ticker'
import { Live2DFactory, Live2DModel } from 'pixi-live2d-display/cubism4'

import '@proj-airi/stage-ui-live2d/utils/live2d-zip-loader'

/**
 * The preset Live2D model that `display-models.ts` ships. It is gitignored; the browser
 * project's `Download` plugin copies it from `.cache/live2d/models`, downloading it into
 * that cache first when the cache has no copy.
 */
const presetModelUrl = new URL('../../../../packages/stage-ui/src/assets/live2d/models/hiyori_free_zh.zip', import.meta.url).href
const zipSignature = [0x50, 0x4B, 0x03, 0x04]

/** A Pixi stage that the test renders frame by frame, with the preset model loaded on demand. */
export interface Live2DModelFixture {
  app: Application
  gl: WebGLRenderingContext
  /** Loads another instance of the preset model, or of `file`. It updates only through `model.update(ms)`. */
  loadModel: (file?: File) => Promise<Live2DModel<Cubism4InternalModel>>
  /** The preset model's zip, for a test that loads it through a component or edits it first. */
  presetModel: () => Promise<File>
  renderFrame: () => void
  /** Reads the whole drawing buffer as RGBA, bottom row first. */
  readPixels: () => Uint8Array
  destroy: () => void
}

let presetModel: Promise<File> | undefined

/**
 * Fails, never skips, when the model is missing: the Vite server answers a missing file
 * with 404 or with its HTML fallback, so the check reads the zip signature.
 */
async function fetchPresetModel(): Promise<File> {
  const response = await fetch(presetModelUrl)
  const bytes = new Uint8Array(response.ok ? await response.arrayBuffer() : new ArrayBuffer(0))
  if (!zipSignature.every((byte, index) => bytes[index] === byte)) {
    throw new Error(
      `The Live2D fixture model is missing: packages/stage-ui/src/assets/live2d/models/hiyori_free_zh.zip `
      + `(GET ${presetModelUrl} answered ${response.status} without a zip). The Download plugin of the `
      + `browser project in apps/stage-tamagotchi/vitest.config.ts fetches it when Vitest starts; run `
      + `"pnpm -F @proj-airi/stage-tamagotchi exec vitest run --project browser <test>" with network access.`,
    )
  }
  return new File([bytes], 'hiyori_free_zh.zip')
}

/**
 * The model zip with the Cubism origin moved by `x` and `y` canvas pixels from the middle of the canvas, where the
 * preset has it. Her drawables keep their Cubism units, so she draws moved by the same distance.
 *
 * The offsets are those of the moc3 file format: a pointer to the canvas block at 0x44, and in the block five floats,
 * pixels per unit, origin x, origin y, width, and height.
 */
export async function withCanvasOrigin(model: File, x: number, y: number): Promise<File> {
  const zip = await JSZip.loadAsync(model)
  const mocPath = Object.keys(zip.files).find(path => path.endsWith('.moc3'))
  if (!mocPath)
    throw new Error('The model zip holds no moc3 file.')
  const moc = await zip.file(mocPath)!.async('arraybuffer')
  const view = new DataView(moc)
  const canvas = view.getUint32(0x44, true)
  view.setFloat32(canvas + 4, view.getFloat32(canvas + 12, true) / 2 + x, true)
  view.setFloat32(canvas + 8, view.getFloat32(canvas + 16, true) / 2 + y, true)
  zip.file(mocPath, moc)
  return new File([await zip.generateAsync({ type: 'blob' })], model.name)
}

export function createLive2DModelFixture(size: { width: number, height: number }): Live2DModelFixture {
  // As `Canvas.vue` does for the stage: inserted sprites draw through the batch renderer.
  extensions.add(BatchRenderer)
  // As `Canvas.vue` does: stage items run their clock on `app.ticker`. With `autoStart` off,
  // the ticker advances only through explicit `app.ticker.update(time)` calls.
  extensions.add(TickerPlugin)
  const app = new Application({
    width: size.width,
    height: size.height,
    backgroundAlpha: 0,
    antialias: false,
    resolution: 1,
    autoStart: false,
    // Pixel reads run right after a synchronous render, but a kept buffer makes
    // that independent of when the browser composites.
    preserveDrawingBuffer: true,
  })
  document.body.appendChild(app.view)
  if (!(app.renderer instanceof Renderer))
    throw new Error('The Live2D fixture needs a WebGL renderer.')
  const gl = app.renderer.gl
  const models: Live2DModel<Cubism4InternalModel>[] = []

  return {
    app,
    gl,
    presetModel() {
      presetModel ??= fetchPresetModel()
      return presetModel
    },
    async loadModel(source) {
      presetModel ??= fetchPresetModel()
      const file = source ?? await presetModel
      const model = new Live2DModel<Cubism4InternalModel>({ autoUpdate: false, autoInteract: false })
      await Live2DFactory.setupLive2DModel(model, [file], { autoInteract: false })
      // An update starts a random idle motion and loads it asynchronously, so frames would
      // differ between runs and a load could finish after `destroy`.
      model.internalModel.motionManager.state.shouldRequestIdleMotion = () => false
      models.push(model)
      return model
    },
    renderFrame() {
      app.renderer.render(app.stage)
    },
    readPixels() {
      const pixels = new Uint8Array(size.width * size.height * 4)
      gl.readPixels(0, 0, size.width, size.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
      return pixels
    },
    destroy() {
      for (const model of models)
        model.destroy({ children: true, texture: true, baseTexture: true })
      app.destroy(true)
    },
  }
}

type ItemStates = Readonly<Record<string, Live2DItemRenderState>>

/** Records the state reports of an item layer or the scene component, and waits on them for at most `timeoutMs`. */
export function itemStateLog(timeoutMs: number) {
  let latest: ItemStates = {}
  const listeners = new Set<(states: ItemStates) => void>()
  return {
    report(states: ItemStates) {
      latest = states
      for (const listener of listeners)
        listener(states)
    },
    /** Resolves with the first report, the current one included, that satisfies `accept`. */
    until(accept: (states: ItemStates) => boolean) {
      if (accept(latest))
        return Promise.resolve(latest)
      return new Promise<ItemStates>((resolve, reject) => {
        let timeout: ReturnType<typeof setTimeout> | undefined
        const listener = (states: ItemStates) => {
          if (!accept(states))
            return
          clearTimeout(timeout)
          listeners.delete(listener)
          resolve(states)
        }
        timeout = setTimeout(() => {
          listeners.delete(listener)
          reject(new Error(`No matching item states within ${timeoutMs} ms; last report: ${JSON.stringify(latest)}`))
        }, timeoutMs)
        listeners.add(listener)
      })
    },
  }
}
