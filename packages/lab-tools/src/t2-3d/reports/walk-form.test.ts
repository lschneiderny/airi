import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'

import type { Quat } from '../metrics'

import { multiply } from '@proj-airi/qa-tools/t2-3d/metrics/math'
import { analyticTrace } from '@proj-airi/qa-tools/t2-3d/metrics/test-trace'
import { describe, expect, it } from 'vitest'

import { ReportUsageError } from './report'
import { loadedRun, rotX, rotY, summaryStub, TEST_BONES } from './test-runs'
import { formatWalkForm, walkFormReport } from './walk-form'

const BONES: readonly MotionTraceBone[] = [...TEST_BONES, 'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot']
const LIMBS = /UpperArm|LowerArm|Hand|UpperLeg|LowerLeg|Foot/
/** The head joint's height above the spine joint in the test rig: each trunk bone's rest offset is 0.1 L. */
const HEAD_ABOVE_SPINE = 0.4
const DEG = Math.PI / 180
const STRIDE_HZ = 0.9
const TRUNK: readonly MotionTraceBone[] = ['spine', 'chest', 'upperChest', 'neck']
const TRUNK_PITCH_DEG = 1.5
/** Seven 90 degree turns in place, then the 180 degree turn-around: [start, degrees, seconds]. */
const TURNS: readonly (readonly [number, number, number])[] = [[31, 90, 1], [34, -90, 1], [37, 90, 1], [40, -90, 1], [43, 90, 1], [46, -90, 1], [49, 90, 1], [52, 180, 2]]

interface Walk {
  /** Heel-strike and toe-off pitch of each foot, degrees; a flat foot is 0. */
  readonly roll?: { readonly left: readonly [number, number], readonly right: readonly [number, number] }
  /** The forearm's swing delay behind the upper arm, seconds (negative leads). */
  readonly forearmLag?: number
  /** How far the head's yaw runs ahead of the root's in each turn, seconds (negative is late). */
  readonly headLead?: readonly number[]
  readonly skate?: { readonly ankle: number, readonly contact: number | null }
  readonly scenario?: 'walk' | 'talk'
  readonly walkSeconds?: number
  readonly turns?: readonly (readonly [number, number, number])[]
  /** The product's mode channel reads `turning` during the turns; false leaves it at walking, as a mislabelled turn. */
  readonly turnsInModeChannel?: boolean
  /** The pelvis twists this many degrees each way at the stride frequency while walking, carried into the trace's root yaw. */
  readonly twistDeg?: number
  /** The foot's roll runs this many seconds behind the leg swing, so it peaks after the step's displacement peak. */
  readonly rollDelay?: number
  /** The last seconds of walking close up: the legs swing a tenth as far and the feet stay flat. */
  readonly closing?: number
  /** Each arm swings forward with the leg of its own side instead of against it. */
  readonly armWithLeg?: boolean
  /** The knee's flexion through the whole stride, degrees; 0 keeps the leg straight. */
  readonly kneeBendDeg?: number
  readonly lateKneeExtension?: boolean
  /** The root's speed while she turns, L/s; 0 turns on the spot. */
  readonly turnSpeed?: number
  readonly hipPivotOffset?: number
  /** The head's pitch in the world, degrees, at time `t` and stride phase `phase`; by default 0.6 degrees each step, as people's. */
  readonly headPitchDeg?: (t: number, phase: number) => number
  /** The trunk above the hips turns this many degrees each way with each stride, and the head turns against `counterTurn` of it. */
  readonly trunkYaw?: { readonly degrees: number, readonly counterTurn: number }
  /** The pelvis's height, and how far it rises with each step, in leg lengths; by default 0 and 0.02. */
  readonly pelvis?: { readonly height: number, readonly rise: number }
  /** The pelvis pitches this many degrees each way with each step, which carries the spine joint, 0.1 L above it, fore and aft. */
  readonly pelvisPitchDeg?: number
  /** The hips run this many leg lengths ahead of their average progress and behind it with each step, in step with the trunk's pitch; by default 0. */
  readonly hipsTravel?: number
}

/**
 * Walking forward at 1 L/s with legs and arms swinging at 0.9 strides per second, then turns while she drifts on at
 * 0.15 L/s (`turnSpeed`). Limb rest offsets point down, so a segment's sagittal angle is its swing angle. With each step
 * the pelvis rises 0.02 L and the trunk pitches 1.5 degrees, which carries the head joint 0.0105 L fore and aft.
 */
