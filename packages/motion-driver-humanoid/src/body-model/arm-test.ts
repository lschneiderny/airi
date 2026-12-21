import type { Vec3 } from '../types'

/** Arm capsule radius as a share of its segment length. */
const ARM_RADIUS_RATIO = 0.12
/** The hand reaches this share of the forearm length beyond the wrist bone. */
const HAND_EXTENSION = 0.65
/** The upper-arm capsule starts this share of the way down the arm: the shoulder joint sits beside the chest volumes by construction. */
const SHOULDER_SKIP = 0.5
/** Points each capsule is tested at, evenly from its start to its end. */
export const ARM_TEST_SAMPLES = 5

/** One test capsule of an arm: a segment with a radius, in the space of the joint positions it was built from. */
export interface ArmTestCapsule {
  from: Vec3
  to: Vec3
  radius: number
}

function lerp(a: Readonly<Vec3>, b: Readonly<Vec3>, t: number): Vec3 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t }
}

function distance(a: Readonly<Vec3>, b: Readonly<Vec3>): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

/**
 * The two capsules the arm penetration test uses for one arm, from its shoulder, elbow and wrist joints: the lower half
 * of the upper arm (the shoulder joint sits inside the chest volumes) and the forearm extended through the hand. Every
 * renderer measures an arm with these, so MMD and VRM readings compare.
 */
export function armTestCapsules(upper: Readonly<Vec3>, elbow: Readonly<Vec3>, wrist: Readonly<Vec3>): [ArmTestCapsule, ArmTestCapsule] {
  const fingertip = lerp(elbow, wrist, 1 + HAND_EXTENSION)
  return [
    { from: lerp(upper, elbow, SHOULDER_SKIP), to: { x: elbow.x, y: elbow.y, z: elbow.z }, radius: ARM_RADIUS_RATIO * distance(upper, elbow) },
    { from: { x: elbow.x, y: elbow.y, z: elbow.z }, to: fingertip, radius: ARM_RADIUS_RATIO * distance(elbow, wrist) },
  ]
}

/** The points a capsule is tested at, `ARM_TEST_SAMPLES` from its start to its end, each with the capsule's radius. */
export function armTestSamples(capsules: readonly ArmTestCapsule[]): { point: Vec3, radius: number }[] {
  return capsules.flatMap(({ from, to, radius }) =>
    Array.from({ length: ARM_TEST_SAMPLES }, (_, index) => ({ point: lerp(from, to, index / (ARM_TEST_SAMPLES - 1)), radius })))
}
