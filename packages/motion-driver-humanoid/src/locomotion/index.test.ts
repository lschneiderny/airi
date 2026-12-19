import type { Foot, FootAnchor } from '../foot-contact'
import type { Vec3 } from '../types'
import type { GaitStyle, GaitTraits, GaitVariability, LocomotionFrame, LocomotionInput } from './index'

import { createHash } from 'node:crypto'

import { describe, expect, it } from 'vitest'

import { STROLL_URGENCY, WALK_URGENCY } from '../types'
import { brakingDistance, createLocomotion, NEUTRAL_GAIT_STYLE, SIDESTEP_MAX_LEGS, urgencySpeedShare, WALK_ARM_FIT, WALK_HAND_FIT, WALK_PACE_FIT, WALK_PITCH_FIT, WALK_TRAVEL_FIT, walkStyleFrom } from './index'

// L = 10 fixture from design notes B.2: the bind hip sits 10 units above each ankle.
const legLength = 10
const traits: GaitTraits = {
  legLength,
  footBaselineY: 1,
  hipToAnkleY: 10,
  bindAnkles: {
    left: { x: 1, y: 1, z: 0 },
    right: { x: -1, y: 1, z: 0 },
  },
}
const dt = 1 / 120
// l_ref = 0.625 L and f_ref = 1.44 Hz: 0.9 L per second, as before the stride was refitted.
const referenceRate = 1.44
const referenceSpeed = 0.625 * legLength * referenceRate
// The leash's limit on a planted ankle's distance from its hip, in leg lengths.
const hardReach = 0.993
const maxAcceleration = referenceSpeed
const rad = Math.PI / 180
const sides = ['left', 'right'] as const
const pelvisChannels = ['pelvisLateral', 'pelvisDrop', 'pelvisForeAft'] as const
const angleChannels = ['lowerBodyRoll', 'lowerBodyYaw', 'upperBodyRoll', 'chestCounterRoll', 'spinePitch', 'midPitch', 'chestPitch', 'headPitch', 'chestCounterYaw'] as const

interface Pose {
  x: number
  yaw: number
}

type Drive = (now: number) => Partial<LocomotionInput>

function bindFeet(pose: Pose): Record<Foot, FootAnchor> {
  const place = (bind: Vec3): FootAnchor => ({
    position: {
      x: pose.x + Math.cos(pose.yaw) * bind.x + Math.sin(pose.yaw) * bind.z,
      y: traits.footBaselineY,
      z: -Math.sin(pose.yaw) * bind.x + Math.cos(pose.yaw) * bind.z,
    },
    yaw: pose.yaw,
  })
  return { left: place(traits.bindAnkles.left), right: place(traits.bindAnkles.right) }
}

// The structural tests below pin a periodic walk (equal steps, mirrored sides), so they turn the stride variability off;
// `{}` keeps the product's default.
const periodic: { variability?: GaitVariability } = { variability: { pace: 0, form: 0 } }

// Closed loop: each frame's foot targets come back as the next frame's planted anchors.
function createRun(start: Pose, seed = 7, gaitTraits: GaitTraits = traits, options = periodic) {
  const locomotion = createLocomotion({ traits: gaitTraits, seed, ...options })
  locomotion.rebase(start)
  const frames: LocomotionFrame[] = []
  let planted = bindFeet(start)
  let tick = 0
  return {
    locomotion,
    frames,
    advance(seconds: number, drive: Drive) {
      for (const end = tick + Math.round(seconds * 120); tick < end; tick++) {
        const now = tick * dt
        const frame = locomotion.step({
          now,
          goalX: null,
          urgency: WALK_URGENCY,
          arriveFacing: start.yaw,
          enabled: true,
          idleSupport: 0,
          plantedFeet: planted,
          ...drive(now),
        }, dt)
        planted = { left: frame.feet.left.target, right: frame.feet.right.target }
        frames.push(frame)
      }
    },
  }
}

const scenarioDefinitions = {
  // A 10 s walk at v_ref toward a far goal, already facing the heading.
  cruise: { start: { x: 0, yaw: Math.PI / 2 }, seconds: 10, drive: () => ({ goalX: 500, arriveFacing: Math.PI / 2 }) },
  arrive: { start: { x: 0, yaw: Math.PI / 2 }, seconds: 8, drive: () => ({ goalX: 30, arriveFacing: Math.PI / 2 }) },
  // Turn toward the goal, walk, stop, then turn back to face the camera.
  journey: { start: { x: 0, yaw: 0 }, seconds: 12, drive: () => ({ goalX: -25, arriveFacing: 0 }) },
  // Walk, slow to a stroll, then reverse: brake, turn around and walk back.
  paces: {
    start: { x: 0, yaw: Math.PI / 2 },
    seconds: 22,
    drive: (now: number): Partial<LocomotionInput> => {
      if (now < 3)
        return { goalX: 200, urgency: WALK_URGENCY, arriveFacing: Math.PI / 2 }
      if (now < 5)
        return { goalX: 200, urgency: STROLL_URGENCY, arriveFacing: Math.PI / 2 }
      return { goalX: -40, urgency: WALK_URGENCY, arriveFacing: -Math.PI / 2 }
    },
  },
} satisfies Record<string, { start: Pose, seconds: number, drive: Drive }>

type ScenarioName = keyof typeof scenarioDefinitions

function simulate(name: ScenarioName, seed = 7) {
  const definition = scenarioDefinitions[name]
  const run = createRun(definition.start, seed)
  run.advance(definition.seconds, definition.drive)
  return run
}

const scenarioCache = new Map<ScenarioName, ReturnType<typeof simulate>>()

function scenario(name: ScenarioName) {
  const cached = scenarioCache.get(name)
  if (cached)
    return cached
  const run = simulate(name)
  scenarioCache.set(name, run)
  return run
}

const allScenarios = Object.keys(scenarioDefinitions) as ScenarioName[]
/** The upper arm's swing about its hang: its flexion without the part that takes out the chest's pitch with each step. */
const armSwingOf = (frame: LocomotionFrame, side: 'left' | 'right') => frame.armSwing[side].flexion - frame.armSwing[side].nodCounter

describe('sidestep', () => {
  it.each([-0.55, -0.3, 0.3, 0.55, -SIDESTEP_MAX_LEGS, SIDESTEP_MAX_LEGS].flatMap(legs => [0, 0.2].map(yaw => ({ legs, yaw }))))('steps $legs legs sideways at yaw $yaw without turning or moving a planted foot', ({ legs, yaw }) => {
    const start = { x: 3, yaw }
    const goalX = start.x + legs * legLength
    const run = createRun(start)
    run.advance(8, () => ({ goalX, step: 'sidestep' as const, urgency: STROLL_URGENCY, arriveFacing: 0 }))
    const last = run.frames.at(-1)!
    expect(last.mode).toBe('idle')
    expect(Math.abs(last.root.position.x - goalX)).toBeLessThanOrEqual(0.05 * legLength)
    expect(run.frames.some(frame => frame.mode === 'turning')).toBe(false)
    expect(Math.max(...run.frames.map(frame => Math.abs(wrap(frame.root.yaw - start.yaw))))).toBeLessThanOrEqual(rad)
    expect(maxReach(run.frames)).toBeLessThanOrEqual(hardReach * legLength + 1e-9)
    expect(run.locomotion.leashClamps).toBe(0)
    const landed = bindFeet({ ...start, x: goalX })
    for (const side of sides) {
      expect(last.feet[side].planted).toBe(true)
      expect(distance(last.feet[side].target.position, landed[side].position)).toBeLessThan(1e-9)
      for (let tick = 1; tick < run.frames.length; tick++) {
        const previous = run.frames[tick - 1]!.feet[side]
        const foot = run.frames[tick]!.feet[side]
        if (previous.planted && foot.planted)
          expect(foot.target).toEqual(previous.target)
      }
    }
    const lifts = eventsOf(run.frames, 'liftOff')
    const strikes = eventsOf(run.frames, 'heelStrike')
    expect(lifts.length).toBeGreaterThanOrEqual(2)
    expect(lifts.length % 2).toBe(0)
    expect(lifts[0]!.foot).toBe(legs > 0 ? 'left' : 'right')
    expect(strikes.map(event => event.foot)).toEqual(lifts.map(event => event.foot))
    // Each foot lands on the same pair destination; no root translation can drag the planted partner there.
    strikes.forEach((strike, index) => {
      const pairDistance = Math.min(Math.abs(legs) * legLength, (Math.floor(index / 2) + 1) * 0.5 * legLength)
      const pairFeet = bindFeet({ ...start, x: start.x + Math.sign(legs) * pairDistance })
      expect(distance(strike.frame.feet[strike.foot].target.position, pairFeet[strike.foot].position)).toBeLessThan(1e-9)
    })
    const replay = createRun(start)
    replay.advance(8, () => ({ goalX, step: 'sidestep' as const, urgency: STROLL_URGENCY, arriveFacing: 0 }))
    expect(replay.frames).toEqual(run.frames)
  })

  it.each([-0.8, 0.8])('walks exactly as before for a requested sidestep of %s legs', (legs) => {
    const ordinary = createRun({ x: 0, yaw: 0 })
    const requested = createRun({ x: 0, yaw: 0 })
    ordinary.advance(10, () => ({ goalX: legs * legLength }))
    requested.advance(10, () => ({ goalX: legs * legLength, step: 'sidestep' as const }))
    expect(requested.frames).toEqual(ordinary.frames)
  })

  it('keeps unrequested sidesteps on the ordinary walk path', () => {
    const hash = createHash('sha256')
    for (const name of allScenarios) {
      const ordinary = simulate(name)
      const definition = scenarioDefinitions[name]
      const forwarded = createRun(definition.start)
      forwarded.advance(definition.seconds, now => ({ ...definition.drive(now), step: undefined }))
      expect(forwarded.frames).toEqual(ordinary.frames)
      hash.update(JSON.stringify(ordinary.frames, (_, value: unknown) => typeof value === 'number' ? Math.round(value * 1e9) / 1e9 : value))
    }
    // Ignore last-bit differences in transcendental math across V8 builds and optimization tiers. Re-pinned when the frame
    // gained `armSwing.wristFlex` and `handCurl` (hand carriage) and then the arm's `twist` and `pronation` (forearm
    // roll): without those keys the frames hash as before. Re-pinned again when a goal behind her became a reversal
    // through the stop, a goal during the settle started her at once, the turn lean came to scale with speed, and the gaze
    // came to lead her facing by at most 40 degrees. Re-pinned when a start from standing came to turn over 2 steps with its
    // gaze half a step ahead. Re-pinned when the chest came to roll and nod after the pelvis, the head to nod, the elbow
    // to trail by 0.1 s and the arm's hang floor to fall to 12 and 16 degrees. Re-pinned when a start from standing came
    // to turn about each stance hip in turn and a walking foot to finish its turn by 0.7 of the swing. Re-pinned when a
    // reversal came to turn over 2.8 steps at a steady rate, its feet to land within 55 degrees of the facings their
    // stance sweeps, and its outgoing step to lead off 0.2 L ahead. Re-pinned when the chest came to nod 2.5 degrees 0.12
    // step after the spine, the head 2.5 degrees 0.2 step after it, and the elbow to trail by 0.17 s. Re-pinned when a
    // reversal's turn came to ramp up over 0.1 of its span and down over 0.5, and to wait for a foot set before the goal.
    // Re-pinned when the elbow came to trail by 0.04 s. Re-pinned when the trunk, the neck and the head came to pitch
    // with each step as fitted to capture (`WALK_PITCH_FIT`) and the frame gained `body.midPitch` and `body.headPitch`.
    // Re-pinned when the pelvis came to travel forward and back with each step as fitted to capture (`WALK_TRAVEL_FIT`).
    // Re-pinned when the arms came to swing as fitted to capture (`WALK_ARM_FIT`). Re-pinned when the leg came to
    // reach as far at the strike as the rig's limit lets the fit to capture (`WALK_LEG_FIT`), and the swinging foot to
    // turn toe-up from where the fit puts its most toe-down. Re-pinned when the walking arm took its form from the fit
    // to capture: the elbow's two sinusoids, the clavicle's rise (`armSwing.clavElev`) and the share of the chest's
    // pitch with each step that the upper arm takes out (`armSwing.nodCounter`). Re-pinned when the walking palm came to
    // face backward of the thigh as fitted to capture (`WALK_HAND_FIT`). Re-pinned when the walking palm came to turn
    // with each stride as fitted to capture (`WALK_HAND_FIT`).
    expect(hash.digest('hex')).toBe('9d4bbdcfec80aacda2583f53143bfe0a99871a7ae9b4f30228e46f1f37177d98')
  })

  it('finishes a withdrawn pair and settles with both feet planted', () => {
    const run = createRun({ x: 0, yaw: 0 })
    run.advance(8, now => ({ goalX: now < 0.5 ? 0.55 * legLength : null, step: 'sidestep', urgency: now < 0.5 ? STROLL_URGENCY : WALK_URGENCY }))
    const last = run.frames.at(-1)!
    expect(last.mode).toBe('idle')
    expect(last.root.position.x).toBeCloseTo(0.5 * legLength)
    expect(last.feet.left.planted).toBe(true)
    expect(last.feet.right.planted).toBe(true)
    expect(eventsOf(run.frames, 'heelStrike')).toHaveLength(2)
    expect(run.frames.some(frame => frame.mode === 'turning')).toBe(false)
    const uninterrupted = createRun({ x: 0, yaw: 0 })
    uninterrupted.advance(8, () => ({ goalX: 0.55 * legLength, step: 'sidestep', urgency: STROLL_URGENCY }))
    const firstPairEnd = eventsOf(run.frames, 'heelStrike')[1]!.tick
    expect(run.frames.slice(0, firstPairEnd + 1).map(frame => frame.root))
      .toEqual(uninterrupted.frames.slice(0, firstPairEnd + 1).map(frame => frame.root))
  })

  it('finishes the pair before a replacement beyond the sidestep limit walks', () => {
    const run = createRun({ x: 0, yaw: 0 })
    run.advance(12, now => ({ goalX: now < 0.5 ? 0.55 * legLength : 2 * legLength, step: 'sidestep', urgency: STROLL_URGENCY }))
    const last = run.frames.at(-1)!
    expect(last.mode).toBe('idle')
    expect(last.root.position.x).toBeCloseTo(2 * legLength)
    // The walk turns while it steps off, so it has no turn on the spot; its turn starts where the pair ended.
    expect(run.frames.some(frame => frame.mode === 'turning')).toBe(false)
    const firstTurned = run.frames.find(frame => Math.abs(frame.root.yaw) > rad)!
    expect(firstTurned.root.position.x).toBeGreaterThanOrEqual(0.5 * legLength - 1e-9)
    expect(firstTurned.root.position.x).toBeLessThan(0.52 * legLength)
  })
})

