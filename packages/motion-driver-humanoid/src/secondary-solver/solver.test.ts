import type { RigSketch, RootPose } from './solver.test-fixtures'

import { describe, expect, it } from 'vitest'

import { COLLIDER_BOX, COLLIDER_CAPSULE, COLLIDER_SPHERE } from './contracts'
import { applyHang, massBelow } from './hang'
import { SECONDARY_MAX_SUBSTEPS, SECONDARY_SUBSTEP, SecondarySolver } from './solver'
import { bendDegrees, buildRig, chainSketch, directionDifferenceDegrees, placeRig } from './solver.test-fixtures'

const STILL: RootPose = { turn: 0, move: [0, 0, 0] }

/** Three chains of three bones hanging from placed roots one unit apart, tied sideways at every row. */
function latticeSketch(): RigSketch {
  const particles: RigSketch['particles'] = []
  const segments: RigSketch['segments'] = []
  const index = (column: number, row: number): number => column * 4 + row
  for (let column = 0; column < 3; column++) {
    for (let row = 0; row < 4; row++)
      particles.push({ at: [column - 1, -row, 0], mass: row === 0 ? 0 : 1 })
    for (let row = 0; row < 3; row++)
      segments.push({ from: index(column, row), to: index(column, row + 1), parent: row === 0 ? -1 : segments.length - 1, limitDegrees: 40 })
  }
  const links: NonNullable<RigSketch['links']> = []
  for (let column = 0; column < 2; column++) {
    for (let row = 1; row < 4; row++)
      links.push({ a: index(column, row), b: index(column + 1, row), slack: 0.05, compliance: 0.001 })
  }
  return { particles, segments, links }
}

/** The lattice with collision samples at every bone's middle and end and every link's middle, all touching collider 0. */
function latticeWithCapsule(): RigSketch {
  const sketch = latticeSketch()
  const samples: NonNullable<RigSketch['samples']> = [
    ...sketch.segments.flatMap(segment => [0.5, 1].map(t => ({ a: segment.from, b: segment.to, t, radius: 0.1, colliders: [0] }))),
    ...sketch.links!.map(link => ({ a: link.a, b: link.b, t: 0.5, radius: 0.1, colliders: [0] })),
  ]
  // An upright capsule aimed at the middle of the quad between columns 1 and 2 and rows 1 and 2, clear of every particle.
  return { ...sketch, samples, colliders: [{ kind: COLLIDER_CAPSULE, radius: 0.4 }] }
}

type Vec3 = readonly [number, number, number]

/**
 * Two chains of three bones, 0.5 long, from placed roots at `rootA` and `rootB` along `directionA` and `directionB`,
 * with collision samples of radius 0.1 at every bone's middle and end. Chain A's particles are 0 to 3, chain B's 4 to 7.
 * The chains are in different joint groups unless `oneGroup`.
 */
function twoChains(rootA: Vec3, directionA: Vec3, rootB: Vec3, directionB: Vec3, oneGroup = false): RigSketch {
  const particles: RigSketch['particles'] = []
  const segments: RigSketch['segments'] = []
  const samples: NonNullable<RigSketch['samples']> = []
  ;[[rootA, directionA], [rootB, directionB]].forEach(([root, direction], chain) => {
    const first = particles.length
    for (let i = 0; i < 4; i++)
      particles.push({ at: [root[0] + direction[0] * 0.5 * i, root[1] + direction[1] * 0.5 * i, root[2] + direction[2] * 0.5 * i], mass: i === 0 ? 0 : 1 })
    for (let i = 0; i < 3; i++) {
      segments.push({ from: first + i, to: first + i + 1, parent: i === 0 ? -1 : segments.length - 1 })
      for (const t of [0.5, 1])
        samples.push({ a: first + i, b: first + i + 1, t, radius: 0.1, colliders: [], group: oneGroup ? 0 : chain })
    }
  })
  return { particles, segments, samples }
}

/** Writes the base positions of `twoChains`: each chain's rest positions moved by its own offset. */
function placeChains(solver: SecondarySolver, rest: Float64Array, offsetA: Vec3, offsetB: Vec3): void {
  for (let i = 0; i < 8; i++) {
    const offset = i < 4 ? offsetA : offsetB
    for (let axis = 0; axis < 3; axis++)
      solver.basePosition[i * 3 + axis] = rest[i * 3 + axis] + offset[axis]
  }
}

/** The smallest distance between a sample of chain A and a sample of chain B, less both radii. */
function chainClearance(solver: SecondarySolver): number {
  const { samples } = solver.rig
  const p = solver.position
  const centre = (s: number) => [0, 1, 2].map(axis => p[samples.a[s] * 3 + axis] + (p[samples.b[s] * 3 + axis] - p[samples.a[s] * 3 + axis]) * samples.t[s])
  let closest = Infinity
  for (let i = 0; i < 6; i++) {
    for (let j = 6; j < 12; j++) {
      const [x, y, z] = centre(i)
      const [u, v, w] = centre(j)
      closest = Math.min(closest, Math.hypot(x - u, y - v, z - w) - samples.radius[i] - samples.radius[j])
    }
  }
  return closest
}

/** Chain A hangs still; chain B, held level across A's line, sweeps through it from behind in one second. */
function crossChains(oneGroup = false): { solver: SecondarySolver, worst: number } {
  const { rig, rest } = buildRig(twoChains([0, 0, 0], [0, -1, 0], [-1, -0.75, -1], [1, 0, 0], oneGroup))
  applyHang(rig, new Float64Array(rig.segments.restoreCompliance), 8)
  const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
  let worst = Infinity
  for (let frame = 1; frame <= 120; frame++) {
    placeChains(solver, rest, [0, 0, 0], [0, 0, Math.min(frame / 60, 1) * 2])
    solver.step(1 / 60)
    worst = Math.min(worst, chainClearance(solver))
  }
  return { solver, worst }
}

function withHang(sketch: RigSketch, degrees = 8): { solver: SecondarySolver, rest: Float64Array } {
  const { rig, rest } = buildRig(sketch)
  applyHang(rig, new Float64Array(rig.segments.restoreCompliance), degrees)
  return { solver: new SecondarySolver(rig), rest }
}

/** Steps a held pose for `seconds` at `hz`. */
function hold(solver: SecondarySolver, rest: Float64Array, seconds: number, hz = 60, pose = STILL): void {
  for (let frame = 0; frame < Math.round(seconds * hz); frame++) {
    placeRig(solver, rest, pose)
    solver.step(1 / hz)
  }
}

/** A sway and a sidestep of the root for two seconds, eased in and out, then still. */
function sway(t: number): RootPose {
  if (t >= 2)
    return STILL
  const envelope = Math.sin(Math.PI * t / 2) ** 2
  return { turn: 0.5 * envelope * Math.sin(3 * t), move: [2 * envelope * Math.sin(4 * t), 0.5 * envelope * Math.sin(5 * t), 0] }
}

/** The capsule's distance from a sample, less both radii: negative inside. */
function clearance(solver: SecondarySolver, sample: number): number {
  const { samples } = solver.rig
  const p = solver.position
  const a = samples.a[sample] * 3
  const b = samples.b[sample] * 3
  const t = samples.t[sample]
  const point = [0, 1, 2].map(axis => p[a + axis] + (p[b + axis] - p[a + axis]) * t)
  const top = [solver.colliderA[0], solver.colliderA[1], solver.colliderA[2]]
  const bottom = [solver.colliderB[0], solver.colliderB[1], solver.colliderB[2]]
  const axis = bottom.map((value, i) => value - top[i])
  const u = Math.min(Math.max(point.reduce((sum, value, i) => sum + (value - top[i]) * axis[i], 0) / axis.reduce((sum, value) => sum + value * value, 0), 0), 1)
  const distance = Math.hypot(...point.map((value, i) => value - (top[i] + axis[i] * u)))
  return distance - solver.rig.colliders.radius[0] - samples.radius[sample]
}

/** The largest angle between one segment's directions in any two of the solvers. */
function largestDifference(solvers: SecondarySolver[]): number {
  let largest = 0
  for (let one = 0; one < solvers.length; one++) {
    for (let other = one + 1; other < solvers.length; other++) {
      for (let segment = 0; segment < solvers[0].rig.segments.count; segment++)
        largest = Math.max(largest, directionDifferenceDegrees(solvers[one], solvers[other], segment))
    }
  }
  return largest
}

function placeCapsule(solver: SecondarySolver, z: number): void {
  solver.colliderA.set([0.5, -1.2, z])
  solver.colliderB.set([0.5, -1.8, z])
}