function walk(options: Walk = {}) {
  const roll = options.roll ?? { left: [14, -32], right: [14, -32] }
  const walkSeconds = options.walkSeconds ?? 30
  const turns = options.turns ?? TURNS
  const phase = (t: number) => 2 * Math.PI * STRIDE_HZ * Math.min(t, walkSeconds)
  const strikes = (['left', 'right'] as const).flatMap((foot, side) => Array.from({ length: Math.floor(walkSeconds * STRIDE_HZ) }, (_, stride) => ({
    t: (stride + 0.25 + side * 0.5) / STRIDE_HZ + 0.1,
    kind: 'gait' as const,
    gait: 'heelStrike' as const,
    foot,
  })))
  const kneeBend = (bone: MotionTraceBone, t: number) => {
    if (!bone.endsWith('LowerLeg'))
      return 0
    if (options.lateKneeExtension)
      return strikes.some(event => bone.startsWith(event.foot) && Math.abs(event.t - t) < 0.025) ? 10 * DEG : 32 * DEG
    return (options.kneeBendDeg ?? 0) * DEG
  }
  const turnYaw = (t: number) => turns.reduce((sum, [start, degrees, seconds]) => sum + degrees * DEG * Math.min(1, Math.max(0, (t - start) / seconds)), 0)
  const turning = (t: number) => turns.some(([start, , seconds]) => t >= start && t < start + seconds)
  const mode = (t: number) => t < walkSeconds ? 3 : turning(t) ? ((options.turnsInModeChannel ?? true) ? 1 : 3) : 0
  const closing = (t: number) => t >= walkSeconds - (options.closing ?? 0) && t < walkSeconds
  const footPitch = (side: 'left' | 'right', t: number) => {
    const s = (side === 'left' ? 1 : -1) * Math.sin(phase(t - (options.rollDelay ?? 0)))
    const [heel, toe] = roll[side]
    return t < walkSeconds && !closing(t) ? (heel + toe) / 2 + (heel - toe) / 2 * s : 0
  }
  const swing = (t: number) => closing(t) ? 0.1 : 1
  const twist = (t: number) => t < walkSeconds ? (options.twistDeg ?? 0) * DEG * Math.sin(phase(t)) : 0
  const leadAt = (t: number) => {
    const turn = turns.findIndex(([start]) => t >= start - 0.5 && t < start + 1.5)
    return turn < 0 ? 0 : (options.headLead ?? turns.map(() => 0.15))[turn]
  }
  const step = (t: number) => t < walkSeconds ? Math.sin(2 * phase(t)) : 0
  const headPitch = options.headPitchDeg ?? ((t: number) => 0.6 * step(t))
  const trunkYaw = (t: number) => t < walkSeconds ? (options.trunkYaw?.degrees ?? 0) * DEG * Math.sin(phase(t)) : 0
  const world = (bone: MotionTraceBone, t: number): Quat => {
    const yaw = rotY(turnYaw(t))
    const side = bone.startsWith('left') ? 1 : -1
    if (bone === 'hips')
      return multiply(rotY(turnYaw(t) + twist(t)), rotX((options.pelvisPitchDeg ?? 0) * DEG * step(t)))
    if (bone === 'head')
      return multiply(rotY(turnYaw(t + leadAt(t)) + (1 - (options.trunkYaw?.counterTurn ?? 0)) * trunkYaw(t)), rotX(headPitch(t, phase(t)) * DEG))
    if (TRUNK.includes(bone))
      return multiply(rotY(turnYaw(t) + trunkYaw(t)), rotX(TRUNK_PITCH_DEG * DEG * step(t)))
    if (bone.endsWith('UpperLeg') || bone.endsWith('LowerLeg'))
      return multiply(yaw, rotX(-0.4 * side * swing(t) * Math.sin(phase(t)) + kneeBend(bone, t)))
    if (bone.endsWith('Foot'))
      return multiply(yaw, rotX(-footPitch(bone.startsWith('left') ? 'left' : 'right', t) * DEG))
    if (bone.endsWith('UpperArm'))
      return multiply(yaw, rotX((options.armWithLeg ? -0.3 : 0.3) * side * Math.sin(phase(t))))
    if (bone.endsWith('LowerArm') || bone.endsWith('Hand'))
      return multiply(yaw, rotX(0.3 * side * Math.sin(phase(t - (options.forearmLag ?? 0.06)))))
    return yaw
  }
  const input = analyticTrace({
    seconds: 58,
    bones: BONES,
    scenario: options.scenario ?? 'walk',
    world,
    position: t => [
      (options.hipPivotOffset ?? 0) * Math.sin(turnYaw(t)),
      (options.pelvis?.height ?? 0) + (options.pelvis?.rise ?? 0.02) * step(t),
      Math.min(t, walkSeconds) + (options.hipsTravel ?? 0) * step(t) + (options.turnSpeed ?? 0.15) * Math.max(0, t - walkSeconds) + (options.hipPivotOffset ?? 0) * (Math.cos(turnYaw(t)) - 1),
    ],
    yaw: t => turnYaw(t) + twist(t),
    mode,
    events: options.lateKneeExtension ? strikes.sort((a, b) => a.t - b.t) : [],
  })
  input.trace.rig.restOffsets = input.trace.rig.bones.map(bone => LIMBS.test(bone) ? [0, -0.1, 0] : [0, 0.1, 0])
  const skate = options.skate ?? { ankle: 0.3, contact: 0.001 }
  const rows = Array.from({ length: input.trace.frames }, (_, i) => {
    const t = i / 60
    const name = ['idle', 'turning', 'starting', 'walking', 'stopping'][mode(t)]
    const speed = t < walkSeconds ? 1 : options.turnSpeed ?? 0.15
    return skate.contact === null ? [i * 1000 / 60, name, skate.ankle, 0.001, speed] : [i * 1000 / 60, name, skate.ankle, 0.001, skate.contact, speed]
  })
  const columns = skate.contact === null ? ['t_ms', 'mode', 'skate', 'feetMaxError', 'rootSpeed'] : ['t_ms', 'mode', 'skate', 'feetMaxError', 'skateContact', 'rootSpeed']
  return loadedRun(input, summaryStub(input, { perFrameSeries: { columns, rows } }), null)
}