function hip(frame: LocomotionFrame, foot: Foot): Vec3 {
  const { position, yaw } = frame.root
  const bind = traits.bindAnkles[foot]
  const cos = Math.cos(yaw)
  const sin = Math.sin(yaw)
  // pelvisLateral moves toward the character's right, (-cos, 0, sin) in world axes, and pelvisForeAft along her
  // forward, (sin, 0, cos), as the adapter writes them.
  const { pelvisLateral, pelvisForeAft } = frame.body
  return {
    x: position.x + cos * bind.x + sin * bind.z - cos * pelvisLateral + sin * pelvisForeAft,
    y: bind.y + traits.hipToAnkleY - frame.body.pelvisDrop,
    z: position.z - sin * bind.x + cos * bind.z + sin * pelvisLateral + cos * pelvisForeAft,
  }
}

function distance(a: Vec3, b: Vec3) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

function foreAft(frame: LocomotionFrame, point: Vec3) {
  const { position, yaw } = frame.root
  return (point.x - position.x) * Math.sin(yaw) + (point.z - position.z) * Math.cos(yaw)
}

function wrap(value: number) {
  return Math.atan2(Math.sin(value), Math.cos(value))
}

function eventsOf(frames: readonly LocomotionFrame[], kind: 'liftOff' | 'heelStrike') {
  return frames.flatMap((frame, tick) => frame.events.filter(event => event.kind === kind).map(event => ({ ...event, tick, frame })))
}

function maxReach(frames: readonly LocomotionFrame[]) {
  let max = 0
  for (const frame of frames) {
    for (const side of sides) {
      if (frame.feet[side].planted)
        max = Math.max(max, distance(hip(frame, side), frame.feet[side].target.position))
    }
  }
  return max
}