describe('secondarySolver', () => {
  it('holds a pendulum at its limit and swings it with the bone', () => {
    const { rig, rest } = buildRig(chainSketch(1, [1, 0, 0], { limitDegrees: 20 }))
    const solver = new SecondarySolver(rig)
    hold(solver, rest, 3)

    // The limit is soft by design: it gives a little past 20 degrees under the bone's own weight.
    expect(bendDegrees(solver, 0)).toBeGreaterThan(19.5)
    expect(bendDegrees(solver, 0)).toBeLessThan(21)
    // The swing turns the bone's rest direction onto its simulated one.
    const [x, y, z, w] = solver.swing
    const turned = [1 - 2 * (y * y + z * z), 2 * (x * y + z * w), 2 * (x * z - y * w)]
    const tip = solver.position.slice(3, 6)
    expect(turned[0]).toBeCloseTo(tip[0], 6)
    expect(turned[1]).toBeCloseTo(tip[1], 6)
    expect(turned[2]).toBeCloseTo(tip[2], 6)
  })

  it('carries a fully damped, locked bone with its root as the root walks', () => {
    // Damping 1 takes all of the bone's own velocity each substep; it must still move with the skeleton that carries it.
    const sketch = chainSketch(1, [0, -1, 0], { limitDegrees: 0 })
    sketch.particles[1].damping = 1
    const { rig, rest } = buildRig(sketch)
    const solver = new SecondarySolver(rig)
    let largest = 0
    for (let frame = 0; frame < 60; frame++) {
      placeRig(solver, rest, { turn: 0, move: [10 * frame / 60, 0, 0] })
      solver.step(1 / 60)
      largest = Math.max(largest, bendDegrees(solver, 0))
    }

    expect(largest).toBeLessThan(1)
  })

  it('holds a free pendulum at its hang angle', () => {
    const { solver, rest } = withHang(chainSketch(1, [1, 0, 0]), 8)
    hold(solver, rest, 3)

    expect(bendDegrees(solver, 0)).toBeGreaterThan(7)
    expect(bendDegrees(solver, 0)).toBeLessThan(9)
  })

  it('keeps a swinging chain at its length', () => {
    const { rig, rest } = buildRig(chainSketch(6, [1, 0, 0], { length: 0.5 }))
    const solver = new SecondarySolver(rig)
    let stretch = 0
    for (let frame = 0; frame < 180; frame++) {
      placeRig(solver, rest, STILL)
      solver.step(1 / 60)
      stretch = Math.max(stretch, solver.boneStretch())
    }

    expect(stretch).toBeLessThan(0.01)
  })

  it('keeps a chain at its length under a fast pull', () => {
    const { solver, rest } = withHang(chainSketch(6, [0, -1, 0], { length: 0.5 }))
    hold(solver, rest, 1)
    let stretch = 0
    // The root is yanked sideways at 40 units a second for a quarter second, then stops dead.
    for (let frame = 1; frame <= 60; frame++) {
      placeRig(solver, rest, { turn: 0, move: [Math.min(frame / 60, 0.25) * 40, 0, 0] })
      solver.step(1 / 60)
      stretch = Math.max(stretch, solver.boneStretch())
    }

    expect(stretch).toBeLessThan(0.05)
  })

  it('keeps a capsule out of a lattice, between its particles too', () => {
    const { solver, rest } = withHang(latticeWithCapsule())
    placeCapsule(solver, -2)
    hold(solver, rest, 1)
    let worst = Infinity
    // The capsule pushes through the middle of a quad at three units a second and stays there.
    for (let frame = 1; frame <= 120; frame++) {
      placeCapsule(solver, -2 + Math.min(frame / 60, 1) * 3)
      placeRig(solver, rest, STILL)
      solver.step(1 / 60)
      for (let sample = 0; sample < solver.rig.samples.count; sample++)
        worst = Math.min(worst, clearance(solver, sample))
    }

    // The length pass's give-back carries the lattice 0.021 back into the capsule once it stops. Bullet's piercing
    // measure counts a body only past 0.05. Keeping the give-back out of the collider set Ellen's skirt jittering.
    expect(worst).toBeGreaterThan(-0.025)
  })

  it('meets a capsule that ends the update past the search margin from where it began', () => {
    const { solver, rest } = withHang(latticeWithCapsule())
    placeCapsule(solver, -0.6)
    hold(solver, rest, 1)
    // 3.4 units in one update: at the end the capsule is out of reach of every sample, but it passed through them.
    placeCapsule(solver, 2.8)
    placeRig(solver, rest, STILL)
    solver.step(1 / 30)
    let pushed = 0
    for (let i = 2; i < solver.position.length; i += 3)
      pushed = Math.max(pushed, solver.position[i] - solver.basePosition[i])

    expect(pushed).toBeGreaterThan(0.1)
  })

  it('pushes a body that hangs off its bone\'s line, which the bone carries rigidly, and turns the bone with it', () => {
    // A bone hanging from a placed head, its body 0.6 to the side of its middle. A sphere comes in from the side and
    // stops 0.5 short of the bone's line: it reaches the body and never the line.
    const turned = (carried: boolean): number => {
      const { rig, rest } = buildRig({
        particles: [{ at: [0, 0, 0], mass: 0 }, { at: [0, -1, 0], mass: 1 }],
        segments: [{ from: 0, to: 1, parent: -1 }],
        samples: [
          { a: 0, b: 1, t: 0.5, radius: 0.1, colliders: [0] },
          { a: 0, b: 1, t: 0.5, radius: 0.1, colliders: [0], ...carried ? { carrier: 0, at: [0.6, -0.5, 0] as Vec3 } : {} },
        ],
        colliders: [{ kind: COLLIDER_SPHERE, radius: 0.3 }],
      })
      const solver = new SecondarySolver(rig, { gravity: [0, -98, 0] })
      solver.sampleBase.set([0, -0.5, 0, 0.6, -0.5, 0])
      for (let frame = 0; frame < 120; frame++) {
        solver.colliderA.set([3 - Math.min(frame / 60, 1) * 2.2, -0.5, 0])
        placeRig(solver, rest, STILL)
        solver.step(1 / 60)
      }
      return bendDegrees(solver, 0)
    }

    // The sphere turns the bone by its body; with the body on the bone's line, it touches nothing.
    expect(turned(true)).toBeGreaterThan(15)
    expect(turned(false)).toBeLessThan(0.01)
  })

  it('carries a body with its bone when a link turns the bone within the substep', () => {
    // A bone from a pinned head up to (0, 1, 0), its body 0.3 out of plane, and a hard link from its end to a placed
    // particle 1 above. In one substep the placed particle jumps to (2, 0, 0) and the link turns the bone toward +X. A
    // sphere waits 0.15 into where the turned bone carries the body, and nowhere near where the body was.
    const { rig, rest } = buildRig({
      particles: [{ at: [0, 0, 0], mass: 0 }, { at: [0, 1, 0], mass: 1 }, { at: [0, 2, 0], mass: 0 }],
      segments: [{ from: 0, to: 1, parent: -1 }],
      links: [{ a: 1, b: 2 }],
      samples: [{ a: 0, b: 1, t: 0.5, radius: 0.1, colliders: [0], carrier: 0, at: [0, 0.5, 0.3] }],
      colliders: [{ kind: COLLIDER_SPHERE, radius: 0.2 }],
    })
    const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
    solver.colliderA.set([0.5, 0, 0.45])
    solver.basePosition.set(rest)
    solver.sampleBase.set([0, 0.5, 0.3])
    solver.reset()
    solver.basePosition.set([2, 0, 0], 6)

    solver.step(SECONDARY_SUBSTEP)

    expect(solver.position[3]).toBeGreaterThan(0.5)
    expect(solver.position[5]).toBeLessThan(-0.05)
  })

  // A sheet's sample leaves a collider by half its radius a substep; fully damped, it stops where the pushes end.
  const settle = (solver: SecondarySolver) => {
    for (let k = 0; k < 10; k++)
      solver.step(SECONDARY_SUBSTEP)
  }

  it('moves a sheet\'s sample out of a collider by at most half its radius a substep, and a chain\'s at once', () => {
    // A free particle 0.2 above a capsule's axis, inside its 0.3 radius plus the sample's 0.1: 0.2 to go.
    const moved = (onSheet: boolean): number => {
      const { rig, rest } = buildRig({
        particles: [{ at: [0, -1, 0], mass: 1 }, { at: [-1, -1, 0], mass: 0 }, { at: [1, -1, 0], mass: 0 }, { at: [-1, 0, 0], mass: 0 }],
        segments: [{ from: 3, to: 1, parent: -1 }],
        bends: onSheet ? [{ a: 1, b: 0, c: 2, segment: 0, low: -1e9, high: 1e9 }] : [],
        samples: [{ a: 0, b: 0, t: 0, radius: 0.1, colliders: [0] }],
        colliders: [{ kind: COLLIDER_CAPSULE, radius: 0.3 }],
      })
      const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
      solver.colliderA.set([-2, -1.2, 0])
      solver.colliderB.set([2, -1.2, 0])
      solver.basePosition.set(rest)
      solver.reset()
      solver.step(SECONDARY_SUBSTEP)
      return solver.position[1] - rest[1]
    }

    expect(moved(true)).toBeCloseTo(0.05, 9)
    expect(moved(false)).toBeCloseTo(0.2, 9)
  })

  it('keeps a sheet\'s sample ahead of a capsule that sweeps into it faster than half its radius a substep', () => {
    // The capsule starts touching the sample from below and rises 0.22 a substep, past the sample's start by the third.
    const { rig, rest } = buildRig({
      particles: [{ at: [0, -1, 0], mass: 1 }, { at: [-1, -1, 0], mass: 0 }, { at: [1, -1, 0], mass: 0 }, { at: [-1, 0, 0], mass: 0 }],
      segments: [{ from: 3, to: 1, parent: -1 }],
      bends: [{ a: 1, b: 0, c: 2, segment: 0, low: -1e9, high: 1e9 }],
      samples: [{ a: 0, b: 0, t: 0, radius: 0.1, colliders: [0] }],
      colliders: [{ kind: COLLIDER_CAPSULE, radius: 0.3 }],
    })
    const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
    const sweep = (y: number) => {
      solver.colliderA.set([-2, y, 0])
      solver.colliderB.set([2, y, 0])
    }
    sweep(-1.4)
    solver.basePosition.set(rest)
    solver.reset()
    let axis = -1.4
    for (let k = 0; k < 6; k++) {
      axis += 0.22
      sweep(axis)
      solver.step(SECONDARY_SUBSTEP)
    }

    expect(solver.position[1]).toBeGreaterThan(axis)
  })

  it('lifts a sheet\'s sample over a capsule that slides under it', () => {
    // The capsule's axis starts just touching the sample from the side, 0.02 below it, and slides under and past it.
    const { rig, rest } = buildRig({
      particles: [{ at: [0, -1, 0], mass: 1, damping: 1 }, { at: [-1, -1, 0], mass: 0 }, { at: [1, -1, 0], mass: 0 }, { at: [-1, 0, 0], mass: 0 }],
      segments: [{ from: 3, to: 1, parent: -1 }],
      bends: [{ a: 1, b: 0, c: 2, segment: 0, low: -1e9, high: 1e9 }],
      samples: [{ a: 0, b: 0, t: 0, radius: 0.1, colliders: [0] }],
      colliders: [{ kind: COLLIDER_CAPSULE, radius: 0.3 }],
    })
    const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
    const slide = (z: number) => {
      solver.colliderA.set([-2, -1.02, z])
      solver.colliderB.set([2, -1.02, z])
    }
    slide(Math.sqrt(0.4 ** 2 - 0.02 ** 2))
    solver.basePosition.set(rest)
    solver.reset()
    for (const z of [0, -0.1]) {
      slide(z)
      solver.step(SECONDARY_SUBSTEP)
    }

    expect(solver.position[1] + 1.02).toBeGreaterThan(0.3)
  })

  it('keeps a sheet\'s sample on the side of a box that turns into it', () => {
    // A thin box along X turning 6 degrees a substep about its centre: its face at x = 1.5 rises 0.16 a substep.
    const { rig, rest } = buildRig({
      particles: [{ at: [1.5, 0.2, 0], mass: 1, damping: 1 }, { at: [1, 0.2, 0], mass: 0 }, { at: [2, 0.2, 0], mass: 0 }, { at: [1, 1, 0], mass: 0 }],
      segments: [{ from: 3, to: 1, parent: -1 }],
      bends: [{ a: 1, b: 0, c: 2, segment: 0, low: -1e9, high: 1e9 }],
      samples: [{ a: 0, b: 0, t: 0, radius: 0.1, colliders: [0] }],
      colliders: [{ kind: COLLIDER_BOX, halfExtents: [2, 0.1, 0.1] }],
    })
    const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
    solver.basePosition.set(rest)
    solver.reset()
    let angle = 0
    for (let k = 0; k < 5; k++) {
      angle += Math.PI / 30
      solver.colliderQuaternion.set([0, 0, Math.sin(angle / 2), Math.cos(angle / 2)])
      solver.step(SECONDARY_SUBSTEP)
    }

    // Above the box's top face, measured along its turned Y axis.
    expect(-solver.position[0] * Math.sin(angle) + solver.position[1] * Math.cos(angle)).toBeGreaterThan(0.1)
  })

  it('keeps a sheet\'s level push ahead of a capsule it hangs from as the capsule rises into it', () => {
    // The capsule starts touching the sample from below and to its back, and rises 0.16 a substep past it.
    const { rig, rest } = buildRig({
      particles: [{ at: [0, -1, 0.2], mass: 1, damping: 1 }, { at: [-1, -1, 0.2], mass: 0 }, { at: [1, -1, 0.2], mass: 0 }, { at: [-1, 0, 0.2], mass: 0 }],
      segments: [{ from: 3, to: 1, parent: -1 }],
      bends: [{ a: 1, b: 0, c: 2, segment: 0, low: -1e9, high: 1e9 }],
      samples: [{ a: 0, b: 0, t: 0, radius: 0.1, colliders: [0], hangsFrom: true }],
      colliders: [{ kind: COLLIDER_CAPSULE, radius: 0.3 }],
    })
    const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
    let axis = -1 - Math.sqrt(0.4 ** 2 - 0.2 ** 2)
    const rise = () => {
      solver.colliderA.set([-2, axis, 0])
      solver.colliderB.set([2, axis, 0])
    }
    rise()
    solver.basePosition.set(rest)
    solver.reset()
    let deepest = 0
    for (let k = 0; k < 6; k++) {
      axis += 0.16
      rise()
      solver.step(SECONDARY_SUBSTEP)
      deepest = Math.max(deepest, 0.4 - Math.hypot(solver.position[1] - axis, solver.position[2]))
    }

    // Each substep leaves at most the half radius the cap holds back.
    expect(deepest).toBeLessThanOrEqual(0.05 + 1e-9)
  })

  it('pushes a sheet\'s sample out level from a round collider on the bone its chain hangs from, and up from any other', () => {
    // A free particle 0.2 above the axis of a capsule lying along X and 0.1 in front of it, inside its 0.3 radius plus
    // the sample's 0.1. On a sheet it is the middle of a row between two placed particles, under a bend that never
    // acts. It is on no bone, so only the push moves it.
    const pushed = (hangsFrom: boolean, onSheet: boolean): number[] => {
      const { rig, rest } = buildRig({
        particles: [{ at: [0, -1, 0.1], mass: 1, damping: 1 }, { at: [-1, -1, 0.1], mass: 0 }, { at: [1, -1, 0.1], mass: 0 }, { at: [-1, 0, 0.1], mass: 0 }],
        segments: [{ from: 3, to: 1, parent: -1 }],
        bends: onSheet ? [{ a: 1, b: 0, c: 2, segment: 0, low: -1e9, high: 1e9 }] : [],
        samples: [{ a: 0, b: 0, t: 0, radius: 0.1, colliders: [0], hangsFrom }],
        colliders: [{ kind: COLLIDER_CAPSULE, radius: 0.3 }],
      })
      const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
      solver.colliderA.set([-2, -1.2, 0])
      solver.colliderB.set([2, -1.2, 0])
      solver.basePosition.set(rest)
      solver.reset()
      settle(solver)
      return [solver.position[1] - rest[1], solver.position[2] - rest[2]]
    }

    // Level, as far as the surface is at its height: to the square root of 0.4² - 0.2², 0.346 in front of the axis.
    const [levelUp, levelOut] = pushed(true, true)
    expect(levelUp).toBeCloseTo(0, 9)
    expect(levelOut).toBeCloseTo(Math.sqrt(0.4 ** 2 - 0.2 ** 2) - 0.1, 9)
    // Along the nearest surface, mostly up: from a collider its chain does not hang from, or off a sheet, as hair.
    const offset = Math.hypot(0.2, 0.1)
    for (const [up, out] of [pushed(false, true), pushed(true, false)]) {
      expect(up).toBeCloseTo(0.2 / offset * (0.4 - offset), 9)
      expect(out).toBeCloseTo(0.1 / offset * (0.4 - offset), 9)
    }
  })

  it('pushes a ring\'s sample along its sheet\'s normal on the side its collider keeps, and along the nearest surface from the other', () => {
    // The same sample, 0.2 above a capsule's axis and 0.1 in front of it. Its sheet's normal points back, -Z.
    const pushed = (ringSide: number, once = false): number[] => {
      const { rig, rest } = buildRig({
        particles: [{ at: [0, -1, 0.1], mass: 1, damping: 1 }, { at: [-1, -1, 0.1], mass: 0 }, { at: [1, -1, 0.1], mass: 0 }, { at: [-1, 0, 0.1], mass: 0 }],
        segments: [{ from: 3, to: 1, parent: -1 }],
        bends: [{ a: 1, b: 0, c: 2, segment: 0, low: -1e9, high: 1e9 }],
        samples: [{ a: 0, b: 0, t: 0, radius: 0.1, colliders: [0], ringSide }],
        colliders: [{ kind: COLLIDER_CAPSULE, radius: 0.3 }],
      })
      const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
      solver.colliderA.set([-2, -1.2, 0])
      solver.colliderB.set([2, -1.2, 0])
      solver.basePosition.set(rest)
      solver.reset()
      if (once)
        solver.step(SECONDARY_SUBSTEP)
      else
        settle(solver)
      return [solver.position[1] - rest[1], solver.position[2]]
    }

    // The first substep moves it half its radius along the normal.
    expect(pushed(-1, true)).toEqual([expect.closeTo(0, 9), expect.closeTo(0.15, 9)])

    // Along the line at its height, the surface is the square root of 0.4² - 0.2² in front of the axis and behind it.
    const surface = Math.sqrt(0.4 ** 2 - 0.2 ** 2)
    const [frontUp, front] = pushed(-1)
    expect(frontUp).toBeCloseTo(0, 9)
    expect(front).toBeCloseTo(surface, 9)
    // Found in front where it should keep the back, it is not sent through: it leaves along the nearest surface.
    const offset = Math.hypot(0.2, 0.1)
    const [up, out] = pushed(1)
    expect(up).toBeCloseTo(0.2 / offset * (0.4 - offset), 9)
    expect(out).toBeCloseTo(0.1 + 0.1 / offset * (0.4 - offset), 9)
  })

  it('brings a ring\'s sample pinched between colliders classed on both of its sides to rest clear of both', () => {
    // Two capsules along X, 0.3 below the sample and 0.2 behind and in front of it. The one behind is classed on the
    // side that sends the sample forward along its sheet's normal, (0, 0, 1); the one in front, back.
    const { rig, rest } = buildRig({
      particles: [{ at: [0, -1, 0], mass: 1, damping: 1 }, { at: [-1, -1, 0], mass: 0 }, { at: [1, -1, 0], mass: 0 }, { at: [-1, 0, 0], mass: 0 }],
      segments: [{ from: 3, to: 1, parent: -1 }],
      bends: [{ a: 1, b: 0, c: 2, segment: 0, low: -1e9, high: 1e9 }],
      samples: [{ a: 0, b: 0, t: 0, radius: 0.1, colliders: [0, 1], ringSide: [-1, 1] }],
      colliders: [{ kind: COLLIDER_CAPSULE, radius: 0.3 }, { kind: COLLIDER_CAPSULE, radius: 0.3 }],
    })
    const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
    solver.colliderA.set([-2, -1.3, -0.2, -2, -1.3, 0.2])
    solver.colliderB.set([2, -1.3, -0.2, 2, -1.3, 0.2])
    solver.basePosition.set(rest)
    solver.reset()
    for (let k = 0; k < 40; k++)
      solver.step(SECONDARY_SUBSTEP)
    const at = Array.from(solver.position.slice(0, 3))
    solver.step(SECONDARY_SUBSTEP)

    // Up between them, clear of both, and at rest; pushed along the normal by each in turn, it would swing across the
    // gap every substep.
    expect(Math.hypot(at[1] + 1.3, at[2] + 0.2)).toBeGreaterThan(0.4 - 1e-9)
    expect(Math.hypot(at[1] + 1.3, at[2] - 0.2)).toBeGreaterThan(0.4 - 1e-9)
    expect(Math.hypot(solver.position[0] - at[0], solver.position[1] - at[1], solver.position[2] - at[2])).toBeLessThan(1e-6)
  })

  it('sees a pinch that the first collider\'s push would make, and brings the sample to rest clear of both', () => {
    // The capsule behind sends the sample forward along its sheet's normal, (0, 0, 1), into the one in front, which
    // starts exactly at reach and would send it back by as much.
    const { rig, rest } = buildRig({
      particles: [{ at: [0, -1, 0], mass: 1, damping: 1 }, { at: [-1, -1, 0], mass: 0 }, { at: [1, -1, 0], mass: 0 }, { at: [-1, 0, 0], mass: 0 }],
      segments: [{ from: 3, to: 1, parent: -1 }],
      bends: [{ a: 1, b: 0, c: 2, segment: 0, low: -1e9, high: 1e9 }],
      samples: [{ a: 0, b: 0, t: 0, radius: 0.125, colliders: [0, 1], ringSide: [-1, 1] }],
      colliders: [{ kind: COLLIDER_CAPSULE, radius: 0.375 }, { kind: COLLIDER_CAPSULE, radius: 0.375 }],
    })
    const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
    solver.colliderA.set([-2, -1.375, -0.25, -2, -1, 0.5])
    solver.colliderB.set([2, -1.375, -0.25, 2, -1, 0.5])
    solver.basePosition.set(rest)
    solver.reset()
    for (let k = 0; k < 80; k++)
      solver.step(SECONDARY_SUBSTEP)
    const at = Array.from(solver.position.slice(0, 3))
    solver.step(SECONDARY_SUBSTEP)

    expect(Math.hypot(at[1] + 1.375, at[2] + 0.25)).toBeGreaterThan(0.5 - 1e-9)
    expect(Math.hypot(at[1] + 1, at[2] - 0.5)).toBeGreaterThan(0.5 - 1e-9)
    expect(Math.hypot(solver.position[0] - at[0], solver.position[1] - at[1], solver.position[2] - at[2])).toBeLessThan(1e-6)
  })

  it('keeps a ring push when the collider classed on the other side finds the sample on the side it does not keep', () => {
    // A capsule behind and below sends the sample forward along its sheet's normal, (0, 0, 1). One behind and above,
    // classed to send it back, grazes it on the side it does not keep, so its own push goes along its nearest surface.
    const { rig, rest } = buildRig({
      particles: [{ at: [0, -1, 0], mass: 1, damping: 1 }, { at: [-1, -1, 0], mass: 0 }, { at: [1, -1, 0], mass: 0 }, { at: [-1, 0, 0], mass: 0 }],
      segments: [{ from: 3, to: 1, parent: -1 }],
      bends: [{ a: 1, b: 0, c: 2, segment: 0, low: -1e9, high: 1e9 }],
      samples: [{ a: 0, b: 0, t: 0, radius: 0.1, colliders: [0, 1], ringSide: [-1, 1] }],
      colliders: [{ kind: COLLIDER_CAPSULE, radius: 0.3 }, { kind: COLLIDER_CAPSULE, radius: 0.3 }],
    })
    const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
    solver.colliderA.set([-2, -1.2, -0.1, -2, -0.72, -0.28])
    solver.colliderB.set([2, -1.2, -0.1, 2, -0.72, -0.28])
    solver.basePosition.set(rest)
    solver.reset()
    solver.step(SECONDARY_SUBSTEP)

    // Half its radius along the normal, which also takes it out of the other capsule's reach.
    expect(solver.position[1] + 1).toBeCloseTo(0, 9)
    expect(solver.position[2]).toBeCloseTo(0.05, 9)
  })

  it('counts a closing capsule\'s closing at most four times in a ring push along a normal tangent to its surface', () => {
    // The sample 0.39 above a capsule's axis, inside its 0.3 radius plus 0.1 by 0.01. Its sheet's normal, (0, 0, 1) on
    // the side kept, is level, so the surface along it is sqrt(0.4² - 0.39²), about 0.089, away: nine times the overlap.
    const { rig, rest } = buildRig({
      particles: [{ at: [0, -1, 0], mass: 1, damping: 1 }, { at: [-1, -1, 0], mass: 0 }, { at: [1, -1, 0], mass: 0 }, { at: [-1, 0, 0], mass: 0 }],
      segments: [{ from: 3, to: 1, parent: -1 }],
      bends: [{ a: 1, b: 0, c: 2, segment: 0, low: -1e9, high: 1e9 }],
      samples: [{ a: 0, b: 0, t: 0, radius: 0.1, colliders: [0], ringSide: -1 }],
      colliders: [{ kind: COLLIDER_CAPSULE, radius: 0.3 }],
    })
    const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
    const at = (y: number) => {
      solver.colliderA.set([-2, y, 0])
      solver.colliderB.set([2, y, 0])
    }
    at(-1.395)
    solver.basePosition.set(rest)
    solver.reset()
    // It rises 0.005 in a substep.
    at(-1.39)
    solver.step(SECONDARY_SUBSTEP)

    // Along the normal by half the sample's radius and four times the closing, short of the surface.
    expect(solver.position[1] + 1).toBeCloseTo(0, 9)
    expect(solver.position[2]).toBeCloseTo(0.05 + 4 * 0.005, 9)
  })

  it('keeps a ring\'s sample on its side while a capsule sweeps past it at a grazing angle', () => {
    // A capsule along X closes on the sample from below and behind; the sheet's normal is (0, 0, 1) on the side kept.
    const { rig, rest } = buildRig({
      particles: [{ at: [0, -1, 0], mass: 1, damping: 1 }, { at: [-1, -1, 0], mass: 0 }, { at: [1, -1, 0], mass: 0 }, { at: [-1, 0, 0], mass: 0 }],
      segments: [{ from: 3, to: 1, parent: -1 }],
      bends: [{ a: 1, b: 0, c: 2, segment: 0, low: -1e9, high: 1e9 }],
      samples: [{ a: 0, b: 0, t: 0, radius: 0.1, colliders: [0], ringSide: -1 }],
      colliders: [{ kind: COLLIDER_CAPSULE, radius: 0.3 }],
    })
    const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
    // Each substep the axis rises 0.002 and comes 0.01 forward; at the first substep after reset it is 0.0015 inside the
    // sample and 0.004 behind it.
    const axis = (i: number) => [-1.4005 + 0.002 * i, -0.014 + 0.01 * i]
    const at = (i: number) => {
      const [y, z] = axis(i)
      solver.colliderA.set([-2, y, z])
      solver.colliderB.set([2, y, z])
    }
    at(0)
    solver.basePosition.set(rest)
    solver.reset()
    at(1)
    solver.step(SECONDARY_SUBSTEP)
    // Out along the normal to the surface, sqrt(0.4² - 0.3985²) in front of the axis.
    expect(solver.position[2] - axis(1)[1]).toBeCloseTo(Math.sqrt(0.4 ** 2 - 0.3985 ** 2), 6)
    for (let i = 2; i <= 6; i++) {
      at(i)
      solver.step(SECONDARY_SUBSTEP)
      expect(solver.position[2]).toBeGreaterThan(axis(i)[1])
    }
  })

  it('pushes a ring\'s sample along a normal that leans along a capsule onto its surface, and keeps the nearest surface across a cap\'s edge', () => {
    // The sample 0.2 above a capsule's axis along X and 0.1 in front of it; its sheet's normal leans 45 degrees along
    // the axis, (-1, 0, 1) on the side kept.
    const pushed = (from: number, to: number, once = false): number[] => {
      const { rig, rest } = buildRig({
        particles: [{ at: [0, -1, 0.1], mass: 1, damping: 1 }, { at: [-1, -1, -0.9], mass: 0 }, { at: [1, -1, 1.1], mass: 0 }, { at: [-1, 0, -0.9], mass: 0 }],
        segments: [{ from: 3, to: 1, parent: -1 }],
        bends: [{ a: 1, b: 0, c: 2, segment: 0, low: -1e9, high: 1e9 }],
        samples: [{ a: 0, b: 0, t: 0, radius: 0.1, colliders: [0], ringSide: -1 }],
        colliders: [{ kind: COLLIDER_CAPSULE, radius: 0.3 }],
      })
      const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
      solver.colliderA.set([from, -1.2, 0])
      solver.colliderB.set([to, -1.2, 0])
      solver.basePosition.set(rest)
      solver.reset()
      if (once)
        solver.step(SECONDARY_SUBSTEP)
      else
        settle(solver)
      return [solver.position[0], solver.position[1] + 1.2, solver.position[2]]
    }

    // Along the normal to 0.4 from the axis, level, and back along the axis as far as it went out.
    const [x, y, z] = pushed(-2, 4)
    expect(y).toBeCloseTo(0.2, 9)
    expect(Math.hypot(y, z)).toBeCloseTo(0.4, 9)
    expect(x).toBeCloseTo(-(z - 0.1), 9)
    // The first substep's push, held to half the sample's radius. From 0.05 inside the capsule's end the same move would
    // leave the cylinder: out along the nearest surface.
    const offset = Math.hypot(0.2, 0.1)
    const [capX, capY, capZ] = pushed(-0.05, 4, true)
    expect(capX).toBeCloseTo(0, 9)
    expect(capY).toBeCloseTo(0.2 + 0.2 / offset * 0.05, 9)
    expect(capZ).toBeCloseTo(0.1 + 0.1 / offset * 0.05, 9)
    // From 0.05 past the capsule's other end, on its cap, the move would cross into the cylinder: out from the cap's
    // centre along the nearest surface.
    const fromCap = Math.hypot(0.05, 0.2, 0.1)
    const [endX, endY, endZ] = pushed(-4, -0.05, true)
    expect(endX).toBeCloseTo(0.05 / fromCap * 0.05, 9)
    expect(endY).toBeCloseTo(0.2 + 0.2 / fromCap * 0.05, 9)
    expect(endZ).toBeCloseTo(0.1 + 0.1 / fromCap * 0.05, 9)
  })

  it('pushes a sheet\'s sample out level onto a tilted capsule\'s surface', () => {
    // A capsule along (1, 1, 0), the sample 0.2 up and 0.2 back across its axis, inside its 0.3 radius plus 0.1.
    const { rig, rest } = buildRig({
      particles: [{ at: [-0.2, 0.2, 0], mass: 1, damping: 1 }, { at: [-1, 0.2, 0], mass: 0 }, { at: [1, 0.2, 0], mass: 0 }, { at: [-1, 1, 0], mass: 0 }],
      segments: [{ from: 3, to: 1, parent: -1 }],
      bends: [{ a: 1, b: 0, c: 2, segment: 0, low: -1e9, high: 1e9 }],
      samples: [{ a: 0, b: 0, t: 0, radius: 0.1, colliders: [0], hangsFrom: true }],
      colliders: [{ kind: COLLIDER_CAPSULE, radius: 0.3 }],
    })
    const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
    solver.colliderA.set([-2, -2, 0])
    solver.colliderB.set([2, 2, 0])
    solver.basePosition.set(rest)
    solver.reset()
    settle(solver)

    const [x, y, z] = [solver.position[0], solver.position[1], solver.position[2]]
    expect(y).toBeCloseTo(0.2, 9)
    // On the surface: 0.4 from the axis, not short of it.
    expect(Math.hypot(x, y, z) ** 2 - ((x + y) / Math.SQRT2) ** 2).toBeCloseTo(0.4 ** 2, 9)
  })

  it('keeps the nearest-surface push for a sheet\'s sample that a level move would carry past a capsule\'s end', () => {
    // A capsule from the origin along (1, 1, 0), the sample 0.2 up and 0.2 back across its axis, a twentieth of the way
    // along. Level, it would leave the cylinder past the lower end, where the cap's surface is nearer.
    const { rig, rest } = buildRig({
      particles: [{ at: [-0.15, 0.25, 0], mass: 1 }, { at: [-1, 0.25, 0], mass: 0 }, { at: [1, 0.25, 0], mass: 0 }, { at: [-1, 1, 0], mass: 0 }],
      segments: [{ from: 3, to: 1, parent: -1 }],
      bends: [{ a: 1, b: 0, c: 2, segment: 0, low: -1e9, high: 1e9 }],
      samples: [{ a: 0, b: 0, t: 0, radius: 0.1, colliders: [0], hangsFrom: true }],
      colliders: [{ kind: COLLIDER_CAPSULE, radius: 0.3 }],
    })
    const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
    solver.colliderA.set([0, 0, 0])
    solver.colliderB.set([1, 1, 0])
    solver.basePosition.set(rest)
    solver.reset()
    solver.step(SECONDARY_SUBSTEP)

    // Out along the offset from the axis, up and back alike, by the half radius a substep allows.
    const push = 0.05
    expect(solver.position[0]).toBeCloseTo(-0.15 - push / Math.SQRT2, 9)
    expect(solver.position[1]).toBeCloseTo(0.25 + push / Math.SQRT2, 9)
  })

  it('pushes a sample off a box only where it touches the box', () => {
    // A weightless tip off the corner of a unit box: diagonally 0.127 from the corner, so a radius of 0.1 clears it.
    const sketch: RigSketch = {
      particles: [{ at: [1.09, 2.09, 0], mass: 0 }, { at: [1.09, 1.09, 0], mass: 1 }],
      segments: [{ from: 0, to: 1, parent: -1 }],
      samples: [{ a: 0, b: 1, t: 1, radius: 0.1, colliders: [0] }],
      colliders: [{ kind: COLLIDER_BOX, halfExtents: [1, 1, 1] }],
    }
    const { rig, rest } = buildRig(sketch)
    const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
    hold(solver, rest, 0.5)

    expect(solver.position.slice(3)).toEqual(Float64Array.of(1.09, 1.09, 0))

    // A tip resting on the top face of a unit box rises with it.
    const onTop = buildRig({ ...sketch, particles: [{ at: [1, 1.1, 0], mass: 0 }, { at: [0, 1.1, 0], mass: 1 }] })
    const lifted = new SecondarySolver(onTop.rig, { gravity: [0, 0, 0] })
    for (let frame = 1; frame <= 60; frame++) {
      lifted.colliderA.set([0, Math.min(frame / 30, 1) * 0.2, 0])
      placeRig(lifted, onTop.rest, STILL)
      lifted.step(1 / 60)
    }

    expect(lifted.position[4]).toBeGreaterThan(1.3 - 0.01)
  })

  it.each<[string, () => RigSketch, (solver: SecondarySolver, rest: Float64Array, t: number) => void]>([
    ['a swaying lattice', latticeSketch, (solver, rest, t) => placeRig(solver, rest, sway(t))],
    // Chain B moves up to chain A and presses on it, so contact acts.
    ['two chains in contact', () => twoChains([0, 0, 0], [0, -1, 0], [-1, -0.75, -1], [1, 0, 0]), (solver, rest, t) => placeChains(solver, rest, [0, 0, 0], [0, 0, Math.min(t, 1) * 0.9])],
  ])('moves the same at 30, 60 and 144 updates a second: %s', (_name, sketch, drive) => {
    const rates = [30, 60, 144]
    const runs = rates.map(() => withHang(sketch()))
    let during = 0
    // Every sixth of a second falls on a whole update at all three rates.
    for (let tick = 1; tick <= 18; tick++) {
      runs.forEach(({ solver, rest }, run) => {
        const hz = rates[run]
        for (let frame = (tick - 1) * hz / 6 + 1; frame <= tick * hz / 6; frame++) {
          drive(solver, rest, frame / hz)
          solver.step(1 / hz)
        }
      })
      during = Math.max(during, largestDifference(runs.map(run => run.solver)))
    }

    expect(during).toBeGreaterThan(0)
    expect(during).toBeLessThan(3)

    runs.forEach(({ solver, rest }, run) => {
      for (let frame = 1; frame <= rates[run]; frame++) {
        drive(solver, rest, 3)
        solver.step(1 / rates[run])
      }
    })

    expect(largestDifference(runs.map(run => run.solver))).toBeLessThan(0.5)
  })

  it('brings a row that was folded over its neighbours back to its own side, where links alone would hold it', () => {
    // Three pendulums hanging from an arc of a hoop, their ends linked into a row that may only lengthen. The middle end
    // starts mirrored across the line between its neighbours: the same distances, folded inward.
    const roots = [-24, 0, 24].map(degrees => [2 * Math.sin(degrees * Math.PI / 180), 0, 2 * Math.cos(degrees * Math.PI / 180)] as const)
    const particles: RigSketch['particles'] = roots.flatMap(([x, , z]) => [{ at: [x, 0, z] as const, mass: 0 }, { at: [x, -1, z] as const, mass: 1 }])
    const segments = [0, 1, 2].map(chain => ({ from: chain * 2, to: chain * 2 + 1, parent: -1 }))
    const links = [{ a: 1, b: 3 }, { a: 3, b: 5 }].map(link => ({ ...link, shorten: 0, slack: 0.5, compliance: Infinity }))
    // At rest the middle end sits 0.17 outside the line, which points inward along -z here, so its height is -0.17.
    const bends = [{ a: 1, b: 3, c: 5, segment: 1, low: -0.3, high: -0.05 }]
    const chord = 2 * Math.cos(24 * Math.PI / 180)
    const folded = (sketch: RigSketch): number => {
      const { rig, rest } = buildRig(sketch)
      const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
      placeRig(solver, rest, STILL)
      solver.reset()
      solver.position[3 * 3 + 2] = 2 * chord - 2
      for (let frame = 0; frame < 60; frame++)
        solver.step(1 / 60)
      return solver.position[3 * 3 + 2] - chord
    }

    expect(folded({ particles, segments, links })).toBeLessThan(0)
    expect(folded({ particles, segments, links, bends })).toBeGreaterThan(0.05 - 1e-3)
  })

  it('survives a one second stall without stretching and rests where an unstalled run rests', () => {
    const smooth = withHang(latticeSketch())
    const stalled = withHang(latticeSketch())
    for (let frame = 1; frame <= 60; frame++) {
      for (const { solver, rest } of [smooth, stalled]) {
        placeRig(solver, rest, sway(frame / 60))
        solver.step(1 / 60)
      }
    }
    for (let frame = 61; frame <= 120; frame++) {
      placeRig(smooth.solver, smooth.rest, sway(frame / 60))
      smooth.solver.step(1 / 60)
    }
    placeRig(stalled.solver, stalled.rest, sway(2))

    expect(stalled.solver.step(1)).toBe(SECONDARY_MAX_SUBSTEPS)
    expect(stalled.solver.boneStretch()).toBeLessThan(0.05)

    let stretch = 0
    for (let frame = 0; frame < 600; frame++) {
      for (const { solver, rest } of [smooth, stalled]) {
        placeRig(solver, rest, STILL)
        solver.step(1 / 60)
      }
      stretch = Math.max(stretch, stalled.solver.boneStretch())
    }

    expect(stretch).toBeLessThan(0.05)
    for (let segment = 0; segment < smooth.solver.rig.segments.count; segment++)
      expect(directionDifferenceDegrees(smooth.solver, stalled.solver, segment)).toBeLessThan(0.5)
  })

  it('carries shape, motion, carry and collider history through a rigid relocation, without sweeping the jump', () => {
    // A quarter turn about the vertical, gravity's axis, and a move of several rig sizes.
    const half = Math.PI / 4
    const rotation = [0, Math.sin(half), 0, Math.cos(half)] as const
    const translation = [7, 0.5, -3] as const
    const relocate = (list: Float64Array): void => {
      for (let i = 0; i < list.length; i += 3) {
        const [x, y, z] = [list[i], list[i + 1], list[i + 2]]
        // A quarter turn about y takes x to -z and z to x.
        list[i] = z + translation[0]
        list[i + 1] = y + translation[1]
        list[i + 2] = -x + translation[2]
      }
    }
    const still = withHang(latticeWithCapsule())
    const moved = withHang(latticeWithCapsule())
    const swept = withHang(latticeWithCapsule())
    // 50 Hz leaves a carry of 0.8 substeps after every update; the capsule moves through the lattice the whole time.
    const frame = (k: number, solver: SecondarySolver, rest: Float64Array, away: boolean): number => {
      placeCapsule(solver, -2 + k / 25)
      placeRig(solver, rest, sway(k / 50))
      if (away) {
        relocate(solver.basePosition)
        relocate(solver.colliderA)
        relocate(solver.colliderB)
      }
      return solver.step(1 / 50)
    }
    for (let k = 1; k <= 40; k++) {
      for (const { solver, rest } of [still, moved, swept])
        frame(k, solver, rest, false)
    }
    moved.solver.relocate(rotation, translation)
    const counts: number[][] = [[], []]
    for (let k = 41; k <= 70; k++) {
      counts[0].push(frame(k, still.solver, still.rest, false))
      counts[1].push(frame(k, moved.solver, moved.rest, true))
      frame(k, swept.solver, swept.rest, true)
    }
    const expected = still.solver.position.slice()
    relocate(expected)
    const gap = (solver: SecondarySolver): number => Math.max(...Array.from(expected, (value, i) => Math.abs(value - solver.position[i])))

    // The same substeps, so the carry came through, and the same shape where the body now stands.
    expect(counts[1]).toEqual(counts[0])
    expect(gap(moved.solver)).toBeLessThan(1e-9)
    // Without the relocation the solver drags the lattice across the jump.
    expect(gap(swept.solver)).toBeGreaterThan(0.1)
  })

  it('returns a bent chain to its rest direction without gravity', () => {
    const { solver, rest } = withHang(chainSketch(4, [1, 0, 0], { length: 0.5 }))
    hold(solver, rest, 2)

    expect(bendDegrees(solver, 0)).toBeGreaterThan(3)

    solver.setGravity(0, 0, 0)
    hold(solver, rest, 10)
    for (let segment = 0; segment < solver.rig.segments.count; segment++)
      expect(bendDegrees(solver, segment)).toBeLessThan(0.5)
  })

  it('gives identical arrays on two runs', () => {
    const run = (): SecondarySolver => {
      const { solver, rest } = withHang(latticeWithCapsule())
      for (let frame = 1; frame <= 150; frame++) {
        placeCapsule(solver, -2 + frame / 50)
        placeRig(solver, rest, sway(frame / 60))
        solver.step(1 / 60)
      }
      return solver
    }
    const one = run()
    const other = run()

    expect(other.position).toEqual(one.position)
    expect(other.swing).toEqual(one.swing)
  })
})

