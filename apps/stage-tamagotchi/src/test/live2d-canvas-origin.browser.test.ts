import type { StageItemPlacement } from '@proj-airi/stage-shared/expression-performance'
import type { Live2DStageItem } from '@proj-airi/stage-ui-live2d/composables/live2d/items/layer'
import type { Cubism4InternalModel, Live2DModel } from 'pixi-live2d-display/cubism4'

import type { Live2DModelFixture } from './live2d-model-fixture'

import { Live2DItemLayer } from '@proj-airi/stage-ui-live2d/composables/live2d/items/layer'
import { live2DCanvasScaleOf, pickLive2DItemPin } from '@proj-airi/stage-ui-live2d/composables/live2d/items/pin'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'

import { createLive2DModelFixture, itemStateLog, withCanvasOrigin } from './live2d-model-fixture'

const width = 768
const height = 512
/** How far the rig's origin is from the middle of its canvas, in canvas pixels. */
const shift = { x: 700, y: -350 }

type Her = Live2DModel<Cubism4InternalModel>

/** The box of the pixels `where` accepts, top-left origin. */
function boxOf(pixels: Uint8Array, where: (offset: number) => boolean) {
  const box = { left: width, top: height, right: -1, bottom: -1 }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      // `readPixels` returns the bottom row first.
      if (!where(((height - 1 - y) * width + x) * 4))
        continue
      box.left = Math.min(box.left, x)
      box.top = Math.min(box.top, y)
      box.right = Math.max(box.right, x)
      box.bottom = Math.max(box.bottom, y)
    }
  }
  return box
}

function greenPng() {
  const canvas = document.createElement('canvas')
  canvas.width = 4
  canvas.height = 4
  const context = canvas.getContext('2d')!
  context.fillStyle = 'rgb(0,255,0)'
  context.fillRect(0, 0, 4, 4)
  return canvas.toDataURL('image/png')
}

describe('live2D items on a rig whose origin is off the canvas center', () => {
  let fixture: Live2DModelFixture
  let shiftedFile: File
  const cleanups: (() => void)[] = []

  beforeAll(async () => {
    fixture = createLive2DModelFixture({ width, height })
    shiftedFile = await withCanvasOrigin(await fixture.presetModel(), shift.x, shift.y)
  })

  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse())
      cleanup()
  })

  afterAll(() => fixture.destroy())

  async function show(file?: File) {
    const model = await fixture.loadModel(file)
    model.scale.set(height / model.internalModel.height)
    model.x = 100
    fixture.app.stage.addChild(model)
    cleanups.push(() => fixture.app.stage.removeChild(model))
    model.update(1000 / 60)
    fixture.renderFrame()
    return model
  }

  /** Draws her with one item, and returns the frame. */
  async function frameWith(model: Her, item: Pick<Live2DStageItem, 'url' | 'format'>, placement: Partial<StageItemPlacement>, link: 'none' | 'parameters' = 'none') {
    const log = itemStateLog(10_000)
    const layer = new Live2DItemLayer(model, fixture.app.screen, log.report)
    cleanups.push(() => layer.destroy())
    layer.setItems([{
      ...item,
      document: {
        id: 'item',
        assetId: 'item',
        label: 'item',
        kind: 'prop',
        mappings: [],
        exposedToLlm: false,
        placement: { x: 0, y: 0, rotation: 0, scale: 1, flipX: false, anchor: { x: 0.5, y: 0.5 }, layer: { kind: 'front' }, ...placement },
        hides: [],
        link,
      },
    }])
    await log.until(states => states.item === 'attached')
    layer.advance(1000 / 60, false)
    fixture.renderFrame()
    return fixture.readPixels()
  }

  function pinFace(model: Her) {
    const internalModel = model.internalModel
    const vertices = internalModel.getDrawableVertices(internalModel.coreModel.getDrawableIndex('ArtMesh44'))
    const at = { x: 0, y: 0 }
    for (let vertex = 0; vertex < vertices.length; vertex += 2) {
      at.x += vertices[vertex] / (vertices.length / 2)
      at.y += vertices[vertex + 1] / (vertices.length / 2)
    }
    const pin = pickLive2DItemPin(at, internalModel.coreModel, live2DCanvasScaleOf(internalModel), new Set())
    if (!pin)
      throw new Error('No visible drawable lies at the center of her face.')
    return { at, pin: { ...pin, vertices: [...pin.vertices], weights: [...pin.weights], reference: [...pin.reference] } as NonNullable<StageItemPlacement['pin']> }
  }

  it('picks and draws a pin where the SDK draws the mesh', async () => {
    const badge = { url: greenPng(), format: 'image' } as const
    const centered = await show()
    const centeredFrame = await frameWith(centered, badge, { scale: 100, pin: pinFace(centered).pin })
    for (const cleanup of cleanups.splice(0).reverse())
      cleanup()
    const shifted = await show(shiftedFile)
    const { at, pin } = pinFace(shifted)
    const shiftedFrame = await frameWith(shifted, badge, { scale: 100, pin })

    expect(pin.modelPoint).toEqual(at)
    const pixelsPerCanvasPixel = height / shifted.internalModel.height
    const isGreen = (pixels: Uint8Array) => (offset: number) => pixels[offset] === 0 && pixels[offset + 1] === 255 && pixels[offset + 2] === 0
    const isDrawn = (pixels: Uint8Array) => (offset: number) => pixels[offset + 3] > 0
    const [from, to] = [boxOf(centeredFrame, isGreen(centeredFrame)), boxOf(shiftedFrame, isGreen(shiftedFrame))]
    expect(from.right - from.left).toBeGreaterThan(20)
    // The badge moved with her: both by the distance of the origin.
    expect(Math.abs(to.left - from.left - shift.x * pixelsPerCanvasPixel)).toBeLessThanOrEqual(1)
    expect(Math.abs(to.top - from.top - shift.y * pixelsPerCanvasPixel)).toBeLessThanOrEqual(1)
    const [her, herShifted] = [boxOf(centeredFrame, isDrawn(centeredFrame)), boxOf(shiftedFrame, isDrawn(shiftedFrame))]
    expect(Math.abs(herShifted.left - her.left - shift.x * pixelsPerCanvasPixel)).toBeLessThanOrEqual(1)
  })

  it('lays a linked outfit of the same rig over her, pinned to her face', async () => {
    const her = await show(shiftedFile)
    const alone = fixture.readPixels()
    const url = URL.createObjectURL(shiftedFile)
    cleanups.push(() => URL.revokeObjectURL(url))
    // The outfit hangs from the point of its canvas that lies on the pin, so it covers her only if both agree on it.
    const { at, pin } = pinFace(her)
    const anchor = { x: at.x / her.internalModel.originalWidth, y: at.y / her.internalModel.originalHeight }
    const dressed = await frameWith(her, { url, format: 'live2d-zip' }, { pin, anchor }, 'parameters')

    const drawnBox = (pixels: Uint8Array) => boxOf(pixels, offset => pixels[offset + 3] > 0)
    const [bare, worn] = [drawnBox(alone), drawnBox(dressed)]
    expect(bare.right - bare.left).toBeGreaterThan(50)
    for (const side of ['left', 'top', 'right', 'bottom'] as const)
      expect(Math.abs(worn[side] - bare[side]), side).toBeLessThanOrEqual(1)
  })
})
