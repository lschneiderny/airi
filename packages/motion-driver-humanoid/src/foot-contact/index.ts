import type { RigTraits, Vec3 } from '../types'

import { minJerk } from '../dynamics'

export type Foot = 'left' | 'right'

export interface FootAnchor {
  readonly position: Vec3
  /** Mesh-local yaw in radians. */
  readonly yaw: number
}

export interface LegGeometry {
  readonly hip: Vec3
  readonly knee: Vec3
  readonly ankle: Vec3
}

export interface FootSample extends FootAnchor {
  readonly clipFootTrackWeight: number
  readonly kneeAnimated: boolean
}

/** The share of its leg's length a standing foot may stand from its hip before the pelvis drops. */
export const STANDING_REACH_SHARE = 0.985

/**
 * The share of its leg's length a posed leg may stand from its hip before the pelvis drops. It keeps the leg out of the
 * span its IK cannot close, not at the standing reach's soft knee: in the generated stance after a drag, a leg at 0.994
 * to 0.997 lifted its heel up to 0.023 units (issue 472). Held to the standing reach instead, a long idle on the
 * generated body dropped her pelvis up to 0.086 units where her feet already met their targets; at this share, 0.038.
 */
export const POSED_REACH_SHARE = 0.99

export interface FootContactInput {
  /** Requested translation from the bind hips, in mesh-local model units. */
  readonly pelvisOffset: Vec3
  /** Last solved ankles, not this frame's unsolved pose. */
  readonly feet: Record<Foot, FootSample>
  readonly enabled: boolean
  readonly duck: number
  /**
   * The share of its leg's length an anchor may stand from its hip before the pelvis drops; `STANDING_REACH_SHARE` when
   * omitted. A gait that keeps its own reach passes its limit, so the pelvis drops only where the gait's own drop falls
   * short.
   */
  readonly reach?: number
  /**
   * Each leg as the frame poses it, mesh-local: the hip before the pelvis offset, and the ankle target its IK will be
   * given. The pelvis drops further where this leg stands past `POSED_REACH_SHARE`; it never drops less than the bind
   * hips and planted anchors ask, so a posed leg within that reach changes nothing, and a leg left out keeps the bind
   * check alone.
   */
  readonly reachFrom?: Partial<Record<Foot, PosedLeg>>
}

/** One leg as the frame poses it, mesh-local. */
export interface PosedLeg {
  readonly hip: Vec3
  /** The planted ankle target its IK is given at full contact. */
  readonly ankle: Vec3
  /**
   * Where the frame's clips put the ankle goal. At less than full contact the IK goal lies between the two, and the leg
   * needs the smaller of the drops for the planted target and for that goal: none for a planted place it does not go to,
   * and none for a clip's goal beyond the leg. Omitted, the planted target alone counts.
   */
  readonly clip?: Vec3
  /** The share of its length this leg may stand from its hip; `POSED_REACH_SHARE` when omitted. */
  readonly reach?: number
}

interface ContactState {
  anchor: FootAnchor
  c: number
  desired: number
  start: number
  elapsed: number
}

const sides = ['left', 'right'] as const

function distance(a: Vec3, b: Vec3) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

function blend(a: number, b: number, t: number) {
  return a + (b - a) * t
}

function blendAnchor(a: FootAnchor, b: FootAnchor, t: number): FootAnchor {
  return {
    position: {
      x: blend(a.position.x, b.position.x, t),
      y: blend(a.position.y, b.position.y, t),
      z: blend(a.position.z, b.position.z, t),
    },
    yaw: a.yaw + Math.atan2(Math.sin(b.yaw - a.yaw), Math.cos(b.yaw - a.yaw)) * t,
  }
}

/** Owns contact envelopes and planted anchors for one rig. Time is explicit seconds. */
class FootContact {
  private readonly contacts: Record<Foot, ContactState>
  private readonly lengths: Record<Foot, number>
  private drop = 0

  constructor(private readonly options: {
    readonly legs: Record<Foot, LegGeometry>
    readonly traits: Pick<RigTraits, 'footBaselineY' | 'kneeBendSign'>
  }) {
    const contact = (leg: LegGeometry): ContactState => ({
      anchor: { position: { ...leg.ankle }, yaw: 0 },
      c: 0,
      desired: 0,
      start: 0,
      elapsed: 0,
    })
    this.contacts = { left: contact(options.legs.left), right: contact(options.legs.right) }
    const length = (leg: LegGeometry) => distance(leg.hip, leg.knee) + distance(leg.knee, leg.ankle)
    this.lengths = { left: length(options.legs.left), right: length(options.legs.right) }
  }

