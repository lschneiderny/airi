import type { PmxObject } from '@moeru/three-mmd'
import type { Object3D, SkinnedMesh } from 'three'

import type { FollowTarget, Vec3 } from './follow'

import { loadMMDModelFromSource } from '@proj-airi/stage-ui-mmd/utils/mmd-loader'
import { disposeMMDObject } from '@proj-airi/stage-ui-mmd/utils/mmd-materials'
import { AmbientLight, Box3, DirectionalLight, GridHelper, NoToneMapping, PerspectiveCamera, Quaternion, Scene, SRGBColorSpace, Vector3, WebGLRenderer } from 'three'
import { OrbitControls } from 'three-stdlib'

import { followOffset, turnByYaw } from './follow'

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
  /** The PMX: its bones' grants say which bone a helper follows, and the rig inspector reads its physics rig. */
  pmx: PmxObject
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
    pmx: resolved.mmd.pmx,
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
  /** What the rig inspector draws over the model, if anything. The stage draws it and never disposes it. */
  overlay?: Object3D
  /** The element whose box the side is drawn into. */
  frame: HTMLElement
}

/** Where a followed side's camera looks, and her facing there in radians. */
export interface FollowAnchor {
  point: Readonly<Vec3>
  yaw: number
}

/**
 * Draws every side of a scene into one canvas with one camera. Each side is drawn into the box of its own element,
 * from the same orbit position relative to its own model's place on the floor, so the sides cannot differ in view and
 * a walking model stays in its box.
 *
 * While the stage follows a body part, the orbit is kept around the point each side follows instead, and it turns with
 * that side's facing: the same orbit shows each side's part from the same angle to her front.
 */
export class ReviewStage {
  private readonly renderer: WebGLRenderer
  private readonly camera = new PerspectiveCamera(LOOK.fovDegrees, 1, 0.1, 2000)
  private readonly controls: OrbitControls
  private sides: StageSide[] = []
  private readonly floor = new Vector3()
  /** The middle and the height of the first model at rest, which the view is reset to. */
  private readonly rest = { middle: 0, height: 20 }
  /** The part followed, the whole-body orbit to go back to, and each side's anchor, set by `setAnchors`. */
  private following: { part: FollowTarget, target: Vector3, position: Vector3, anchors: readonly FollowAnchor[] } | undefined
  private readonly look = new Vector3()
  private readonly orbit = new Vector3()
  private readonly orbitTurn = new Quaternion()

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
    this.following = undefined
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

  /**
   * Follows `part` up close on every side, at the points `setAnchors` gives, or goes back to the whole-body view the
   * judge had before the follow began when `part` is undefined.
   */
  follow(part: FollowTarget | undefined, anchors: readonly FollowAnchor[] = []): void {
    if (!part) {
      if (this.following) {
        const { target, position } = this.following
        this.following = undefined
        this.moveView(target.toArray(), position.toArray())
      }
      return
    }
    // The view to go back to is where a drag's glide stops, not a place it is passing through.
    this.settle()
    this.following = {
      part,
      target: this.following?.target ?? this.controls.target.clone(),
      position: this.following?.position ?? this.camera.position.clone(),
      anchors,
    }
    this.resetView()
  }

  /** Sets the point each side follows and her facing there, in the order of the sides. */
  setAnchors(anchors: readonly FollowAnchor[]): void {
    if (this.following)
      this.following.anchors = anchors
  }

  /** Puts the camera back in front of the model, with the whole model in view, or on the followed part's first view. */
  resetView(): void {
    if (this.following) {
      this.moveView([0, 0, 0], followOffset(this.following.part, this.rest.height, LOOK.fovDegrees))
      return
    }
    const distance = this.rest.height / MODEL_FILL / 2 / Math.tan(LOOK.fovDegrees * Math.PI / 360)
    this.moveView([0, this.rest.middle, 0], [0, this.rest.middle, distance])
  }

  /**
   * Puts the orbit's target and the camera at once. A drag leaves a glide that OrbitControls keeps across a direct
   * set of the camera, so the glide is spent first: it would carry the old view's motion into the new one.
   */
  private moveView(target: Readonly<Vec3>, position: Readonly<Vec3>): void {
    this.settle()
    this.controls.target.set(...target)
    this.camera.position.set(...position)
    this.controls.update()
  }

  /** Ends a drag's glide where it is. An update without damping takes the rest of the turn at once and clears it. */
  private settle(): void {
    const { controls } = this
    controls.enableDamping = false
    controls.update()
    controls.enableDamping = true
  }

  /**
   * Draws `overlay` in the side at `index` over its model, in world space, or nothing over it when undefined. A side
   * without an overlay draws what it drew before one was ever set.
   */
  setOverlay(index: number, overlay: Object3D | undefined): void {
    const side = this.sides[index]
    if (!side || side.overlay === overlay)
      return
    if (side.overlay)
      side.scene.remove(side.overlay)
    side.overlay = overlay
    if (overlay)
      side.scene.add(overlay)
  }

  /** Draws every side as its model is posed now. */
  render(): void {
    const { renderer, camera, canvas, floor, controls, look, orbit, orbitTurn } = this
    const bounds = canvas.getBoundingClientRect()
    if (canvas.width !== Math.round(bounds.width * renderer.getPixelRatio()) || canvas.height !== Math.round(bounds.height * renderer.getPixelRatio()))
      renderer.setSize(bounds.width, bounds.height, false)
    this.controls.update()
    orbitTurn.copy(camera.quaternion)
    for (const [index, side] of this.sides.entries()) {
      const box = side.frame.getBoundingClientRect()
      if (box.width <= 0 || box.height <= 0)
        continue
      // A viewport is measured from the canvas's bottom left corner.
      renderer.setViewport(box.left - bounds.left, bounds.bottom - box.bottom, box.width, box.height)
      renderer.setScissor(box.left - bounds.left, bounds.bottom - box.bottom, box.width, box.height)
      camera.aspect = box.width / box.height
      camera.updateProjectionMatrix()
      // The orbit is kept around the origin; each side sees it from where its own model stands, or, while following,
      // from the point it follows, turned with her facing.
      const anchor = this.following?.anchors[index]
      const { position } = side.model.mesh
      if (anchor)
        floor.set(...anchor.point)
      else
        floor.set(position.x, 0, position.z)
      const yaw = anchor?.yaw ?? 0
      // The grid follows in whole cells, so the floor reads as fixed while she walks over it.
      side.grid.position.set(Math.round(floor.x / GRID.cell) * GRID.cell, 0, Math.round(floor.z / GRID.cell) * GRID.cell)
      orbit.copy(camera.position)
      camera.position.fromArray(turnByYaw(orbit.toArray(), yaw)).add(floor)
      camera.lookAt(look.fromArray(turnByYaw(controls.target.toArray(), yaw)).add(floor))
      camera.updateMatrixWorld()
      renderer.render(side.scene, camera)
      camera.position.copy(orbit)
      camera.quaternion.copy(orbitTurn)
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
      if (side.overlay)
        side.scene.remove(side.overlay)
      side.scene.remove(side.model.mesh)
      side.model.dispose()
      side.grid.geometry.dispose()
      side.grid.material.dispose()
    }
    this.sides = []
  }
}
