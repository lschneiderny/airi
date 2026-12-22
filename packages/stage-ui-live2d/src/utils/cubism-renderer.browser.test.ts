import type { Cubism4InternalModel, Live2DCubismCore } from 'pixi-live2d-display/cubism4'

import { Matrix } from '@pixi/math'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

let cubism: typeof import('pixi-live2d-display/cubism4')

beforeAll(async () => {
  // The module checks for the native Core at import time. The fixture supplies
  // a model with synthetic canvas metadata, so no model binary is needed.
  vi.stubGlobal('Live2DCubismCore', {})
  cubism = await import('pixi-live2d-display/cubism4')
})

afterAll(() => vi.unstubAllGlobals())

type CoreModel = Cubism4InternalModel['coreModel']

function createModel(coreModel: Pick<CoreModel, 'getDrawableCount' | 'getDrawableVertices' | 'isUsingMasking' | 'release'> & {
  getModel: () => Pick<Live2DCubismCore.Model, 'canvasinfo'>
}) {
  const settings = new cubism.Cubism4ModelSettings({
    Version: 3,
    FileReferences: { Moc: 'fixture.moc3', Textures: ['fixture.png'] },
    url: 'https://example.com/fixture.model3.json',
  })
  return new cubism.Cubism4InternalModel(coreModel as CoreModel, settings)
}

describe('canvas origin in Cubism', () => {
  // https://github.com/moeru-ai/airi/pull/3740#discussion_r4829562550
  // ROOT CAUSE:
  // The renderer used the canvas midpoint for drawing and hit-test vertices.
  // Both conversions now use the origin declared by the model.
  it.each([
    { name: 'centered', origin: { x: 100, y: 60 }, translation: [105, 67], vertices: [100, 60, 120, 90, 90, 45] },
    { name: 'off-center', origin: { x: 30, y: 95 }, translation: [35, 102], vertices: [30, 95, 50, 125, 20, 80] },
  ])('uses the $name origin for drawing and hit-test vertices', ({ origin, translation, vertices }) => {
    const release: () => void = vi.fn()
    const coreModel = {
      getModel: () => ({
        canvasinfo: {
          CanvasWidth: 200,
          CanvasHeight: 120,
          CanvasOriginX: origin.x,
          CanvasOriginY: origin.y,
          PixelsPerUnit: 10,
        },
      }),
      getDrawableCount: () => 1,
      getDrawableVertices: (_index: number): Float32Array => new Float32Array([0, 0, 2, -3, -1, 1.5]),
      isUsingMasking: (): boolean => false,
      release,
    }
    const model = createModel(coreModel)

    try {
      model.updateTransform(new Matrix(1, 0, 0, 1, 5, 7))

      expect([model.drawingMatrix.tx, model.drawingMatrix.ty]).toEqual(translation)
      expect(Array.from(model.getDrawableVertices(0))).toEqual(vertices)
    }
    finally {
      model.destroy()
    }
  })
})

/** The range draw and buffer upload that `patches/pixi-live2d-display.patch` adds; the package's declarations leave them out. */
interface RangeDrawModel {
  beginRangeDraw: (gl: WebGLRenderingContext) => WebGLFramebuffer | null
  drawRange: (from: number, to: number) => void
}

const triangle = new Uint16Array([0, 1, 2])
const quad = new Uint16Array([0, 2, 1, 0, 3, 2])

/** Drawables that all share one render state, in render order; a quad uploads 4 vertices and a triangle 3. */
function createDrawableModel(drawables: { indices: Uint16Array, visible: boolean }[]) {
  const color = drawables.length * 4
  const model = createModel({
    getModel: () => ({
      canvasinfo: { CanvasWidth: 1, CanvasHeight: 1, CanvasOriginX: 0, CanvasOriginY: 0, PixelsPerUnit: 1 },
      drawables: { multiplyColors: new Float32Array(color).fill(1), screenColors: new Float32Array(color) },
    }),
    getDrawableCount: () => drawables.length,
    getDrawableRenderOrders: () => Int32Array.from(drawables.keys()),
    getDrawableDynamicFlagIsVisible: (i: number) => drawables[i].visible,
    getDrawableVertexCount: (i: number) => drawables[i].indices === quad ? 4 : 3,
    getDrawableVertices: (i: number) => new Float32Array(drawables[i].indices === quad ? 8 : 6),
    getDrawableVertexUvs: (i: number) => new Float32Array(drawables[i].indices === quad ? 8 : 6),
    getDrawableVertexIndexCount: (i: number) => drawables[i].indices.length,
    getDrawableVertexIndices: (i: number) => drawables[i].indices,
    getDrawableTextureIndices: () => 0,
    getDrawableOpacity: () => 1,
    getDrawableBlendMode: () => 0,
    getDrawableCulling: () => false,
    getDrawableInvertedMaskBit: () => false,
    isUsingMasking: () => false,
    release: vi.fn<() => void>(),
  } as Parameters<typeof createModel>[0])
  return model as typeof model & RangeDrawModel
}

function createContext() {
  const gl = document.createElement('canvas').getContext('webgl2')
  if (!gl)
    throw new Error('WebGL 2 is required for buffer readback')
  return gl
}