  /** The most the pelvis may drop: 6% of the shorter leg. */
  private get maxDrop() {
    return 0.06 * Math.min(this.lengths.left, this.lengths.right)
  }

  /** Re-bases the planted anchors, for example after root motion or a gait hand-back. Contact weights are kept. */
  setAnchors(anchors: Record<Foot, FootAnchor>) {
    for (const side of sides)
      this.contacts[side].anchor = { position: { ...anchors[side].position }, yaw: anchors[side].yaw }
  }

  /**
   * Sets each contact weight to the weight `input` asks for at once. Call it instead of `step` while another writer
   * carries the feet: the weights do nothing then, and the feet come back with the weights the frame's clips and
   * switches ask for, however soon the other writer lets go.
   */
  settle(input: Pick<FootContactInput, 'feet' | 'enabled' | 'duck'>) {
    this.ease(input, Number.POSITIVE_INFINITY)
  }

  /** Eases each contact weight toward the weight `input` asks for over 0.3 seconds. */
  private ease(input: Pick<FootContactInput, 'feet' | 'enabled' | 'duck'>, dt: number) {
    for (const side of sides) {
      const state = this.contacts[side]
      const foot = input.feet[side]
      const desired = Number(input.enabled) * (1 - foot.clipFootTrackWeight) * input.duck
      if (desired > 0 && state.desired === 0 && state.c === 0) {
        state.anchor = {
          position: { ...foot.position, y: this.options.traits.footBaselineY },
          yaw: foot.yaw,
        }
      }
      if (desired !== state.desired) {
        state.start = state.c
        state.elapsed = 0
        state.desired = desired
      }
      state.elapsed = Math.min(0.3, state.elapsed + dt)
      const t = state.elapsed / 0.3
      state.c = blend(state.start, desired, t * t * (3 - 2 * t))
    }
  }

  /** The pelvis drop a posed leg needs to stand within `POSED_REACH_SHARE`, below 0 when it already does. */
  private posedShortfall(side: Foot, { hip, ankle, clip, reach = POSED_REACH_SHARE }: PosedLeg, x: number, y: number, z: number) {
    const { c } = this.contacts[side]
    const rMax = reach * this.lengths[side]
    const drop = (goal: Vec3) => {
      const rhoSquared = (hip.x + x - goal.x) ** 2 + (hip.z + z - goal.z) ** 2
      return hip.y + y - goal.y - Math.sqrt(Math.max(0, rMax ** 2 - rhoSquared))
    }
    const planted = drop(ankle)
    return clip && c < 1
      ? Math.min(planted, drop({ x: blend(clip.x, ankle.x, c), y: blend(clip.y, ankle.y, c), z: blend(clip.z, ankle.z, c) }))
      : planted
  }

  step(input: FootContactInput, dt: number) {
    this.ease(input, dt)

    const maxDrop = this.maxDrop
    const reach = input.reach ?? STANDING_REACH_SHARE
    const offset = input.pelvisOffset
    let lateralScale = 1
    // Intersect both legs' reachable horizontal disks at the maximum permitted drop.
    // Clamping only rho to rMax would still exceed reach when drop hits its cap.
    for (const side of sides) {
      if (this.contacts[side].c === 0 || this.lengths[side] === 0)
        continue
      const hip = this.options.legs[side].hip
      const ground = this.contacts[side].anchor.position
      const rMax = reach * this.lengths[side]
      const vertical = hip.y + offset.y - maxDrop - ground.y
      const dx = hip.x - ground.x
      const dz = hip.z - ground.z
      const a = offset.x ** 2 + offset.z ** 2
      const b = dx * offset.x + dz * offset.z
      const c = dx ** 2 + dz ** 2 + vertical ** 2 - rMax ** 2
      if (a > 0) {
        const upper = (-b + Math.sqrt(Math.max(0, b * b - a * c))) / a
        lateralScale = Math.min(lateralScale, Math.max(0, upper))
      }
    }
    const x = offset.x * lateralScale
    const z = offset.z * lateralScale
    let required = 0
    for (const side of sides) {
      if (this.contacts[side].c === 0 || this.lengths[side] === 0)
        continue
      const { hip } = this.options.legs[side]
      const ground = this.contacts[side].anchor.position
      const rMax = reach * this.lengths[side]
      const rhoSquared = (hip.x + x - ground.x) ** 2 + (hip.z + z - ground.z) ** 2
      required = Math.max(required, hip.y + offset.y - ground.y - Math.sqrt(Math.max(0, rMax ** 2 - rhoSquared)))
      // The posed leg only ever lowers the pelvis further: where it stands within its reach, the bind check decides.
      const posed = input.reachFrom?.[side]
      if (posed)
        required = Math.max(required, this.posedShortfall(side, posed, x, offset.y, z))
    }
    // Never smooth below the geometrically required drop; only recovery is eased.
    this.drop = Math.min(maxDrop, Math.max(required, this.drop * Math.exp(-dt / 0.3)))
    const output = (side: Foot) => {
      const state = this.contacts[side]
      return {
        anchor: { position: { ...state.anchor.position }, yaw: state.anchor.yaw },
        target: blendAnchor(input.feet[side], state.anchor, state.c),
        c: state.c,
        // three-mmd dist/index.js:2782 skips collinear CCD axes before knee limits.
        kneePreBend: input.feet[side].kneeAnimated ? 0 : this.options.traits.kneeBendSign * 4 * Math.PI / 180,
      }
    }
    return {
      pelvisOffset: { x, y: offset.y - this.drop, z },
      drop: this.drop,
      lateralScale,
      feet: { left: output('left'), right: output('right') },
    }
  }

