import type { Foot, LegGeometry } from '@proj-airi/motion-driver-humanoid/foot-contact'
import type { FootGeometry, LocomotionFrame, LocomotionInput } from '@proj-airi/motion-driver-humanoid/locomotion'
import type { BodyLocomotionIntent, RigTraits } from '@proj-airi/motion-driver-humanoid/types'

import { createLocomotion } from '@proj-airi/motion-driver-humanoid/locomotion'
import { BODY_TICK } from '@proj-airi/motion-driver-humanoid/performance'
import { WALK_URGENCY } from '@proj-airi/motion-driver-humanoid/types'

/** The director's goal, including the optional corrective sidestep. */
export type MMDLocomotionGoal = Pick<BodyLocomotionIntent, 'goalX' | 'urgency' | 'arriveFacing' | 'reason' | 'step'>

/**
 * Moves the model root: x along the ground line, `z` off it in depth, and yaw. Only library travel changes her depth,
 * as its turns leave her; the generated gait walks at the depth she stands, and the host puts her back on the line
 * (z = 0) when it places her. Per-frame root motion never requests a physics reset, so hair and skirts feel the travel;
 * only user transform edits and teleports reset physics. `setPose` leaves the world matrices of the model and every bone
 * up to date, so the pose stages after it read this frame's root.
 */
export interface MMDBodyRoot {
  setPose: (x: number, yaw: number, z: number) => void
}

/** Runs one character's gait one fixed tick at a time; `MMDBodyClock` decides how many ticks a display frame holds. */
export class MMDLocomotion {
  private readonly gait
  private current: LocomotionFrame

  /** `foot` is the rig's roll geometry (`MMDFootContact.rollGeometry`); without it the feet stay flat. */
  constructor(legs: Record<Foot, LegGeometry>, traits: Pick<RigTraits, 'legLength' | 'footBaselineY'>, seed: number, foot: Record<Foot, FootGeometry> | null = null) {
    const anchor = (leg: LegGeometry) => ({ position: { x: leg.ankle.x, y: traits.footBaselineY, z: leg.ankle.z }, yaw: 0 })
    this.gait = createLocomotion({
      traits: {
        legLength: traits.legLength,
        footBaselineY: traits.footBaselineY,
        hipToAnkleY: (legs.left.hip.y - legs.left.ankle.y + legs.right.hip.y - legs.right.ankle.y) / 2,
        bindAnkles: { left: { ...legs.left.ankle }, right: { ...legs.right.ankle } },
        bindHips: { left: { ...legs.left.hip }, right: { ...legs.right.hip } },
        ...foot ? { foot } : {},
      },
      seed,
    })
    this.current = this.gait.step({
      now: 0,
      goalX: null,
      urgency: WALK_URGENCY,
      arriveFacing: 0,
      enabled: false,
      idleSupport: 0,
      plantedFeet: { left: anchor(legs.left), right: anchor(legs.right) },
    }, 0)
  }

  /** Ticks on which the reach leash shortened root travel. Zero in normal driving. */
  get leashClamps() {
    return this.gait.leashClamps
  }

  get frame(): LocomotionFrame {
    return this.current
  }

  tick(input: LocomotionInput): LocomotionFrame {
    this.current = this.gait.step(input, BODY_TICK)
    return this.current
  }

  /** Puts the root at `x` and depth `z` with both feet re-planted beside it; the frame is refreshed at once, so the next one cannot undo it. */
  rebase(x: number, z: number, yaw: number, now: number): void {
    this.gait.rebase({ x, yaw, z })
    const feet = this.current.feet
    this.current = this.gait.step({
      now,
      goalX: null,
      urgency: WALK_URGENCY,
      arriveFacing: yaw,
      enabled: true,
      idleSupport: 0,
      plantedFeet: { left: feet.left.target, right: feet.right.target },
    }, 0)
  }
}