describe('procedural gait', () => {
  it('planted slip: a planted foot target never moves while it stays planted', () => {
    for (const name of allScenarios) {
      const { frames } = scenario(name)
      for (const side of sides) {
        let first: Vec3 | null = null
        let maxSlip = 0
        for (const frame of frames) {
          const foot = frame.feet[side]
          if (!foot.planted) {
            first = null
            continue
          }
          const origin: Vec3 = first ?? foot.target.position
          first = origin
          maxSlip = Math.max(maxSlip, distance(foot.target.position, origin))
        }
        expect(maxSlip, `${name} ${side}`).toBeLessThanOrEqual(1e-9)
      }
    }
  })

  it('walks at the depth a rebase puts her at, off the ground line', () => {
    const locomotion = createLocomotion({ traits, seed: 7, ...periodic })
    locomotion.rebase({ x: 0, yaw: Math.PI / 2, z: 3 })
    // Her feet stand beside her, 3 nearer the viewer than the ground line.
    let planted = bindFeet({ x: 0, yaw: Math.PI / 2 })
    for (const side of sides)
      planted[side].position.z += 3
    let farthest = 0
    for (let tick = 0; tick < 600; tick++) {
      const frame = locomotion.step({ now: tick * dt, goalX: 30, urgency: WALK_URGENCY, arriveFacing: Math.PI / 2, enabled: true, idleSupport: 0, plantedFeet: planted }, dt)
      planted = { left: frame.feet.left.target, right: frame.feet.right.target }
      expect(frame.root.position.z).toBe(3)
      for (const side of sides)
        farthest = Math.max(farthest, Math.abs(frame.feet[side].target.position.z - 3))
    }
    // Her feet land beside her root, not beside the ground line.
    expect(farthest).toBeLessThan(0.3 * legLength)
  })

  it('swing: the ankle is highest in the first 45 % of a swing and comes in under a quarter of that height by 90 %', () => {
    // Walking adults lift the ankle highest about a third into the swing and bring it in low over the last quarter
    // (Bandai Namco Research Motiondataset 2, walk clips, measured 2026-11-23).
    const { frames } = scenario('cruise')
    let swings = 0
    for (const side of sides) {
      let peak = { height: 0, progress: 0 }
      let late = 0
      let whole = false
      for (const [tick, frame] of frames.entries()) {
        const foot = frame.feet[side]
        if (tick * dt < 3)
          continue
        if (foot.swing === null) {
          if (whole && peak.height > 0) {
            swings++
            expect(peak.progress).toBeLessThan(0.45)
            expect(late).toBeLessThan(0.25 * peak.height)
          }
          peak = { height: 0, progress: 0 }
          late = 0
          whole = true
          continue
        }
        const height = foot.target.position.y - traits.footBaselineY
        if (height > peak.height)
          peak = { height, progress: foot.swing }
        if (foot.swing >= 0.9)
          late = Math.max(late, height)
      }
    }
    expect(swings).toBeGreaterThan(8)
  })

  it('reach: every planted ankle stays within 0.993 L of its hip without leash clamps', () => {
    let max = 0
    for (const name of allScenarios) {
      const run = scenario(name)
      const reach = maxReach(run.frames)
      max = Math.max(max, reach)
      expect(run.locomotion.leashClamps, `${name} leash clamps`).toBe(0)
      expect(reach, name).toBeLessThanOrEqual(hardReach * legLength + 1e-9)
    }
    console.info(`locomotion reach: max hip-to-ankle ${(max / legLength).toFixed(6)} L`)
  })

  it('stride variability: a long straight walk\'s stride time and length change from stride to stride, and carry into the next, as the fit to capture reads', () => {
    // `WALK_PACE_FIT`, read as `lab:motion3d walk-strides` reads it: the root mean square of the relative difference of
    // two consecutive strides over the square root of two, and the mean square difference two strides apart over one
    // apart, less one. The fit's carries are under what independent draws eased between heel strikes read, 0.2, so
    // the walk reads 0.2. The 120 Hz strike grid adds to the time's change.
    const run = createRun({ x: 0, yaw: Math.PI / 2 }, 7, traits, {})
    run.advance(1200, () => ({ goalX: 100000, arriveFacing: Math.PI / 2 }))
    const strikes = eventsOf(run.frames, 'heelStrike').filter(strike => strike.foot === 'left' && strike.tick * dt >= 5)
    const times = strikes.slice(1).map((strike, index) => (strike.tick - (strikes[index]?.tick ?? 0)) * dt)
    // The lab reads a stride's length as the hips' progress over it, as here the root's.
    const lengths = strikes.slice(1).map((strike, index) => strike.frame.root.position.x - (strikes[index]?.frame.root.position.x ?? 0))
    expect(times.length).toBeGreaterThan(800)
    const read = (values: readonly number[]) => {
      const meanSquare = (apart: number) => values.slice(apart).reduce((sum, value, k) => sum + (2 * (value - values[k]!) / (value + values[k]!)) ** 2, 0) / (values.length - apart)
      return { change: Math.sqrt(meanSquare(1) / 2), carry: meanSquare(2) / meanSquare(1) - 1 }
    }
    const [time, length] = [read(times), read(lengths)]
    console.info(`locomotion stride variability: change time ${time.change.toFixed(4)}, length ${length.change.toFixed(4)}; carry time ${time.carry.toFixed(3)}, length ${length.carry.toFixed(3)}`)
    expect(time.change / WALK_PACE_FIT.time.change).toBeGreaterThan(0.9)
    expect(time.change / WALK_PACE_FIT.time.change).toBeLessThan(1.15)
    expect(length.change / WALK_PACE_FIT.length.change).toBeGreaterThan(0.9)
    expect(length.change / WALK_PACE_FIT.length.change).toBeLessThan(1.1)
    for (const carry of [time.carry, length.carry])
      expect(Math.abs(carry - 0.2)).toBeLessThan(0.1)
  })

  it('step period: steady heel strikes at v_ref are 83 or 84 ticks apart', () => {
    const strikes = eventsOf(scenario('cruise').frames, 'heelStrike').filter(strike => strike.frame.speed === referenceSpeed)
    const gaps = strikes.slice(1).map((strike, index) => strike.tick - (strikes[index]?.tick ?? 0))
    console.info(`locomotion step period at v_ref: ${[...new Set(gaps)].sort().join(' or ')} ticks over ${gaps.length} steps`)
    expect(gaps.length).toBeGreaterThan(8)
    for (const gap of gaps) {
      expect([83, 84]).toContain(gap)
      expect(Math.abs(gap - 120 / referenceRate)).toBeLessThanOrEqual(1)
    }
  })

  it('symmetry: steady left and right steps, stances, support and arms mirror each other', () => {
    const { frames } = scenario('cruise')
    const steady = (tick: number) => tick * dt >= 3
    const strikes = eventsOf(frames, 'heelStrike').filter(strike => steady(strike.tick))
    const lengths = { left: [] as number[], right: [] as number[] }
    for (let index = 1; index < strikes.length; index++) {
      const strike = strikes[index]
      const previous = strikes[index - 1]
      if (!strike || !previous)
        continue
      const landed = strike.frame.feet[strike.foot].target.position
      const before = previous.frame.feet[previous.foot].target.position
      lengths[strike.foot].push(Math.hypot(landed.x - before.x, landed.z - before.z))
    }
    const all = [...lengths.left, ...lengths.right]
    expect(lengths.left.length).toBeGreaterThan(4)
    expect(lengths.right.length).toBeGreaterThan(4)
    expect(Math.max(...all) - Math.min(...all)).toBeLessThanOrEqual(1e-6 * legLength)

    const lifts = eventsOf(frames, 'liftOff')
    const stances: number[] = []
    for (const strike of strikes) {
      const lift = lifts.find(event => event.foot === strike.foot && event.tick > strike.tick)
      if (lift)
        stances.push(lift.tick - strike.tick)
    }
    expect(Math.max(...stances) - Math.min(...stances)).toBeLessThanOrEqual(1)

    // Two strides, starting at a support zero crossing (phase = n + 0.1).
    const start = Math.ceil(frames.find((_, tick) => steady(tick))?.phase ?? 0) + 0.1
    const window = frames.filter(frame => frame.phase >= start && frame.phase < start + 4)
    expect(window.length).toBeGreaterThan(200)
    expect(Math.abs(window.reduce((sum, frame) => sum + frame.support, 0) / window.length)).toBeLessThan(1e-3)

    // The arms swing in antiphase from one trunk drive, each as far forward of 2 degrees as back: the two arms' offsets
    // from it, the right one taken at the left's size, cancel.
    for (const name of allScenarios) {
      for (const frame of scenario(name).frames) {
        const left = armSwingOf(frame, 'left') - 2 * rad
        const right = (armSwingOf(frame, 'right') - 2 * rad) / (1 - 0.219)
        expect(Math.abs(left + right)).toBeLessThanOrEqual(1e-9)
        // Both arms take the same pitch out of the chest's nod.
        expect(frame.armSwing.left.nodCounter).toBe(frame.armSwing.right.nodCounter)
      }
    }
  })

  it('alternation: swing feet strictly alternate and one foot is always planted', () => {
    for (const name of ['cruise', 'arrive'] as const) {
      const lifts = eventsOf(scenario(name).frames, 'liftOff')
      expect(lifts.length).toBeGreaterThan(4)
      for (let index = 1; index < lifts.length; index++)
        expect(lifts[index]?.foot, `${name} lift ${index}`).not.toBe(lifts[index - 1]?.foot)
    }
    for (const name of allScenarios) {
      for (const frame of scenario(name).frames)
        expect(frame.feet.left.planted || frame.feet.right.planted, name).toBe(true)
    }
  })

  it('speed ramp: speed never changes faster than a_max', () => {
    for (const name of allScenarios) {
      const { frames } = scenario(name)
      let maxChange = 0
      for (let tick = 1; tick < frames.length; tick++)
        maxChange = Math.max(maxChange, Math.abs((frames[tick]?.speed ?? 0) - (frames[tick - 1]?.speed ?? 0)))
      expect(maxChange, name).toBeLessThanOrEqual(maxAcceleration * dt + 1e-9)
    }
    expect(Math.max(...scenario('paces').frames.map(frame => frame.speed))).toBe(referenceSpeed)
  })

  it('arrival: the root stops at the goal with both feet planted side by side', () => {
    for (const [name, goal, facing] of [['arrive', 30, Math.PI / 2], ['journey', -25, 0], ['paces', -40, -Math.PI / 2]] as const) {
      const last = scenario(name).frames.at(-1)
      expect(last, name).toBeDefined()
      if (!last)
        continue
      expect(last.mode, name).toBe('idle')
      expect(Math.abs(last.root.position.x - goal), name).toBeLessThanOrEqual(1e-3)
      expect(last.speed, name).toBe(0)
      expect(Math.abs(wrap(last.root.yaw - facing)), name).toBeLessThan(1e-9)
      expect(last.feet.left.planted && last.feet.right.planted, name).toBe(true)
      const gap = foreAft(last, last.feet.left.target.position) - foreAft(last, last.feet.right.target.position)
      expect(Math.abs(gap), name).toBeLessThan(0.05 * legLength)
    }
  })

  it('braking distance: the slide from v_ref is v_ref^2 / 2 a_max less half a tick of travel, and none from rest', () => {
    expect(brakingDistance(referenceSpeed, legLength)).toBeCloseTo(referenceSpeed ** 2 / (2 * maxAcceleration) - referenceSpeed * dt / 2, 9)
    expect(brakingDistance(maxAcceleration * dt / 2, legLength)).toBe(0)
    expect(brakingDistance(0, legLength)).toBe(0)
  })

  it('rest point: a walk that loses its goal comes to rest where the frame before said it would', () => {
    for (const [seconds, urgency] of [[0.6, WALK_URGENCY], [1.2, WALK_URGENCY], [4, WALK_URGENCY], [4, STROLL_URGENCY]] as const) {
      const run = createRun({ x: 0, yaw: Math.PI / 2 }, 7, traits, {})
      run.advance(seconds, () => ({ goalX: 500, urgency, arriveFacing: Math.PI / 2 }))
      const before = run.frames.at(-1)
      run.advance(4, () => ({ goalX: null }))
      const last = run.frames.at(-1)

      expect(before?.speed, `urgency ${urgency} ${seconds} s`).toBeGreaterThan(0)
      expect(before?.restX, `urgency ${urgency} ${seconds} s`).toBeGreaterThan(before?.root.position.x ?? Infinity)
      expect(Math.abs((last?.root.position.x ?? 0) - (before?.restX ?? 0)), `urgency ${urgency} ${seconds} s`).toBeLessThan(1e-9)
      expect(last?.restX).toBe(last?.root.position.x)
    }
  })

  it('turn: a 90 degree turn in place takes two steps and leaves both feet aligned', () => {
    const run = createRun({ x: 0, yaw: 0 })
    run.advance(2, () => ({ goalX: 0, arriveFacing: Math.PI / 2 }))
    const { frames } = run
    const lifts = eventsOf(frames, 'liftOff')
    expect(lifts.map(event => event.foot)).toEqual(['left', 'right'])
    expect(frames.filter(frame => frame.mode === 'turning')).toHaveLength(108)
    expect(frames.every(frame => frame.root.position.x === 0 && frame.speed === 0)).toBe(true)
    let maxLift = 0
    for (let tick = 1; tick < frames.length; tick++) {
      for (const side of sides) {
        const foot = frames[tick]?.feet[side]
        const previous = frames[tick - 1]?.feet[side]
        if (!foot || !previous)
          continue
        maxLift = Math.max(maxLift, foot.target.position.y - traits.footBaselineY)
        if (foot.planted && previous.planted)
          expect(distance(foot.target.position, previous.target.position)).toBe(0)
      }
    }
    expect(maxLift).toBeGreaterThan(0)
    expect(maxLift).toBeLessThanOrEqual(0.03 * legLength + 1e-12)
    const last = frames.at(-1)
    expect(last?.mode).toBe('idle')
    if (!last)
      return
    expect(last.root.yaw).toBeCloseTo(Math.PI / 2, 12)
    const aligned = bindFeet({ x: 0, yaw: Math.PI / 2 })
    for (const side of sides) {
      expect(Math.abs(wrap(last.feet[side].target.yaw - last.root.yaw))).toBeLessThan(1e-9)
      expect(distance(last.feet[side].target.position, aligned[side].position)).toBeLessThan(1e-9)
    }
  })

  it('roll contract: without a foot trait every foot stays flat', () => {
    for (const name of allScenarios) {
      for (const frame of scenario(name).frames) {
        for (const side of sides) {
          const { roll, planted } = frame.feet[side]
          expect(roll, `${name} ${side}`).toEqual({ pitch: 0, ankleOffset: [0, 0], pivot: planted ? 'flat' : 'air' })
        }
      }
    }
  })

  it('roll: heel strike pitches up, mid-stance is flat, lift-off pitches down, and the pivot point holds still', () => {
    const foot = { ankleHeight: 1, ballForward: 1.5, heelBack: 0 }
    const run = createRun({ x: 0, yaw: Math.PI / 2 }, 7, { ...traits, foot: { left: foot, right: foot } })
    run.advance(10, () => ({ goalX: 500, arriveFacing: Math.PI / 2 }))
    const { frames } = run
    const steady = (tick: number) => tick * dt >= 3
    const strikes = eventsOf(frames, 'heelStrike').filter(event => steady(event.tick))
    const lifts = eventsOf(frames, 'liftOff').filter(event => steady(event.tick))
    expect(strikes.length).toBeGreaterThan(8)
    for (const strike of strikes)
      expect(strike.frame.feet[strike.foot].roll.pitch).toBeGreaterThan(0.95 * 20 * rad)
    for (const lift of lifts)
      expect(lift.frame.feet[lift.foot].roll.pitch).toBeLessThan(-0.95 * 28 * rad)
    let flat = 0
    for (const [tick, frame] of frames.entries()) {
      for (const side of sides) {
        const { roll, planted } = frame.feet[side]
        if (!planted || !steady(tick))
          continue
        if (roll.pivot === 'flat') {
          flat++
          expect(roll.pitch).toBe(0)
          continue
        }
        // The ankle sits at `a` from the pivot when flat, and at a rotated by the pitch now: pivot = ankle - R(pitch) a.
        const a = roll.pivot === 'heel' ? [foot.heelBack, foot.ankleHeight] : [-foot.ballForward, foot.ankleHeight]
        const cos = Math.cos(roll.pitch)
        const sin = Math.sin(roll.pitch)
        expect(roll.ankleOffset[0] - (a[0] * cos - a[1] * sin) + a[0]).toBeCloseTo(0, 12)
        expect(roll.ankleOffset[1] - (a[0] * sin + a[1] * cos) + a[1]).toBeCloseTo(0, 12)
      }
    }
    expect(flat).toBeGreaterThan(100)
  })

  it('twist: the torso counter-rotates the pelvis up the spine, and the head counters the torso 80 ms late', () => {
    const { frames } = scenario('cruise')
    const steady = frames.filter((frame, tick) => tick * dt >= 3 && frame.mode === 'walking')
    expect(steady.length).toBeGreaterThan(600)
    const peak = Math.max(...steady.map(frame => Math.abs(frame.body.lowerBodyYaw)))
    // A full stride at v_ref: 6 degrees of pelvis yaw (architecture 5.2).
    expect(peak).toBeCloseTo(6 * rad, 3)
    const torso = (frame: LocomotionFrame) => frame.body.twist.lower + frame.body.twist.mid + frame.body.twist.upper
    // 0.08 s is 9.6 ticks: interpolate the torso between the frames 9 and 10 ticks earlier.
    const earlierTorso = (index: number) => {
      const near = steady[index - 9]
      const far = steady[index - 10]
      return near && far ? 0.4 * torso(near) + 0.6 * torso(far) : null
    }
    // The head counter is a critically damped link of 80 ms lag fed with minus the torso (architecture 3a): at the
    // stride frequency it follows minus the torso of 80 ms earlier, a little smaller (0.95 at 0.9 Hz).
    const pairs = steady.flatMap((frame, index) => {
      const earlier = earlierTorso(index)
      return earlier === null ? [] : [[frame.body.twist.head, -earlier] as const]
    })
    const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length
    const heads = pairs.map(([head]) => head)
    const counters = pairs.map(([, counter]) => counter)
    const [mh, mc] = [mean(heads), mean(counters)]
    const covariance = mean(pairs.map(([head, counter]) => (head - mh) * (counter - mc)))
    const spread = (values: readonly number[], m: number) => Math.sqrt(mean(values.map(value => (value - m) ** 2)))
    expect(covariance / (spread(heads, mh) * spread(counters, mc))).toBeGreaterThan(0.99)
    expect(spread(heads, mh) / spread(counters, mc)).toBeGreaterThan(0.9)
    expect(spread(heads, mh) / spread(counters, mc)).toBeLessThanOrEqual(1)
    // The torso's counter-rotation runs ahead of the pelvis's twist (walking adults' shoulder girdle reaches its turn
    // before the pelvis reaches its own): minus the torso matches the pelvis yaw best some 8 to 30 ticks later, and
    // its size is the segments' shares, 0.6 of the pelvis's.
    const pelvis = steady.map(frame => frame.body.lowerBodyYaw)
    const torsos = steady.map(torso)
    const match = (shift: number) => mean(torsos.slice(0, torsos.length - 60).map((value, index) => -value * (pelvis[index + shift] ?? 0)))
    let best = 0
    for (let shift = 0; shift <= 60; shift++) {
      if (match(shift) > match(best))
        best = shift
    }
    expect(best).toBeGreaterThanOrEqual(8)
    expect(best).toBeLessThanOrEqual(30)
    const torsoPeak = Math.max(...torsos.map(Math.abs))
    expect(torsoPeak).toBeGreaterThan(0.55 * peak)
    expect(torsoPeak).toBeLessThan(0.62 * peak)
  })

  it('twist chain: each torso segment and the head answer the segment below, so stopping the drive at once does not snap them', () => {
    // Architecture 3a: a lag is a critically damped link. Halting the gait near the pelvis yaw's peak stops the drive in
    // one tick; each segment keeps most of its yaw on that tick and settles, where a sample of the phase drops to zero.
    const run = createRun({ x: 0, yaw: Math.PI / 2 })
    let stopAt = Number.POSITIVE_INFINITY
    run.advance(6, (now) => {
      const last = run.frames.at(-1)
      if (stopAt === Number.POSITIVE_INFINITY && now > 4 && last && Math.abs(last.body.lowerBodyYaw) > 0.8 * 6 * rad)
        stopAt = now
      return { goalX: 500, arriveFacing: Math.PI / 2, enabled: now < stopAt }
    })
    const { frames } = run
    const halt = frames.findIndex((frame, tick) => tick > 120 && frame.mode === 'idle')
    expect(halt).toBeGreaterThan(4 * 120)
    const reads = [
      (frame: LocomotionFrame) => frame.body.twist.lower,
      (frame: LocomotionFrame) => frame.body.twist.mid,
      (frame: LocomotionFrame) => frame.body.twist.upper,
      (frame: LocomotionFrame) => frame.body.twist.head,
    ]
    for (const read of reads) {
      const before = read(frames[halt - 1] as LocomotionFrame)
      expect(Math.abs(before)).toBeGreaterThan(0.5 * rad)
      expect(Math.abs(read(frames[halt] as LocomotionFrame))).toBeGreaterThan(0.5 * Math.abs(before))
      expect(Math.abs(read(frames.at(-1) as LocomotionFrame))).toBeLessThan(1e-3 * rad)
    }
  })

  it('arm swing: the two arms\' sizes are the fit to capture, and the clavicle protracts and rises', () => {
    const { frames } = scenario('cruise')
    const steady = frames.filter((frame, tick) => tick * dt >= 3 && frame.mode === 'walking')
    const range = (read: (frame: LocomotionFrame) => number) => Math.max(...steady.map(read)) - Math.min(...steady.map(read))
    const both = (read: (frame: LocomotionFrame, side: 'left' | 'right') => number) => (range(frame => read(frame, 'left')) + range(frame => read(frame, 'right'))) / 2
    // The trunk's three lag links pass the stride frequency at 0.99 of its size, and this walk is a full stride.
    for (const [size, fitted] of [
      [both(armSwingOf), WALK_ARM_FIT.swing],
      [both((frame, side) => frame.armSwing[side].elbowFlex), WALK_ARM_FIT.elbow],
      [both((frame, side) => frame.armSwing[side].clavProt), WALK_ARM_FIT.clavicle],
      [both((frame, side) => frame.armSwing[side].clavElev), WALK_ARM_FIT.clavicleRise],
    ] as const) {
      expect(size).toBeLessThanOrEqual(fitted * rad)
      expect(size).toBeGreaterThan(0.98 * fitted * rad)
    }
    const swing = steady.map(frame => armSwingOf(frame, 'left'))
    // Each arm swings as far forward of its 2 degrees as back.
    expect(Math.max(...swing) - 2 * rad).toBeCloseTo(2 * rad - Math.min(...swing), 6)
    for (const frame of steady) {
      const arm = frame.armSwing.left
      // Forward of 2 degrees the clavicle protracts and rises; behind it, it retracts and falls. It leads the arm by
      // 26 ms, over which the arm moves under 1 degree, so the signs are compared beyond that.
      if (Math.abs(armSwingOf(frame, 'left') - 2 * rad) > 1 * rad) {
        expect(Math.sign(arm.clavProt)).toBe(Math.sign(armSwingOf(frame, 'left') - 2 * rad))
        expect(Math.sign(arm.clavElev)).toBe(Math.sign(armSwingOf(frame, 'left') - 2 * rad))
      }
      // The hang's floor runs from 12 degrees out at the back to 16 in front.
      expect(arm.abduct).toBeGreaterThanOrEqual(11.5 * rad)
      expect(arm.abduct).toBeLessThanOrEqual(16 * rad + 1e-9)
    }
  })

  it.each([
    { pace: 'the reference pace', urgency: WALK_URGENCY },
    { pace: 'a stroll, whose smaller swing keeps the form', urgency: STROLL_URGENCY },
  ])('arm swing at $pace: the elbow bends by two sinusoids at the lags fitted to capture, and the upper arm takes the fitted share out of the chest\'s nod', ({ urgency }) => {
    const run = createRun({ x: 0, yaw: Math.PI / 2 })
    run.advance(12, () => ({ goalX: 500, urgency, arriveFacing: Math.PI / 2 }))
    const steady = run.frames.filter((frame, tick) => tick * dt >= 4 && frame.mode === 'walking')
    const peaks = (values: readonly number[]) => values.flatMap((value, index) => index > 0 && index < values.length - 1 && value > (values[index - 1] ?? 0) && value >= (values[index + 1] ?? 0) ? [index] : [])
    const shoulder = peaks(steady.map(frame => armSwingOf(frame, 'left')))
    expect(shoulder.length).toBeGreaterThan(4)
    const [first, last] = [shoulder[0] ?? 0, shoulder.at(-1) ?? 0]
    const stride = (last - first) / (shoulder.length - 1)
    // The sinusoid of `cycles` a stride in a series over whole strides, as its parts in and out of step.
    const sinusoid = (read: (frame: LocomotionFrame) => number, cycles: number) => {
      const values = steady.slice(first, last).map(read)
      const turn = (index: number) => 2 * Math.PI * cycles * index / stride
      return [values.reduce((sum, value, index) => sum + value * Math.cos(turn(index)), 0), values.reduce((sum, value, index) => sum + value * Math.sin(turn(index)), 0)] as const
    }
    const bend = (frame: LocomotionFrame) => frame.armSwing.left.elbowFlex
    const [swung, once, twice] = [sinusoid(frame => armSwingOf(frame, 'left'), 1), sinusoid(bend, 1), sinusoid(bend, 2)]
    // The elbow's sinusoid once a stride trails the upper arm's by `elbowLag` of a stride. The bend as a whole peaks a
    // little sooner, because its second sinusoid peaks before its first.
    const elbowLag = (Math.atan2(once[1], once[0]) - Math.atan2(swung[1], swung[0])) / (2 * Math.PI)
    expect(elbowLag - Math.round(elbowLag)).toBeCloseTo(WALK_ARM_FIT.elbowLag, 2)
    // The second sinusoid's two parts, with the stride's angle counted from the first's peak, over the first's size.
    const turn = 2 * Math.atan2(once[1], once[0])
    expect((twice[0] * Math.cos(turn) + twice[1] * Math.sin(turn)) / Math.hypot(...once)).toBeCloseTo(WALK_ARM_FIT.elbowSecondInStep, 1)
    expect((twice[1] * Math.cos(turn) - twice[0] * Math.sin(turn)) / Math.hypot(...once)).toBeCloseTo(WALK_ARM_FIT.elbowSecondLate, 1)
    // The elbow's straightest is the 2 degrees it hangs at, to a tenth of a degree: the form's lowest point is its floor.
    const bends = steady.map(bend)
    expect(Math.min(...bends)).toBeGreaterThan(1.9 * rad)
    expect(Math.min(...bends)).toBeLessThan(2.1 * rad)
    // It goes on straightening through the back swing: its straightest comes after the upper arm is furthest back.
    const back = peaks(steady.map(frame => -armSwingOf(frame, 'left')))
    const straight = peaks(bends.map(value => -value))
    for (const index of back.slice(0, -1)) {
      const next = straight.find(low => low >= index - 0.25 * stride)
      expect(next, `the elbow's straightest after tick ${index}`).toBeDefined()
      expect(((next ?? 0) - index) / stride).toBeGreaterThan(0.05)
      expect(((next ?? 0) - index) / stride).toBeLessThan(0.25)
    }
    // The chest's pitch with each step is what its three links pitch about their means; the lean is steady here.
    const chest = (frame: LocomotionFrame) => frame.body.spinePitch + frame.body.midPitch + frame.body.chestPitch
    const mean = (read: (frame: LocomotionFrame) => number) => steady.slice(first, last).reduce((sum, frame) => sum + read(frame), 0) / (last - first)
    const [chestMean, counterMean] = [mean(chest), mean(frame => frame.armSwing.left.nodCounter)]
    for (const frame of steady.slice(first, last))
      expect(frame.armSwing.left.nodCounter - counterMean).toBeCloseTo(WALK_ARM_FIT.counter * (chest(frame) - chestMean), 4)
  })

  it('upper body: the chest rolls against the pelvis list, and the pelvis travels and each link pitches with the step as fitted to capture', () => {
    const { frames } = scenario('cruise')
    const steady = frames.filter((frame, tick) => tick * dt >= 3 && frame.mode === 'walking')
    const range = (read: (frame: LocomotionFrame) => number) => Math.max(...steady.map(read)) - Math.min(...steady.map(read))
    // The phase, within its step, at which `read` peaks; the mean over the steady steps.
    const peakPhase = (read: (frame: LocomotionFrame) => number) => {
      const values = steady.map(read)
      const peaks = values.flatMap((value, k) => k > 0 && k < values.length - 1 && value > values[k - 1]! && value >= values[k + 1]! ? [steady[k]!.phase] : [])
      expect(peaks.length).toBeGreaterThan(4)
      const angle = Math.atan2(peaks.reduce((sum, phase) => sum + Math.sin(2 * Math.PI * phase), 0), peaks.reduce((sum, phase) => sum + Math.cos(2 * Math.PI * phase), 0))
      return angle / (2 * Math.PI)
    }
    const after = (late: number, early: number) => late - early - Math.round(late - early)
    // The chest takes back 0.35 of the pelvis list, 0.06 step after it.
    expect(range(frame => frame.body.chestCounterRoll) / range(frame => frame.body.lowerBodyRoll)).toBeCloseTo(0.35, 2)
    expect(after(peakPhase(frame => frame.body.chestCounterRoll), peakPhase(frame => -frame.body.lowerBodyRoll))).toBeCloseTo(0.06, 2)
    // Each link pitches by its fitted size, most forward its fitted lag after a heel strike as the lab reads one, which
    // is 0.045 step before the phase's own. The head's own link takes what leaves the five links' pitches adding up to
    // the head's fitted pitch in the world.
    const links: Record<keyof typeof WALK_PITCH_FIT, (frame: LocomotionFrame) => number> = {
      lower: frame => frame.body.spinePitch,
      mid: frame => frame.body.midPitch,
      upper: frame => frame.body.chestPitch,
      neck: frame => frame.body.neckPitch,
      headInWorld: frame => frame.body.spinePitch + frame.body.midPitch + frame.body.chestPitch + frame.body.neckPitch + frame.body.headPitch,
    }
    for (const part of ['lower', 'mid', 'upper', 'neck', 'headInWorld'] as const) {
      expect(range(links[part]) / 2 / rad, part).toBeCloseTo(WALK_PITCH_FIT[part].degrees, 2)
      expect(after(peakPhase(links[part]), WALK_PITCH_FIT[part].lag - 0.045), part).toBeCloseTo(0, 2)
    }
    // The pelvis is furthest ahead of its average progress its fitted lag after that strike, and its forward speed
    // swings by the fitted share of the walking speed: the travel is that share of the step length over 2 pi.
    expect(after(peakPhase(frame => frame.body.pelvisForeAft), WALK_TRAVEL_FIT.lag - 0.045)).toBeCloseTo(0, 2)
    const steps = steady.reduce((sum, frame, k) => k ? sum + after(frame.phase, steady[k - 1]!.phase) : 0, 0)
    const stepLength = Math.hypot(steady.at(-1)!.root.position.x - steady[0]!.root.position.x, steady.at(-1)!.root.position.z - steady[0]!.root.position.z) / steps
    expect(range(frame => frame.body.pelvisForeAft) / 2 / (stepLength / (2 * Math.PI))).toBeCloseTo(WALK_TRAVEL_FIT.share, 2)
  })

  it('arm swing: the right arm swings 0.781 of the left, the mean overground asymmetry', () => {
    const { frames } = scenario('cruise')
    const steady = frames.filter((frame, tick) => tick * dt >= 3 && frame.mode === 'walking')
    const range = (side: 'left' | 'right') => {
      const swing = steady.map(frame => armSwingOf(frame, side))
      return Math.max(...swing) - Math.min(...swing)
    }
    expect(range('right') / range('left')).toBeCloseTo(1 - 0.219, 3)
  })

  it('arm pendulums: each arm follows the shoulder girdle 25.9 ms late', () => {
    // bands-v5 walk `chain.shoulder-upperArm.lagMs` p50 25.9 ms. A walk whose strides keep one form, so each swing's own
    // timing does not move the crossings.
    const run = createRun({ x: 0, yaw: Math.PI / 2 }, 7, traits, { variability: { pace: 1, form: 0 } })
    run.advance(120, () => ({ goalX: 100000, arriveFacing: Math.PI / 2 }))
    // Upward zero crossings of a forward swing, interpolated between ticks, while walking after 5 s.
    const crossings = (read: (frame: LocomotionFrame) => number) => run.frames.flatMap((frame, tick) => {
      const previous = run.frames[tick - 1]
      if (!previous || tick * dt < 5 || frame.mode !== 'walking' || previous.mode !== 'walking')
        return []
      const [a, b] = [read(previous), read(frame)]
      return a < 0 && b >= 0 ? [(tick - 1 + a / (a - b)) * dt] : []
    })
    const arm = crossings(frame => armSwingOf(frame, 'left') - 2 * rad)
    const clavicle = crossings(frame => frame.armSwing.left.clavProt)
    const lags = arm.flatMap(time => clavicle.filter(clav => clav <= time).slice(-1).map(clav => time - clav))
    const mean = lags.reduce((sum, value) => sum + value, 0) / lags.length
    expect(lags.length).toBeGreaterThan(60)
    expect(Math.abs(mean - 0.0259)).toBeLessThan(0.002)
  })

  it('arm pendulums: a halt leaves each arm on the swing it had and lets the trunk\'s links carry it to rest', () => {
    // Stopping the drive at once near the left arm's forward peak: the arm keeps its swing on that tick and settles, where
    // a swing sampled from the leg phase drops to rest in one tick.
    const run = createRun({ x: 0, yaw: Math.PI / 2 })
    // The left arm's forward swing: half its swing, at its share of the two arms' mean.
    const leftForward = WALK_ARM_FIT.swing / 2 / (1 - 0.219 / 2) * rad
    let stopAt = Number.POSITIVE_INFINITY
    run.advance(6, (now) => {
      const last = run.frames.at(-1)
      if (stopAt === Number.POSITIVE_INFINITY && now > 4 && last && last.armSwing.left.flexion - 2 * rad > 0.8 * leftForward)
        stopAt = now
      return { goalX: 500, arriveFacing: Math.PI / 2, enabled: now < stopAt }
    })
    const { frames } = run
    const halt = frames.findIndex((frame, tick) => tick > 120 && frame.mode === 'idle')
    expect(halt).toBeGreaterThan(4 * 120)
    const swing = (frame: LocomotionFrame | undefined) => (frame?.armSwing.left.flexion ?? 0) - 2 * rad
    expect(swing(frames[halt - 1])).toBeGreaterThan(0.8 * leftForward)
    expect(swing(frames[halt])).toBeGreaterThan(0.5 * swing(frames[halt - 1]))
    expect(Math.abs(swing(frames.at(-1)))).toBeLessThan(1e-3 * rad)
  })

  it('variation streams: the strides and the form draw from their own seeded streams, and the first-foot draw is unchanged', () => {
    const walks = (variability: GaitVariability | undefined, seed = 7) => {
      const run = createRun({ x: 0, yaw: Math.PI / 2 }, seed, traits, variability ? { variability } : {})
      // Six walks onward, each departing from a centred stance with no turn, so the seed's own stream picks the first foot.
      run.advance(60, now => ({ goalX: 60 * (1 + Math.floor(now / 10)), arriveFacing: Math.PI / 2 }))
      const strikes = eventsOf(run.frames, 'heelStrike')
      const firstFeet = run.frames.flatMap((frame, tick) => frame.mode === 'starting' && run.frames[tick - 1]?.mode !== 'starting' ? [eventsOf(run.frames.slice(tick), 'liftOff')[0]?.foot] : [])
      return { strikes: strikes.map(strike => strike.tick).join(), firstFeet: firstFeet.join(), arms: run.frames.map(frame => frame.armSwing.left.flexion.toFixed(9)).join() }
    }
    const product = walks(undefined)
    const periodicWalk = walks({ pace: 0, form: 0 })
    const stridesOnly = walks({ pace: 1, form: 0 })
    expect(product.firstFeet.split(',').length).toBeGreaterThanOrEqual(6)
    expect(product.firstFeet).toBe(periodicWalk.firstFeet)
    expect(product.strikes).not.toBe(periodicWalk.strikes)
    expect(walks(undefined, 8).strikes).not.toBe(product.strikes)
    // The form's streams move no stride.
    expect(stridesOnly.strikes).toBe(product.strikes)
    expect(stridesOnly.arms).not.toBe(product.arms)
    expect(walks(undefined, 8).arms).not.toBe(product.arms)
  })

  it('stride form: a walk that varies its form keeps the root, the phase, the feet and the leash of the walk that does not', () => {
    const walk = (form: number) => {
      const run = createRun({ x: 0, yaw: 0 }, 7, traits, { variability: { pace: 1, form } })
      // Walks out and back with turns, starts and stops, where the legs are nearest their reach.
      run.advance(90, now => ({ goalX: Math.floor(now / 9) % 2 ? -40 : 55, arriveFacing: 0 }))
      return run
    }
    const plain = walk(0)
    const varied = walk(1)
    const planned = (frame: LocomotionFrame) => ({ mode: frame.mode, root: frame.root, phase: frame.phase, speed: frame.speed, feet: frame.feet, events: frame.events })
    expect(varied.frames.map(planned)).toEqual(plain.frames.map(planned))
    expect(varied.locomotion.leashClamps).toBe(plain.locomotion.leashClamps)
    // The pelvis's own travel never lowers it past the reach floor's limit of 0.05 L under the bob.
    const drops = varied.frames.map((frame, tick) => frame.body.pelvisDrop - plain.frames[tick]!.body.pelvisDrop)
    expect(Math.max(...drops)).toBeLessThan(0.05 * legLength)
    expect(Math.max(...drops.map(Math.abs))).toBeGreaterThan(0)
    // The arms, the chest and the pelvis do differ, and none of them steps while she walks. A sinusoid moves by 0.019
    // of its range in its fastest tick at the walk's stride rate and by 0.038 at its step rate; a stride that differs
    // from the last moves a channel by at most a half more.
    const channels: Record<string, { read: (frame: LocomotionFrame) => number, cycles: 1 | 2 }> = {
      flexion: { read: frame => frame.armSwing.left.flexion, cycles: 1 },
      elbow: { read: frame => frame.armSwing.right.elbowFlex, cycles: 1 },
      clavicle: { read: frame => frame.armSwing.left.clavProt, cycles: 1 },
      chest: { read: frame => frame.body.midPitch, cycles: 2 },
      travel: { read: frame => frame.body.pelvisForeAft, cycles: 2 },
    }
    const walking = (tick: number) => varied.frames[tick]!.mode === 'walking'
    for (const [name, { read, cycles }] of Object.entries(channels)) {
      const values = varied.frames.map(read)
      const walked = values.filter((_, tick) => walking(tick))
      const fastest = Math.max(...values.slice(1).map((value, tick) => walking(tick) && walking(tick + 1) ? Math.abs(value - values[tick]!) : 0))
      expect(varied.frames.some((frame, tick) => read(frame) !== read(plain.frames[tick]!)), name).toBe(true)
      expect(fastest / (Math.max(...walked) - Math.min(...walked)), name).toBeLessThan(1.5 * 0.019 * cycles)
    }
  })

  it('stride form: where a planted foot out of reach holds the root back, the stride\'s own pelvis travel does not change how far', () => {
    const yaw = Math.PI / 2
    // A foot planted high and behind holds the root on the leash from the first steps.
    const planted: Record<Foot, FootAnchor> = { left: { position: { x: 0, y: 1, z: -1 }, yaw }, right: { position: { x: -9.2, y: 10.2, z: 1 }, yaw } }
    const roots = [0, 1].map((form) => {
      const locomotion = createLocomotion({ traits, seed: 7, variability: { pace: 1, form } })
      locomotion.rebase({ x: 0, yaw })
      const frames = Array.from({ length: 160 }, (_, tick) => locomotion.step({ now: tick * dt, goalX: 55, urgency: WALK_URGENCY, arriveFacing: yaw, enabled: true, idleSupport: 1, plantedFeet: planted }, dt))
      return { frames, x: frames.map(frame => frame.root.position.x), clamps: locomotion.leashClamps }
    })
    expect(roots[0]!.clamps).toBeGreaterThan(0)
    expect(roots[1]!.x).toEqual(roots[0]!.x)
    // Nor does it take a planted ankle past the leash's reach, where the walk without it keeps the ankle there.
    const over = roots[1]!.frames.map((frame, tick) => maxReach([frame]) - Math.max(hardReach * legLength, maxReach([roots[0]!.frames[tick]!])))
    expect(Math.max(...over)).toBeLessThanOrEqual(1e-9)
  })

  it('start and stop: the root waits 0.22 s while the weight moves, and the lean overshoots once after arrival', () => {
    const { frames } = scenario('arrive')
    // The first frame after the rebase is idle; then 0.22 s of 'starting' before the root first moves.
    const moved = frames.findIndex(frame => frame.root.position.x !== 0)
    expect((moved - 1) * dt).toBeGreaterThanOrEqual(0.22)
    expect((moved - 1) * dt).toBeLessThan(0.22 + 2 * dt)
    const preparation = frames.slice(1, moved)
    expect(preparation.every(frame => frame.mode === 'starting' && frame.speed === 0)).toBe(true)
    expect(Math.abs(preparation.at(-1)?.support ?? 0)).toBeGreaterThan(0.25)
    expect(Math.min(...preparation.map(frame => frame.body.spinePitch))).toBeLessThan(0)
    expect(eventsOf(preparation, 'liftOff')).toHaveLength(0)
    // After the speed reaches 0 the trunk swings past upright once (the deceleration leans it back) and returns.
    const stopped = frames.findIndex((frame, tick) => tick > moved && frame.speed === 0)
    const after = frames.slice(stopped).map(frame => frame.body.spinePitch)
    const crossings = after.slice(1).filter((value, index) => Math.sign(value) !== Math.sign(after[index] ?? 0) && value !== 0)
    expect(crossings.length).toBeGreaterThanOrEqual(1)
    expect(Math.abs(after.at(-1) ?? 1)).toBeLessThan(0.05 * rad)
  })

  it('look ahead: a start that turns sweeps the gaze to the heading ahead of the body, and a walk names its heading', () => {
    const run = createRun({ x: 0, yaw: 0 })
    run.advance(4, () => ({ goalX: -60, arriveFacing: 0 }))
    // She turns to face -x (-90 degrees) while she steps off, with no turn on the spot.
    expect(run.frames.some(frame => frame.mode === 'turning')).toBe(false)
    const done = run.frames.findIndex(frame => Math.abs(frame.root.yaw + Math.PI / 2) < 1e-9)
    expect(done).toBeGreaterThan(150)
    expect(done).toBeLessThan(300)
    // Until then the look-ahead runs ahead of her facing, never past the heading, by 25 to 45 degrees at its largest.
    let lead = 0
    for (const frame of run.frames.slice(0, done)) {
      expect(frame.lookAhead).toBeLessThanOrEqual(frame.root.yaw + 1e-9)
      expect(frame.lookAhead).toBeGreaterThanOrEqual(-Math.PI / 2 - 1e-9)
      lead = Math.max(lead, frame.root.yaw - frame.lookAhead)
    }
    expect(lead).toBeGreaterThan(25 * rad)
    expect(lead).toBeLessThan(45 * rad)
    // Re-pinned from 3 degrees a tick when a start from standing came to turn over 2 steps with its gaze half a step ahead,
    // ramped in over the 0.22 s preparation: the sweep stays a pursuit, under the 4 degrees a tick that the gaze reads as
    // a new shift.
    const rates = run.frames.slice(1, done).map((frame, tick) => Math.abs(frame.lookAhead - (run.frames[tick]?.lookAhead ?? 0)))
    expect(Math.max(...rates)).toBeLessThan(3.5 * rad)
    const walking = run.frames.slice(done).filter(frame => frame.mode === 'walking')
    expect(walking.length).toBeGreaterThan(50)
    for (const frame of walking)
      expect(frame.lookAhead - frame.root.yaw).toBeCloseTo(0, 12)
  })

  it('start: from standing the gaze leaves before the first foot, which lands with her body turned toward travel', () => {
    const run = createRun({ x: 0, yaw: 0 })
    run.advance(2, () => ({ goalX: -60, arriveFacing: 0 }))
    const liftAt = run.frames.findIndex(frame => frame.events.some(event => event.kind === 'liftOff'))
    const strikeAt = run.frames.findIndex(frame => frame.events.some(event => event.kind === 'heelStrike'))
    const lift = run.frames[liftAt]!
    const midSwing = run.frames[Math.round((liftAt + strikeAt) / 2)]!
    const strike = run.frames[strikeAt]!
    // The loaded hip has begun to turn with the weight shift as the first foot lifts, and the gaze is well on its way.
    expect(lift.root.yaw).toBeLessThan(-3 * rad)
    expect(lift.root.yaw).toBeGreaterThan(-10 * rad)
    expect(lift.root.yaw - lift.lookAhead).toBeGreaterThan(30 * rad)
    // The hips point down the path while the foot is in the air: in one minimum-jerk sweep they stood 9 degrees round
    // at mid-swing and 38 at the strike, so the foot swept out sideways from a body square to the viewer.
    expect(midSwing.root.yaw).toBeLessThan(-30 * rad)
    expect(strike.root.yaw).toBeLessThan(-45 * rad)
    // The swinging foot turns with the opening hip and comes in pointing where it lands: by mid-swing it has made most of
    // its turn (half of it when it turned over the whole swing).
    const foot = run.frames[liftAt]!.events.find(event => event.kind === 'liftOff')!.foot
    const turned = (midSwing.feet[foot].target.yaw - lift.feet[foot].target.yaw) / (strike.feet[foot].target.yaw - lift.feet[foot].target.yaw)
    expect(turned).toBeGreaterThan(0.75)
    // The standing foot still lifts within 60 degrees of her facing.
    const second = run.frames.slice(strikeAt).find(frame => frame.events.some(event => event.kind === 'liftOff'))!
    expect(second.root.yaw).toBeGreaterThan(-60 * rad)
  })

  it('look ahead: a turn-around sweeps to its final facing over every step but the last', () => {
    const run = createRun({ x: 0, yaw: 0 })
    run.advance(3, () => ({ goalX: 0, arriveFacing: Math.PI }))
    const turning = run.frames.filter(frame => frame.mode === 'turning')
    // Four steps of 54 ticks: the look-ahead leaves the facing at rest, moves no faster than a minimum-jerk move over
    // three steps, and names the final facing as the last step starts, one step ahead of the body.
    expect(turning.length).toBe(216)
    expect(Math.abs(turning[0]?.lookAhead ?? 1)).toBeLessThan(1e-3)
    const rates = turning.slice(1).map((frame, tick) => Math.abs(frame.lookAhead - (turning[tick]?.lookAhead ?? 0)))
    expect(Math.max(...rates)).toBeLessThan(1.01 * 1.875 * Math.PI / 162)
    for (const frame of turning.slice(161))
      expect(Math.abs(frame.lookAhead)).toBeCloseTo(Math.PI, 12)
  })

  it('carries the planted toe-off pitch into the swing while braking', () => {
    const foot = { ankleHeight: 1, ballForward: 1.5, heelBack: 0.25 }
    const run = createRun({ x: 0, yaw: Math.PI / 2 }, 7, { ...traits, foot: { left: foot, right: foot } })
    run.advance(6, () => ({ goalX: 3 * legLength, arriveFacing: Math.PI / 2 }))
    const lifts = eventsOf(run.frames, 'liftOff').filter(event => event.frame.mode === 'stopping' && event.frame.weight === 1)
    expect(lifts.length).toBeGreaterThan(0)
    for (const event of lifts) {
      const planted = run.frames[event.tick - 1]!.feet[event.foot]
      expect(planted.planted).toBe(true)
      expect(Math.abs(event.frame.feet[event.foot].roll.pitch - planted.roll.pitch)).toBeLessThan(2 * rad)
    }
  })

  it('faces travel before stepping to an ordinary short goal', () => {
    const run = createRun({ x: 0, yaw: 0 })
    run.advance(8, () => ({ goalX: 0.3 * legLength, arriveFacing: 0 }))
    const moving = run.frames.find(frame => frame.speed > 0)
    expect(moving?.root.yaw).toBeCloseTo(Math.PI / 2)
    expect(run.frames.at(-1)?.root.position.x).toBeCloseTo(0.3 * legLength)
    expect(run.frames.at(-1)?.root.yaw).toBeCloseTo(0)
  })

  it('retargets an arrival turn during braking', () => {
    const run = createRun({ x: 0, yaw: Math.PI / 2 })
    const goalX = 3 * legLength
    const drive = () => ({ goalX, arriveFacing: 0 })
    while (!run.frames.some(frame => frame.mode === 'stopping') && run.frames.length < 600)
      run.advance(dt, drive)
    expect(run.frames.at(-1)?.mode).toBe('stopping')
    const braking = run.frames.length
    run.advance(6, () => ({ goalX, arriveFacing: Math.PI / 4 }))
    expect(run.frames.at(-1)?.root.yaw).toBeCloseTo(Math.PI / 4)
    expect(run.frames.slice(braking).some(frame => frame.mode === 'turning')).toBe(false)
  })

  it('carries yaw speed from an in-place turn into the weight shift', () => {
    const run = createRun({ x: 0, yaw: -Math.PI / 2 })
    run.advance(3, () => ({ goalX: 5 * legLength, arriveFacing: Math.PI / 2 }))
    const handoff = run.frames.findIndex((frame, i) => frame.mode === 'starting' && run.frames[i - 1]?.mode === 'turning')
    expect(handoff).toBeGreaterThan(1)
    const lastTurn = run.frames[handoff - 1]!.root.yaw - run.frames[handoff - 2]!.root.yaw
    const firstShift = run.frames[handoff]!.root.yaw - run.frames[handoff - 1]!.root.yaw
    expect(firstShift / lastTurn).toBeGreaterThan(0.8)
  })

  it('turn easing: a turn leaves and reaches its facing at rest and never stops between its steps', () => {
    const run = createRun({ x: 0, yaw: 0 })
    run.advance(2, () => ({ goalX: 0, arriveFacing: Math.PI / 2 }))
    const turning = run.frames.filter(frame => frame.mode === 'turning')
    const rates = turning.map((frame, tick) => Math.abs(frame.root.yaw - (turning[tick - 1]?.root.yaw ?? 0)))
    // Two steps of 54 ticks from yaw 0; a linear step moves pi/4 / 54 per tick.
    const linear = Math.PI / 4 / 54
    expect(rates[0]).toBeLessThan(0.05 * linear)
    expect(rates[107]).toBeLessThan(0.05 * linear)
    expect(Math.abs((rates[54] ?? 0) - (rates[53] ?? 0))).toBeLessThan(0.05 * linear)
    expect(Math.min(...rates.slice(20, 88))).toBeGreaterThan(0.9 * linear)
    expect(turning[53]?.root.yaw).toBeCloseTo(Math.PI / 4, 12)
    expect(turning.at(-1)?.root.yaw).toBeCloseTo(Math.PI / 2, 12)
  })

  it('continuity: start, stop and turn blends change no channel faster than steady walking does', () => {
    // The adapter blends the gait over the idle pose by the gait weight.
    const channels: Array<[string, (frame: LocomotionFrame) => number, number]> = [
      ...pelvisChannels.map(channel => [channel, (frame: LocomotionFrame) => frame.weight * frame.body[channel], 0.001 * legLength] as [string, (frame: LocomotionFrame) => number, number]),
      ...angleChannels.map(channel => [channel, (frame: LocomotionFrame) => frame.weight * frame.body[channel], 0.05 * rad] as [string, (frame: LocomotionFrame) => number, number]),
      ['support', frame => frame.support, 0],
      ...sides.flatMap(side => [
        [`${side} flexion`, (frame: LocomotionFrame) => frame.weight * frame.armSwing[side].flexion, 0.05 * rad],
        [`${side} elbowFlex`, (frame: LocomotionFrame) => frame.weight * frame.armSwing[side].elbowFlex, 0.05 * rad],
      ] as Array<[string, (frame: LocomotionFrame) => number, number]>),
    ]
    const maxStep = (frames: readonly LocomotionFrame[], read: (frame: LocomotionFrame) => number) => {
      let max = 0
      for (let tick = 1; tick < frames.length; tick++) {
        const frame = frames[tick]
        const previous = frames[tick - 1]
        if (frame && previous)
          max = Math.max(max, Math.abs(read(frame) - read(previous)))
      }
      return max
    }
    for (const name of ['journey', 'arrive', 'paces'] as const) {
      const { frames } = scenario(name)
      // Steady walking: consecutive cruise frames of this scenario at an unchanged speed.
      const steadyPairs = frames.flatMap((frame, tick) => {
        const previous = frames[tick - 1]
        return previous && frame.mode === 'walking' && previous.mode === 'walking' && frame.speed === previous.speed ? [[previous, frame]] : []
      })
      expect(steadyPairs.length, name).toBeGreaterThan(100)
      for (const [channel, read, floor] of channels) {
        const steadyStep = Math.max(...steadyPairs.map(pair => maxStep(pair, read)))
        expect(maxStep(frames, read), `${name} ${channel}`).toBeLessThanOrEqual(Math.max(1.5 * steadyStep, floor))
      }
    }
    for (const name of ['journey', 'arrive', 'paces'] as const) {
      const { frames } = scenario(name)
      expect(maxStep(frames, frame => frame.weight), name).toBeLessThanOrEqual(1.5 * dt / 0.3 + 1e-12)
      expect(frames.some(frame => frame.weight === 1), name).toBe(true)
      expect(frames.at(-1)?.weight, name).toBe(0)
    }
  })

  it('arm phase: each arm is furthest back as the foot of its own side strikes, and forward as the other strikes', () => {
    const { frames } = scenario('cruise')
    const strikes = eventsOf(frames, 'heelStrike').filter(strike => strike.tick * dt >= 3)
    expect(strikes.length).toBeGreaterThan(8)
    for (const strike of strikes) {
      const own = strike.frame.armSwing[strike.foot].flexion - 2 * rad
      const other = strike.frame.armSwing[strike.foot === 'left' ? 'right' : 'left'].flexion - 2 * rad
      // Walking adults' upper arm is at the back of its swing within a twentieth of a stride of its own side's strike:
      // at the strike itself each arm is past 0.6 of its swing.
      const half = (side: 'left' | 'right') => WALK_ARM_FIT.swing / 2 * (side === 'right' ? 1 - 0.219 : 1) / (1 - 0.219 / 2) * rad
      expect(own).toBeLessThan(-0.6 * half(strike.foot))
      expect(other).toBeGreaterThan(0.6 * half(strike.foot === 'left' ? 'right' : 'left'))
    }
  })

  it('merged turns: a walk to the side turns while it steps off and while it brakes, and ends square to the viewer', () => {
    const run = createRun({ x: 0, yaw: 0 })
    run.advance(14, () => ({ goalX: 60, arriveFacing: 0 }))
    const { frames } = run
    expect(frames.some(frame => frame.mode === 'turning')).toBe(false)
    // The root is already under way when she has turned half way, and still under way when she is half way back: the
    // arrival turn starts before the braking, so it is not made on the spot after she has all but stopped.
    const halfOut = frames.find(frame => frame.root.yaw > Math.PI / 4)!
    expect(halfOut.speed).toBeGreaterThan(0.2 * referenceSpeed)
    const cruise = frames.findIndex(frame => frame.mode === 'walking')
    const halfBack = frames.slice(cruise).find(frame => frame.root.yaw < Math.PI / 4)!
    expect(halfBack.speed).toBeGreaterThan(0.2 * referenceSpeed)
    // No planted foot ever stands more than 60 degrees off her facing.
    for (const frame of frames) {
      for (const side of sides) {
        if (frame.feet[side].planted)
          expect(Math.abs(wrap(frame.feet[side].target.yaw - frame.root.yaw))).toBeLessThan(60 * rad)
      }
    }
    const last = frames.at(-1)!
    expect(last.mode).toBe('idle')
    expect(last.root.position.x).toBeCloseTo(60, 9)
    expect(last.root.yaw).toBeCloseTo(0, 9)
    // A foot already within its closing tolerance stays where it landed, a few millimetres from the bind stance.
    const square = bindFeet({ x: 60, yaw: 0 })
    for (const side of sides) {
      expect(distance(last.feet[side].target.position, square[side].position)).toBeLessThan(0.005 * legLength)
      expect(Math.abs(wrap(last.feet[side].target.yaw))).toBeLessThan(1e-9)
    }
    expect(run.locomotion.leashClamps).toBe(0)
  })

  it('stance line: a rig whose ankles stand behind its hips walks with its stance centred behind its hips', () => {
    // Ankles 0.1 L behind the root and hips 0.075 L ahead of them, as on an MMD rig measured on 2026-11-23. With the
    // hips taken to sit above the ankles, the feet landed 0.1 L too far forward and the pelvis sank to cover it.
    const rig: GaitTraits = {
      ...traits,
      bindAnkles: { left: { x: 1, y: 1, z: -1 }, right: { x: -1, y: 1, z: -1 } },
      bindHips: { left: { x: 0.9, y: 11, z: -0.25 }, right: { x: -0.9, y: 11, z: -0.25 } },
      foot: { left: { ankleHeight: 1.3, ballForward: 1.8, heelBack: 0 }, right: { ankleHeight: 1.3, ballForward: 1.8, heelBack: 0 } },
    }
    const locomotion = createLocomotion({ traits: rig, seed: 7, variability: { pace: 0, form: 0 } })
    locomotion.rebase({ x: 0, yaw: Math.PI / 2 })
    let planted: Record<Foot, FootAnchor> = {
      left: { position: { x: -1, y: 1, z: -1 }, yaw: Math.PI / 2 },
      right: { position: { x: -1, y: 1, z: 1 }, yaw: Math.PI / 2 },
    }
    const ahead: number[] = []
    const behind: number[] = []
    let deepest = 0
    for (let tick = 0; tick < 1200; tick++) {
      const frame = locomotion.step({ now: tick * dt, goalX: 500, urgency: WALK_URGENCY, arriveFacing: Math.PI / 2, enabled: true, idleSupport: 0, plantedFeet: planted }, dt)
      planted = { left: frame.feet.left.target, right: frame.feet.right.target }
      if (tick * dt < 4)
        continue
      deepest = Math.max(deepest, frame.body.pelvisDrop)
      for (const event of frame.events) {
        const offset = frame.feet[event.foot].target.position.x - frame.root.position.x + 1
        if (event.kind === 'heelStrike')
          ahead.push(offset)
        else
          behind.push(-offset)
      }
    }
    expect(ahead.length).toBeGreaterThan(4)
    // The stance is centred 0.14 of the step behind the hips, here 0.0125 L behind the ankle line: each foot lands 0.6 of
    // the 0.625 L step ahead of that and lifts as far behind it, less the 0.08 L its toe-off roll has carried the ankle
    // forward. Read on the tick of the event, up to a tick of travel late.
    for (const offset of ahead)
      expect(Math.abs(offset / legLength - 0.375)).toBeLessThan(0.025)
    for (const offset of behind) {
      expect(offset / legLength).toBeGreaterThan(0.27)
      expect(offset / legLength).toBeLessThan(0.4)
    }
    // The pelvis drops under 0.08 L; with the hips taken to sit above the ankles it dropped 0.11 L on the measured rig.
    expect(deepest).toBeLessThan(0.08 * legLength)
    expect(locomotion.leashClamps).toBe(0)
  })

  it('arrival: a goal withdrawn while the arrival turn leads the braking turns her over the braking\'s steps', () => {
    const run = createRun({ x: 0, yaw: Math.PI / 2 })
    let withdrawnAt = -1
    run.advance(10, () => {
      const last = run.frames.at(-1)
      if (withdrawnAt < 0 && last?.mode === 'walking' && Math.abs(wrap(last.root.yaw - Math.PI / 2)) > rad)
        withdrawnAt = run.frames.length
      return { goalX: withdrawnAt >= 0 ? null : 40, arriveFacing: 0 }
    })
    // She was in the lead: still walking, already turning to the viewer.
    expect(withdrawnAt).toBeGreaterThan(0)
    const strikes = eventsOf(run.frames.slice(0, withdrawnAt), 'heelStrike').map(event => event.tick)
    const step = strikes.at(-1)! - strikes.at(-2)!
    const faced = run.frames.findIndex((frame, tick) => tick >= withdrawnAt && Math.abs(wrap(frame.root.yaw)) < rad)
    // The braking turn takes 1.6 steps (1.43 to within a degree); kept on the arrival turn's plan she took 1.94.
    expect((faced - withdrawnAt) / step).toBeLessThan(1.7)
  })

  it('reversal: a goal behind her turns her through the viewer while she brakes, and she sets off from the stop', () => {
    const run = createRun({ x: 0, yaw: Math.PI / 2 })
    run.advance(4, () => ({ goalX: 100, arriveFacing: 0 }))
    const reversed = run.frames.length
    run.advance(5, () => ({ goalX: -60, arriveFacing: 0 }))
    const after = run.frames.slice(reversed)
    // One walk carries her through: no turn on the spot and no blend back to standing.
    expect(after.some(frame => frame.mode === 'turning' || frame.mode === 'idle')).toBe(false)
    expect(Math.min(...after.map(frame => frame.weight))).toBe(1)
    // The facing only ever turns toward the new heading, through the viewer, and never stops on the way.
    const turning = after.findIndex(frame => frame.root.yaw < Math.PI / 2 - rad)
    const done = after.findIndex(frame => frame.root.yaw <= -Math.PI / 2 + rad)
    for (let tick = 1; tick < after.length; tick++)
      expect(after[tick]!.root.yaw).toBeLessThanOrEqual(after[tick - 1]!.root.yaw + 1e-12)
    for (let tick = turning; tick < done; tick++)
      expect(after[tick + 1]!.root.yaw).toBeLessThan(after[tick]!.root.yaw)
    // The gaze leaves first and leads the turn by at most 40 degrees, a comfortable turn of the neck.
    expect(after[turning]!.root.yaw - after[turning]!.lookAhead).toBeGreaterThan(20 * rad)
    for (const frame of after)
      expect(Math.abs(frame.root.yaw - frame.lookAhead)).toBeLessThanOrEqual(40 * rad + 1e-9)
    // She stands still for less than half a second, and only while her body turns through it at over 90 degrees a
    // second: she never pauses facing the viewer.
    const stopped = after.flatMap((frame, tick) => tick > 0 && frame.speed === 0 ? [(after[tick - 1]!.root.yaw - frame.root.yaw) / dt] : [])
    expect(stopped.length * dt).toBeLessThan(0.5)
    expect(Math.min(...stopped)).toBeGreaterThan(90 * rad)
    // No planted foot stands more than 60 degrees off her facing, so no shoe swivels under the turning body.
    for (const frame of after) {
      for (const side of sides) {
        if (frame.feet[side].planted)
          expect(Math.abs(wrap(frame.feet[side].target.yaw - frame.root.yaw))).toBeLessThan(60 * rad)
      }
    }
    // The outgoing step, the first to land past the viewer, lands clearly ahead of the planted foot along the new
    // heading, so the ankles do not stack and the weight visibly moves onto it.
    const outgoing = after.findIndex(frame => frame.root.yaw < 0 && frame.events.some(event => event.kind === 'heelStrike'))
    const strike = after[outgoing]!.events.find(event => event.kind === 'heelStrike')!.foot
    const lead = after[outgoing]!.feet[strike === 'left' ? 'right' : 'left'].target.position.x - after[outgoing]!.feet[strike].target.position.x
    expect(lead).toBeGreaterThan(0.18 * legLength)
    // The gaze leads her toward the new heading by its full 40 degrees, or names it, before the root moves the new way,
    // and she sets off facing it, not backwards. The longer turn sets her off 23 degrees round, so the 40-degree limit
    // holds the gaze short of the heading.
    const setOff = after.findIndex((frame, tick) => tick > 0 && frame.root.position.x < after[tick - 1]!.root.position.x)
    expect(after[setOff]!.lookAhead).toBeCloseTo(Math.max(-Math.PI / 2, after[setOff]!.root.yaw - 40 * rad), 6)
    expect(after[setOff]!.root.yaw).toBeLessThan(-10 * rad)
    expect(after.at(-1)!.mode).toBe('walking')
    expect(run.locomotion.leashClamps).toBe(0)
  })

  it('reversal: wherever in the stride the goal comes, no planted foot stands more than 60 degrees off her facing', () => {
    // A foot planted before the goal came, or a swing too far on to plan again, keeps the old heading's yaw, so the turn
    // waits for it; one quick sweep turned 97 degrees over such a foot. The goal comes at eight points of a stride.
    for (let k = 0; k < 8; k++) {
      const run = createRun({ x: 0, yaw: Math.PI / 2 })
      run.advance(4 + k * 0.1, () => ({ goalX: 100, arriveFacing: 0 }))
      run.advance(4, () => ({ goalX: -60, arriveFacing: 0 }))
      for (const frame of run.frames) {
        for (const side of sides) {
          if (frame.feet[side].planted)
            expect(Math.abs(wrap(frame.feet[side].target.yaw - frame.root.yaw))).toBeLessThan(60 * rad)
        }
      }
      expect(run.frames.at(-1)!.mode).toBe('walking')
      expect(run.frames.at(-1)!.root.yaw).toBeCloseTo(-Math.PI / 2, 6)
    }
  })

  it('reversal: the outgoing step leads off at most 0.35 L ahead of the standing root, in any mood', () => {
    // An angry walk stopped with its planted foot well ahead of the root, and the lead past that foot overreached:
    // the swinging leg lost its IK target on the reference rig.
    const angry = walkStyleFrom({ mood: { valence: -0.5, arousal: 0.8, tension: 1 }, energy: 0.5 })
    let furthest = 0
    for (const style of [NEUTRAL_GAIT_STYLE, angry]) {
      for (let k = 0; k < 8; k++) {
        const run = createRun({ x: 0, yaw: Math.PI / 2 })
        run.advance(4 + k * 0.1, () => ({ goalX: 100, arriveFacing: 0, style }))
        const from = run.frames.length
        run.advance(4, () => ({ goalX: -60, arriveFacing: 0, style }))
        for (const strike of eventsOf(run.frames.slice(from), 'heelStrike')) {
          const ahead = (strike.frame.root.position.x - strike.frame.feet[strike.foot].target.position.x) / legLength
          if (strike.frame.speed < 0.05 * legLength)
            furthest = Math.max(furthest, ahead)
        }
      }
    }
    // Uncapped, one angry timing landed 0.38 L ahead.
    expect(furthest).toBeLessThan(0.351)
  })

  it('arrival: a goal that comes while she settles sets off at once', () => {
    const run = createRun({ x: 0, yaw: Math.PI / 2 })
    let settledAt = -1
    run.advance(9, () => {
      const last = run.frames.at(-1)
      // The settle is the stop's last stage: both feet stand beside the root and the gait's weight falls.
      if (settledAt < 0 && last?.mode === 'stopping' && last.speed === 0 && last.weight < 1)
        settledAt = run.frames.length
      return { goalX: settledAt < 0 ? 30 : 80, arriveFacing: 0 }
    })
    expect(settledAt).toBeGreaterThan(0)
    expect(run.frames[settledAt]!.mode).toBe('starting')
    expect(Math.min(...run.frames.slice(settledAt).map(frame => frame.weight))).toBeGreaterThan(0.5)
    expect(run.frames.at(-1)!.root.position.x).toBeGreaterThan(30)
  })

  it('arrival: a foot a full step behind rolls off while she turns to face the viewer', () => {
    // Along her turning facing the trailing foot stood closer behind than along the path, so it lifted flat.
    const shoe = { ankleHeight: 1.3, ballForward: 1.8, heelBack: 0.25 }
    const run = createRun({ x: 0, yaw: 0 }, 7, { ...traits, foot: { left: shoe, right: shoe } })
    run.advance(14, () => ({ goalX: 60, arriveFacing: 0 }))
    const { frames } = run
    const cruise = frames.findIndex(frame => frame.mode === 'walking')
    const lifts = frames.slice(cruise).flatMap((frame, k) => frame.events.filter(event => event.kind === 'liftOff').map(event => ({ k: cruise + k, foot: event.foot }))).filter(({ k }) => frames[k].root.yaw < 80 * rad).filter(({ k, foot }) => frames[k].root.position.x - frames[k - 1].feet[foot].target.position.x > 0.2 * legLength)
    expect(lifts.length).toBeGreaterThan(0)
    for (const { k, foot } of lifts)
      expect(Math.min(...frames.slice(k - 10, k).map(frame => frame.feet[foot].roll.pitch))).toBeLessThan(-10 * rad)
  })

  it('step limit: a rig whose ball sits under its ankle takes shorter steps, so its trailing leg does not pull the pelvis down', () => {
    const walk = (foot: { ankleHeight: number, ballForward: number, heelBack: number }, style: Partial<GaitStyle> = {}, { seconds = 8, seed = 7, options = periodic } = {}) => {
      const run = createRun({ x: 0, yaw: Math.PI / 2 }, seed, { ...traits, foot: { left: foot, right: foot } }, options)
      run.advance(seconds, () => ({ goalX: 500, arriveFacing: Math.PI / 2, style: { ...NEUTRAL_GAIT_STYLE, ...style } }))
      const steady = run.frames.slice(4 * 120)
      const drops = steady.map(frame => frame.body.pelvisDrop)
      const strikes = steady.filter(frame => frame.events.some(event => event.kind === 'heelStrike')).map(frame => frame.root.position.x)
      const step = Math.max(...strikes.slice(1).map((x, k) => x - strikes[k])) / legLength
      return { limit: run.locomotion.stepLimit, limited: steady.map(frame => frame.limited.join()), bob: (Math.max(...drops) - Math.min(...drops)) / legLength, step }
    }
    const shoe = walk({ ankleHeight: 1.3, ballForward: 1.8, heelBack: 0.25 })
    const stiletto = walk({ ankleHeight: 1.3, ballForward: 0.3, heelBack: 0 })
    expect(shoe.limit).toBeGreaterThan(1)
    expect(new Set(shoe.limited)).toEqual(new Set(['']))
    // At the gait's full step the stiletto's pelvis bobbed 0.083 L, the shoe's 0.049 L.
    expect(stiletto.limit).toBeLessThan(0.9)
    expect(new Set(stiletto.limited)).toEqual(new Set(['stride']))
    expect(stiletto.bob).toBeLessThan(0.06)
    // The widest style asks the most of both: the least roll on the shoe, and on the stiletto a speed whose top cadence
    // would still lengthen the step past the limit, so the limit caps the speed too.
    const fast = { speed: 1.35, stride: 1.2, roll: 0.6 }
    expect(walk({ ankleHeight: 1.3, ballForward: 1.8, heelBack: 0.25 }, fast).bob).toBeLessThan(0.06)
    const hurried = walk({ ankleHeight: 1.3, ballForward: 0.3, heelBack: 0 }, fast)
    expect(new Set(hurried.limited)).toEqual(new Set(['stride,speed']))
    expect(hurried.step).toBeLessThan(hurried.limit * 0.625 + 0.01)
    // A stride's variation drifts some steps longer; at the limit the speed gives way instead. Seed 15 stepped 0.556 L.
    const varied = walk({ ankleHeight: 1.3, ballForward: 0.3, heelBack: 0 }, {}, { seconds: 20, seed: 15, options: {} })
    expect(varied.step).toBeLessThan(varied.limit * 0.625 + 0.01)
    expect(new Set(varied.limited)).toEqual(new Set(['stride']))
  })

  it('step limit: a hurried walk on a limited rig takes shorter, quicker steps, and only the top cadence slows it', () => {
    const hurry = (foot: { ankleHeight: number, ballForward: number, heelBack: number }, urgency: number) => {
      const run = createRun({ x: 0, yaw: Math.PI / 2 }, 7, { ...traits, foot: { left: foot, right: foot } })
      run.advance(10, () => ({ goalX: 5000, urgency, arriveFacing: Math.PI / 2 }))
      const steady = run.frames.slice(6 * 120)
      const strikes = steady.filter(frame => frame.events.some(event => event.kind === 'heelStrike')).map(frame => frame.root.position.x)
      return {
        speed: steady.reduce((sum, frame) => sum + frame.speed, 0) / steady.length / referenceSpeed,
        step: Math.max(...strikes.slice(1).map((x, k) => x - strikes[k])) / legLength,
        cap: run.locomotion.stepLimit * 0.625 + 0.01,
        limited: new Set(steady.map(frame => frame.limited.join())),
      }
    }
    // A shoe's limit, 1.03 of the gait's step, capped a chase at 1.056 of v_ref while the stride was held for the walk.
    const chase = hurry({ ankleHeight: 1.3, ballForward: 1.8, heelBack: 0.25 }, 0.75)
    expect(chase.speed).toBeCloseTo(urgencySpeedShare(0.75), 2)
    expect(chase.step).toBeLessThan(chase.cap)
    expect(chase.limited).toEqual(new Set(['stride']))
    const rush = hurry({ ankleHeight: 1.3, ballForward: 0.3, heelBack: 0 }, 1)
    expect(rush.speed).toBeGreaterThan(urgencySpeedShare(0.75))
    expect(rush.speed).toBeLessThan(urgencySpeedShare(1))
    expect(rush.step).toBeLessThan(rush.cap)
    expect(rush.limited).toEqual(new Set(['stride,speed']))
  })

  it('settle: the stop hands the feet back flat, since the standing feet take over without the gait\'s roll', () => {
    const stiletto = { ankleHeight: 1.3, ballForward: 0.3, heelBack: 0 }
    const run = createRun({ x: 0, yaw: Math.PI / 2 }, 7, { ...traits, foot: { left: stiletto, right: stiletto } }, {})
    run.advance(12, () => ({ goalX: 28.22, arriveFacing: Math.PI }))
    const released = run.frames.findIndex((frame, k) => k > 0 && frame.weight === 0 && run.frames[k - 1].weight > 0)
    expect(released).toBeGreaterThan(0)
    // Without the fade one foot stood 3.5 deg on its ball on the last weighted frame.
    const last = run.frames[released - 1]
    for (const side of sides)
      expect(Math.abs(last.feet[side].roll.pitch)).toBeLessThan(0.5 * rad)
  })

  it('determinism: equal seeds and inputs replay equal frames; ties use the seed', () => {
    expect(simulate('journey', 11).frames).toEqual(simulate('journey', 11).frames)

    const firstFoot = (seed: number, idleSupport: number) => {
      const run = createRun({ x: 0, yaw: Math.PI / 2 }, seed)
      run.advance(1, () => ({ goalX: 50, arriveFacing: Math.PI / 2, idleSupport }))
      return eventsOf(run.frames, 'liftOff')[0]?.foot
    }
    const seeds = Array.from({ length: 16 }, (_, index) => index + 1)
    expect(new Set(seeds.map(seed => firstFoot(seed, 0)))).toEqual(new Set(['left', 'right']))
    // Weight on the right (s > 0.2) unloads the left foot, which swings first.
    expect(new Set(seeds.map(seed => firstFoot(seed, 0.5)))).toEqual(new Set(['left']))
    expect(new Set(seeds.map(seed => firstFoot(seed, -0.5)))).toEqual(new Set(['right']))
  })

  it('rebase: the root jumps to the new pose and stays idle with both feet planted beside it', () => {
    const run = createRun({ x: 0, yaw: Math.PI / 2 })
    run.advance(3, () => ({ goalX: 30, arriveFacing: Math.PI / 2 }))
    expect(['starting', 'walking']).toContain(run.frames.at(-1)?.mode)
    const before = run.frames.length
    run.locomotion.rebase({ x: 40, yaw: 0 })
    run.advance(2, () => ({ goalX: null }))
    const after = run.frames.slice(before)
    expect(after).toHaveLength(240)
    expect(after[0]?.weight).toBe(0)
    const beside = bindFeet({ x: 40, yaw: 0 })
    for (const frame of after) {
      expect(frame.mode).toBe('idle')
      expect(frame.root).toEqual({ position: { x: 40, y: 0, z: 0 }, yaw: 0 })
      expect(frame.speed).toBe(0)
      for (const side of sides) {
        expect(frame.feet[side].planted).toBe(true)
        expect(frame.feet[side].target).toEqual(beside[side])
      }
    }
  })
})

