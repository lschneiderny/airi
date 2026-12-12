import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'

import type { Quat } from '../metrics'

import { multiply } from '@proj-airi/qa-tools/t2-3d/metrics/math'
import { analyticTrace } from '@proj-airi/qa-tools/t2-3d/metrics/test-trace'
import { describe, expect, it } from 'vitest'

import { ReportUsageError } from './report'
import { loadedRun, rotX, rotY, summaryStub, TEST_BONES } from './test-runs'
import { formatWalkForm, walkFormReport } from './walk-form'

const FINGERS = ['Index', 'Middle', 'Ring', 'Little'] as const
/** Each finger's knuckle sits this far forward of the hand's line, L, index first, so the knuckles make a palm. */
const KNUCKLE_FORWARD = [0.02, 0, -0.015, -0.03] as const
const FINGER_BONES = (['left', 'right'] as const).flatMap(side => FINGERS.flatMap(finger => (['Proximal', 'Intermediate', 'Distal'] as const).map(joint => `${side}${finger}${joint}` as MotionTraceBone)))
const BONES: readonly MotionTraceBone[] = [...TEST_BONES, 'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'leftToes', 'rightToes']
/** The finger joints come before the toes, which a test drops as the last two bones. */
const BONES_WITH_FINGERS: readonly MotionTraceBone[] = [...BONES.slice(0, -2), ...FINGER_BONES, ...BONES.slice(-2)]
const LIMBS = /UpperArm|LowerArm|Hand|UpperLeg|LowerLeg|Foot/
/** The head joint's height above the spine joint in the test rig: each trunk bone's rest offset is 0.1 L. */
const HEAD_ABOVE_SPINE = 0.4
const DEG = Math.PI / 180
const rotZ = (a: number): Quat => [0, 0, Math.sin(a / 2), Math.cos(a / 2)]
const STRIDE_HZ = 0.9
const TRUNK: readonly MotionTraceBone[] = ['spine', 'chest', 'upperChest', 'neck']
const TRUNK_PITCH_DEG = 1.5
/** Seven 90 degree turns in place, then the 180 degree turn-around: [start, degrees, seconds]. */
const TURNS: readonly (readonly [number, number, number])[] = [[31, 90, 1], [34, -90, 1], [37, 90, 1], [40, -90, 1], [43, 90, 1], [46, -90, 1], [49, 90, 1], [52, 180, 2]]

interface Walk {
  /** Heel-strike and toe-off pitch of each foot, degrees; a flat foot is 0. */
  readonly roll?: { readonly left: readonly [number, number], readonly right: readonly [number, number] }
  /** The forearm's swing delay behind the upper arm, seconds (negative leads); by default 0.03. */
  readonly forearmLag?: number
  /**
   * How far each upper arm swings each way, the elbow bends over its stride, and each clavicle turns forward and rises
   * each way, degrees; by default 6, 14, 1.2 and 1, as walking people's. `second` is the elbow's sinusoid twice a stride
   * over its sinusoid once a stride, the two peaking together; by default 0.2, which keeps the elbow bent for less of
   * the stride than it is straight, as people's. `nod` is the share of the chest's pitch with each step that the upper
   * arm makes with it; by default 0, an arm that hangs still in the world.
   */
  readonly arms?: { readonly swing: number, readonly elbow: number, readonly clavicle: number, readonly rise?: number, readonly second?: number, readonly nod?: number }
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
  /**
   * From `from` seconds before the walk ends she turns `degrees` from her path over half a second toward where she will
   * stand, while she travels on along it, as she does to face the viewer at the end of a walk.
   */
  readonly arrivalTurn?: { readonly degrees: number, readonly from: number }
  /** Each hip joint stands this far out to its side of the hips, L, so the feet walk apart; by default 0. */
  readonly stance?: number
  /** Each arm swings forward with the leg of its own side instead of against it. */
  readonly armWithLeg?: boolean
  /** The knee's flexion through the stance, degrees, under the bend of the swing; by default 6, as walking people's at the strike. */
  readonly kneeBendDeg?: number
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
  /**
   * The upper arm's swing, the elbow's bend, the clavicle's turn, the trunk's pitch and the hips' travel each differ in
   * size and timing from one stride to the next as walking people's do (`VARY`); by default every stride is the same.
   */
  readonly vary?: boolean
  /** The walking speed, L/s; by default 1. */
  readonly speed?: number
  /**
   * The rig has finger joints, and each hand turns about its forearm by this many degrees to face the palm backward of
   * the thigh; without it the rig has no fingers, which leaves the hands unread and keeps the other tests quick.
   */
  readonly palmBackDeg?: number
  /** The palm turns this many degrees either way about its facing with each stride, most backward as the arm swings forward. */
  readonly palmTurnDeg?: number
}

/**
 * How far each part's size and timing wander, and how fast: a size is 1 plus `size` times a sinusoid of `sizeHz`, and a
 * timing is `timing` strides times a sinusoid of `timingHz`. At 0.9 strides a second these read 0.14 to 0.20 of a
 * size and 0.013 to 0.074 of a stride from one stride to the next, inside the capture walks' spread for each part.
 */
const VARY = {
  arm: { size: 0.2, sizeHz: 0.37, timing: 0.06, timingHz: 0.29 },
  elbow: { size: 0.2, sizeHz: 0.23, timing: 0.06, timingHz: 0.19 },
  clavicle: { size: 0.2, sizeHz: 0.31, timing: 0.08, timingHz: 0.34 },
  chest: { size: 0.2, sizeHz: 0.41, timing: 0.02, timingHz: 0.21 },
  travel: { size: 0.2, sizeHz: 0.27, timing: 0.015, timingHz: 0.33 },
} as const

/**
 * Walking forward at 1 L/s with legs and arms swinging at 0.9 strides per second, then turns while she drifts on at
 * 0.15 L/s (`turnSpeed`). Limb rest offsets point down, so a segment's sagittal angle is its swing angle. With each step
 * the pelvis rises 0.02 L and the trunk pitches 1.5 degrees, which carries the head joint 0.0105 L fore and aft. Each
 * shoulder joint is 0.1 L out from its clavicle's, and the forearm and the hand are 0.3 L long each.
 */
function walk(options: Walk = {}) {
  const roll = options.roll ?? { left: [14, -32], right: [14, -32] }
  const walkSeconds = options.walkSeconds ?? 30
  const turns = options.turns ?? TURNS
  const phase = (t: number) => 2 * Math.PI * STRIDE_HZ * Math.min(t, walkSeconds)
  /** The share of its stride a foot is at: 0 where its leg is furthest forward, which is where the report reads its heel strike. */
  const strideShare = (side: 'left' | 'right', t: number) => (((phase(t) / (2 * Math.PI) - (side === 'left' ? 0.25 : 0.75)) % 1) + 1) % 1
  /** A bump of height 1 at 0 that is 0 from `width` away on either side. */
  const hump = (x: number, width: number) => Math.abs(x) < width ? Math.cos(Math.PI * x / (2 * width)) ** 2 : 0
  const closing = (t: number) => t >= walkSeconds - (options.closing ?? 0) && t < walkSeconds
  const swing = (t: number) => closing(t) ? 0.1 : 1
  const kneeBend = (bone: MotionTraceBone, t: number) => {
    if (!bone.endsWith('LowerLeg'))
      return 0
    // The knee bends 60 degrees more in a full swing, which lifts the foot clear of the floor.
    return ((options.kneeBendDeg ?? 6) + 60 * swing(t) * hump(strideShare(bone.startsWith('left') ? 'left' : 'right', t) - 0.7, 0.25)) * DEG
  }
  const arrivalTurn = (t: number) => options.arrivalTurn ? options.arrivalTurn.degrees * DEG * Math.min(1, Math.max(0, (t - walkSeconds + options.arrivalTurn.from) / 0.5)) : 0
  const turnYaw = (t: number) => arrivalTurn(t) + turns.reduce((sum, [start, degrees, seconds]) => sum + degrees * DEG * Math.min(1, Math.max(0, (t - start) / seconds)), 0)
  const turning = (t: number) => turns.some(([start, , seconds]) => t >= start && t < start + seconds)
  const mode = (t: number) => t < walkSeconds ? 3 : turning(t) ? ((options.turnsInModeChannel ?? true) ? 1 : 3) : 0
  // The foot is toe-up about its heel strike, flat through the stance, and toe-down from 0.4 of its stride until it
  // comes level again at 0.88, as walking people's.
  const footPitch = (side: 'left' | 'right', t: number) => {
    const share = strideShare(side, t - (options.rollDelay ?? 0))
    const [heel, toe] = roll[side]
    return t < walkSeconds && !closing(t) ? heel * hump(share > 0.5 ? share - 1 : share, 0.12) + toe * hump(share - 0.64, 0.24) : 0
  }
  const twist = (t: number) => t < walkSeconds ? (options.twistDeg ?? 0) * DEG * Math.sin(phase(t)) : 0
  const leadAt = (t: number) => {
    const turn = turns.findIndex(([start]) => t >= start - 0.5 && t < start + 1.5)
    return turn < 0 ? 0 : (options.headLead ?? turns.map(() => 0.15))[turn]
  }
  const step = (t: number) => t < walkSeconds ? Math.sin(2 * phase(t)) : 0
  const size = (part: keyof typeof VARY, t: number) => options.vary ? 1 + VARY[part].size * Math.sin(2 * Math.PI * VARY[part].sizeHz * t) : 1
  const shift = (part: keyof typeof VARY, t: number) => options.vary ? 2 * Math.PI * VARY[part].timing * Math.sin(2 * Math.PI * VARY[part].timingHz * t) : 0
  /** A part's swing with each step, in this stride's size and timing. */
  const varied = (part: 'chest' | 'travel', t: number) => t < walkSeconds ? size(part, t) * Math.sin(2 * (phase(t) - shift(part, t))) : 0
  const headPitch = options.headPitchDeg ?? ((t: number) => 0.6 * step(t))
  const trunkYaw = (t: number) => t < walkSeconds ? (options.trunkYaw?.degrees ?? 0) * DEG * Math.sin(phase(t)) : 0
  const arms = options.arms ?? { swing: 6, elbow: 14, clavicle: 1.2 }
  /** 1 where the arm of `side` is furthest forward and -1 where it is furthest back. */
  const armForward = (side: number, t: number, part?: 'arm' | 'elbow' | 'clavicle') => (options.armWithLeg ? 1 : -1) * side * (part ? size(part, t) : 1) * Math.sin(phase(t) - (part ? shift(part, t) : 0))
  const world = (bone: MotionTraceBone, t: number): Quat => {
    const yaw = rotY(turnYaw(t))
    const side = bone.startsWith('left') ? 1 : -1
    if (bone === 'hips')
      return multiply(rotY(turnYaw(t) + twist(t)), rotX((options.pelvisPitchDeg ?? 0) * DEG * step(t)))
    if (bone === 'head')
      return multiply(rotY(turnYaw(t + leadAt(t)) + (1 - (options.trunkYaw?.counterTurn ?? 0)) * trunkYaw(t)), rotX(headPitch(t, phase(t)) * DEG))
    if (TRUNK.includes(bone))
      return multiply(rotY(turnYaw(t) + trunkYaw(t)), rotX(TRUNK_PITCH_DEG * DEG * varied('chest', t)))
    if (bone.endsWith('UpperLeg') || bone.endsWith('LowerLeg'))
      return multiply(yaw, rotX(-0.4 * side * swing(t) * Math.sin(phase(t)) + kneeBend(bone, t)))
    if (bone.endsWith('Foot') || bone.endsWith('Toes'))
      return multiply(yaw, rotX(-footPitch(bone.startsWith('left') ? 'left' : 'right', t) * DEG))
    // A turn about X by a negative angle swings a hanging segment forward.
    if (bone.endsWith('Shoulder'))
      return multiply(yaw, multiply(rotY(-side * arms.clavicle * DEG * armForward(side, t, 'clavicle')), rotZ(side * (arms.rise ?? 1) * DEG * armForward(side, t))))
    const nod = (arms.nod ?? 0) * TRUNK_PITCH_DEG * DEG * varied('chest', t)
    if (bone.endsWith('UpperArm'))
      return multiply(yaw, rotX(nod - arms.swing * DEG * armForward(side, t, 'arm')))
    if (bone.endsWith('LowerArm') || bone.endsWith('Hand')) {
      const lagged = t - (options.forearmLag ?? 0.03)
      const late = armForward(side, lagged, 'elbow') / size('elbow', lagged)
      const second = arms.second ?? 0.2
      // The cosine of twice an angle is twice its cosine squared less 1, and the bend is 0 where it is least.
      const least = second > 0.25 ? -second - 1 / (8 * second) : second - 1
      const forearm = multiply(yaw, rotX(nod - arms.swing * DEG * armForward(side, lagged, 'arm') - size('elbow', lagged) * arms.elbow / 2 * DEG * (late + second * (2 * late * late - 1) - least)))
      // Turning the palm backward turns a left hand clockwise about its forearm seen from above, and a right hand the other way.
      const turn = t < walkSeconds ? (options.palmTurnDeg ?? 0) * armForward(side, t) : 0
      return bone.endsWith('Hand') ? multiply(forearm, rotY(-side * ((options.palmBackDeg ?? 0) + turn) * DEG)) : forearm
    }
    if (FINGER_BONES.includes(bone))
      return world(bone.startsWith('left') ? 'leftHand' : 'rightHand', t)
    return yaw
  }
  const input = analyticTrace({
    seconds: 58,
    bones: options.palmBackDeg === undefined ? BONES : BONES_WITH_FINGERS,
    scenario: options.scenario ?? 'walk',
    world,
    position: t => [
      (options.hipPivotOffset ?? 0) * Math.sin(turnYaw(t)),
      (options.pelvis?.height ?? 0) + (options.pelvis?.rise ?? 0.02) * step(t),
      (options.speed ?? 1) * Math.min(t, walkSeconds) + (options.hipsTravel ?? (options.vary ? -0.005 : 0)) * varied('travel', t) + (options.turnSpeed ?? 0.15) * Math.max(0, t - walkSeconds) + (options.hipPivotOffset ?? 0) * (Math.cos(turnYaw(t)) - 1),
    ],
    yaw: t => turnYaw(t) + twist(t),
    mode,
  })
  input.trace.rig.restOffsets = input.trace.rig.bones.map((bone) => {
    if (bone.endsWith('Proximal'))
      return [0, -0.08, KNUCKLE_FORWARD[FINGERS.findIndex(finger => bone.includes(finger))]]
    if (bone.endsWith('Intermediate'))
      return [0, -0.04, 0]
    if (bone.endsWith('Distal'))
      return [0, -0.025, 0]
    if (bone.endsWith('UpperArm'))
      return [bone.startsWith('left') ? 0.1 : -0.1, 0, 0]
    if (bone.endsWith('UpperLeg'))
      return [(bone.startsWith('left') ? 1 : -1) * (options.stance ?? 0), -0.1, 0]
    if (bone.endsWith('LowerArm') || bone.endsWith('Hand'))
      return [0, -0.3, 0]
    if (bone.endsWith('Toes'))
      return [0, 0, 0.05]
    return LIMBS.test(bone) ? [0, -0.1, 0] : [0, 0.1, 0]
  })
  const skate = options.skate ?? { ankle: 0.3, contact: 0.001 }
  const rows = Array.from({ length: input.trace.frames }, (_, i) => {
    const t = i / 60
    const name = ['idle', 'turning', 'starting', 'walking', 'stopping'][mode(t)]
    const speed = t < walkSeconds ? options.speed ?? 1 : options.turnSpeed ?? 0.15
    return skate.contact === null ? [i * 1000 / 60, name, skate.ankle, 0.001, speed] : [i * 1000 / 60, name, skate.ankle, 0.001, skate.contact, speed]
  })
  const columns = skate.contact === null ? ['t_ms', 'mode', 'skate', 'feetMaxError', 'rootSpeed'] : ['t_ms', 'mode', 'skate', 'feetMaxError', 'skateContact', 'rootSpeed']
  return loadedRun(input, summaryStub(input, { perFrameSeries: { columns, rows } }), null)
}

const statuses = (report: ReturnType<typeof walkFormReport>) => Object.fromEntries(report.requirements.map(r => [r.id, r.status]))
const SCENARIO_PASS = { 'scenario-walking-span': 'PASS', 'scenario-strides': 'PASS', 'scenario-turns': 'PASS', 'scenario-turn-around': 'PASS' } as const

describe('walk-form report', () => {
  it('passes a walk with its scenario cases that rolls on every step and trails the forearm by 33 ms, and prints each turn\'s head lead', () => {
    const report = walkFormReport(walk({ vary: true, palmBackDeg: 20, palmTurnDeg: 8 }))
    expect(statuses(report)).toEqual({ ...SCENARIO_PASS, 'roll-every-step': 'PASS', 'skate': 'PASS', 'wrist-lags': 'PASS', 'arm-opposition': 'PASS', 'knee-at-strike': 'PASS', 'swing-foot': 'PASS', 'turns-under-way': 'PASS', 'head-at-step-rate': 'PASS', 'travel-at-step-rate': 'PASS', 'arm-swing': 'PASS', 'arm-shape': 'PASS', 'strides-differ': 'PASS', 'pace': 'PASS', 'stride-pace': 'REPORT', 'palm-facing': 'PASS', 'palm-turns': 'PASS' })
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
    // The closing starts where the left foot is rolled onto its toes and the right has just struck, so no full step is cut flat.
    const report = walkFormReport(walk({ closing: 1.3 }))
    expect(statuses(report)['roll-every-step']).toBe('PASS')
    expect(report.detail.shortSteps.length).toBeGreaterThan(0)
    expect(report.detail.shortSteps.every(step => step.t >= 28.6 && step.t < 30)).toBe(true)
    expect(statuses(walkFormReport(walk({ closing: 1.3, roll: { left: [14, -32], right: [0, 0] } })))['roll-every-step']).toBe('FAIL')
  })

  it('does not judge a closing step set down beside the other foot while she turns off her path, and still fails a full step held flat there', () => {
    // Turned 60 degrees from the path, the feet's 0.1 L sideways stance reaches 0.087 L along the path, past a full step's 0.078.
    const turned = { arrivalTurn: { degrees: 60, from: 1.3 }, stance: 0.1 }
    const report = walkFormReport(walk({ ...turned, closing: 1.3 }))
    expect(statuses(report)['roll-every-step']).toBe('PASS')
    expect(report.detail.shortSteps.some(step => step.t >= 28.7 && step.t < 30)).toBe(true)
    // Without the closing the legs swing fully through the turn: each step reaches its full length along her facing,
    // so a flat one there is judged.
    const flat = walkFormReport(walk({ ...turned, roll: { left: [14, -32], right: [0, 0] } })).detail.flatSteps
    expect(flat.some(step => step.t >= 28.7 && step.t < 30)).toBe(true)
  })

  it('judges the forearm\'s lag against the capture walks: 100 ms behind the upper arm fails, and so does 120 ms ahead of it', () => {
    // The capture walks' forearms lag by -86.9 to 47.5 ms (P5 to P95 of 14 styles).
    expect(statuses(walkFormReport(walk({ forearmLag: 0.1 })))).toMatchObject({ 'roll-every-step': 'PASS', 'wrist-lags': 'FAIL' })
    expect(statuses(walkFormReport(walk({ forearmLag: -0.12 })))['wrist-lags']).toBe('FAIL')
    expect(statuses(walkFormReport(walk({ forearmLag: -0.05 })))['wrist-lags']).toBe('PASS')
  })

  it('reads the arms\' swing against the chest and the wrist\'s travel, as the mean of the two arms', () => {
    const report = walkFormReport(walk())
    const sides = report.detail.arms.sides
    if (!sides)
      throw new Error('the arms were not read')
    // The chest pitches 1.5 degrees with each step under arms that swing 6 degrees each way in the world.
    expect(sides.left.series.upperFore.front + sides.left.series.upperFore.back).toBeCloseTo(12, 1)
    expect(sides.left.series.flex.front + sides.left.series.flex.back).toBeGreaterThan(11)
    expect(sides.left.series.flex.front + sides.left.series.flex.back).toBeLessThan(14)
    // The forearm's 0.03 s behind the upper arm leaves the elbow's range within a quarter of a degree of its 14.
    expect(sides.right.series.elbow.front + sides.right.series.elbow.back).toBeCloseTo(14, 0)
    expect(sides.left.series.clavicle.front + sides.left.series.clavicle.back).toBeCloseTo(2.4, 1)
    // The forearm is 0.03 s behind the upper arm at 0.9 strides a second, and the elbow is the angle between the two:
    // 13 degrees of the forearm's swing less 6 of the upper arm's, which puts the bend 0.05 of a stride behind.
    const behind = 2 * Math.PI * 0.03 * STRIDE_HZ
    expect(sides.left.elbowLag).toBeCloseTo(Math.atan2(13 * Math.sin(behind), 13 * Math.cos(behind) - 6) / (2 * Math.PI), 2)
    expect(formatWalkForm(report)).toMatch(/upper arm swing: 1\d\.\d deg \(left 1\d\.\d, right 1\d\.\d\), capture walks' middle half 7\.1 to 19\.4, P5 to P95 2\.7 to 43\.4; /)
    expect(formatWalkForm(report)).toMatch(/upper arm out: .* \(printed, not judged\)/)
    expect(formatWalkForm(report)).toMatch(/upper arm swing's speed: \d+\.\d deg a second; capture walks' middle half 19\.7 to 46\.1, .* \(printed, not judged\)/)
  })

  it('fails arms that swing three times as far as the middle capture walk, and arms that do not swing', () => {
    const wide = walkFormReport(walk({ arms: { swing: 17, elbow: 34, clavicle: 3 } }))
    expect(statuses(wide)).toMatchObject({ 'arm-swing': 'FAIL', 'arm-opposition': 'PASS', 'wrist-lags': 'PASS', 'travel-at-step-rate': 'PASS' })
    expect(wide.requirements.find(r => r.id === 'arm-swing')?.value).toMatch(/upper arm swing 3\d\.\d deg \(above\); elbow bend 3[34]\.\d deg \(inside\); shoulder forward \d\.\d\d deg \(above\); shoulder up 2\.\d\d deg \(inside\); hand fore-aft \d\.\d{3} arm lengths \(above\); hand in space \d\.\d{3} L \(above\)/)
    const held = walkFormReport(walk({ arms: { swing: 0, elbow: 0, clavicle: 0 } }))
    expect(held.requirements.find(r => r.id === 'arm-swing')?.value).toMatch(/upper arm swing \d\.\d deg \(below\); elbow bend 0\.0 deg \(below\)/)
    expect(statuses(held)['arm-swing']).toBe('FAIL')
  })

  it('fails shoulders that do not rise and fall with the arms', () => {
    const level = walkFormReport(walk({ arms: { swing: 6, elbow: 14, clavicle: 1.2, rise: 0 } }))
    expect(level.requirements.find(r => r.id === 'arm-swing')?.value).toMatch(/shoulder forward 2\.\d\d deg \(inside\); shoulder up 0\.0\d deg \(below\)/)
    expect(statuses(level)).toMatchObject({ 'arm-swing': 'FAIL', 'arm-shape': 'PASS' })
  })

  it('judges the arm\'s form: an elbow held straight through the back of the swing fails, and so does an upper arm that adds to the chest\'s nod', () => {
    const shape = (report: ReturnType<typeof walkFormReport>) => report.requirements.find(r => r.id === 'arm-shape')?.value
    // Arms that swing in the world under a chest that pitches with each step take all of its pitch out.
    expect(shape(walkFormReport(walk()))).toMatch(/^elbow bend's share of its range above its mean 0\.60\d \(inside\); share of the chest's pitch with each step that the upper arm takes out (0\.9\d|1\.0)\d+ \(inside\); \d+ strides at 1\.80 steps\/s$/)
    // With its second sinusoid at half its first, the bend has two lows and is under its mean for two thirds of the stride.
    const straight = walkFormReport(walk({ arms: { swing: 6, elbow: 14, clavicle: 1.2, second: 0.5 } }))
    expect(shape(straight)).toMatch(/^elbow bend's share of its range above its mean 0\.6[67]\d \(above\); .* \(inside\);/)
    expect(statuses(straight)).toMatchObject({ 'arm-shape': 'FAIL', 'arm-swing': 'PASS', 'wrist-lags': 'PASS' })
    expect(statuses(walkFormReport(walk({ arms: { swing: 6, elbow: 14, clavicle: 1.2, second: 0 } })))['arm-shape']).toBe('FAIL')
    // An arm that rides the chest takes none of its pitch out, as the lowest of the capture walks; one that nods 1.3 times as far adds to it.
    const riding = walkFormReport(walk({ arms: { swing: 6, elbow: 14, clavicle: 1.2, nod: 1 } }))
    expect(shape(riding)).toMatch(/takes out -?0\.0\d\d \((inside|below)\);/)
    const adding = walkFormReport(walk({ arms: { swing: 6, elbow: 14, clavicle: 1.2, nod: 1.3 } }))
    expect(shape(adding)).toMatch(/takes out -0\.[23]\d\d \(below\);/)
    expect(statuses(adding)).toMatchObject({ 'arm-shape': 'FAIL', 'arm-swing': 'PASS' })
    expect(formatWalkForm(adding)).toMatch(/share of the chest's pitch with each step that the upper arm takes out: -0\.[23]\d\d \(left -0\.[23]\d\d, right -0\.[23]\d\d\); capture walks -0\.014 to 1\.819, fit 0\.835; /)
  })

  it('fails arms that swing forward with the leg of their own side', () => {
    const report = walkFormReport(walk({ armWithLeg: true }))
    expect(statuses(report)['arm-opposition']).toBe('FAIL')
    expect(report.detail.armOpposition.left).toBeGreaterThan(0.5)
    expect(walkFormReport(walk()).detail.armOpposition.left).toBeLessThan(-0.5)
  })

  it('fails a knee still bent 30 degrees at the heel strike and one held straight, and passes one bent 10', () => {
    const bent = walkFormReport(walk({ kneeBendDeg: 30 }))
    expect(statuses(bent)['knee-at-strike']).toBe('FAIL')
    expect(bent.requirements.find(r => r.id === 'knee-at-strike')?.value).toMatch(/^30\.0 deg \(above\); left 30\.0, right 30\.0; \d+ strides at 1\.80 steps\/s$/)
    expect(walkFormReport(walk({ kneeBendDeg: 0 })).requirements.find(r => r.id === 'knee-at-strike')).toMatchObject({ status: 'FAIL', value: expect.stringMatching(/^0\.0 deg \(below\)/) })
    expect(statuses(walkFormReport(walk({ kneeBendDeg: 10 })))['knee-at-strike']).toBe('PASS')
  })

  it('fails a foot that hangs toe-down until late in its swing, and reads when it comes level and how its toe clears the floor', () => {
    const report = walkFormReport(walk())
    expect(report.requirements.find(r => r.id === 'swing-foot')?.value).toMatch(/^foot is level again at 0\.88\d of the stride \(inside\); toe's clearance 0\.01\d L \(inside\); \d+ strides at 1\.80 steps\/s$/)
    // The roll runs 0.06 s, 0.054 of a stride, behind the leg: the foot comes level at 0.94 of its stride.
    const late = walkFormReport(walk({ rollDelay: 0.06 }))
    expect(statuses(late)).toMatchObject({ 'swing-foot': 'FAIL', 'roll-every-step': 'PASS', 'knee-at-strike': 'PASS' })
    expect(late.requirements.find(r => r.id === 'swing-foot')?.value).toMatch(/^foot is level again at 0\.9[34]\d of the stride \(above\)/)
  })

  it('fails a foot held level through its whole stride', () => {
    const level = walkFormReport(walk({ roll: { left: [0, 0], right: [0, 0] } }))
    expect(statuses(level)['swing-foot']).toBe('FAIL')
    expect(level.requirements.find(r => r.id === 'swing-foot')?.value).toMatch(/^foot is level again at 0\.000 of the stride \(below\)/)
  })

  it('does not judge the legs of a rig without a toe base', () => {
    const run = walk()
    const kept = run.input.trace.rig.bones.map((bone, index) => bone.endsWith('Toes') ? -1 : index).filter(index => index >= 0)
    // The toe bones are the last two the test rig lists, so dropping their columns leaves the others in place.
    expect(kept).toEqual(kept.map((_, index) => index))
    run.input.trace.rig.bones = kept.map(index => run.input.trace.rig.bones[index])
    run.input.trace.rig.restOffsets = kept.map(index => run.input.trace.rig.restOffsets[index])
    const report = walkFormReport(run)
    expect(statuses(report)).toMatchObject({ 'knee-at-strike': 'NOT-EXERCISED', 'swing-foot': 'NOT-EXERCISED' })
    expect(report.detail.legs.legs).toBeNull()
  })

  it('fails turns with a stationary root even when the hips rotate off axis', () => {
    const report = walkFormReport(walk({ turnSpeed: 0, hipPivotOffset: 0.075 }))
    expect(statuses(report)['turns-under-way']).toBe('FAIL')
    expect(report.detail.turns.every(turn => (turn.midSpeed ?? 1) < 0.01)).toBe(true)
    expect(formatWalkForm(walkFormReport(walk()))).toContain('mid speed 0.15 L/s')
  })

  it('reports a late head without judging it', () => {
    const report = walkFormReport(walk({ vary: true, palmBackDeg: 20, palmTurnDeg: 8, headLead: TURNS.map((_, i) => i === 1 ? -0.1 : 0.15) }))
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
    expect(statuses(report)['arm-swing']).toBe('NOT-EXERCISED')
    expect(report.detail.arms.sides).toBeNull()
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

  it('fails a walk whose every stride is the same, and passes one whose strides differ as walking people\'s', () => {
    const differ = (report: ReturnType<typeof walkFormReport>) => report.requirements.find(r => r.id === 'strides-differ')?.value
    const same = walkFormReport(walk())
    expect(statuses(same)['strides-differ']).toBe('FAIL')
    expect(differ(same)).toMatch(/^upper arm size 0\.0\d\d \(below\), timing 0\.00\d \(below\); elbow size 0\.0\d\d \(below\), timing 0\.00\d \(below\);/)
    const varied = walkFormReport(walk({ vary: true }))
    expect(differ(varied)).toMatch(/^upper arm size 0\.1\d\d \(inside\), timing 0\.0[45]\d \(inside\); elbow size 0\.1\d\d \(inside\), timing 0\.0[34]\d \(inside\); clavicle forward size 0\.1\d\d \(inside\), timing 0\.0[67]\d \(inside\); chest pitch size 0\.1\d\d \(inside\), timing 0\.01\d \(inside\); pelvis travel size 0\.1\d\d \(inside\), timing 0\.01\d \(inside\); stride time 0\.0\d\d \(capture 0\.014 to 0\.045\), stride length 0\.0\d\d \(capture 0\.026 to 0\.058\), thigh 0\.0\d\d \(capture 0\.029 to 0\.089\), upper arm turn size \d\.\d{3} \(capture 0\.193 to 0\.614\), timing \d\.\d{3} \(capture 0\.036 to 0\.176\), forearm turn size \d\.\d{3} \(capture 0\.285 to 0\.576\), timing \d\.\d{3} \(capture 0\.051 to 0\.184\), printed, not judged; \d+ steady pairs$/)
    // The arms, the trunk and the hips keep their mean strides.
    expect(statuses(varied)).toMatchObject({ 'arm-swing': 'PASS', 'arm-shape': 'PASS', 'travel-at-step-rate': 'PASS', 'head-at-step-rate': 'PASS' })
  })

  it('does not judge the strides of a walk too short for ten steady pairs', () => {
    const report = walkFormReport(walk({ vary: true, walkSeconds: 8 }))
    expect(report.requirements.find(r => r.id === 'strides-differ')).toMatchObject({ status: 'NOT-EXERCISED', value: expect.stringMatching(/^\d steady pairs, fewer than 10$/) })
  })

  it('judges the walk ratio against walking people\'s: steps 1.1 L long at 1.8 a second fail, 0.56 L long pass', () => {
    // 1.8 steps a second at 1 L/s is 0.556 L a step, a walk ratio of 0.309 L s; a stride is read over whole frames, 67 of them.
    expect(walkFormReport(walk()).requirements.find(r => r.id === 'pace')).toMatchObject({ status: 'PASS', value: expect.stringMatching(/^walk ratio 0\.3[01]\d L s \(inside\); cadence 1\.(79|80)\d steps\/s, capture median 1\.579; step length 0\.55\d L, capture median 0\.654; speed 1\.00\d L\/s, capture median 0\.964; \d+ strides$/) })
    expect(walkFormReport(walk({ speed: 2 })).requirements.find(r => r.id === 'pace')).toMatchObject({ status: 'FAIL', value: expect.stringMatching(/^walk ratio 0\.6[12]\d L s \(above\)/) })
  })

  it('fails a palm held to the thigh, as the walk held it before issue 203, and passes one turned back as walking people\'s', () => {
    const palm = (palmBackDeg: number) => walkFormReport(walk({ palmBackDeg })).requirements.find(r => r.id === 'palm-facing')
    expect(palm(0)).toMatchObject({ status: 'FAIL', value: expect.stringMatching(/^-?0\.\d\d deg \(below\)/) })
    expect(palm(20)).toMatchObject({ status: 'PASS', value: expect.stringMatching(/^(19|20)\.\d\d deg \(inside\)/) })
    expect(palm(60)?.status).toBe('FAIL')
    expect(walkFormReport(walk()).requirements.find(r => r.id === 'palm-facing')).toMatchObject({ status: 'NOT-EXERCISED', value: expect.stringContaining('finger joint') })
  })
  it('fails a palm that hardly turns with each stride, as the walk\'s did before issue 282, and one that turns too far', () => {
    const turns = (palmTurnDeg: number) => walkFormReport(walk({ palmBackDeg: 20, palmTurnDeg })).requirements.find(r => r.id === 'palm-turns')
    expect(turns(1.5)).toMatchObject({ status: 'FAIL', value: expect.stringMatching(/^\d\.\d\d deg \(below\)/) })
    expect(turns(8)).toMatchObject({ status: 'PASS', value: expect.stringMatching(/^\d\.\d\d deg \(inside\)/) })
    expect(turns(25)?.status).toBe('FAIL')
    expect(walkFormReport(walk()).requirements.find(r => r.id === 'palm-turns')?.status).toBe('NOT-EXERCISED')
  })

  it('reports a stride pace whose carry cannot be read as not read, not as missing the bar', () => {
    // A walk of 5 s holds one steady pair of strides and no run of three, so no carry can be read.
    const pace = walkFormReport(walk({ walkSeconds: 5 })).requirements.find(r => r.id === 'stride-pace')
    expect(pace).toMatchObject({ status: 'REPORT', value: expect.stringContaining('carry not read, no steady run of three strides that differ'), rule: expect.stringContaining('report only (the reading is not read)') })
    expect(walkFormReport(walk()).requirements.find(r => r.id === 'stride-pace')).toMatchObject({ status: 'REPORT', rule: expect.stringContaining('report only (the reading meets the bar)') })
    expect(walkFormReport(walk({ walkSeconds: 2 })).requirements.find(r => r.id === 'stride-pace')).toMatchObject({ status: 'REPORT', rule: expect.stringContaining('report only (the reading is not read)') })
  })

  it('refuses a run that is not walk-class', () => {
    expect(() => walkFormReport(walk({ scenario: 'talk' }))).toThrow(ReportUsageError)
  })
})
