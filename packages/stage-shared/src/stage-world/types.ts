import type { PlacementRect } from '../stage-placement'

/** A position or direction in model units, structurally equal to the humanoid `Vec3`. */
export interface Vec3 {
  x: number
  y: number
  z: number
}

/** Display work area in DIP, as reported by the main process. */
export interface WorkAreaSize {
  readonly width: number
  readonly height: number
}

export interface CameraCalibrationInput {
  readonly workArea: WorkAreaSize
  /** Measured model height from the sole plane (y = 0) to the crown, in world units. */
  readonly modelHeight: number
  /** On-screen character height in DIP. */
  readonly characterHeightDip: number
  /** Floor edge row in DIP from the top; the work-area height minus the toe margin. */
  readonly floorRowDip: number
  /** Space kept above the character when clamping an over-tall character, in DIP. Default 0. */
  readonly topMarginDip?: number
  /** Camera distance in model heights. Default 5. */
  readonly distanceInModelHeights?: number
  /** Eye height in model heights; null selects the symmetric frustum. Default 0.5. */
  readonly eyeHeightInModelHeights?: number | null
  /**
   * World x of the work area's left edge, in model units. Default 0. A row of displays gives each display its own
   * origin on one shared x axis, so a root x keeps its meaning when the camera moves to another display.
   */
  readonly originX?: number
}

export interface CameraCalibration {
  /** World units per DIP at any depth: the camera is orthographic. */
  readonly unitsPerDip: number
  /** World x of the work area's left edge: DIP column 0 at any depth. */
  readonly originX: number
  /** The viewer's eye: the camera sits here, and her gaze at the camera or the cursor aims from it (`dipToPlane`). */
  readonly position: Vec3
  /** The floor edge row in DIP that the y = 0 line projects to at any depth. */
  readonly floorRowDip: number
  /**
   * The orthographic frustum in model units relative to the eye. Look direction is -Z and up is +Y; there is no pitch.
   */
  readonly frustum: {
    readonly left: number
    readonly right: number
    readonly bottom: number
    readonly top: number
    readonly near: number
    readonly far: number
  }
  /** Width over height, in DIP. */
  readonly aspect: number
  /** The viewer's vertical field of view in radians: the work area's height on z = 0 seen from the eye. */
  readonly verticalFov: number
}

/**
 * What the desktop stage host reads of a loaded model, in model units: her height from the sole plane to the crown, how
 * far below her root her soles rest, her half width about the root (`stageHalfWidth`), which insets the ground line, and
 * how far below that baseline her drawn soles may reach (`soleReserve`, 0 when the baseline is her soles), which raises
 * the floor row.
 */
export interface StageModelMeasure {
  height: number
  footBaselineY: number
  halfWidth: number
  soleReserve: number
}

/** Reachable root x range on the ground line, inset by the model's half width, in model units. */
export interface GroundLine {
  readonly minX: number
  readonly maxX: number
}

export interface WorldFrame {
  readonly workArea: WorkAreaSize
  readonly calibration: CameraCalibration
  readonly ground: GroundLine
}

/** Where the character rests, as a DIP column in the work area. */
export interface StageHome {
  readonly xDip: number
  readonly chatSide: 'left' | 'right'
}

export interface StageDisplay {
  readonly id: number
  readonly bounds: PlacementRect
  readonly workArea: PlacementRect
  readonly scaleFactor: number
}
