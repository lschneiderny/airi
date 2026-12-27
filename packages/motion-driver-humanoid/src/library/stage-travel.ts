import type { MotionLibrary, Vec3 } from '@proj-airi/motion-library'

import type { LibraryStyle } from '../acting'
import type { LocomotionFrame } from '../locomotion'
import type { PlantedContacts } from './contact-meter'
import type { LibraryIntent, LibraryPerformerFrame } from './performer'
import type { FootPoints, LibraryRig, RigPose, RigSolveReport } from './rig'

import { LIBRARY_BONES, multiply, rotate, SMALL_TURN } from '@proj-airi/motion-library'

import { yawOf, yawQuat } from './math'
import { createLibraryPerformer, FACE_SETTLE_SECONDS, FACE_TOLERANCE } from './performer'
import { createRigSolver } from './rig'

export interface StageTravelOptions {
  library: MotionLibrary
  rig: LibraryRig
  seed: number
  /**
   * Where she stands at first: x in model units along library +X, her depth `z` off the ground line (0 when absent) and
   * her heading. Defaults to the origin, facing +Z.
   */
  start?: { x: number, z?: number, yaw: number }
  /** The model's optional style; the default is its calibration. */
  style?: LibraryStyle
}

/** What the stage asks of her travel this frame, in model units along library +X. */
export interface StageTravelRequest {
  /** The director's goal, or null to stop and rest. Ignored when the rig cannot walk. */
  goal: { x: number, urgency: number } | null
  /** The heading she turns to at rest without a goal; null keeps hers. */
  facing: number | null
  /** False while the host holds her: a wave plays without turning her to its target. Absent or true turns her. */
  turnToWave?: boolean
}

export interface StageTravelFrame {
  performer: LibraryPerformerFrame
  /**
   * The rig pose relative to the root: the hips and every rotation with the root's position and heading taken out. A
   * renderer writes it under a node it places at `root`, so the root carries her across the stage.
   */
  pose: RigPose
  report: RigSolveReport
  /** Her ground point and heading in model units and library axes. */
  root: { x: number, z: number, yaw: number }
  /** The director's locomotion mode for the playing entry: idle at rest, turning through a turn on the spot. */
  mode: LocomotionFrame['mode']
  /** Root speed over the frame, model units a second. */
  speed: number
}

/** How long past the settle she may take to turn to face before a host stops waiting for that turn, seconds. */
export const FACE_TURN_SECONDS = 2

/** Her depth off the ground line, in leg lengths, within which a stage goal lies at the depth she stands. */
const GOAL_DEPTH_BAND = 0.25
/** How far a stage goal leads her back toward the band per unit she walks along the line: tan 10°. */
const GOAL_DEPTH_RETURN = Math.tan((10 * Math.PI) / 180)

/**
 * The depth of a stage goal at `goalX` for her `root`, all in model units. The goal is a place on the stage's ground
 * line, not a depth: within `GOAL_DEPTH_BAND` of the line she walks to it at the depth she stands, so a turn faces the
 * goal along the line instead of cutting back across it toward a depth no one asked for. Turns on the spot each move her
 * off the line, though, and one way more than the other when she turns to the viewer between walks, so past the band the
 * goal leads her back toward it, by at most `GOAL_DEPTH_RETURN` of the way still to walk: a walk bends no more than 10°.
 */
export function stageGoalDepth(root: { x: number, z: number }, goalX: number, legLength: number): number {
  const over = Math.max(0, Math.abs(root.z) - GOAL_DEPTH_BAND * legLength)
  return root.z - Math.sign(root.z) * Math.min(over, GOAL_DEPTH_RETURN * Math.abs(goalX - root.x))
}

/**
 * Whether she rests short of `facing`, the heading her last goal asked for, and the performer is still to turn her to
 * it: it settles first, then turns, and a host waits at most `FACE_TURN_SECONDS` past the settle. `restSeconds` is how
 * long she has rested without a goal, which each turn step restarts, so the window bounds only the wait for her next
 * step, not a turn of several steps; angles are radians.
 */
export function facingTurnPending(yaw: number, facing: number | null, restSeconds: number): boolean {
  if (facing === null)
    return false
  const off = Math.abs(Math.atan2(Math.sin(yaw - facing), Math.cos(yaw - facing)))
  return off > FACE_TOLERANCE && restSeconds < FACE_SETTLE_SECONDS + FACE_TURN_SECONDS
}

/**
 * A renderer's measurement of her matched travel on its final skeleton, in its model units, for the stage diagnostics.
 * `mode` reads `turning` while she rests short of the facing she still turns to (`facingTurnPending`); `weight` is how
 * much of her pose the travel supplies; `feet` is this frame's contact (`createContactMeter`) and `skatePeak` the largest
 * per-frame `feet.skate` since the previous measurement was taken.
 */
