import type { RigSketch, RootPose } from './solver.test-fixtures'

import { describe, expect, it } from 'vitest'

import { COLLIDER_BOX, COLLIDER_CAPSULE } from './contracts'
import { applyHang, massBelow } from './hang'
import { SECONDARY_MAX_SUBSTEPS, SecondarySolver } from './solver'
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

    expect(worst).toBeGreaterThan(-0.02)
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