const statuses = (report: ReturnType<typeof walkFormReport>) => Object.fromEntries(report.requirements.map(r => [r.id, r.status]))
const SCENARIO_PASS = { 'scenario-walking-span': 'PASS', 'scenario-strides': 'PASS', 'scenario-turns': 'PASS', 'scenario-turn-around': 'PASS' } as const

describe('walk-form report', () => {
  it('passes a walk with its scenario cases that rolls on every step and trails the forearm by 60 ms, and prints each turn\'s head lead', () => {
    const report = walkFormReport(walk())
    expect(statuses(report)).toEqual({ ...SCENARIO_PASS, 'roll-every-step': 'PASS', 'skate': 'PASS', 'wrist-lags': 'PASS', 'arm-opposition': 'PASS', 'knee-at-strike': 'PASS', 'turns-under-way': 'PASS', 'head-at-step-rate': 'PASS', 'travel-at-step-rate': 'PASS' })
    expect(report.verdict).toBe('PASS')
    expect(report.detail.turns.map(turn => Math.round(turn.rootDeg / 90))).toEqual([1, -1, 1, -1, 1, -1, 1, 2])
    expect(report.detail.turns.every(turn => (turn.leadMs ?? 0) > 100)).toBe(true)
  })

  it('fails a walk that rolls on alternate steps only', () => {
    expect(statuses(walkFormReport(walk({ roll: { left: [14, -32], right: [0, 0] } })))).toMatchObject({ 'roll-every-step': 'FAIL', 'wrist-lags': 'PASS' })
  })

  it('lists every heel strike and toe-off that fails the roll rule with its time and foot, and none on a walk that rolls', () => {
    const flat = walkFormReport(walk({ roll: { left: [14, -32], right: [0, 0] } })).detail.flatSteps
    expect(flat.length).toBeGreaterThan(0)
    expect(new Set(flat.map(step => step.foot))).toEqual(new Set(['right']))
    expect(new Set(flat.map(step => step.event))).toEqual(new Set(['heel-strike', 'toe-off']))
    expect(flat.every((step, i) => i === 0 || step.t >= flat[i - 1].t)).toBe(true)
    expect(walkFormReport(walk()).detail.flatSteps).toEqual([])
  })

  it('reads each step at its most rolled frame within 133 ms: a roll 100 ms behind the swing passes, one 300 ms behind fails', () => {
    const late = (rollDelay: number) => statuses(walkFormReport(walk({ roll: { left: [6.5, -10], right: [6.5, -10] }, rollDelay })))['roll-every-step']
    expect(late(0.1)).toBe('PASS')
    expect(late(0.3)).toBe('FAIL')
  })

  it('does not judge the short, flat closing steps of a walk and lists them, while a full step held flat still fails', () => {
    const report = walkFormReport(walk({ closing: 1.5 }))
    expect(statuses(report)['roll-every-step']).toBe('PASS')
    expect(report.detail.shortSteps.length).toBeGreaterThan(0)
    expect(report.detail.shortSteps.every(step => step.t >= 28.4 && step.t < 30)).toBe(true)
    expect(statuses(walkFormReport(walk({ closing: 1.5, roll: { left: [14, -32], right: [0, 0] } })))['roll-every-step']).toBe('FAIL')
  })

  it('fails a forearm that leads the upper arm by 50 ms', () => {
    expect(statuses(walkFormReport(walk({ forearmLag: -0.05 })))).toMatchObject({ 'roll-every-step': 'PASS', 'wrist-lags': 'FAIL' })
  })

  it('fails arms that swing forward with the leg of their own side', () => {
    const report = walkFormReport(walk({ armWithLeg: true }))
    expect(statuses(report)['arm-opposition']).toBe('FAIL')
    expect(report.detail.armOpposition.left).toBeGreaterThan(0.5)
    expect(walkFormReport(walk()).detail.armOpposition.left).toBeLessThan(-0.5)
  })

  it('fails a knee still bent 30 degrees at heel strike, and passes one bent 10', () => {
    expect(statuses(walkFormReport(walk({ kneeBendDeg: 30 })))['knee-at-strike']).toBe('FAIL')
    expect(statuses(walkFormReport(walk({ kneeBendDeg: 10 })))['knee-at-strike']).toBe('PASS')
  })

  it('scores the recorded strike after the displacement peak', () => {
    const report = walkFormReport(walk({ lateKneeExtension: true }))
    expect(statuses(report)['knee-at-strike']).toBe('PASS')
    expect(Math.max(...report.detail.kneeAtStrike)).toBeCloseTo(10)
  })

  it('fails turns with a stationary root even when the hips rotate off axis', () => {
    const report = walkFormReport(walk({ turnSpeed: 0, hipPivotOffset: 0.075 }))
    expect(statuses(report)['turns-under-way']).toBe('FAIL')
    expect(report.detail.turns.every(turn => (turn.midSpeed ?? 1) < 0.01)).toBe(true)
    expect(formatWalkForm(walkFormReport(walk()))).toContain('mid speed 0.15 L/s')
  })

  it('reports a late head without judging it', () => {
    const report = walkFormReport(walk({ headLead: TURNS.map((_, i) => i === 1 ? -0.1 : 0.15) }))
    expect(report.verdict).toBe('PASS')
    expect(report.detail.turns.map(turn => (turn.leadMs ?? 0) > 0)).toEqual([true, false, true, true, true, true, true, true])
  })

  it('reads the scenario as not exercised without a turn-around, with fewer than 8 turns, or with a walking span under 20 s', () => {
    expect(statuses(walkFormReport(walk({ turns: TURNS.slice(0, 7) })))).toMatchObject({ 'scenario-turns': 'NOT-EXERCISED', 'scenario-turn-around': 'NOT-EXERCISED' })
    expect(statuses(walkFormReport(walk({ turns: [...TURNS.slice(0, 7), [52, 120, 2]] })))).toMatchObject({ 'scenario-turns': 'PASS', 'scenario-turn-around': 'NOT-EXERCISED' })
    const short = walkFormReport(walk({ walkSeconds: 18 }))
    expect(statuses(short)['scenario-walking-span']).toBe('NOT-EXERCISED')
    expect(short.verdict).toBe('FAIL')
  })

  it('finds the turnaround when braking and departure split the rotation', () => {
    const report = walkFormReport(walk({ turns: [...TURNS.slice(0, 7), [52, -90, 1], [54, -90, 1]] }))
    expect(report.detail.turns.every(turn => Math.abs(turn.rootDeg) < 135)).toBe(true)
    expect(statuses(report)['scenario-turn-around']).toBe('PASS')
  })

  it('finds the turns in the root yaw, also when the mode channel does not label them', () => {
    const report = walkFormReport(walk({ turnsInModeChannel: false }))
    expect(statuses(report)).toMatchObject(SCENARIO_PASS)
    expect(report.detail.turns).toHaveLength(8)
  })

  it('t1, t3: finds the eight turns in the travel heading under a 6 or 16 degree pelvis twist per stride', () => {
    for (const twistDeg of [6, 16]) {
      const report = walkFormReport(walk({ twistDeg }))
      expect(statuses(report)).toMatchObject(SCENARIO_PASS)
      expect(report.detail.turns.map(turn => Math.round(turn.rootDeg / 90))).toEqual([1, -1, 1, -1, 1, -1, 1, 2])
    }
  })

  it('t2: reads seven turns under a 6 degree pelvis twist as not exercised: the twist adds no turn', () => {
    const report = walkFormReport(walk({ twistDeg: 6, turns: TURNS.slice(0, 7) }))
    expect(statuses(report)).toMatchObject({ 'scenario-turns': 'NOT-EXERCISED', 'scenario-turn-around': 'NOT-EXERCISED' })
    expect(report.detail.turns).toHaveLength(7)
  })

  it('judges the contact-point skate when the summary has it, and the ankle skate otherwise', () => {
    expect(statuses(walkFormReport(walk({ skate: { ankle: 0.3, contact: 0.001 } }))).skate).toBe('PASS')
    expect(statuses(walkFormReport(walk({ skate: { ankle: 0.001, contact: 0.08 } }))).skate).toBe('FAIL')
    expect(statuses(walkFormReport(walk({ skate: { ankle: 0.3, contact: null } }))).skate).toBe('FAIL')
  })

  it('reads the head at the step rate over the steady stretch, without its first and last stride', () => {
    const { head } = walkFormReport(walk()).detail
    expect(head.stretches).toHaveLength(1)
    expect(head.strides).toBe(Math.floor(30 * STRIDE_HZ) - 3)
    expect(head.stepRate).toBeCloseTo(2 * STRIDE_HZ, 2)
    expect(head.pitchDeg).toBeCloseTo(0.6, 2)
    expect(head.riseShare).toBeCloseTo(1, 2)
    expect(head.foreAft).toBeCloseTo(HEAD_ABOVE_SPINE * Math.sin(TRUNK_PITCH_DEG * DEG), 4)
    expect(head.pitchAgainstTrunkDeg).toBeCloseTo(TRUNK_PITCH_DEG - 0.6, 2)
    expect(head.trunkPitchDeg).toBeCloseTo(TRUNK_PITCH_DEG, 2)
    expect(head.counterNod).toBeCloseTo((TRUNK_PITCH_DEG - 0.6) / TRUNK_PITCH_DEG, 2)
  })

  it('reads the head\'s fore-aft travel against the base of the trunk, which a pelvis that pitches with each step moves', () => {
    const { head } = walkFormReport(walk({ pelvisPitchDeg: 3 })).detail
    expect(head.foreAft).toBeCloseTo(HEAD_ABOVE_SPINE * Math.sin(TRUNK_PITCH_DEG * DEG), 4)
  })

  it('fails a head that nods 5 degrees with each step, and reads no nod in one that sways once a stride and sinks through the walk', () => {
    const nodding = walkFormReport(walk({ headPitchDeg: (_, phase) => 5 * Math.sin(2 * phase) }))
    expect(statuses(nodding)['head-at-step-rate']).toBe('FAIL')
    expect(nodding.detail.head.pitchDeg).toBeCloseTo(5, 2)
    expect(nodding.detail.head.counterNod).toBeCloseTo(-(5 - TRUNK_PITCH_DEG) / TRUNK_PITCH_DEG, 2)
    const swaying = walkFormReport(walk({ headPitchDeg: (t, phase) => 5 * Math.sin(phase) + t / 3 }))
    expect(swaying.detail.head.pitchDeg).toBeLessThan(0.05)
    expect(statuses(swaying)['head-at-step-rate']).toBe('FAIL')
  })

  it('reads no nod in a head that sways once a stride over the shortest steady stretch, whenever in the stride it sways', () => {
    for (const sway of [Math.sin, Math.cos]) {
      const { head } = walkFormReport(walk({ walkSeconds: 5, headPitchDeg: (_, phase) => 5 * sway(phase) })).detail
      expect(head.strides).toBe(2)
      expect(head.pitchDeg).toBeLessThan(0.05)
    }
  })

  it('reads how much of the trunk\'s yaw the head turns against, with its sign', () => {
    const against = walkFormReport(walk({ trunkYaw: { degrees: 4, counterTurn: 0.9 } })).detail.head
    expect(against.trunkYawDeg).toBeCloseTo(4, 1)
    expect(against.yawDeg).toBeCloseTo(0.4, 1)
    expect(against.yawAgainstTrunkDeg).toBeCloseTo(3.6, 1)
    expect(against.counterTurn).toBeCloseTo(0.9, 2)
    const along = walkFormReport(walk({ trunkYaw: { degrees: 4, counterTurn: -0.5 } })).detail.head
    expect(along.yawAgainstTrunkDeg).toBeCloseTo(2, 1)
    expect(along.counterTurn).toBeCloseTo(-0.5, 2)
  })

  it('reads no rise share against a pelvis that stays at one height', () => {
    const report = walkFormReport(walk({ pelvis: { height: 1.234, rise: 0 } }))
    expect(report.detail.head.riseShare).toBeNull()
    expect(report.detail.head.stretches[0].riseShare).toBeNull()
    expect(statuses(report)['head-at-step-rate']).toBe('FAIL')
  })

  it('does not judge the head in a walk too short for a steady stretch', () => {
    const report = walkFormReport(walk({ walkSeconds: 4 }))
    expect(statuses(report)['head-at-step-rate']).toBe('NOT-EXERCISED')
    expect(report.detail.head.stretches).toEqual([])
    expect(statuses(report)['travel-at-step-rate']).toBe('NOT-EXERCISED')
    expect(report.detail.travel.parts).toBeNull()
  })

  it('reads the travel of the trunk\'s top and the head about the body\'s average progress', () => {
    // The hips move at one speed, so only the trunk's pitch carries the joints above it: the neck joint is 0.3 L above
    // the spine joint and the head joint 0.4 L.
    const report = walkFormReport(walk())
    const { parts, stepRate, stepLength } = report.detail.travel
    expect(stepRate).toBeCloseTo(2 * STRIDE_HZ, 2)
    expect(stepLength).toBeCloseTo(1 / (2 * STRIDE_HZ), 3)
    expect(parts?.hips.legLengths).toBeCloseTo(0, 4)
    expect(parts?.trunkTop.legLengths).toBeCloseTo(0.3 * Math.sin(TRUNK_PITCH_DEG * DEG), 4)
    expect(parts?.head.legLengths).toBeCloseTo(HEAD_ABOVE_SPINE * Math.sin(TRUNK_PITCH_DEG * DEG), 4)
    expect(formatWalkForm(report)).toMatch(/trunk top: 0\.007\d L at [+-]\d\.\d{3}, capture walks 0\.0013 to 0\.0135/)
  })

  it('fails a trunk and a head that ride the hips forward and back, which the head\'s travel against the trunk does not show', () => {
    const report = walkFormReport(walk({ hipsTravel: 0.02 }))
    expect(statuses(report)).toMatchObject({ 'travel-at-step-rate': 'FAIL', 'head-at-step-rate': 'PASS' })
    // The average progress is taken over a whole number of frames, 67 where a stride is 66.7, so it keeps 0.5 % of the travel.
    expect(report.detail.travel.parts?.hips.legLengths).toBeCloseTo(0.02, 3)
    expect(report.detail.travel.parts?.trunkTop.legLengths).toBeCloseTo(0.02 + 0.3 * Math.sin(TRUNK_PITCH_DEG * DEG), 3)
    expect(report.detail.head.foreAft).toBeCloseTo(HEAD_ABOVE_SPINE * Math.sin(TRUNK_PITCH_DEG * DEG), 4)
    // A trunk that leans back as the hips run ahead takes their travel up.
    expect(statuses(walkFormReport(walk({ hipsTravel: -0.005 })))['travel-at-step-rate']).toBe('PASS')
  })

  it('refuses a run that is not walk-class', () => {
    expect(() => walkFormReport(walk({ scenario: 'talk' }))).toThrow(ReportUsageError)
  })
})