  /**
   * Lowers the pelvis further for each planted leg as the frame finally poses it, after `step`: the hip as the frame
   * shows it, this step's drop included, and the ankle target its IK will be given. Where a leg stands past
   * `POSED_REACH_SHARE`, the drop `step` chose grows by what the farthest leg still needs, within the same cap, and the
   * next `step` eases it back like any drop. A writer that poses the hips after `step` moves them where `reachFrom`
   * cannot see (issue 513). Advances no time. Returns the drop it added.
   */
  reachPosed(legs: Partial<Record<Foot, PosedLeg>>): number {
    let need = 0
    for (const side of sides) {
      const leg = legs[side]
      if (leg && this.contacts[side].c > 0 && this.lengths[side] > 0)
        need = Math.max(need, this.posedShortfall(side, leg, 0, 0, 0))
    }
    const added = Math.min(need, this.maxDrop - this.drop)
    // Rounding in the posed hips can read a leg at its reach as 1e-15 past it; that is no shortfall.
    if (!(added > 1e-9))
      return 0
    this.drop += added
    return added
  }
}

/**
 * Bind hips must be reachable from the planted ankles within a 6% leg-length drop.
 * Offsets are sway translations, not arbitrary vertical teleports. Weights are [0, 1].
 */
export function createFootContact(options: ConstructorParameters<typeof FootContact>[0]) {
  return new FootContact(options)
}

export interface TurnStep {
  readonly foot: Foot
  /** Relative yaw about the supplied mesh-local pivot, in radians. */
  readonly yawDelta: number
  readonly duration: number
}

/**
 * Plan newly issued turn commands once, then sample each sequential arc in seconds.
 * Each arc lifts `swingHeight` model units at its midpoint; gait callers pass 0.03 * legLength.
 */
export function planFootSteps(turnSteps: readonly TurnStep[], anchors: Record<Foot, FootAnchor>, pivot: Vec3, swingHeight = 0.3) {
  const current = { ...anchors }
  return turnSteps.map((step) => {
    const start = current[step.foot]
    const dx = start.position.x - pivot.x
    const dz = start.position.z - pivot.z
    const cos = Math.cos(step.yawDelta)
    const sin = Math.sin(step.yawDelta)
    const end: FootAnchor = {
      position: { x: pivot.x + cos * dx + sin * dz, y: start.position.y, z: pivot.z - sin * dx + cos * dz },
      yaw: start.yaw + step.yawDelta,
    }
    current[step.foot] = end
    return {
      foot: step.foot,
      duration: step.duration,
      sample(elapsed: number): FootAnchor {
        const t = step.duration > 0 ? Math.max(0, Math.min(1, elapsed / step.duration)) : 1
        const target = blendAnchor(start, end, t)
        return {
          position: { ...target.position, y: target.position.y + (t > 0 && t < 1 ? swingHeight * Math.sin(Math.PI * t) : 0) },
          yaw: target.yaw,
        }
      },
    }
  })
}

/**
 * One foot's way from `start` to `end` over `duration` seconds, for a placed step (a re-plant): the foot travels by
 * minimum jerk, so it leaves and lands at rest, and lifts `swingHeight` model units on a squared sine that peaks a
 * little before mid-step, so it leaves the ground and meets it again without a vertical speed.
 */
export function planFootPlacement(start: FootAnchor, end: FootAnchor, duration: number, swingHeight: number) {
  return {
    duration,
    sample(elapsed: number): FootAnchor {
      const t = duration > 0 ? Math.max(0, Math.min(1, elapsed / duration)) : 1
      const target = blendAnchor(start, end, minJerk(t))
      const lift = t > 0 && t < 1 ? swingHeight * Math.sin(Math.PI * t ** 0.8) ** 2 : 0
      return { position: { ...target.position, y: target.position.y + lift }, yaw: target.yaw }
    },
  }
}