describe('walk style', () => {
  const cruise = scenarioDefinitions.cruise
  function styled(style: Partial<GaitStyle>, seconds = cruise.seconds) {
    const run = createRun(cruise.start)
    run.advance(seconds, () => ({ ...cruise.drive(), style: { ...NEUTRAL_GAIT_STYLE, ...style } }))
    return run.frames
  }
  // Steady walking after the start, both sides.
  const steady = (frames: LocomotionFrame[]) => frames.slice(5 * 120)
  const span = (values: number[]) => Math.max(...values) - Math.min(...values)

  it('sizes the speed, the arm swing, the hip list and the twist by their style values', () => {
    const neutral = steady(styled({}))
    const shaped = steady(styled({ speed: 1.2, armSwing: 0.5, pelvisList: 2, pelvisTwist: 1.5 }))
    const mean = (frames: LocomotionFrame[]) => frames.reduce((sum, frame) => sum + frame.speed, 0) / frames.length
    expect(mean(shaped) / mean(neutral)).toBeCloseTo(1.2, 1)
    const flexion = (frames: LocomotionFrame[]) => span(frames.map(frame => armSwingOf(frame, 'left')))
    expect(flexion(steady(styled({ armSwing: 0.5 }))) / flexion(neutral)).toBeCloseTo(0.5, 2)
    const roll = (frames: LocomotionFrame[]) => span(frames.map(frame => frame.body.lowerBodyRoll))
    expect(roll(shaped) / roll(neutral)).toBeGreaterThan(1.8)
    const yaw = (frames: LocomotionFrame[]) => span(frames.map(frame => frame.body.lowerBodyYaw))
    expect(yaw(shaped) / yaw(neutral)).toBeGreaterThan(1.4)
  })

  it('carries the elbow, the head and the trunk by their offsets, and a shorter stride steps faster at the same speed', () => {
    const neutral = steady(styled({}))
    const shaped = steady(styled({ elbowCarry: 20 * rad, head: 10 * rad, lean: 6 * rad, stride: 0.8 }))
    const mean = (frames: LocomotionFrame[], read: (frame: LocomotionFrame) => number) => frames.reduce((sum, frame) => sum + read(frame), 0) / frames.length
    expect(mean(shaped, frame => frame.armSwing.left.elbowFlex) - mean(neutral, frame => frame.armSwing.left.elbowFlex)).toBeCloseTo(20 * rad, 1)
    expect(mean(shaped, frame => frame.body.neckPitch)).toBeCloseTo(7 * rad, 3)
    expect(mean(shaped, frame => frame.body.spinePitch + frame.body.chestPitch) - mean(neutral, frame => frame.body.spinePitch + frame.body.chestPitch)).toBeCloseTo(6 * rad, 2)
    const strikes = (frames: LocomotionFrame[]) => frames.flatMap(frame => frame.events).filter(event => event.kind === 'heelStrike').length
    expect(strikes(shaped) / strikes(neutral)).toBeGreaterThan(1.1)
    expect(mean(shaped, frame => frame.speed) / mean(neutral, frame => frame.speed)).toBeCloseTo(1, 1)
  })

  it('folds the chest with the shoulders rounded, loads the knee after each strike, and pushes the swing off by the style', () => {
    const neutral = steady(styled({}))
    const mean = (frames: LocomotionFrame[], read: (frame: LocomotionFrame) => number) => frames.reduce((sum, frame) => sum + read(frame), 0) / frames.length
    const folded = steady(styled({ fold: 10 * rad }))
    expect(mean(folded, frame => frame.body.chestPitch) - mean(neutral, frame => frame.body.chestPitch)).toBeCloseTo(10 * rad, 3)
    expect(mean(folded, frame => frame.armSwing.left.clavProt) - mean(neutral, frame => frame.armSwing.left.clavProt)).toBeCloseTo(5 * rad, 3)
    // The head keeps half the fold off its line of sight.
    expect(mean(folded, frame => frame.body.neckPitch) - mean(neutral, frame => frame.body.neckPitch)).toBeCloseTo(-5 * rad, 2)
    // A full load bends the knee 0.02 L after each strike, as a bounce of 2 does; it peaks a quarter step after the strike,
    // where the bob has already begun to rise, so the pelvis's lowest point sinks by about half of it.
    const deepest = (frames: LocomotionFrame[]) => Math.max(...frames.map(frame => frame.body.pelvisDrop))
    expect((deepest(steady(styled({ load: 1 }))) - deepest(neutral)) / legLength).toBeGreaterThan(0.008)
    // A fifth into the swing, a springy push has carried the foot further along its step than a dragging one.
    const early = (frames: LocomotionFrame[]) => {
      const shares: number[] = []
      for (const side of sides) {
        let lift: number | null = null
        let at: number | null = null
        frames.forEach((frame, k) => {
          const foot = frame.feet[side]
          if (!foot.planted && lift === null && k > 0 && frames[k - 1]!.feet[side].planted)
            lift = frames[k - 1]!.feet[side].target.position.x
          if (!foot.planted && lift !== null && at === null && (foot.swing ?? 0) >= 0.2)
            at = foot.target.position.x
          if (foot.planted && lift !== null && at !== null) {
            shares.push((at - lift) / (foot.target.position.x - lift))
            lift = null
            at = null
          }
        })
      }
      return shares.reduce((sum, share) => sum + share, 0) / shares.length
    }
    const springy = early(steady(styled({ push: 1.4 })))
    const dragging = early(steady(styled({ push: 0.7 })))
    expect(springy).toBeGreaterThan(early(neutral))
    expect(dragging).toBeLessThan(early(neutral))
    expect(springy - dragging).toBeGreaterThan(0.03)
  })

  it('eases a wide, carried swing under the forearm\'s ceiling and leaves the neutral swing alone', () => {
    const rise = (frames: LocomotionFrame[]) => Math.max(...frames.map(frame => frame.armSwing.left.flexion + frame.armSwing.left.elbowFlex))
    // Uneased, the carry alone puts this swing's forearm past the ceiling at the front: 37 + 2 + 50 degrees.
    expect(rise(steady(styled({ armSwing: 1.8, elbowCarry: 50 * rad })))).toBeLessThan(85 * rad)
    expect(rise(steady(styled({})))).toBeLessThan(60 * rad)
  })

  it('lets a dragging push rise out of the loaded knee slowly, and loads as deep as a brisk one', () => {
    // The pelvis drop a loaded style adds over the same style without load, by the share of the step since the strike.
    const added = (push: number) => {
      const loaded = steady(styled({ load: 1, push }))
      const plain = steady(styled({ push }))
      const byShare = new Map<number, number>()
      loaded.forEach((frame, k) => {
        const share = Math.round(10 * (frame.phase - Math.floor(frame.phase)))
        byShare.set(share, Math.max(byShare.get(share) ?? 0, (frame.body.pelvisDrop - plain[k]!.body.pelvisDrop) / legLength))
      })
      return byShare
    }
    const brisk = added(1)
    const dragging = added(0.6)
    // Six tenths of a step after the strike the brisk knee is straight again; the dragging one still gives.
    expect(brisk.get(6)!).toBeLessThan(1e-4)
    expect(dragging.get(6)!).toBeGreaterThan(0.002)
    expect(dragging.get(2)!).toBeCloseTo(brisk.get(2)!, 3)
  })

  it('takes a swing wider than the walk\'s from the shoulder: the forearm rises no higher in front than the neutral walk\'s', () => {
    const rise = (frames: LocomotionFrame[]) => Math.max(...frames.map(frame => frame.armSwing.left.flexion + frame.armSwing.left.elbowFlex))
    const flexion = (frames: LocomotionFrame[]) => Math.max(...frames.map(frame => armSwingOf(frame, 'left')))
    const neutral = steady(styled({}))
    const wide = steady(styled({ armSwing: 1.8 }))
    // The shoulder still swings 1.8 times as far forward; the elbow gives back what it adds.
    expect(flexion(wide) - 2 * rad).toBeCloseTo(1.8 * (flexion(neutral) - 2 * rad), 2)
    expect(rise(wide)).toBeLessThan(rise(neutral) + 2 * rad)
  })

  it('turns the palm with each stride as the fit to capture does, about its fitted facing, sized by the swing', () => {
    // Each channel's sinusoid once a stride, as a phasor against the stride's angle: the left foot's stride is two steps.
    const phasor = (frames: LocomotionFrame[], read: (frame: LocomotionFrame) => number) => {
      const turns = frames.map(frame => Math.PI * frame.phase)
      const mean = frames.reduce((sum, frame) => sum + read(frame), 0) / frames.length
      const cos = 2 * frames.reduce((sum, frame, k) => sum + (read(frame) - mean) * Math.cos(turns[k]!), 0) / frames.length
      const sin = 2 * frames.reduce((sum, frame, k) => sum + (read(frame) - mean) * Math.sin(turns[k]!), 0) / frames.length
      return { size: Math.hypot(cos, sin), at: Math.atan2(sin, cos) / (2 * Math.PI) }
    }
    // Whole strides of steady walking, so a sinusoid once a stride averages to nothing.
    const whole = (frames: LocomotionFrame[]) => frames.filter(frame => frame.phase < frames[0]!.phase + 2 * Math.floor((frames.at(-1)!.phase - frames[0]!.phase) / 2))
    const neutral = whole(steady(styled({})))
    // The swing forward, against which each turn is timed.
    const forward = phasor(neutral, frame => frame.armSwing.left.flexion)
    const after = (at: number) => {
      const lag = at - forward.at
      return lag - Math.round(lag)
    }
    const pronation = phasor(neutral, frame => frame.armSwing.left.pronation)
    const twist = phasor(neutral, frame => frame.armSwing.left.twist)
    // A turn's size over the swing's is the fit's, whatever the drive's own size, within a tenth: a turn timed away from
    // the drive takes the drive's rate as its quarter-stride partner, which reads the trunk's filtered drive a little
    // short of its size.
    for (const [turn, fitted] of [[pronation, WALK_HAND_FIT.forearmTurn], [twist, WALK_HAND_FIT.armTurn]] as const) {
      expect(turn.size / forward.size / (fitted / (WALK_ARM_FIT.swing / 2))).toBeGreaterThan(0.9)
      expect(turn.size / forward.size / (fitted / (WALK_ARM_FIT.swing / 2))).toBeLessThan(1.1)
    }
    expect(Math.abs(after(pronation.at) - WALK_HAND_FIT.forearmLag)).toBeLessThan(0.01)
    expect(Math.abs(after(twist.at) - (WALK_HAND_FIT.armLag - Math.round(WALK_HAND_FIT.armLag)))).toBeLessThan(0.01)
    // The palm's mean facing stays the fitted one.
    const meanPronation = neutral.reduce((sum, frame) => sum + frame.armSwing.left.pronation, 0) / neutral.length
    expect(Math.abs(meanPronation / rad - WALK_HAND_FIT.palmBack)).toBeLessThan(0.1)
    expect(span(steady(styled({ armSwing: 0.5 })).map(frame => frame.armSwing.left.pronation)) / span(neutral.map(frame => frame.armSwing.left.pronation))).toBeCloseTo(0.5, 2)
  })

  it('carries the hand by the style while walking and hands it back with the gait weight at the stop', () => {
    const style = { ...NEUTRAL_GAIT_STYLE, wristCarry: 20 * rad, handCurl: 3 }
    const run = createRun(scenarioDefinitions.arrive.start)
    run.advance(scenarioDefinitions.arrive.seconds, () => ({ ...scenarioDefinitions.arrive.drive(), style }))
    const walking = run.frames.filter(frame => frame.mode === 'walking')
    expect(walking.length).toBeGreaterThan(120)
    for (const frame of walking) {
      expect(frame.armSwing.left.wristFlex).toBeCloseTo(-20 * rad, 6)
      expect(frame.handCurl).toBeCloseTo(3, 6)
    }
    // The performer adds each gait channel by the weight, so the weighted carriage is what the hand shows: the weight's
    // smoothstep spreads it over the start and the stop, no tick moving it by more than 5 % of its size.
    const wrist = run.frames.map(frame => frame.weight * frame.armSwing.right.wristFlex)
    const curl = run.frames.map(frame => frame.weight * (frame.handCurl - 1))
    const steps = (values: number[]) => Math.max(...values.slice(1).map((value, index) => Math.abs(value - (values[index] as number))))
    expect(steps(wrist)).toBeLessThan(0.05 * 20 * rad)
    expect(steps(curl)).toBeLessThan(0.05 * 2)
    expect(run.frames.at(-1)?.mode).toBe('idle')
    expect(wrist.at(-1)).toBeCloseTo(0, 9)
    expect(curl.at(-1)).toBeCloseTo(0, 9)
  })

  it('eases into a new style under way without stepping any channel', () => {
    const run = createRun(cruise.start)
    run.advance(8, now => ({ ...cruise.drive(), style: now < 5 ? NEUTRAL_GAIT_STYLE : { ...NEUTRAL_GAIT_STYLE, head: 15 * rad, armSwing: 1.6, elbowCarry: 30 * rad } }))
    const steps = (read: (frame: LocomotionFrame) => number) => run.frames.slice(1).map((frame, index) => Math.abs(read(frame) - read(run.frames[index] as LocomotionFrame)))
    expect(Math.max(...steps(frame => frame.body.neckPitch))).toBeLessThan(0.3 * rad)
    // The neck reaches the style's head carriage, give or take its own pitch with the step.
    expect(Math.abs((run.frames.at(-1)?.body.neckPitch ?? 0) - 15 * rad)).toBeLessThanOrEqual(WALK_PITCH_FIT.neck.degrees * rad + 1e-9)
  })

  it('keeps easing through the hand-off from a departure turn to the first step', () => {
    // Facing away from the goal: the start turns the excess on the spot, then the walk takes the turn over.
    const start = { x: 0, yaw: -Math.PI / 2 }
    const run = createRun(start)
    run.advance(4, now => ({ goalX: 500, arriveFacing: Math.PI / 2, style: now < 0.1 ? NEUTRAL_GAIT_STYLE : { ...NEUTRAL_GAIT_STYLE, head: 15 * rad } }))
    expect(run.frames.some(frame => frame.mode === 'turning')).toBe(true)
    const steps = run.frames.slice(1).map((frame, index) => Math.abs(frame.body.neckPitch * frame.weight - (run.frames[index] as LocomotionFrame).body.neckPitch * (run.frames[index] as LocomotionFrame).weight))
    expect(Math.max(...steps)).toBeLessThan(0.3 * rad)
  })

  it('leaves the walk unchanged under the neutral style', () => {
    const plain = createRun(cruise.start)
    plain.advance(cruise.seconds, cruise.drive)
    expect(styled({})).toEqual(plain.frames)
  })
})