export interface StageTravelMeasure {
  mode: LocomotionFrame['mode']
  root: { x: number, z: number, yaw: number }
  speed: number
  weight: number
  feet: PlantedContacts
  skatePeak: number
  /**
   * The performer's attention: whether it looks, whether it leads toward a new goal far round her, and its eye and head
   * yaw in degrees toward her left.
   */
  attention: { looking: boolean, leading: boolean, eyeYawDeg: number, headYawDeg: number } | null
}

function modeOf(entry: MotionLibrary['travel']['entries'][number] | undefined): LocomotionFrame['mode'] {
  if (!entry)
    return 'idle'
  switch (entry.role) {
    case 'start':
      return 'starting'
    case 'stop':
      return 'stopping'
    case 'step':
      return entry.turn.max > SMALL_TURN ? 'turning' : 'walking'
    default:
      return 'walking'
  }
}

/**
 * The library performer and its rig solver as a stage host plays them: goals and the facing at rest come in model units,
 * and the pose goes out relative to a root the host places, so the same travel drives a VRM scene node and an MMD stage
 * root. `place` puts her somewhere new, as after a drag, and drops the foot anchors.
 */
export function createStageTravel(options: StageTravelOptions) {
  const { library, rig } = options
  const legLength = rig.legLength
  const entries = new Map(library.travel.entries.map(entry => [entry.id, entry]))
  let seed = options.seed
  let style = options.style
  let performer = createLibraryPerformer({ library, seed, start: { x: (options.start?.x ?? 0) / legLength, z: (options.start?.z ?? 0) / legLength, yaw: options.start?.yaw ?? 0, restPhase: 0 }, style })
  let solver = createRigSolver(rig)
  let root = { x: options.start?.x ?? 0, z: options.start?.z ?? 0, yaw: options.start?.yaw ?? 0 }

  /** `z` is her depth off the ground line in model units, 0 by default. */
  function place(x: number, yaw: number, z = 0): void {
    // A new seed each time, so she does not replay the same rest after every drag.
    performer = createLibraryPerformer({ library, seed: ++seed, start: { x: x / legLength, z: z / legLength, yaw, restPhase: 0 }, style })
    solver = createRigSolver(rig)
    root = { x, z, yaw }
  }

  function step(dt: number, perform: Omit<LibraryIntent, 'goal' | 'facing' | 'turnToWave'>, request: StageTravelRequest): StageTravelFrame {
    // Her depth changes as she steps, so the goal is marked as one on a line: a new depth alone is no new goal to
    // redirect a stride for.
    const goal = request.goal && rig.travel.available ? { x: request.goal.x / legLength, z: stageGoalDepth(root, request.goal.x, legLength) / legLength, urgency: request.goal.urgency, line: true } : null
    const frame = performer.step(dt, { ...perform, goal, facing: request.facing, turnToWave: request.turnToWave })
    const solved = solver.solve(frame.pose, dt)
    const next = { x: frame.pose.root[0] * legLength, z: frame.pose.root[2] * legLength, yaw: yawOf(frame.pose.facing) }
    const speed = dt > 0 ? Math.hypot(next.x - root.x, next.z - root.z) / dt : 0
    root = next
    const unturn = yawQuat(-next.yaw)
    const offset: Vec3 = rotate(unturn, [solved.pose.hips[0] - next.x, 0, solved.pose.hips[2] - next.z])
    const rotations: RigPose['rotations'] = {}
    for (const bone of LIBRARY_BONES) {
      const rotation = solved.pose.rotations[bone]
      if (rotation)
        rotations[bone] = multiply(unturn, rotation)
    }
    return {
      performer: frame,
      pose: { hips: [offset[0], solved.pose.hips[1], offset[2]], rotations },
      report: solved.report,
      root: next,
      mode: modeOf(entries.get(frame.travel.id)),
      speed,
    }
  }

  /**
   * Plants her feet on `points` (model units, library axes) when the next step anchors them anew, as when she takes over
   * feet that already stand somewhere; see the rig solver's `plant`.
   */
  function plant(points: Partial<Record<'left' | 'right', FootPoints>>): void {
    solver.plant(points)
  }

  return {
    step,
    place,
    plant,
    setStyle(next: LibraryStyle): void {
      style = next
      performer.setStyle(next)
    },
    /** See the performer's `speechLead`. */
    speechLead(stresses: readonly { in: number, strength: number }[], allowance: number): number {
      return performer.speechLead(stresses, allowance)
    },
    /** See the performer's `cancelSpeech`. */
    cancelSpeech(): void {
      performer.cancelSpeech()
    },
    /** Her root as of the last frame. */
    get root() {
      return root
    },
    legLength,
  }
}

export type StageTravel = ReturnType<typeof createStageTravel>
