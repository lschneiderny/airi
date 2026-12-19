import { beforeAll, describe, expect, it } from 'vitest'

interface CubismShaderSet {
  shaderProgram: WebGLProgram
}

/** The shared Cubism shader: one instance for every renderer in the page. */
interface CubismShader {
  gl: WebGLRenderingContext
  _shaderSets: CubismShaderSet[]
  generateShaders: () => void
}

interface CubismWebGLRenderer {
  startUp: (gl: WebGLRenderingContext) => void
  preDraw: () => void
}

interface CubismWebGL {
  CubismRenderer_WebGL: new () => CubismWebGLRenderer
  CubismShader_WebGL: { getInstance: () => CubismShader }
}

let cubism: CubismWebGL

// pixi-live2d-display reads the Cubism core global when it is imported. The renderer and
// shader below need no model, so an empty core is enough.
beforeAll(async () => {
  Object.assign(window, { Live2DCubismCore: {} })
  // The bundle exports both classes, but its declarations leave them out.
  cubism = await import('pixi-live2d-display/cubism4') as unknown as CubismWebGL
})

function webglContext(): WebGL2RenderingContext {
  const gl = document.createElement('canvas').getContext('webgl2')
  if (!gl)
    throw new Error('WebGL 2 is unavailable')
  return gl
}

/** Starts a renderer on a context the way `Cubism4InternalModel.updateWebGLContext` does. */
function startUp(renderer: CubismWebGLRenderer, shader: CubismShader, gl: WebGLRenderingContext) {
  renderer.startUp(gl)
  shader._shaderSets = []
}

/** Starts a frame the way `Live2DModel` does: the first draw on a context generates its programs. */
function drawFrame(renderer: CubismWebGLRenderer, shader: CubismShader) {
  renderer.preDraw()
  if (shader._shaderSets.length === 0)
    shader.generateShaders()
}

describe('cubism shader across WebGL contexts', () => {
  // #422: the import preview draws a model on its own canvas. The stage's model
  // then drew with the preview's context and programs, and stayed invisible.
  it('draws the stage with its own context and programs after a preview draws on another canvas', () => {
    const { CubismRenderer_WebGL, CubismShader_WebGL } = cubism
    const shader = CubismShader_WebGL.getInstance()
    const stageGl = webglContext()
    const stage = new CubismRenderer_WebGL()
    startUp(stage, shader, stageGl)
    drawFrame(stage, shader)
    const stagePrograms = shader._shaderSets.map(set => set.shaderProgram)

    const previewGl = webglContext()
    const preview = new CubismRenderer_WebGL()
    startUp(preview, shader, previewGl)
    drawFrame(preview, shader)
    const previewPrograms = shader._shaderSets.map(set => set.shaderProgram)

    drawFrame(stage, shader)

    expect(shader.gl).toBe(stageGl)
    // `isProgram` is false for a program of another context; `toEqual` cannot tell programs apart.
    expect(shader._shaderSets.every((set, index) => set.shaderProgram === stagePrograms[index])).toBe(true)
    expect(shader._shaderSets.every(set => stageGl.isProgram(set.shaderProgram))).toBe(true)
    expect(previewPrograms.every(program => previewGl.isProgram(program))).toBe(true)
  })
})