describe('contact between simulated bodies', () => {
  it('keeps two chains of different groups apart where their paths cross', () => {
    // Without contact, chain B passes through chain A.
    expect(crossChains(true).worst).toBeLessThan(-0.15)

    expect(crossChains().worst).toBeGreaterThan(-0.02)
  })

  /** Chain B, placed, sweeps through chain A so that A's samples come between two of B's, 0.125 from each, and both push them at once. */
  function competingContacts(): RigSketch {
    const sketch = twoChains([0, 0, 0], [0, -1, 0], [-0.875, -0.75, -1], [1, 0, 0])
    sketch.particles.slice(4).forEach((particle) => {
      particle.mass = 0
    })
    // Still, placed chains far off, so the rig has more samples than a search cube has cells and the grid is searched.
    for (let chain = 0; chain < 14; chain++) {
      const first = sketch.particles.length
      for (let i = 0; i < 4; i++)
        sketch.particles.push({ at: [20 + chain, -0.5 * i, 0], mass: 0 })
      for (let i = 0; i < 3; i++) {
        sketch.segments.push({ from: first + i, to: first + i + 1, parent: i === 0 ? -1 : sketch.segments.length - 1 })
        for (const t of [0.5, 1])
          sketch.samples!.push({ a: first + i, b: first + i + 1, t, radius: 0.1, colliders: [], group: 2 })
      }
    }
    return sketch
  }

  /** A move of no whole number of grid cells, after a quarter turn about y (x to -z, z to x) when `turned`. */
  function rigidMove(turned: boolean): { rotation: [number, number, number, number], apply: (list: Float64Array) => void } {
    const translation = [3.3, 0.7, -1.9]
    const half = turned ? Math.PI / 4 : 0
    return {
      rotation: [0, Math.sin(half), 0, Math.cos(half)],
      apply: (list) => {
        for (let i = 0; i < list.length; i += 3) {
          const [x, y, z] = [list[i], list[i + 1], list[i + 2]]
          list[i] = (turned ? z : x) + translation[0]
          list[i + 1] = y + translation[1]
          list[i + 2] = (turned ? -x : z) + translation[2]
        }
      },
    }
  }

  it.each([false, true])('solves competing contacts in the same order after a rigid move (turned: %s), so the shape comes through', (turned) => {
    const move = rigidMove(turned)
    const run = (away: boolean): SecondarySolver => {
      const { rig, rest } = buildRig(competingContacts())
      const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
      // The jump comes mid-sweep.
      for (let frame = 1; frame <= 60; frame++) {
        if (away && frame === 28)
          solver.relocate(move.rotation, [3.3, 0.7, -1.9])
        solver.basePosition.set(rest)
        placeChains(solver, rest, [0, 0, 0], [0, 0, frame / 30])
        if (away && frame >= 28)
          move.apply(solver.basePosition)
        solver.step(1 / 60)
      }
      return solver
    }
    const expected = run(false).position.slice()
    move.apply(expected)
    const moved = run(true).position

    expect(Math.max(...Array.from(expected, (value, i) => Math.abs(value - moved[i])))).toBeLessThan(1e-9)
  })

  it('puts the contact grid back square to the world on a reset, as a fresh solver has it', () => {
    const move = rigidMove(true)
    const run = (relocated: boolean): SecondarySolver => {
      const { rig, rest } = buildRig(competingContacts())
      const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
      placeChains(solver, rest, [0, 0, 0], [0, 0, 0])
      solver.step(1 / 60)
      if (relocated)
        solver.relocate(move.rotation, [3.3, 0.7, -1.9])
      for (let frame = 1; frame <= 30; frame++) {
        solver.basePosition.set(rest)
        placeChains(solver, rest, [0, 0, 0], [0, 0, (frame + 20) / 30])
        if (frame === 1)
          solver.reset()
        solver.step(1 / 60)
      }
      return solver
    }

    expect(run(true).position).toEqual(run(false).position)
  })

  it('meets a chain the skeleton moves into another from past the search margin in one update', () => {
    const sketch = twoChains([0, 0, 0], [0, -1, 0], [-1, -0.75, -1], [1, 0, 0])
    // The skeleton places all of chain B, as it places a bone-following sleeve.
    sketch.particles.slice(4).forEach((particle) => {
      particle.mass = 0
    })
    const { rig, rest } = buildRig(sketch)
    const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
    hold(solver, rest, 0.5)
    // At the start of the update chain B is a unit behind chain A; at its end, 0.05 behind.
    placeChains(solver, rest, [0, 0, 0], [0, 0, 0.95])
    solver.step(1 / 30)

    expect(chainClearance(solver)).toBeGreaterThan(-0.02)
  })

  it('moves a light sample out of a deep overlap with a heavy one over a few substeps, not at once', () => {
    // Chain A's particles are light and chain B's heavy, as a sleeve beside a skirt; 0.3 apart, more than their radii.
    const sketch = twoChains([0, 0, 0], [0, -1, 0], [0.3, 0, 0], [0, -1, 0])
    sketch.particles.forEach((particle, index) => {
      if (index % 4 !== 0)
        particle.mass = index < 4 ? 0.01 : 10
    })
    const { rig, rest } = buildRig(sketch)
    const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
    placeChains(solver, rest, [0, 0, 0], [0, 0, 0])
    solver.step(1 / 60)
    // Within one substep chain B's end comes 0.02 from chain A's end, 0.18 deeper than their radii allow.
    const tipA = 3 * 3
    const tipB = 7 * 3
    solver.position[tipB] = solver.position[tipA] + 0.02
    const before = solver.position[tipA]
    solver.step(SECONDARY_SUBSTEP)

    // Two of A's samples meet it, each moved at most half a radius, where resolving at once would move A's end 0.18.
    expect(Math.abs(solver.position[tipA] - before)).toBeLessThan(0.1)
    solver.step(1 / 30)
    expect(chainClearance(solver)).toBeGreaterThan(-0.02)
  })

  it('does not push two chains resting side by side', () => {
    const run = (oneGroup: boolean): SecondarySolver => {
      // 0.3 apart, more than the 0.2 of their radii.
      const { rig, rest } = buildRig(twoChains([0, 0, 0], [0, -1, 0], [0.3, 0, 0], [0, -1, 0], oneGroup))
      applyHang(rig, new Float64Array(rig.segments.restoreCompliance), 8)
      const solver = new SecondarySolver(rig)
      for (let frame = 0; frame < 120; frame++) {
        placeChains(solver, rest, [0, 0, 0], [0, 0, 0])
        solver.step(1 / 60)
      }
      return solver
    }

    expect(run(false).position).toEqual(run(true).position)
  })

  it('keeps a pair the author drew overlapping at its rest distance, and does not push it at rest', () => {
    const run = (oneGroup: boolean, gravity: Vec3): SecondarySolver => {
      // 0.1 apart, less than the 0.2 of their radii. Chain A is locked; chain B leans on it under a sideways gravity.
      const sketch = twoChains([0, 0, 0], [0, -1, 0], [0.1, 0, 0], [0, -1, 0], oneGroup)
      sketch.segments.slice(0, 3).forEach((segment) => {
        segment.limitDegrees = 0
      })
      const { rig, rest } = buildRig(sketch)
      applyHang(rig, new Float64Array(rig.segments.restoreCompliance), 8)
      const solver = new SecondarySolver(rig, { gravity: [...gravity] })
      for (let frame = 0; frame < 120; frame++) {
        placeChains(solver, rest, [0, 0, 0], [0, 0, 0])
        solver.step(1 / 60)
      }
      return solver
    }
    const closestOfB = (solver: SecondarySolver): number => chainClearance(solver) + 0.2

    expect(run(false, [0, -98, 0]).position).toEqual(run(true, [0, -98, 0]).position)
    // Without contact, chain B leans into chain A.
    expect(closestOfB(run(true, [-98, 0, 0]))).toBeLessThan(0.05)
    expect(closestOfB(run(false, [-98, 0, 0]))).toBeGreaterThan(0.1 - 0.01)
  })

  it.each([
    ['just behind it', -0.35],
    ['further behind it than the pair keeps apart', -0.7],
  ])('sends a sample that the skeleton moves through a sheet, to %s, back to the side it met the sheet on', (_, to) => {
    // The lattice with a sample on every bone's end, and a sample the skeleton places, in contact with column 1's end on
    // row 2 from in front. In one substep the skeleton moves it to behind that sample.
    const run = (sheet: boolean): { probe: number, cloth: number } => {
      const sketch = latticeSketch()
      const index = (column: number, row: number): number => column * 4 + row
      if (sheet)
        sketch.bends = [1, 2, 3].map(row => ({ a: index(0, row), b: index(1, row), c: index(2, row), segment: row - 1 + 3, low: -1, high: 1 }))
      const probe = sketch.particles.length
      sketch.particles.push({ at: [0, -2, 0.55], mass: 0 })
      sketch.samples = [
        ...sketch.segments.map(segment => ({ a: segment.from, b: segment.to, t: 1, radius: 0.3, colliders: [] })),
        { a: probe, b: probe, t: 0, radius: 0.3, colliders: [], group: 1 },
      ]
      const { rig, rest } = buildRig(sketch)
      const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
      // Read four frames after the move, before the lattice's joints bring it back toward its drawn place.
      for (let frame = 0; frame < 34; frame++) {
        placeRig(solver, rest, STILL)
        if (frame >= 30)
          solver.basePosition[probe * 3 + 2] = to
        // The move happens within one substep.
        solver.step(frame === 30 ? SECONDARY_SUBSTEP : 1 / 60)
      }
      const z = (particle: number): number => solver.position[particle * 3 + 2]
      return { probe: z(probe), cloth: z(index(1, 2)) }
    }

    // Pushed along the line between them, the cloth stays where the probe came through to, in front of it.
    const line = run(false)
    expect(line.cloth).toBeGreaterThan(line.probe + 0.5)
    // As a sheet it keeps the side it met: the cloth goes behind the probe.
    const sheet = run(true)
    expect(sheet.cloth).toBeLessThan(sheet.probe)
  })

  /** The largest turn of any bone's swing in one frame over the last `scored` of `frames` frames at 60 a second, degrees. */
  function largestTurn(solver: SecondarySolver, rest: Float64Array, frames: number, scored = 1, pose: (frame: number) => RootPose = () => STILL): number {
    let previous = Float64Array.from(solver.swing)
    let largest = 0
    for (let frame = 0; frame < frames; frame++) {
      placeRig(solver, rest, pose(frame))
      solver.step(1 / 60)
      if (frame >= frames - scored) {
        for (let s = 0; s < solver.rig.segments.count; s++) {
          const dot = Math.abs([0, 1, 2, 3].reduce((sum, k) => sum + previous[s * 4 + k] * solver.swing[s * 4 + k], 0))
          largest = Math.max(largest, 2 * Math.acos(Math.min(dot, 1)) * 180 / Math.PI)
        }
      }
      previous = Float64Array.from(solver.swing)
    }
    return largest
  }

  it('keeps a long chain that tapers to light tips calm while its root bobs', () => {
    // Thirty bones whose masses fall from 15 to 0.0001, as on a long braid, and a root that bobs 0.05 up and down
    // twice a second, as a walk does.
    const bones = 30
    const particles: RigSketch['particles'] = Array.from({ length: bones + 1 }, (_, i) => ({
      at: [0.02 * i, -0.6 * i, 0.03 * Math.sin(i)],
      mass: i === 0 ? 0 : 15 * (0.0001 / 15) ** ((i - 1) / (bones - 1)),
      damping: 0.9 + 0.0999 * i / bones,
    }))
    const segments: RigSketch['segments'] = Array.from({ length: bones }, (_, i) => ({ from: i, to: i + 1, parent: i - 1, limitDegrees: i === bones - 1 ? 0 : 10 }))
    const { solver, rest } = withHang({ particles, segments })
    const bob = (frame: number): RootPose => ({ turn: 0, move: [0, 0.05 * Math.sin(2 * Math.PI * 2 * frame / 60), 0] })

    // The whole chain rides the bob. A spring that turned only the bone toward a direction its parent carries, or a
    // last length pass that gave nothing back, turned bones by 5 to 37 degrees a frame here.
    expect(largestTurn(solver, rest, 900, 120, bob)).toBeLessThan(2)
  })

  it('turns a stiff joint toward where its parent points it as the substep leaves the parent', () => {
    // A bent, stretched pair off the plane of its rest pose, with no gravity: one substep of a stiff spring on the child.
    const { rig, rest } = buildRig({
      particles: [{ at: [0, 0, 0], mass: 0 }, { at: [0, -1, 0], mass: 1 }, { at: [0, -2, 0], mass: 1 }],
      segments: [{ from: 0, to: 1, parent: -1 }, { from: 1, to: 2, parent: 0, compliance: 0 }],
    })
    const solver = new SecondarySolver(rig, { gravity: [0, 0, 0] })
    solver.basePosition.set(rest)
    solver.reset()
    const p = solver.position
    p.set([0, 0, 0, 0.6, -0.7, 0.3, 1.9, -1.2, 1.4])

    solver.step(SECONDARY_SUBSTEP)

    // The child's rest direction is its parent's, so the parent's direction is its aim. A spring aimed from where the
    // parent pointed before the length step moved it left the child 7.9 degrees off; without a spring it is 20.
    const u = [p[3], p[4], p[5]]
    const d = [p[6] - p[3], p[7] - p[4], p[8] - p[5]]
    const degrees = Math.acos((u[0] * d[0] + u[1] * d[1] + u[2] * d[2]) / Math.hypot(...u) / Math.hypot(...d)) * 180 / Math.PI
    expect(degrees).toBeLessThan(2)
  })

  it('brings a weight bone that bends back over a short parent to rest', () => {
    // A placed head, a 0.25 parent, and a locked 0.5 end the reader made up, bent back 165 degrees, as on a scarf tie.
    const bent = 165 * Math.PI / 180
    // The reader marks the made-up end `endOnly`: pushing the parent's end with the weight's joint turned the pair over.
    const { solver, rest } = withHang({
      particles: [{ at: [0, 0, 0], mass: 0 }, { at: [0, 0, 0.25], mass: 1 }, { at: [0.5 * Math.sin(bent), 0, 0.25 + 0.5 * Math.cos(bent)], mass: 1 }],
      segments: [{ from: 0, to: 1, parent: -1, limitDegrees: 10 }, { from: 1, to: 2, parent: 0, limitDegrees: 0, endOnly: true }],
    })

    expect(largestTurn(solver, rest, 240)).toBeLessThan(0.01)
  })

  it('settles a weight bone on a forked strand after a one-frame jump of the skeleton', () => {
    // A front hair strand as one rig draws it: a placed root, a parent bone, a further child hung from a head beside the
    // parent's end, and a locked weight twice the child's length, across it, whose end the reader made up. Springs and
    // damping are the author's.
    const damping = 0.99999
    const { rig, rest } = buildRig({
      particles: [
        { at: [0, 0, 0], mass: 0 },
        { at: [-0.389, -0.397, -0.057], mass: 3.75, damping },
        { at: [-0.08, -0.473, 0.015], mass: 3.75, damping },
        { at: [0.087, -0.659, 0.12], mass: 1, damping },
        { at: [-0.248, -1.03, -0.09], mass: 1, damping },
      ],
      segments: [
        { from: 0, to: 1, parent: -1, limitDegrees: 15, compliance: 2.31e-5 },
        { from: 2, to: 3, parent: 0, limitDegrees: 15, compliance: 1.93e-4 },
        { from: 3, to: 4, parent: 1, limitDegrees: 0, compliance: 2.95e-6, endOnly: true },
      ],
    })
    const solver = new SecondarySolver(rig)
    hold(solver, rest, 2)
    // The bone the strand hangs from turns 5 degrees and moves 0.8 in one frame, and holds there. When the weight's
    // length step pulled the child's end, the child flipped by 156 degrees every frame and never settled.
    const jumped: RootPose = { turn: 5 * Math.PI / 180, move: [-0.8, 0, 0] }
    largestTurn(solver, rest, 60, 0, () => jumped)

    // From a second after the jump, for the next second, no bone turns more than 10 degrees in a frame.
    expect(largestTurn(solver, rest, 60, 60, () => jumped)).toBeLessThan(10)
  })

  it('keeps a further child\'s head where its parent\'s swing draws it', () => {
    // A parent with two children: the first carries its end, the further one hangs from a head 0.3 to the side, which
    // nothing but its parent holds. Under a sideways gravity the further chain pulls that head about.
    const sketch: RigSketch = {
      particles: [{ at: [0, 0, 0], mass: 0 }, { at: [0, -1, 0], mass: 1 }, { at: [0, -2, 0], mass: 1 }, { at: [0.3, -1, 0], mass: 1 }, { at: [0.3, -2, 0], mass: 1 }],
      segments: [{ from: 0, to: 1, parent: -1 }, { from: 1, to: 2, parent: 0 }, { from: 3, to: 4, parent: 0 }],
    }
    const { rig, rest } = buildRig(sketch)
    const solver = new SecondarySolver(rig, { gravity: [0, -98, -98] })
    hold(solver, rest, 1)
    const p = solver.position
    const [x, y, z, w] = solver.swing.slice(0, 4)
    // The rest offset (0.3, -1, 0) of the further head from the parent's head, turned by the parent's swing.
    const turned = (v: Vec3): number[] => {
      const t = [2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])]
      return [v[0] + w * t[0] + (y * t[2] - z * t[1]), v[1] + w * t[1] + (z * t[0] - x * t[2]), v[2] + w * t[2] + (x * t[1] - y * t[0])]
    }
    const drawn = turned([0.3, -1, 0])

    expect(Math.hypot(p[9] - drawn[0], p[10] - drawn[1], p[11] - drawn[2])).toBeLessThan(1e-9)
    expect(solver.boneStretch()).toBeLessThan(1e-9)
  })

  it('gives identical arrays on two runs with contact', () => {
    const one = crossChains().solver
    const other = crossChains().solver

    expect(other.position).toEqual(one.position)
    expect(other.swing).toEqual(one.swing)
  })
})

describe('massBelow', () => {
  it('counts a particle once when a segment without length shares it as head and end', () => {
    const { rig } = buildRig({
      particles: [{ at: [0, 0, 0], mass: 0 }, { at: [0, -1, 0], mass: 1 }, { at: [0, -2, 0], mass: 2 }],
      segments: [{ from: 0, to: 1, parent: -1 }, { from: 1, to: 1, parent: 0 }, { from: 1, to: 2, parent: 1 }],
    })

    expect(Array.from(massBelow(rig))).toEqual([3, 2, 2])
  })
})
