import type { SkinnedMesh } from 'three'

import { loadMMDModelFromSource } from '@proj-airi/stage-ui-mmd/utils/mmd-loader'
import { disposeMMDObject } from '@proj-airi/stage-ui-mmd/utils/mmd-materials'
import { AmbientLight, Box3, DirectionalLight, GridHelper, NoToneMapping, PerspectiveCamera, Scene, SRGBColorSpace, Vector3, WebGLRenderer } from 'three'
import { OrbitControls } from 'three-stdlib'

/**
 * The look of the app's MMD scene at its default settings (`packages/stage-ui-mmd/src/stores/mmd.ts` and `setupScene`
 * in `MMD.vue`), so a judge sees the model as the app shows it.
 */
const LOOK = {
  fovDegrees: 30,
  ambient: { color: 0xFFFFFF, intensity: 0.6 },
  directional: { color: 0xFFFBF5, intensity: 0.75, position: [1, 2, 2] },
} as const

/** The floor grid's cell and reach in model units. A cell is about 40 cm on a model of usual size. */
const GRID = { cell: 5, cells: 80, color: 0x808080, opacity: 0.3 } as const

/** How much of a side's height the model fills when the view is reset. */
const MODEL_FILL = 0.8

/** A model as the page draws it. `dispose` frees its GPU resources and its loader state. */
export interface StageModel {
  mesh: SkinnedMesh
  dispose: () => void
}

/**
 * Loads a model from the site's server with the materials the app's scene gives it. It gets no physics here: a
 * `RemoteMotionPlayer` poses it, hair and cloth included.
 */
export async function loadStageModel(url: string): Promise<StageModel> {
  const resolved = await loadMMDModelFromSource(url)
  return {
    mesh: resolved.mesh,
    dispose: () => {
      resolved.mmd.dispose()
      disposeMMDObject(resolved.mesh)
      resolved.dispose()
    },
  }
}

interface StageSide {
  scene: Scene
  grid: GridHelper
  model: StageModel
  /** The element whose box the side is drawn into. */
  frame: HTMLElement
}

/**
 * Draws every side of a scene into one canvas with one camera. Each side is drawn into the box of its own element,
 * from the same orbit position relative to its own model's place on the floor, so the sides cannot differ in view and
 * a walking model stays in its box.
 */
export class ReviewStage {
  private readonly renderer: WebGLRenderer
  private readonly camera = new PerspectiveCamera(LOOK.fovDegrees, 1, 0.1, 2000)
  private readonly controls: OrbitControls
  private sides: StageSide[] = []
  private readonly floor = new Vector3()
  /** The middle and the height of the first model at rest, which the view is reset to. */
  private readonly rest = { middle: 0, height: 20 }

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true })
    this.renderer.outputColorSpace = SRGBColorSpace
    this.renderer.toneMapping = NoToneMapping
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.setScissorTest(true)
    this.controls = new OrbitControls(this.camera, canvas)
    this.controls.enableDamping = true
  }

  /** Shows `models`, each in the box of the element at the same index. The stage owns the models from here on. */
  setSides(models: readonly StageModel[], frames: readonly HTMLElement[]): void {
    this.clear()
    this.sides = models.map((model, index) => {
      const scene = new Scene()
      scene.add(new AmbientLight(LOOK.ambient.color, LOOK.ambient.intensity))
      const directional = new DirectionalLight(LOOK.directional.color, LOOK.directional.intensity)
      directional.position.set(...LOOK.directional.position)
      scene.add(directional)
      const grid = new GridHelper(GRID.cell * GRID.cells, GRID.cells, GRID.color, GRID.color)
      grid.material.transparent = true
      grid.material.opacity = GRID.opacity
      scene.add(grid, model.mesh)
      return { scene, grid, model, frame: frames[index] }
    })
    const box = new Box3().setFromObject(models[0].mesh)
    this.rest.middle = (box.min.y + box.max.y) / 2
    this.rest.height = box.max.y - box.min.y
    this.resetView()
  }

  /** Puts the camera back in front of the model, with the whole model in view. */
  resetView(): void {
    const distance = this.rest.height / MODEL_FILL / 2 / Math.tan(LOOK.fovDegrees * Math.PI / 360)
    this.controls.target.set(0, this.rest.middle, 0)
    this.camera.position.set(0, this.rest.middle, distance)
    this.controls.update()
  }

  /** Draws every side as its model is posed now. */
  render(): void {
    const { renderer, camera, canvas, floor } = this
    const bounds = canvas.getBoundingClientRect()
    if (canvas.width !== Math.round(bounds.width * renderer.getPixelRatio()) || canvas.height !== Math.round(bounds.height * renderer.getPixelRatio()))
      renderer.setSize(bounds.width, bounds.height, false)
    this.controls.update()
    for (const side of this.sides) {
      const box = side.frame.getBoundingClientRect()
      if (box.width <= 0 || box.height <= 0)
        continue
      // A viewport is measured from the canvas's bottom left corner.
      renderer.setViewport(box.left - bounds.left, bounds.bottom - box.bottom, box.width, box.height)
      renderer.setScissor(box.left - bounds.left, bounds.bottom - box.bottom, box.width, box.height)
      camera.aspect = box.width / box.height
      camera.updateProjectionMatrix()
      // The orbit is kept around the origin; each side sees it from where its own model stands.
      const { position } = side.model.mesh
      floor.set(position.x, 0, position.z)
      // The grid follows in whole cells, so the floor reads as fixed while she walks over it.
      side.grid.position.set(Math.round(floor.x / GRID.cell) * GRID.cell, 0, Math.round(floor.z / GRID.cell) * GRID.cell)
      camera.position.add(floor)
      camera.updateMatrixWorld()
      renderer.render(side.scene, camera)
      camera.position.sub(floor)
    }
  }

  dispose(): void {
    this.clear()
    this.controls.dispose()
    this.renderer.dispose()
    this.renderer.forceContextLoss()
  }

  private clear(): void {
    for (const side of this.sides) {
      side.scene.remove(side.model.mesh)
      side.model.dispose()
      side.grid.geometry.dispose()
      side.grid.material.dispose()
    }
    this.sides = []
  }
}