describe('startle check', () => {
  const cruise = scenarioDefinitions.cruise
  /** A steady walk that a startle of `strength` reaches `at` seconds in; `at` null raises none. */
  function startledRun(at: number | null, strength: number, startle = true) {
    const run = createRun(cruise.start)
    run.advance(cruise.seconds, now => ({
      ...cruise.drive(),
      ...(startle ? { startle: { seq: at !== null && now >= at ? 1 : 0, strength } } : {}),
    }))
    return run
  }
  const plain = startledRun(null, 0, false)
  // A startle 0.1 s after a steady lift-off, with that foot in the air.
  const lift = eventsOf(plain.frames, 'liftOff').find(event => event.tick * dt >= 4)!
  const at = lift.tick * dt + 0.1
  const strikesAfter = (frames: readonly LocomotionFrame[]) => eventsOf(frames, 'heelStrike').filter(strike => strike.tick * dt > at)
  const opposite = (foot: Foot): Foot => foot === 'left' ? 'right' : 'left'
  const stepLength = (strike: { foot: Foot, frame: LocomotionFrame }, before: { frame: LocomotionFrame }) =>
    Math.abs(strike.frame.feet[strike.foot].target.position.x - before.frame.feet[opposite(strike.foot)].target.position.x)

  function caught(strength: number) {
    const { frames } = startledRun(at, strength)
    const base = strikesAfter(plain.frames)
    const strikes = strikesAfter(frames)
    const all = eventsOf(frames, 'heelStrike')
    const baseAll = eventsOf(plain.frames, 'heelStrike')
    const index = all.indexOf(all.find(strike => strike.tick === strikes[0]!.tick)!)
    const baseIndex = baseAll.indexOf(baseAll.find(strike => strike.tick === base[0]!.tick)!)
    return {
      frames,
      late: (strikes[0]!.tick - base[0]!.tick) * dt,
      short: stepLength(base[0]!, baseAll[baseIndex - 1]!) - stepLength(strikes[0]!, all[index - 1]!),
      strikes,
      all,
      index,
    }
  }

  it('lands the step in the air late and short, then walks its own stride again within two steps', () => {
    const { late, short, strikes, all, index, frames } = caught(0.6)
    expect(late).toBeGreaterThan(0.05)
    expect(short).toBeGreaterThan(0.02 * legLength)
    // From the second step after the caught one, steps keep the steady period and length of the walk at v_ref.
    const steady = strikesAfter(plain.frames)
    const steadyLength = stepLength(steady[4]!, eventsOf(plain.frames, 'heelStrike').find((_, k, list) => list[k + 1]?.tick === steady[4]!.tick)!)
    for (let k = 2; k < 6; k++) {
      expect([83, 84]).toContain(strikes[k + 1]!.tick - strikes[k]!.tick)
      expect(Math.abs(stepLength(all[index + k]!, all[index + k - 1]!) - steadyLength)).toBeLessThan(0.01 * legLength)
    }
    expect(frames.at(-1)!.speed).toBeCloseTo(referenceSpeed, 6)
    // The feet keep their contacts: no planted foot moves and no ankle is leashed.
    for (const side of sides) {
      let origin: Vec3 | null = null
      for (const frame of frames) {
        const foot = frame.feet[side]
        origin = foot.planted ? origin ?? foot.target.position : null
        if (origin)
          expect(distance(foot.target.position, origin)).toBeLessThanOrEqual(1e-9)
      }
    }
    expect(maxReach(frames)).toBeLessThanOrEqual(hardReach * legLength)
  })

  it('checks harder for a stronger startle', () => {
    const weak = caught(0.3)
    const clear = caught(0.6)
    const strong = caught(0.9)
    expect(weak.late).toBeGreaterThan(0)
    expect(clear.late).toBeGreaterThan(weak.late)
    expect(strong.late).toBeGreaterThan(clear.late)
    expect(weak.short).toBeGreaterThan(0)
    expect(strong.short).toBeGreaterThan(weak.short)
  })

  it('changes nothing without a new startle', () => {
    const hash = (frames: readonly LocomotionFrame[]) => createHash('sha256').update(JSON.stringify(frames)).digest('hex')
    expect(hash(startledRun(null, 0.9).frames)).toBe(hash(plain.frames))
  })

  it('does nothing while she stands, and keeps no check for a later walk', () => {
    const run = (startle: boolean) => {
      const standing = createRun({ x: 0, yaw: Math.PI / 2 })
      // A startle at 1 s while she stands, a walk from 2 s.
      standing.advance(5, now => ({
        goalX: now >= 2 ? 500 : null,
        arriveFacing: Math.PI / 2,
        ...(startle ? { startle: { seq: now >= 1 ? 1 : 0, strength: 1 } } : {}),
      }))
      return standing.frames
    }
    expect(JSON.stringify(run(true))).toBe(JSON.stringify(run(false)))
  })
})