describe('cubism range draw', () => {
  // Range positions count invisible drawables. Upstream's buffer sharing compacts the sorted list to the visible ones,
  // which would shift every position after an invisible drawable, so an item would draw above the wrong part.
  it('counts invisible drawables in range positions and never shares buffers across a range boundary', () => {
    const gl = createContext()
    const model = createDrawableModel([
      { indices: quad, visible: true },
      { indices: quad, visible: false },
      { indices: triangle, visible: true },
      { indices: triangle, visible: true },
      { indices: quad, visible: true },
    ])

    try {
      model.updateWebGLContext(gl, 1)
      const draw = vi.spyOn(gl, 'drawElements')
      const upload = vi.spyOn(gl, 'bufferData')
      const countsOf = (from: number, to: number) => {
        draw.mockClear()
        upload.mockClear()
        model.drawRange(from, to)
        return { drawn: draw.mock.calls.map(call => call[1]), uploads: upload.mock.calls.length }
      }
      model.beginRangeDraw(gl)

      // One upload holds the positions, the texture coordinates, and the indices of a batch.
      expect(countsOf(0, 3)).toEqual({ drawn: [6, 3], uploads: 3 })
      expect(countsOf(3, 5)).toEqual({ drawn: [3, 6], uploads: 3 })
      expect(countsOf(1, 2)).toEqual({ drawn: [], uploads: 0 })
      // A range that starts at an invisible drawable, after a longer one filled the scratch buffers.
      expect(countsOf(1, 4)).toEqual({ drawn: [3, 3], uploads: 3 })
      const indices = new Uint16Array(6)
      gl.getBufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, indices)
      expect([...indices]).toEqual([0, 1, 2, 3, 4, 5])
      expect(countsOf(0, 5)).toEqual({ drawn: [6, 3, 3, 6], uploads: 3 })
      expect(gl.getError()).toBe(gl.NO_ERROR)
    }
    finally {
      model.destroy()
    }
  })

  // The Cubism shader is one instance for every renderer in the page, and an import preview draws on its own canvas.
  it('shares buffers on two WebGL contexts that draw in turns through the one shader instance', () => {
    const contexts = [createContext(), createContext()]
    const models = contexts.map(() => createDrawableModel([
      { indices: quad, visible: true },
      { indices: triangle, visible: true },
    ]))

    try {
      models.forEach((model, at) => model.updateWebGLContext(contexts[at], at + 1))
      const uploads = contexts.map(gl => vi.spyOn(gl, 'bufferData'))
      for (let frame = 1; frame <= 3; frame++) {
        models.forEach((model, at) => {
          model.renderer.drawModel()
          expect(uploads[at]).toHaveBeenCalledTimes(frame * 3)
          const indices = new Uint16Array(9)
          contexts[at].getBufferSubData(contexts[at].ELEMENT_ARRAY_BUFFER, 0, indices)
          expect([...indices]).toEqual([0, 2, 1, 0, 3, 2, 4, 5, 6])
          expect(contexts[at].getError()).toBe(contexts[at].NO_ERROR)
        })
      }
    }
    finally {
      models.forEach(model => model.destroy())
    }
  })
})

describe('cubism mesh uploads', () => {
  it('shares uploads in draw order until the state changes or the indices no longer fit', () => {
    const gl = createContext()
    const drawables = {
      renderOrders: new Int32Array([2, 1, 0]),
      opacities: new Float32Array([1, 1, 1]),
      multiplyColors: new Float32Array(12).fill(1),
      screenColors: new Float32Array(12),
    }
    const positions = [new Float32Array(8), new Float32Array(6), new Float32Array(6)]
    const coreModel = {
      getModel: () => ({
        canvasinfo: { CanvasWidth: 1, CanvasHeight: 1, CanvasOriginX: 0, CanvasOriginY: 0, PixelsPerUnit: 1 },
        drawables,
      }),
      getDrawableCount: () => drawables.renderOrders.length,
      getDrawableRenderOrders: () => drawables.renderOrders,
      getDrawableDynamicFlagIsVisible: (i: number) => i !== 1,
      getDrawableVertexCount: (i: number) => positions[i].length / 2,
      getDrawableVertices: (i: number) => positions[i],
      getDrawableVertexUvs: (i: number) => new Float32Array(positions[i].length),
      getDrawableVertexIndexCount: (i: number) => i === 0 ? quad.length : triangle.length,
      getDrawableVertexIndices: (i: number) => i === 0 ? quad : triangle,
      getDrawableTextureIndices: () => 0,
      getDrawableOpacity: (i: number) => drawables.opacities[i],
      getDrawableBlendMode: () => 0,
      getDrawableCulling: () => false,
      getDrawableInvertedMaskBit: () => false,
      isUsingMasking: () => false,
      release: vi.fn<() => void>(),
    }
    const model = createModel(coreModel)

    try {
      model.updateWebGLContext(gl, 1)
      const draw = vi.spyOn(gl, 'drawElements')
      const upload = vi.spyOn(gl, 'bufferData')
      model.renderer.drawModel()
      expect(upload).toHaveBeenCalledTimes(3)
      expect(draw.mock.calls).toEqual([
        [gl.TRIANGLES, 3, gl.UNSIGNED_SHORT, 0],
        [gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 6],
      ])
      const indices = new Uint16Array(9)
      gl.getBufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, indices)
      expect([...indices]).toEqual([0, 1, 2, 3, 5, 4, 3, 6, 5])

      for (const values of [drawables.opacities, drawables.multiplyColors, drawables.screenColors]) {
        const initial = values[0]
        values[0] = 0.5
        upload.mockClear()
        model.renderer.drawModel()
        expect(upload).toHaveBeenCalledTimes(6)
        values[0] = initial
      }

      positions[2] = new Float32Array(65532 * 2)
      upload.mockClear()
      model.renderer.drawModel()
      expect(upload).toHaveBeenCalledTimes(6)
      expect(gl.getError()).toBe(gl.NO_ERROR)
    }
    finally {
      model.destroy()
    }
  })
})
