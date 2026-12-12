import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'

import type { WalkArmSeries, WalkArmsReading } from '../walk-arms/fit'
import type { WalkHandsReading } from '../walk-hands/read'
import type { WalkLegKey, WalkLegsReading, WalkStepKey } from '../walk-legs/fit'
import type { WalkStridesBand, WalkStridesReading } from '../walk-strides/fit'
import type { WalkTravelPart, WalkTravelReading } from '../walk-travel/fit'
import type { CaseReport, CaseRequirement } from './case-report'
import type { LoadedRun, ReportConstant } from './report'
import type { WalkHeadKey, WalkHeadReading } from './walk-head'

import { stageGateThresholds } from '@proj-airi/qa-tools/stage/gates'
import { DEG, heading, HZ, median, rotate, sub, unwrap } from '@proj-airi/qa-tools/t2-3d/metrics/math'

import { butterworth } from '../metrics/filter'
import { GAIT_STEPS, gaitSteps, jointPositions } from '../metrics/gait'
import { runs } from '../metrics/segments'
import { ARM_SIDES, armStatistic, bothArms, FOREARM_LAG_FRAMES, forearmLags, medianForearmLag, pearson, readWalkArmsFit, WALK_ARM_JUDGED, WALK_ARM_MEASURES, WALK_ARM_SERIES, walkArms } from '../walk-arms/fit'
import { bothHands, bothTurns, HAND_TURNS, readWalkHandsFit } from '../walk-hands/fit'
import { walkHands } from '../walk-hands/read'
import { bothLegs, LEG_SIDES, readWalkLegsFit, WALK_LEG_JUDGED, WALK_LEG_KEYS, WALK_LEG_MEASURES, WALK_STEP_KEYS, walkLegs } from '../walk-legs/fit'
import { carryRead, readWalkStrides, readWalkStridesFit, STEADY_STRIDES, WALK_PACE_MEASURES, WALK_STRIDE_LABELS, WALK_STRIDE_TURNS, WALK_STRIDE_VARIED } from '../walk-strides/fit'
import { readWalkTravelFit, speedShare, WALK_TRAVEL_JUDGED, WALK_TRAVEL_LABELS, WALK_TRAVEL_PARTS, walkTravel } from '../walk-travel/fit'
import { caseReport, formatCaseReport, judged, notExercised } from './case-report'
import { fixed, reportOnly, ReportUsageError, requireSummary } from './report'
import { readWalkHeadBands, WALK_HEAD_JUDGED, WALK_HEAD_KEYS, WALK_HEAD_MEASURES, WALK_HEAD_MIN_STRIDES, walkHead } from './walk-head'

const WALK_FORM_VERSION = 14

const C = {
  minStrides: 10,
  heelPitchDeg: 5.48,
  toePitchDeg: -7.79,
  contactFrames: 8,
  minReach: 0.25,
  minR: 0.5,
  minWindows: 3,
  turnBefore: 1,
  turnAfter: 1.5,
  minLeadMs: 33,
  turnRate: 0.5,
  walkingSpan: 20,
  minTurns: 8,
  turnAround: 135,
  reversalPause: 1.5,
  armOpposition: -0.5,
  turnMidSpeed: 0.05,
  turnsUnderWay: 0.8,
  steadyPairs: 10,
} as const

const HEAD_BANDS = readWalkHeadBands()
const HEAD_SOURCE = `${HEAD_BANDS.styles.length} capture walks, ${HEAD_BANDS.source.datasets.map(dataset => `${dataset.id} (${dataset.licence})`).join(', ')}, each read over every walking span with its turns left in; fixtures/motion3d/walk-head-v2.json`
const headValue = (key: WalkHeadKey, value: number | null) => `${fixed(value, WALK_HEAD_MEASURES[key].digits)} ${WALK_HEAD_MEASURES[key].unit}`
const stretchCount = (head: WalkHeadReading) => `${head.stretches.length} steady ${head.stretches.length === 1 ? 'stretch' : 'stretches'}`
const headBand = (key: WalkHeadKey) => `${HEAD_BANDS.bands[key].p5.toFixed(WALK_HEAD_MEASURES[key].digits)} to ${HEAD_BANDS.bands[key].p95.toFixed(WALK_HEAD_MEASURES[key].digits)}`

const TRAVEL = readWalkTravelFit()
const TRAVEL_SOURCE = `${TRAVEL.styles.length} capture walks, ${TRAVEL.source.datasets.map(dataset => `${dataset.id} (${dataset.licence})`).join(', ')}, each read over every walking span with its turns left in; fixtures/motion3d/walk-travel-v1.json`
const TRAVEL_MEASURE = 'the joint\'s travel forward and back about the body\'s average progress, the hips\' progress along the path averaged over one stride around each frame, at the step rate'
const travelBand = (part: typeof WALK_TRAVEL_JUDGED[number]) => `${TRAVEL.bands[part].p5.toFixed(4)} to ${TRAVEL.bands[part].p95.toFixed(4)}`
const judgedTravel = (part: WalkTravelPart): part is typeof WALK_TRAVEL_JUDGED[number] => part === 'trunkTop' || part === 'head'
const lagText = (lag: number) => `${lag < 0 ? '-' : '+'}${Math.abs(lag).toFixed(3)}`

const ARMS = readWalkArmsFit()
const ARMS_SOURCE = `${ARMS.styles.length} capture walks, ${ARMS.source.datasets.map(dataset => `${dataset.id} (${dataset.licence})`).join(', ')}, each read over every walking span with its turns left in and taken as the mean of its two arms; fixtures/motion3d/walk-arms-v2.json`
const ARMS_MEASURE = 'the range of the mean stride'
const armValue = (series: WalkArmSeries, value: number | null) => `${fixed(value, WALK_ARM_MEASURES[series].digits)} ${WALK_ARM_MEASURES[series].unit}`
/** The middle half of the capture walks, which the arms are judged against, and their P5 to P95, printed beside it. */
const armBand = (series: WalkArmSeries, from: 'p25' | 'p5' = 'p25') => `${ARMS.bands[series].range[from].toFixed(WALK_ARM_MEASURES[series].digits)} to ${ARMS.bands[series].range[from === 'p25' ? 'p75' : 'p95'].toFixed(WALK_ARM_MEASURES[series].digits)}`
const armSide = (series: WalkArmSeries, value: number | null) => value === null ? 'not read' : value < ARMS.bands[series].range.p25 ? 'below' : value > ARMS.bands[series].range.p75 ? 'above' : 'inside'
const forearmLagBand = `${ARMS.bands.forearmLagMs.p5.toFixed(1)} to ${ARMS.bands.forearmLagMs.p95.toFixed(1)}`
/** The arm's form `arm-shape` judges, each against the capture walks' P5 to P95. */
const ARM_SHAPE = {
  elbowFront: { label: 'elbow bend\'s share of its range above its mean', band: ARMS.bands.elbow.frontShare },
  counter: { label: 'share of the chest\'s pitch with each step that the upper arm takes out', band: ARMS.fit.counter },
} as const
type ArmShapeKey = keyof typeof ARM_SHAPE
const ARM_SHAPE_KEYS = ['elbowFront', 'counter'] as const satisfies readonly ArmShapeKey[]
const shapeBand = (key: ArmShapeKey) => `${ARM_SHAPE[key].band.p5.toFixed(3)} to ${ARM_SHAPE[key].band.p95.toFixed(3)}`
const shapeSide = (key: ArmShapeKey, value: number | null) => value === null ? 'not read' : value < ARM_SHAPE[key].band.p5 ? 'below' : value > ARM_SHAPE[key].band.p95 ? 'above' : 'inside'
/** The mean of the two arms' shares of the chest's pitch taken out; null when either chest does not pitch. */
const bothCounters = (sides: NonNullable<WalkArmsReading['sides']>) => sides.left.counter === null || sides.right.counter === null ? null : (sides.left.counter + sides.right.counter) / 2

const HANDS = readWalkHandsFit()
const HANDS_SOURCE = `${HANDS.takes.length} capture walks, ${HANDS.source.datasets.map(dataset => `${dataset.id} (${dataset.licence})`).join(', ')}, each read over every walking span with its turns left in and taken as the mean of its two hands; fixtures/motion3d/walk-hands-v2.json`
const PALM = HANDS.bands.palmBack.mean
const palmBand = `${PALM.p5.toFixed(1)} to ${PALM.p95.toFixed(1)}`
const palmSide = (value: number | null) => value === null ? 'not read' : value < PALM.p5 ? 'below' : value > PALM.p95 ? 'above' : 'inside'
const TURNS = HANDS.fit.turns
/** The palm's turn with each stride, judged as each stretch's own (`palmBack`'s `stride`): capture's stretches turn at times that differ, so their sinusoids added together read smaller than each. */
const PALM_TURN = HANDS.bands.palmBack.stride
const turnBand = `${PALM_TURN.p5.toFixed(2)} to ${PALM_TURN.p95.toFixed(2)}`
const turnSide = (value: number) => value < PALM_TURN.p5 ? 'below' : value > PALM_TURN.p95 ? 'above' : Number.isNaN(value) ? 'not read' : 'inside'
/** Each of the hand's turns with the stride, its size and lag beside capture's. */
function turnsText(sides: NonNullable<ReturnType<typeof walkHands>['sides']>) {
  return HAND_TURNS.map((name) => {
    const turn = bothTurns(sides, name)!
    return `${name} ${turn.size.toFixed(2)} deg at ${lagText(turn.lag)} strides (capture ${TURNS[name].size.value.toFixed(2)} at ${lagText(TURNS[name].lag.value)}, concentration ${TURNS[name].lag.concentration.toFixed(2)})`
  }).join('; ')
}

const LEGS = readWalkLegsFit()
const LEGS_SOURCE = `${LEGS.styles.length} capture walks, ${LEGS.source.datasets.map(dataset => `${dataset.id} (${dataset.licence})`).join(', ')}, each read over every walking span with its turns left in and taken as the mean of its two legs; fixtures/motion3d/walk-legs-v1.json`
const legValue = (key: WalkLegKey | WalkStepKey, value: number) => `${value.toFixed(WALK_LEG_MEASURES[key].digits)} ${WALK_LEG_MEASURES[key].unit}`
const legBand = (key: WalkLegKey | WalkStepKey) => `${LEGS.bands[key].p5.toFixed(WALK_LEG_MEASURES[key].digits)} to ${LEGS.bands[key].p95.toFixed(WALK_LEG_MEASURES[key].digits)}`
// A reading that is not a number is on neither side of the band and not inside it.
const legSide = (key: WalkLegKey | WalkStepKey, value: number) => value < LEGS.bands[key].p5 ? 'below' : value > LEGS.bands[key].p95 ? 'above' : Number.isNaN(value) ? 'not read' : 'inside'

const STRIDES = readWalkStridesFit()
const STRIDES_SOURCE = `${STRIDES.styles.length} capture walks, ${STRIDES.source.datasets.map(dataset => `${dataset.id} (${dataset.licence})`).join(', ')}, each read over its steady pairs of strides; fixtures/motion3d/walk-strides-v2.json`
const STRIDES_MEASURE = 'the root mean square difference between two consecutive steady strides of one foot over the square root of two: of the swing\'s size as a share of it, and of where in the stride it peaks, in strides'
const strideBand = (band: WalkStridesBand) => `${band.p5.toFixed(3)} to ${band.p95.toFixed(3)}`
const strideSide = (value: number, band: WalkStridesBand) => value < band.p5 ? 'below' : value > band.p95 ? 'above' : Number.isNaN(value) ? 'not read' : 'inside'
/** Each judged part's size and timing from stride to stride against the capture walks, and whether both are inside. */
function stridesDiffer(reading: WalkStridesReading) {
  const parts = WALK_STRIDE_VARIED.map((part) => {
    const size = reading.size[part].change
    const timing = reading.timing[part].change
    const sides = [strideSide(size, STRIDES.bands.size[part]), strideSide(timing, STRIDES.bands.timing[part])] as const
    return { text: `${WALK_STRIDE_LABELS[part]} size ${size.toFixed(3)} (${sides[0]}), timing ${timing.toFixed(3)} (${sides[1]})`, inside: sides.every(side => side === 'inside') }
  })
  const sizes = (['time', 'length', 'thigh'] as const).map(part => `${WALK_STRIDE_LABELS[part]} ${reading.size[part].change.toFixed(3)} (capture ${strideBand(STRIDES.bands.size[part])})`)
  const turns = WALK_STRIDE_TURNS.map(part => `${WALK_STRIDE_LABELS[part]} size ${reading.size[part].change.toFixed(3)} (capture ${strideBand(STRIDES.bands.size[part])}), timing ${reading.timing[part].change.toFixed(3)} (capture ${strideBand(STRIDES.bands.timing[part])})`)
  const printed = [...sizes, ...turns].join(', ')
  return { value: `${parts.map(part => part.text).join('; ')}; ${printed}, printed, not judged; ${reading.pairs} steady pairs`, met: parts.every(part => part.inside) }
}
const signedText = (value: number) => `${value < 0 ? '' : '+'}${value.toFixed(2)}`
const carryText = (carry: number | null) => carry === null ? 'not read, no steady run of three strides that differ' : signedText(carry)
/** The stride's own time and length from stride to stride, each beside the capture walks'. */
function stridePaceText(reading: WalkStridesReading) {
  return `${(['time', 'length'] as const).map((part) => {
    const spread = reading.size[part]
    const fit = STRIDES.fit.size[part]
    return `${WALK_STRIDE_LABELS[part]} change ${spread.change.toFixed(3)} (capture ${strideBand(STRIDES.bands.size[part])}), carry ${carryText(carryRead([{ triples: reading.triples, spread }]))} (capture ${signedText(fit.carry.value)}, ${signedText(fit.carry.p5)} to ${signedText(fit.carry.p95)})`
  }).join('; ')}; ${reading.pairs} steady pairs, ${reading.triples} steady runs of three`
}
/**
 * Whether the stride's time and length each carry at most what the capture walks' do (the `pace carry` constant), or
 * `null` when either carry cannot be read.
 */
function paceCarried(reading: WalkStridesReading): boolean | null {
  const carries = (['time', 'length'] as const).map(part => ({ part, carry: carryRead([{ triples: reading.triples, spread: reading.size[part] }]) }))
  if (carries.some(({ carry }) => carry === null))
    return null
  return carries.every(({ part, carry }) => carry !== null && carry <= STRIDES.fit.size[part].carry.p95)
}
/** The `stride-pace` line, left out of the verdict; NOT-EXERCISED before it is made report only when a carry cannot be read. */
function stridePaceLine(reading: WalkStridesReading | null, rule: string, notRead: string, reason: string) {
  if (reading === null)
    return reportOnly(notExercised('stride-pace', rule, notRead), reason)
  const carried = paceCarried(reading)
  return reportOnly(carried === null ? notExercised('stride-pace', rule, stridePaceText(reading)) : judged('stride-pace', rule, stridePaceText(reading), carried), reason)
}
const paceText = (reading: WalkStridesReading) => `${WALK_PACE_MEASURES.walkRatio.label} ${reading.pace.walkRatio.toFixed(3)} ${WALK_PACE_MEASURES.walkRatio.unit} (${strideSide(reading.pace.walkRatio, STRIDES.bands.pace.walkRatio)}); ${(['cadence', 'stepLength', 'speed'] as const).map(key => `${WALK_PACE_MEASURES[key].label} ${reading.pace[key].toFixed(3)} ${WALK_PACE_MEASURES[key].unit}, capture median ${STRIDES.bands.pace[key].p50.toFixed(3)}`).join('; ')}; ${reading.strides} strides`

const WALK_FORM_CONSTANTS: readonly ReportConstant[] = [
  { name: 'walking', value: GAIT_STEPS.walkingGroundSpeed, unit: 'L/s root speed', source: 'gate gait steps, gaitSteps in metrics/gait.ts' },
  { name: 'strides', value: C.minStrides, unit: 'per foot (max over feet)', source: 'gate gait stride minimum, metrics/gait.ts' },
  { name: 'heel-strike pitch', value: C.heelPitchDeg, unit: 'deg, at least, every heel strike', source: 'plan R2a: 0.5 x bands-v3 walk gait.heelStrikePitchDeg p5 10.95' },
  { name: 'toe-off pitch', value: C.toePitchDeg, unit: 'deg, at most, every toe-off', source: 'plan R2a: 0.5 x bands-v3 walk gait.toeOffPitchDeg p95 -15.57' },
  { name: 'contact window', value: C.contactFrames, unit: '+- frames (133 ms) around each step, read at its most rolled frame', source: 'gait review 3 ruling 5: the step finder samples steps 67 to 133 ms before heel contact' },
  { name: 'planted foot', value: GAIT_STEPS.plantedTravel, unit: `L of ground travel within ${GAIT_STEPS.plantedFrames} frames (0.5 s) each way, under which a peak is a planted foot, not a step`, source: 'a foot planted through a start read as a heel strike at 3 deg where the path turned (13-rig survey, 2026-11-24)' },
  { name: 'short step', value: C.minReach, unit: 'of the foot\'s median reach for the event along her facing, under which a step is not judged', source: 'gait review 3 ruling 5: a closing step is set down near flat beside the other foot; in the labelled base runs closing and planted steps reach 0.00 to 0.09 and full steps 0.57 or more. Read along her facing since version 15: over the 14 everyday 100STYLE walks and 12 LAFAN1 walks, heel strikes judged at this bar along her facing hold fewer flat ones than along the path (100STYLE 8.3 against 10.8 %, LAFAN1 31.9 against 41.6 %; toe-offs 1.8 against 3.9 %, 1.7 against 12.6 %), and a closing step set down while she turns to arrive reads its sideways stance along the path (issue 293)' },
  { name: 'skate', value: stageGateThresholds.walkSkateMax, unit: 'model units, exclusive', source: 'stage-walk-skate, stage/gates.ts' },
  { name: 'feet error', value: stageGateThresholds.walkFeetErrorMax, unit: 'model units, exclusive', source: 'stage-walk-skate, stage/gates.ts' },
  { name: 'forearm lag', value: forearmLagBand, unit: 'ms, the mean of the two sides\' medians over windows', source: `P5 to P95 of ${ARMS_SOURCE}. Until version 9 the bar was at least 33 ms on each side (plan R2c: two 60 Hz frames), which 11 of the 14 capture walks fail` },
  { name: 'lag search', value: FOREARM_LAG_FRAMES, unit: '+- frames', source: 'the gate\'s gait.armSwingLagMs range until gate version 8, metrics/gait.ts' },
  { name: 'lag correlation', value: C.minR, unit: 'median signed r, at least', source: 'plan R2c' },
  { name: 'windows', value: C.minWindows, unit: 'walk windows, at least', source: 'gate character window minimum, metrics/result.ts' },
  { name: 'turn window', value: `-${C.turnBefore}..+${C.turnAfter}`, unit: 's around each turning span', source: 'plan R2d' },
  { name: 'head lead', value: C.minLeadMs, unit: 'ms, printed per turn, not judged: inside the noise of a product with no designed lead', source: 'plan R2d; rules.md revision 2, B3' },
  { name: 'turn', value: C.turnRate, unit: 'rad/s, travel heading rate above which a frame turns; the travel heading is the root yaw low-passed at 0.5 Hz, without the pelvis twist of each stride', source: 'gate turn peaks on the same series, metrics/gait.ts; goal 4 unit M2 rules section 5' },
  { name: 'walking span', value: C.walkingSpan, unit: 's of continuous walking, at least (W1)', source: 'three 10 s gate windows, metrics/prepare.ts' },
  { name: 'turns', value: C.minTurns, unit: 'turns in the travel heading, at least (W3)', source: 'gait.headLeadMs episode minimum (O5)' },
  { name: 'turn-around', value: C.turnAround, unit: 'deg of travel heading over a continuous turn or two consecutive turns in the same direction, more than (W4)', source: 'C002 "a turn-around"' },
  { name: 'reversal pause', value: C.reversalPause, unit: 's between consecutive same-direction turns', source: 'walk scenario reversal brakes facing the viewer before setting off in the opposite direction' },
  { name: 'arm opposition', value: C.armOpposition, unit: 'Pearson r of each upper arm\'s fore-aft swing with its own side\'s foot fore-aft offset over walking frames, at most', source: 'walking adults -0.82 and -0.87 over the mean cycle (Bandai Namco Research Motiondataset 2, walk clips, styles feminine and normal, measured 2026-11-23); the product read +0.9 before that date, each arm forward with its own leg, and the gate\'s gait.armSwingLagMs takes |r|, so it passed' },
  { name: WALK_LEG_MEASURES.kneeAtStrike.label, value: legBand('kneeAtStrike'), unit: `${WALK_LEG_MEASURES.kneeAtStrike.unit}, ${WALK_LEG_MEASURES.kneeAtStrike.measure}`, source: `P5 to P95 of ${LEGS_SOURCE}. Until version 10 the bar was at most 20 degrees at the gait's own recorded strike, which comes a few frames after the strike as the lab reads one and with the knee bent further. A capture walk records no such strike: read where the lab reads one, 13 of the 14 are at or under 15.2 degrees` },
  ...WALK_LEG_JUDGED.map(key => ({ name: WALK_LEG_MEASURES[key].label, value: legBand(key), unit: `${WALK_LEG_MEASURES[key].unit}, ${WALK_LEG_MEASURES[key].measure}`, source: `P5 to P95 of ${LEGS_SOURCE}` })),
  { name: 'turn mid speed', value: C.turnMidSpeed, unit: 'L/s locomotion root ground speed where a turn is half made, at least', source: 'tells a turn made while stepping from a turn on the spot, no more: walking adults keep 0.69 or more of their walking speed through a quarter turn (P5, same dataset, 190 walk-turn clips)' },
  { name: 'turns under way', value: C.turnsUnderWay, unit: 'share of turns at or above the turn mid speed, at least', source: 'a turn-around may start on the spot before the walk takes it over' },
  { name: 'steady stretch', value: WALK_HEAD_MIN_STRIDES, unit: 'strides of one foot, at least, in a span of walking frames that do not turn; read without its first and last stride', source: 'spec issue 174, the walk\'s head' },
  ...WALK_HEAD_JUDGED.map(key => ({ name: WALK_HEAD_MEASURES[key].label, value: headBand(key), unit: `${WALK_HEAD_MEASURES[key].unit}, ${WALK_HEAD_MEASURES[key].measure}`, source: `P5 to P95 of ${HEAD_SOURCE}` })),
  ...WALK_TRAVEL_JUDGED.map(part => ({ name: `${WALK_TRAVEL_LABELS[part]} travel`, value: travelBand(part), unit: `L, ${TRAVEL_MEASURE}`, source: `P5 to P95 of ${TRAVEL_SOURCE}` })),
  ...WALK_ARM_JUDGED.map(series => ({ name: WALK_ARM_MEASURES[series].label, value: armBand(series), unit: `${WALK_ARM_MEASURES[series].unit}, ${ARMS_MEASURE} of ${WALK_ARM_MEASURES[series].measure}`, source: `P25 to P75 of ${ARMS_SOURCE}. The middle half and not P5 to P95: a walk whose arms motion review judged to move too much (issue 202) read inside P5 to P95 on four of these five` })),
  ...ARM_SHAPE_KEYS.map(key => ({ name: ARM_SHAPE[key].label, value: shapeBand(key), unit: 'of 1, the mean of the two arms', source: `P5 to P95 of ${ARMS_SOURCE}` })),
  { name: 'steady pairs', value: C.steadyPairs, unit: `pairs of consecutive strides of one foot in one walking span, neither the foot's first or last there, at least; a pair is steady when the path's turn over the two strides differs by under ${STEADY_STRIDES.turnDeg} deg and their speeds by under ${STEADY_STRIDES.speed} in log`, source: 'the stride minimum (W2); the steady pair, walk-strides/fit.ts' },
  ...WALK_STRIDE_VARIED.map(part => ({ name: `${WALK_STRIDE_LABELS[part]} from stride to stride`, value: `size ${strideBand(STRIDES.bands.size[part])}; timing ${strideBand(STRIDES.bands.timing[part])}`, unit: STRIDES_MEASURE, source: `P5 to P95 of ${STRIDES_SOURCE}` })),
  { name: WALK_PACE_MEASURES.walkRatio.label, value: strideBand(STRIDES.bands.pace.walkRatio), unit: `${WALK_PACE_MEASURES.walkRatio.unit}, ${WALK_PACE_MEASURES.walkRatio.measure}`, source: `P5 to P95 of ${STRIDES_SOURCE}` },
  { name: 'palm turn', value: turnBand, unit: 'deg either way the palm\'s facing backward turns with each stride, the size of each steady stretch\'s sinusoid once a stride, averaged over the stretches and the two hands', source: `P5 to P95 of ${HANDS_SOURCE}` },
  { name: 'pace carry', value: `stride time at most ${STRIDES.fit.size.time.carry.p95.toFixed(3)}, stride length at most ${STRIDES.fit.size.length.carry.p95.toFixed(3)}; report only`, unit: 'the mean square difference of strides two apart over that of strides one apart, less one, over steady runs of three strides', source: `P95 of the capture walks' carry read together, one style left out in turn, ${STRIDES_SOURCE}` },
  { name: 'palm facing', value: palmBand, unit: 'deg the palm faces backward of the thigh, the mean over the stride of the two hands, read from the knuckles\' plane', source: `P5 to P95 of ${HANDS_SOURCE}` },
]

const SIDES = ['left', 'right'] as const

/** Yaw of a world orientation's forward axis about +Y, radians, as `metrics/gait.ts` measures twist. */
function forwardYaw(q: readonly [number, number, number, number]): number {
  const f = rotate(q, [0, 0, 1])
  return Math.atan2(f[0], f[2])
}

/** The first sample in [from, to] at which `y` has covered half its change over that span; null without a change. */
function halfway(y: readonly number[], from: number, to: number): number | null {
  const change = y[to] - y[from]
  if (Math.abs(change) < 1e-6)
    return null
  for (let i = from; i <= to; i++) {
    if ((y[i] - y[from]) / change >= 0.5)
      return i
  }
  return to
}

export interface WalkFormDetail {
  readonly strides: number
  readonly heel: readonly number[]
  readonly toe: readonly number[]
  /** Every heel strike and toe-off that fails the roll rule, in time order; printed, so the review can find each step. */
  readonly flatSteps: readonly { readonly t: number, readonly foot: 'left' | 'right', readonly event: 'heel-strike' | 'toe-off', readonly pitch: number }[]
  /** Steps under the short-step reach or of a planted foot, not judged, with their reach as a share of the foot's median (null when the foot has no moving step to measure it by), in time order. */
  readonly shortSteps: readonly { readonly t: number, readonly foot: 'left' | 'right', readonly event: 'heel-strike' | 'toe-off', readonly reach: number | null }[]
  readonly skateField: 'skateContact' | 'skate'
  readonly skate: number | null
  readonly feetError: number | null
  readonly lags: Readonly<Record<'left' | 'right', readonly { readonly start: number, readonly lagMs: number, readonly r: number }[]>>
  readonly turns: readonly { readonly start: number, readonly end: number, readonly rootDeg: number, readonly headDeg: number, readonly leadMs: number | null, readonly midSpeed: number | null }[]
  readonly counterCorrelation: number | null
  /** Per side, Pearson r of the upper arm's fore-aft swing with the same side's foot fore-aft offset over walking frames. */
  readonly armOpposition: Readonly<Record<'left' | 'right', number | null>>
  /** How the head moves with each step over the steady stretches. */
  readonly head: WalkHeadReading
  /** How far the hips, the trunk and the head travel forward and back with each step, about the body's average progress, over the steady stretches. */
  readonly travel: WalkTravelReading
  /** How each arm swings over the steady stretches. */
  readonly arms: WalkArmsReading
  /** How each hand is held and moves over the steady stretches. */
  readonly hands: WalkHandsReading
  /** How each leg moves and how the two step together over the steady stretches. */
  readonly legs: WalkLegsReading
  /** How the strides differ from one another, and the walk's pace; null without a steady pair of strides or a joint the reading needs. */
  readonly strideToStride: WalkStridesReading | null
}

/**
 * C002 and C003 (plan R2, revision 2): the scenario's walking span, strides, turns and turn-around (W1 to W4, read as not
 * exercised when missing), roll on every step, contact skate and forearm lag; turns come from the travel heading (the root
 * yaw low-passed at 0.5 Hz, so the pelvis twist of each stride is not a turn), and each turn's head lead is printed, not
 * judged. Version 5 adds three lines a walk passed version 4 without: each arm swings against the leg of its own side, the
 * knee is near straight at heel strike, and a turn is made while she steps. Version 6 finds steps along the path, not
 * along her facing. Version 7 adds `head-at-step-rate`: how far the head pitches, rises and travels fore and aft with
 * each step, against walking people (`walk-head.ts`). Version 8 adds `travel-at-step-rate`: how far the top of the
 * trunk and the head travel forward and back with each step about the body's average progress
 * (`walk-travel/fit.ts`). It also reads the head's fore-aft travel of `head-at-step-rate` against the base of the
 * trunk, not the hips. Version 9 adds `arm-swing`: how far the arms swing against the chest and carry the wrist,
 * against the middle half of walking people (`walk-arms/fit.ts`). It also judges `wrist-lags` against their forearms'
 * lag, where the bar was 33 ms on each side. Version 10 reads `knee-at-strike` where the lab reads a strike, as a
 * capture walk is read, against walking people's knees, where the bar was 20 degrees at the gait's own recorded strike.
 * It adds `swing-foot`: when the swinging foot comes level again and how high its toe clears the floor
 * (`walk-legs/fit.ts`). Version 11 adds `arm-shape`: the form of the arm's swing, as the elbow bend's share of its range
 * above its mean and the share of the chest's pitch with each step that the upper arm takes out. `arm-swing` also
 * judges the clavicle's rise. Version 12 adds `strides-differ`: how much the arm, the elbow, the clavicle, the chest's
 * pitch and the pelvis's travel differ in size and timing from one steady stride to the next, and `pace`: the walk ratio
 * (`walk-strides/fit.ts`). Version 13 adds `palm-facing`: which way the walking palm faces, backward of the thigh, against
 * walking people (`walk-hands/fit.ts`). Version 14 adds `stride-pace`, report only: how much the stride's own time and
 * length change from one stride to the next and carry into the next (`walk-strides/fit.ts`), and `palm-turns`: how far
 * the walking palm turns with each stride, against walking people (`walk-hands/fit.ts`). Version 15 reads a step's reach,
 * which tells a closing step from a full one, along her facing; it still finds the step along the path.
 */
export function walkFormReport(run: LoadedRun): CaseReport<WalkFormDetail> {
  const { p, input } = run
  if (input.trace.source.scenario.class !== 'walk')
    throw new ReportUsageError(`${run.dir}: walk-form judges a walk-class run, not ${input.trace.source.scenario.class}`)
  const summary = requireSummary(run)
  const positions = jointPositions(p)
  const need = (bone: MotionTraceBone) => {
    const series = positions[bone]
    const q = p.orientations[bone]
    if (!series || !q)
      throw new ReportUsageError(`${run.dir}: walk-form needs the ${bone} bone`)
    return { series, q }
  }
  const legLength = input.trace.rig.legLength
  const gait = gaitSteps(p, positions)
  const { walking, walkingSpans, feet } = gait
  const pitch = (q: readonly (readonly [number, number, number, number])[], i: number) => Math.asin(Math.max(-1, Math.min(1, rotate(q[i], [0, 0, 1])[1]))) * DEG

  // (a) Steps come from gaitSteps, with a planted foot's peaks set apart. A peak comes before contact, so a step is read
  // at its most rolled frame in the contact window; a short step (a closing step) or a planted peak is not judged.
  const heel: number[] = []
  const toe: number[] = []
  const flatSteps: { t: number, foot: 'left' | 'right', event: 'heel-strike' | 'toe-off', pitch: number }[] = []
  const shortSteps: { t: number, foot: 'left' | 'right', event: 'heel-strike' | 'toe-off', reach: number | null }[] = []
  const strideCounts = SIDES.map((side) => {
    const { series, q } = need(`${side}Foot`)
    const foot = feet[side]
    if (!foot)
      throw new ReportUsageError(`${run.dir}: walk-form needs the ${side}Foot bone`)
    // A planted foot's peaks count nowhere: not as strides or in the median reach.
    const { heel: heels, toe: toes, planted } = foot
    // A step is found along the path (`gaitSteps`) and its reach read along her facing, low-passed as the path's reach
    // is: a closing step set down beside the other foot while she turns to arrive reaches its sideways stance along the
    // path, and next to nothing along her facing.
    const d = butterworth(series.slice(0, walking.length).map((v, i) => heading(sub(v, p.rootPosition[i]), p.yaw[i])[2] / legLength), GAIT_STEPS.reachHz)
    const contactFrames = (i: number) => Array.from({ length: 2 * C.contactFrames + 1 }, (_, k) => i - C.contactFrames + k).filter(k => k >= 0 && k < q.length)
    const contact = (i: number) => contactFrames(i).map(k => pitch(q, k))
    const judge = (event: 'heel-strike' | 'toe-off', steps: readonly number[], plantedPeaks: readonly number[]) => {
      const sign = event === 'heel-strike' ? 1 : -1
      const typical = median(steps.map(i => sign * d[i]))
      for (const i of plantedPeaks)
        shortSteps.push({ t: p.times[i], foot: side, event, reach: steps.length ? sign * d[i] / typical : null })
      for (const i of steps) {
        const reach = sign * d[i] / typical
        if (reach < C.minReach) {
          shortSteps.push({ t: p.times[i], foot: side, event, reach })
          continue
        }
        const rolled = sign > 0 ? Math.max(...contact(i)) : Math.min(...contact(i))
        const list = sign > 0 ? heel : toe
        list.push(rolled)
        if (sign > 0 ? rolled < C.heelPitchDeg : rolled > C.toePitchDeg)
          flatSteps.push({ t: p.times[i], foot: side, event, pitch: rolled })
      }
    }
    judge('heel-strike', heels, planted.heel)
    judge('toe-off', toes, planted.toe)
    return walkingSpans.reduce((n, span) => n + Math.max(0, heels.filter(i => i >= span.start && i < span.end).length - 1), 0)
  })
  const strides = Math.max(...strideCounts)
  const flatHeels = heel.filter(v => v < C.heelPitchDeg).length
  const flatToes = toe.filter(v => v > C.toePitchDeg).length
  const rollRule = `every heel strike >= ${C.heelPitchDeg} deg and every toe-off <= ${C.toePitchDeg} deg at its most rolled frame within ${C.contactFrames} frames; a step reaching under ${C.minReach} of its foot's median reach along her facing is not judged`

  // (b) The summary's per-frame series over walking, starting and stopping frames.
  const { columns, rows } = summary.perFrameSeries
  const column = (name: string) => columns.indexOf(name)
  if (column('mode') < 0 || column('skate') < 0 || column('feetMaxError') < 0)
    throw new ReportUsageError(`${run.dir}: summary.json perFrameSeries needs mode, skate and feetMaxError`)
  const skateField = column('skateContact') >= 0 ? 'skateContact' : 'skate'
  const moving = rows.filter(row => ['walking', 'starting', 'stopping'].includes(String(row[column('mode')])))
  const maxOf = (name: string) => moving.length ? Math.max(...moving.map(row => Number(row[column(name)]))) : null
  const skate = maxOf(skateField)
  const feetError = maxOf('feetMaxError')
  const walkedRows = moving.some(row => row[column('mode')] === 'walking')

  // (c) The forearm's swing behind the upper arm's, each segment's angle in the world along the facing.
  for (const side of SIDES)
    (['UpperArm', 'LowerArm', 'Hand'] as const).forEach(bone => need(`${side}${bone}`))
  const lags = forearmLags(p, positions) ?? { left: [], right: [] }
  const sideResults = SIDES.map(side => ({ side, value: medianForearmLag(lags[side]) }))
  const meanLag = sideResults.every(({ value }) => value !== null) ? sideResults.reduce((sum, { value }) => sum + (value?.lagMs ?? 0), 0) / sideResults.length : null
  const lagRule = `the mean of the two sides' forearm swing lag behind the upper arm, each the median over walk windows at the lag of maximum signed r, inside the P5 to P95 of ${ARMS.styles.length} capture walks, ${forearmLagBand} ms; per side, median r >= ${C.minR}`

  // (d) Turns from the travel heading (not the product's mode channel); the head lead is printed for each.
  const travel = p.yaw
  const headYaw = unwrap(need('head').q.map(forwardYaw))
  const turningFrames = travel.map((yaw, i) => i > 0 && Math.abs(yaw - travel[i - 1]) * HZ > C.turnRate)
  const turning = runs(turningFrames)
  const last = p.times.length - 1
  const speedColumn = column('rootSpeed')
  const turns = turning.map((span) => {
    const from = Math.max(0, span.start - Math.round(C.turnBefore * HZ))
    const to = Math.min(last, span.end - 1 + Math.round(C.turnAfter * HZ))
    const root = halfway(travel, from, to)
    const head = halfway(headYaw, from, to)
    const midpoint = halfway(travel, Math.max(0, span.start - 1), span.end - 1)
    const frame = midpoint === null ? -1 : Math.round((p.times[midpoint] - input.trace.scoredFrom) * HZ)
    const speed = rows[frame]?.[speedColumn]
    return {
      start: p.times[span.start],
      end: p.times[span.end - 1],
      rootDeg: (travel[span.end - 1] - travel[Math.max(0, span.start - 1)]) * DEG,
      headDeg: (headYaw[to] - headYaw[from]) * DEG,
      leadMs: root === null || head === null ? null : (root - head) * 1000 / HZ,
      midSpeed: typeof speed === 'number' ? speed / legLength : null,
    }
  })
  const turnAround = Math.max(0, ...turns.map((turn, i) => {
    const previous = turns[i - 1]
    if (previous && turn.start - previous.end <= C.reversalPause && turn.rootDeg * previous.rootDeg > 0)
      return Math.abs(turn.rootDeg + previous.rootDeg)
    return Math.abs(turn.rootDeg)
  }))
  const longestWalk = walkingSpans.reduce((longest, span) => Math.max(longest, (span.end - span.start) / HZ), 0)
  const fewestStrides = Math.min(...strideCounts)
  const scenario = (id: string, rule: string, value: string, met: boolean) => met ? judged(id, rule, value, true) : notExercised(id, rule, value)

  // (e) Informative: pelvis twist against chest-on-pelvis yaw over walking frames.
  const hips = unwrap(need('hips').q.map(forwardYaw))
  const chest = unwrap(need('chest').q.map(forwardYaw))
  const walkingFrames = walking.flatMap((on, i) => on ? [i] : [])
  const counterCorrelation = pearson(walkingFrames.map(i => hips[i] - p.yaw[i]), walkingFrames.map(i => chest[i] - hips[i]))

  // (f) Each arm against the leg of its own side: walking adults swing them in opposition.
  const armOpposition = Object.fromEntries(SIDES.map((side) => {
    const shoulder = need(`${side}UpperArm`).series
    const elbow = need(`${side}LowerArm`).series
    const foot = need(`${side}Foot`).series
    const swing = walkingFrames.map((i) => {
      const arm = heading(sub(elbow[i], shoulder[i]), p.yaw[i])
      return Math.atan2(arm[2], -arm[1])
    })
    return [side, pearson(swing, walkingFrames.map(i => heading(sub(foot[i], p.rootPosition[i]), p.yaw[i])[2]))]
  })) as Record<'left' | 'right', number | null>
  const armRule = `per side, r of the upper arm's fore-aft swing with its own side's foot fore-aft offset over walking frames <= ${C.armOpposition}`
  const turnRule = `at least ${C.turnsUnderWay} of the turns have a root speed >= ${C.turnMidSpeed} L/s where the turn is half made`
  const timedTurns = turns.filter(turn => turn.midSpeed !== null)
  const underWay = timedTurns.filter(turn => (turn.midSpeed ?? 0) >= C.turnMidSpeed).length

  // (g) The head with each step, against walking people.
  const head = walkHead(p, positions, gait, turningFrames)
  const headRule = `over steady stretches, each at the step rate and inside the P5 to P95 of ${HEAD_BANDS.styles.length} capture walks: ${WALK_HEAD_JUDGED.map(key => `${WALK_HEAD_MEASURES[key].label} ${headBand(key)} ${WALK_HEAD_MEASURES[key].unit}`).join('; ')}`
  const headSide = (key: WalkHeadKey) => {
    const value = head[key]
    if (value === null)
      return 'not read'
    return value < HEAD_BANDS.bands[key].p5 ? 'below' : value > HEAD_BANDS.bands[key].p95 ? 'above' : 'inside'
  }

  // (h) The trunk's top and the head about the body's average progress, against walking people.
  const stepTravel = walkTravel(p, positions, gait, turningFrames)
  const travelRule = `over steady stretches, each at the step rate, about the body's average progress and inside the P5 to P95 of ${TRAVEL.styles.length} capture walks: ${WALK_TRAVEL_JUDGED.map(part => `${WALK_TRAVEL_LABELS[part]} travel ${travelBand(part)} L`).join('; ')}`
  const travelSide = (size: number, part: typeof WALK_TRAVEL_JUDGED[number]) => size < TRAVEL.bands[part].p5 ? 'below' : size > TRAVEL.bands[part].p95 ? 'above' : 'inside'
  const travelParts = stepTravel.parts

  // (i) The arms' swing, against the middle half of walking people.
  const arms = walkArms(input, p, positions, gait, turningFrames)
  const armSides = arms.sides
  const swingRule = `over steady stretches, the mean of the two arms, each ${ARMS_MEASURE} and inside the middle half (P25 to P75) of ${ARMS.styles.length} capture walks: ${WALK_ARM_JUDGED.map(series => `${WALK_ARM_MEASURES[series].label} ${armBand(series)} ${WALK_ARM_MEASURES[series].unit}`).join('; ')}`
  const shapeRule = `over steady stretches, the mean of the two arms, each inside the P5 to P95 of ${ARMS.styles.length} capture walks: ${ARM_SHAPE_KEYS.map(key => `${ARM_SHAPE[key].label} ${shapeBand(key)}`).join('; ')}`
  const armShape: Readonly<Record<ArmShapeKey, number | null>> = { elbowFront: armSides && bothArms(armSides, 'elbow', 'frontShare'), counter: armSides && bothCounters(armSides) }
  const armsNotRead = input.trace.hz === HZ ? `no steady stretch of ${WALK_HEAD_MIN_STRIDES} strides, or no shoulder, arm or trunk bone in the trace` : `the trace is recorded at ${input.trace.hz} Hz and the arms are read at ${HZ}`

  // (j) The legs: the knee at the strike and the swinging foot, against walking people.
  const legs = walkLegs(p, positions, gait, turningFrames)
  const legSides = legs.legs
  const legsNotRead = `no steady stretch of ${WALK_HEAD_MIN_STRIDES} strides, or no leg joint, ankle or toe base in the trace`
  const kneeRule = `over steady stretches, the mean of the two legs' knee flexion at the heel strike as the lab reads one, each the median over its strikes, inside the P5 to P95 of ${LEGS.styles.length} capture walks, ${legBand('kneeAtStrike')} deg`
  const footRule = `over steady stretches, the mean of the two legs and inside the P5 to P95 of ${LEGS.styles.length} capture walks: ${WALK_LEG_JUDGED.map(key => `${WALK_LEG_MEASURES[key].label} ${legBand(key)} ${WALK_LEG_MEASURES[key].unit}`).join('; ')}`

  // (k) How the strides differ from one another, and the walk's pace, against walking people.
  const strideToStride = readWalkStrides(input)
  const differRule = `over steady pairs of strides, how much each of ${WALK_STRIDE_VARIED.map(part => WALK_STRIDE_LABELS[part]).join(', ')} differs from one stride to the next in size and in timing, each inside the P5 to P95 of ${STRIDES.styles.length} capture walks: ${WALK_STRIDE_VARIED.map(part => `${WALK_STRIDE_LABELS[part]} size ${strideBand(STRIDES.bands.size[part])}, timing ${strideBand(STRIDES.bands.timing[part])}`).join('; ')}; at least ${C.steadyPairs} steady pairs`
  const ratioRule = `over the strides of the walking spans, the ${WALK_PACE_MEASURES.walkRatio.label} inside the P5 to P95 of ${STRIDES.styles.length} capture walks, ${strideBand(STRIDES.bands.pace.walkRatio)} ${WALK_PACE_MEASURES.walkRatio.unit}; the cadence, the step length and the speed are printed beside the capture walks' medians`
  const stridesNotRead = input.trace.hz === HZ ? 'no steady pair of strides, or no shoulder, arm, trunk or leg joint in the trace' : `the trace is recorded at ${input.trace.hz} Hz and the strides are read at ${HZ}`
  const differ = strideToStride && stridesDiffer(strideToStride)

  // (l) Which way the walking palm faces, against walking people.
  const hands = walkHands(positions, gait)
  const palm = bothHands(hands.sides, 'palmBack', 'mean')
  const palmRule = `over steady stretches, the mean of the two hands' palm facing backward of the thigh, each the mean over the stride, inside the P5 to P95 of ${HANDS.takes.length} capture walks, ${palmBand} deg`
  const handsNotRead = `no steady stretch of ${WALK_HEAD_MIN_STRIDES} strides, or no arm, hand or finger joint in the trace`
  const palmTurnRule = `over steady stretches, the mean of the two hands' palm facing backward of the thigh, the size of each steady stretch's sinusoid once a stride, averaged over the stretches, inside the P5 to P95 of ${HANDS.takes.length} capture walks, ${turnBand} deg either way; each turn's size and timing over the stretches' sinusoids added together after the hand's swing forward, and the forearm's and the whole arm's parts of it, are printed beside capture's, whose timings gather loosely`
  const palmTurn = bothHands(hands.sides, 'palmBack', 'stride')

  // (m) The stride's own time and length from one stride to the next.
  const paceRule = `over steady pairs and runs of three strides, the stride time's and the stride length's change from one stride to the next, and how much of it carries into the next, at most the P95 of the ${STRIDES.styles.length} capture walks' carry read together: stride time ${STRIDES.fit.size.time.carry.p95.toFixed(3)}, stride length ${STRIDES.fit.size.length.carry.p95.toFixed(3)}`
  const paceReason = `one walk of at most 120 s holds a few dozen steady runs of three strides, too few for a carry: the gait's fitted strides read -0.4 to 0.9 over one minute's runs, and a slow drift 0.2 to 1.7 (simulated, issue 270). Read several runs together with \`pnpm lab:motion3d walk-strides <run>...\`, which reads the carry as the fit reads the capture walks`

  const requirements: CaseRequirement[] = [
    scenario('scenario-walking-span', `one continuous walking span of at least ${C.walkingSpan} s (W1)`, `longest ${longestWalk.toFixed(2)} s`, longestWalk >= C.walkingSpan),
    scenario('scenario-strides', `at least ${C.minStrides} strides on each foot inside walking spans (W2)`, `${strideCounts.join(' and ')} strides`, fewestStrides >= C.minStrides),
    scenario('scenario-turns', `at least ${C.minTurns} turns in the travel heading (W3)`, `${turns.length} turns`, turns.length >= C.minTurns),
    scenario('scenario-turn-around', `more than ${C.turnAround} deg in one turn or two consecutive same-direction turns within ${C.reversalPause} s (W4)`, `largest ${turns.length ? turnAround.toFixed(1) : '-'} deg`, turnAround > C.turnAround),
    strides < C.minStrides
      ? notExercised('roll-every-step', rollRule, `${strides} strides on the busier foot, fewer than ${C.minStrides}`)
      : judged('roll-every-step', rollRule, `${heel.length - flatHeels} of ${heel.length} heel strikes and ${toe.length - flatToes} of ${toe.length} toe-offs rolled, ${shortSteps.length} short or planted steps not judged; heel median ${fixed(heel.length ? median(heel) : null, 2)} deg, toe median ${fixed(toe.length ? median(toe) : null, 2)} deg`, flatHeels === 0 && flatToes === 0 && heel.length > 0 && toe.length > 0),
    !walkedRows || skate === null || feetError === null
      ? notExercised('skate', `max ${skateField} and max feetMaxError < ${stageGateThresholds.walkSkateMax} over walking, starting and stopping rows`, 'no walking row in summary.json')
      : judged('skate', `max ${skateField} and max feetMaxError < ${stageGateThresholds.walkSkateMax} over walking, starting and stopping rows`, `max ${skateField} ${skate.toExponential(3)}, max feetMaxError ${feetError.toExponential(3)} over ${moving.length} rows`, skate < stageGateThresholds.walkSkateMax && feetError < stageGateThresholds.walkFeetErrorMax),
    p.windows.length < C.minWindows
      ? notExercised('wrist-lags', lagRule, `${p.windows.length} walk windows, fewer than ${C.minWindows}`)
      : judged('wrist-lags', lagRule, `mean ${fixed(meanLag, 1)} ms; ${sideResults.map(({ side, value }) => `${side} ${value ? `${value.lagMs.toFixed(1)} ms, r ${value.r.toFixed(3)}` : 'no window'}`).join('; ')}`, meanLag !== null && meanLag >= ARMS.bands.forearmLagMs.p5 && meanLag <= ARMS.bands.forearmLagMs.p95 && sideResults.every(({ value }) => value !== null && value.r >= C.minR)),
    strides < C.minStrides
      ? notExercised('arm-opposition', armRule, `${strides} strides on the busier foot, fewer than ${C.minStrides}`)
      : judged('arm-opposition', armRule, SIDES.map(side => `${side} r ${armOpposition[side] === null ? '-' : fixed(armOpposition[side] ?? 0, 3)}`).join('; '), SIDES.every(side => armOpposition[side] !== null && (armOpposition[side] ?? 1) <= C.armOpposition)),
    legSides === null
      ? notExercised('knee-at-strike', kneeRule, legsNotRead)
      : judged('knee-at-strike', kneeRule, `${legValue('kneeAtStrike', bothLegs(legSides, 'kneeAtStrike'))} (${legSide('kneeAtStrike', bothLegs(legSides, 'kneeAtStrike'))}); ${LEG_SIDES.map(side => `${side} ${legSides[side].kneeAtStrike.toFixed(1)}`).join(', ')}; ${legs.strides} strides at ${fixed(legs.stepRate, 2)} steps/s`, legSide('kneeAtStrike', bothLegs(legSides, 'kneeAtStrike')) === 'inside'),
    legSides === null
      ? notExercised('swing-foot', footRule, legsNotRead)
      : judged('swing-foot', footRule, `${WALK_LEG_JUDGED.map(key => `${WALK_LEG_MEASURES[key].label} ${legValue(key, bothLegs(legSides, key))} (${legSide(key, bothLegs(legSides, key))})`).join('; ')}; ${legs.strides} strides at ${fixed(legs.stepRate, 2)} steps/s`, WALK_LEG_JUDGED.every(key => legSide(key, bothLegs(legSides, key)) === 'inside')),
    timedTurns.length === 0
      ? notExercised('turns-under-way', turnRule, speedColumn < 0 ? 'no rootSpeed column in summary.json' : 'no turn with recorded root speed')
      : judged('turns-under-way', turnRule, `${underWay} of ${timedTurns.length} turns`, underWay / timedTurns.length >= C.turnsUnderWay),
    head.strides === 0
      ? notExercised('head-at-step-rate', headRule, `no steady stretch of ${WALK_HEAD_MIN_STRIDES} strides`)
      : judged('head-at-step-rate', headRule, `${WALK_HEAD_JUDGED.map(key => `${WALK_HEAD_MEASURES[key].label} ${headValue(key, head[key])} (${headSide(key)})`).join('; ')}; ${head.strides} strides in ${stretchCount(head)} at ${fixed(head.stepRate, 2)} steps/s`, WALK_HEAD_JUDGED.every(key => headSide(key) === 'inside')),
    travelParts === null
      ? notExercised('travel-at-step-rate', travelRule, `no steady stretch of ${WALK_HEAD_MIN_STRIDES} strides, or no spine, neck or head joint in the trace`)
      : judged('travel-at-step-rate', travelRule, `${WALK_TRAVEL_JUDGED.map(part => `${WALK_TRAVEL_LABELS[part]} ${travelParts[part].legLengths.toFixed(4)} L (${travelSide(travelParts[part].legLengths, part)})`).join('; ')}; hips ${travelParts.hips.legLengths.toFixed(4)} L; ${stepTravel.strides} strides at ${fixed(stepTravel.stepRate, 2)} steps/s`, WALK_TRAVEL_JUDGED.every(part => travelSide(travelParts[part].legLengths, part) === 'inside')),
    armSides === null
      ? notExercised('arm-swing', swingRule, armsNotRead)
      : judged('arm-swing', swingRule, `${WALK_ARM_JUDGED.map(series => `${WALK_ARM_MEASURES[series].label} ${armValue(series, bothArms(armSides, series, 'range'))} (${armSide(series, bothArms(armSides, series, 'range'))})`).join('; ')}; ${arms.strides} strides at ${fixed(arms.stepRate, 2)} steps/s`, WALK_ARM_JUDGED.every(series => armSide(series, bothArms(armSides, series, 'range')) === 'inside')),
    armSides === null
      ? notExercised('arm-shape', shapeRule, armsNotRead)
      : judged('arm-shape', shapeRule, `${ARM_SHAPE_KEYS.map(key => `${ARM_SHAPE[key].label} ${fixed(armShape[key], 3)} (${shapeSide(key, armShape[key])})`).join('; ')}; ${arms.strides} strides at ${fixed(arms.stepRate, 2)} steps/s`, ARM_SHAPE_KEYS.every(key => shapeSide(key, armShape[key]) === 'inside')),
    strideToStride === null || differ === null
      ? notExercised('strides-differ', differRule, stridesNotRead)
      : strideToStride.pairs < C.steadyPairs
        ? notExercised('strides-differ', differRule, `${strideToStride.pairs} steady pairs, fewer than ${C.steadyPairs}`)
        : judged('strides-differ', differRule, differ.value, differ.met),
    strideToStride === null
      ? notExercised('pace', ratioRule, stridesNotRead)
      : judged('pace', ratioRule, paceText(strideToStride), strideSide(strideToStride.pace.walkRatio, STRIDES.bands.pace.walkRatio) === 'inside'),
    stridePaceLine(strideToStride, paceRule, stridesNotRead, paceReason),
    hands.sides === null
      ? notExercised('palm-facing', palmRule, handsNotRead)
      : judged('palm-facing', palmRule, `${fixed(palm, 2)} deg (${palmSide(palm)}); left ${hands.sides.left.palmBack.mean.toFixed(2)}, right ${hands.sides.right.palmBack.mean.toFixed(2)}; capture median ${PALM.p50.toFixed(1)}; ${hands.strides} strides at ${fixed(hands.stepRate, 2)} steps/s`, palmSide(palm) === 'inside'),
    hands.sides === null || palmTurn === null
      ? notExercised('palm-turns', palmTurnRule, handsNotRead)
      : judged('palm-turns', palmTurnRule, `${palmTurn.toFixed(2)} deg (${turnSide(palmTurn)}); ${turnsText(hands.sides)}; ${hands.strides} strides at ${fixed(hands.stepRate, 2)} steps/s`, turnSide(palmTurn) === 'inside'),
  ]
  return caseReport('walk-form', WALK_FORM_VERSION, [run.dir], WALK_FORM_CONSTANTS, requirements, {
    strides,
    heel,
    toe,
    flatSteps: flatSteps.sort((x, y) => x.t - y.t),
    shortSteps: shortSteps.sort((x, y) => x.t - y.t),
    skateField,
    skate,
    feetError,
    lags,
    turns,
    counterCorrelation,
    armOpposition,
    head,
    travel: stepTravel,
    arms,
    legs,
    strideToStride,
    hands,
  })
}

/** Each of the head's readings with each step beside the spread of the capture walks, one line a reading. */
export function walkHeadLines(head: WalkHeadReading): string[] {
  return WALK_HEAD_KEYS.map(key => `  ${WALK_HEAD_MEASURES[key].label}: ${headValue(key, head[key])}, capture walks ${headBand(key)}${WALK_HEAD_JUDGED.includes(key) ? '' : ' (printed, not judged)'}; ${WALK_HEAD_MEASURES[key].measure}`)
}

/** Each of the arms' readings beside the spread of the capture walks, one line a reading. */
export function walkArmLines(arms: WalkArmsReading): string[] {
  const { sides } = arms
  if (!sides)
    return ['  not read']
  const judgedSeries: readonly WalkArmSeries[] = WALK_ARM_JUDGED
  const change = (series: WalkArmSeries) => `${fixed(bothArms(sides, series, 'change'), 3)} (left ${fixed(sides.left.series[series].change, 3)}, right ${fixed(sides.right.series[series].change, 3)})`
  return [
    ...WALK_ARM_SERIES.map((series) => {
      const { label, digits, measure } = WALK_ARM_MEASURES[series]
      return `  ${label}: ${armValue(series, bothArms(sides, series, 'range'))} (left ${fixed(armStatistic(sides.left, series, 'range'), digits)}, right ${fixed(armStatistic(sides.right, series, 'range'), digits)}), capture walks' middle half ${armBand(series)}, P5 to P95 ${armBand(series, 'p5')}${judgedSeries.includes(series) ? '' : ' (printed, not judged)'}; ${measure}`
    }),
    `  upper arm swing's change from stride to stride, as a share of its size: ${change('flex')}; capture walks ${ARMS.bands.flex.change.p5.toFixed(3)} to ${ARMS.bands.flex.change.p95.toFixed(3)} with their turns left in, which a steady stretch does not hold (printed, not judged)`,
    ...(['flex', 'clavicle'] as const).map((series) => {
      const { label, unit, digits } = WALK_ARM_MEASURES[series]
      const band = ARMS.bands[series].speed
      return `  ${label}'s speed: ${fixed(bothArms(sides, series, 'speed'), digits)} ${unit} a second; capture walks' middle half ${band.p25.toFixed(digits)} to ${band.p75.toFixed(digits)}, median ${band.p50.toFixed(digits)}, at a median ${median(ARMS.styles.map(style => style.stepRate)).toFixed(2)} steps a second; it grows with the cadence and with motion that does not repeat from stride to stride (printed, not judged)`
    }),
    ...(['flex', 'elbow', 'clavicle', 'clavicleRise', 'upperFore', 'handInSpace'] as const).flatMap((series) => {
      const { label } = WALK_ARM_MEASURES[series]
      const { shape, stray } = ARMS.bands[series]
      return [
        `  ${label}'s mean stride against a smooth swing: ${fixed(bothArms(sides, series, 'shape'), 3)} of the speed of one sinusoid a stride with its range at its cadence; capture walks ${shape.p5.toFixed(3)} to ${shape.p95.toFixed(3)}, median ${shape.p50.toFixed(3)} (printed, not judged)`,
        `  ${label}'s motion that does not repeat from stride to stride: ${fixed(bothArms(sides, series, 'stray'), 3)} of that speed; capture walks ${stray.p5.toFixed(3)} to ${stray.p95.toFixed(3)}, median ${stray.p50.toFixed(3)}, with their turns left in (printed, not judged)`,
      ]
    }),
    `  ${ARM_SHAPE.elbowFront.label}: ${fixed(bothArms(sides, 'elbow', 'frontShare'), 3)} (left ${fixed(armStatistic(sides.left, 'elbow', 'frontShare'), 3)}, right ${fixed(armStatistic(sides.right, 'elbow', 'frontShare'), 3)}); capture walks ${shapeBand('elbowFront')}; an even bend reads 0.5 and a bend held straight for half the stride about 0.68`,
    `  ${ARM_SHAPE.counter.label}: ${fixed(bothCounters(sides), 3)} (left ${fixed(sides.left.counter, 3)}, right ${fixed(sides.right.counter, 3)}); capture walks ${shapeBand('counter')}, fit ${ARMS.fit.counter.value.toFixed(3)}; 1 for an arm that hangs still in the world while the chest nods, 0 for one that rides the chest, below 0 for one that adds to the nod`,
    `  elbow's bend behind the upper arm's swing: ${ARM_SIDES.map(side => `${side} ${lagText(sides[side].elbowLag)}`).join(', ')} of a stride; the capture walks' fit is ${lagText(ARMS.fit.elbowLag.value)} (${lagText(ARMS.fit.elbowLag.p5)} to ${lagText(ARMS.fit.elbowLag.p95)})`,
    ...([['in step with', 'inStep', ARMS.fit.elbowSecondInStep], ['an eighth of a stride after', 'late', ARMS.fit.elbowSecondLate]] as const).map(([name, part, fitted]) =>
      `  elbow's sinusoid twice a stride, the part ${name} its sinusoid once a stride: ${ARM_SIDES.map(side => `${side} ${fixed(sides[side].elbowSecond?.[part] ?? null, 3)}`).join(', ')} of that sinusoid; the capture walks' fit is ${fitted.value.toFixed(3)} (${fitted.p5.toFixed(3)} to ${fitted.p95.toFixed(3)})`),
    `  shoulder's rise behind the upper arm's swing: ${ARM_SIDES.map(side => `${side} ${lagText(sides[side].riseLag)}`).join(', ')} of a stride; the capture walks' fit is ${lagText(ARMS.fit.clavicleRiseLag.value)} (${lagText(ARMS.fit.clavicleRiseLag.p5)} to ${lagText(ARMS.fit.clavicleRiseLag.p95)})`,
  ]
}

/** Each of the legs' readings beside the spread of the capture walks, one line a reading. */
export function walkLegLines(reading: WalkLegsReading): string[] {
  const { legs, steps } = reading
  if (!legs || !steps)
    return ['  not read']
  const judgedKeys: readonly (WalkLegKey | WalkStepKey)[] = ['kneeAtStrike', ...WALK_LEG_JUDGED]
  return [
    ...WALK_LEG_KEYS.map((key) => {
      const { label, digits, measure } = WALK_LEG_MEASURES[key]
      return `  ${label}: ${legValue(key, bothLegs(legs, key))} (${legSide(key, bothLegs(legs, key))}; left ${legs.left[key].toFixed(digits)}, right ${legs.right[key].toFixed(digits)}), capture walks ${legBand(key)}${judgedKeys.includes(key) ? '' : ' (printed, not judged)'}; ${measure}`
    }),
    ...WALK_STEP_KEYS.map((key) => {
      const { label, measure } = WALK_LEG_MEASURES[key]
      return `  ${label}: ${legValue(key, steps[key])} (${legSide(key, steps[key])}), capture walks ${legBand(key)} (printed, not judged); ${measure}`
    }),
    `  leg's reach at the strike against the fit: ${bothLegs(legs, 'reachAtStrike').toFixed(4)}; the capture walks' fit is ${LEGS.fit.reach.value.toFixed(3)} (${LEGS.fit.reach.p5.toFixed(3)} to ${LEGS.fit.reach.p95.toFixed(3)}), further than the leg IK of an MMD rig holds`,
    `  foot's most toe-down against the fit: at ${bothLegs(legs, 'hangAt').toFixed(3)} of the stride; the capture walks' fit is ${LEGS.fit.hangAt.value.toFixed(3)} (${LEGS.fit.hangAt.p5.toFixed(3)} to ${LEGS.fit.hangAt.p95.toFixed(3)})`,
  ]
}

export function formatWalkForm(report: CaseReport<WalkFormDetail>): string {
  const d = report.detail
  const range = (x: readonly number[]) => x.length ? `min ${Math.min(...x).toFixed(2)}, median ${median(x).toFixed(2)}, max ${Math.max(...x).toFixed(2)} deg (${x.length})` : 'none'
  return formatCaseReport(report, [
    `strides on the busier foot: ${d.strides}`,
    `heel-strike pitch: ${range(d.heel)}`,
    `toe-off pitch: ${range(d.toe)}`,
    `steps that fail the roll rule (${d.flatSteps.length}): ${d.flatSteps.map(step => `${step.t.toFixed(3)} s ${step.foot} ${step.event} ${step.pitch.toFixed(2)} deg`).join('; ') || 'none'}`,
    `short or planted steps not judged (${d.shortSteps.length}): ${d.shortSteps.map(step => `${step.t.toFixed(3)} s ${step.foot} ${step.event} reach ${fixed(step.reach, 2)}`).join('; ') || 'none'}`,
    `limit: read at the most rolled frame within ${C.contactFrames} frames, the bars (half the reference's P5 and P95 at the displacement peak) are looser than at that peak; a closing or planted step is not judged, so a missing roll on it is not seen.`,
    ...(['left', 'right'] as const).map(side => `${side} forearm lag per window: ${d.lags[side].map(l => `${l.start.toFixed(1)} s ${l.lagMs.toFixed(1)} ms r ${l.r.toFixed(3)}`).join('; ') || 'none'}`),
    `turns in the travel heading (${d.turns.length}); head lead printed, not judged (a ${C.minLeadMs} ms bar sits inside the 0 to 100 ms noise of a product with no designed lead): ${d.turns.filter(turn => turn.leadMs !== null && turn.leadMs >= C.minLeadMs).length} of ${d.turns.length} at least ${C.minLeadMs} ms`,
    ...d.turns.map(turn => `  ${turn.start.toFixed(3)}-${turn.end.toFixed(3)} s\troot ${turn.rootDeg.toFixed(1)} deg\thead ${turn.headDeg.toFixed(1)} deg\tlead ${turn.leadMs === null ? 'no head turn' : `${turn.leadMs.toFixed(1)} ms`}\tmid speed ${turn.midSpeed === null ? '-' : turn.midSpeed.toFixed(2)} L/s`),
    `counter-rotation (informative, expected <= -0.3): corr(pelvis twist, chest-on-pelvis yaw) ${fixed(d.counterCorrelation)}`,
    'limit (measured by the unit M2 review): the travel heading reads a turn 7 to 9 % small (90 deg reads about 82, 180 about 174), so a 140 deg turn-around reads about 133, under the 135 deg turn-around bar; a turn slower than 0.5 rad/s of travel heading is not a turn.',
    `the head with each step, over ${d.head.strides} strides in ${stretchCount(d.head)}; each reading is the amplitude of one sinusoid of the stride phase, fitted with a mean and a linear drift:`,
    ...walkHeadLines(d.head),
    ...d.head.stretches.map(stretch => `  ${stretch.start.toFixed(3)}-${stretch.end.toFixed(3)} s\t${stretch.strides} strides of the ${stretch.foot} foot\t${stretch.stepRate.toFixed(3)} steps/s\t${WALK_HEAD_KEYS.map(key => `${key} ${fixed(stretch[key], WALK_HEAD_MEASURES[key].digits)}`).join('\t')}`),
    `limit: the bands are the spread of one actor's ${HEAD_BANDS.styles.length} styles (${HEAD_SOURCE}), not a target; the head joint is the top of the neck, so a nod does not move it; a head motion that does not repeat with the step is not read.`,
    `the travel forward and back with each step, over ${d.travel.strides} strides at ${fixed(d.travel.stepRate, 2)} steps/s with a step of ${fixed(d.travel.stepLength, 3)} L; each reading is ${TRAVEL_MEASURE}, with when it is furthest forward in steps after a heel strike as the report reads one:`,
    ...WALK_TRAVEL_PARTS.map((part) => {
      const read = d.travel.parts?.[part]
      return `  ${WALK_TRAVEL_LABELS[part]}: ${read ? `${read.legLengths.toFixed(4)} L at ${lagText(read.lag)}` : 'not read'}${judgedTravel(part) ? `, capture walks ${travelBand(part)}` : ' (printed, not judged)'}`
    }),
    `  trunk base as a share of the walking speed: ${d.travel.parts && d.travel.stepLength ? `${speedShare(d.travel.parts.trunkBase.legLengths, d.travel.stepLength).toFixed(3)} at ${lagText(d.travel.parts.trunkBase.lag)}` : 'not read'}; the capture walks' fit is ${TRAVEL.fit.share.value.toFixed(3)} (${TRAVEL.fit.share.p5.toFixed(3)} to ${TRAVEL.fit.share.p95.toFixed(3)}) at ${lagText(TRAVEL.fit.lag.value)} (${lagText(TRAVEL.fit.lag.p5)} to ${lagText(TRAVEL.fit.lag.p95)})`,
    `limit: the bands are the spread of one actor's ${TRAVEL.styles.length} styles (${TRAVEL_SOURCE}), not a target; the trunk's top is the neck joint and the head is the top of the neck; a travel that does not repeat with the step is not read.`,
    `the arms' swing, over ${d.arms.strides} strides at ${fixed(d.arms.stepRate, 2)} steps/s; each reading is ${ARMS_MEASURE}, the mean of the two arms with the left and the right beside it:`,
    ...walkArmLines(d.arms),
    `limit: the bands are the spread of one actor's ${ARMS.styles.length} styles (${ARMS_SOURCE}), not a target, and the styles' outer quarters are acted extremes, so the arms are judged against the middle half; the upper arm's twist and the forearm's pronation are not read; a swing that does not repeat with the stride is read only as the change from stride to stride and as a speed, and is not judged.`,
    `the legs, over ${d.legs.strides} strides at ${fixed(d.legs.stepRate, 2)} steps/s; each leg reading is the mean of the two legs with the left and the right beside it, a stride running between the heel strikes of the leg's own foot as the report reads one:`,
    ...walkLegLines(d.legs),
    `limit: the bands are the spread of one actor's ${LEGS.styles.length} styles (${LEGS_SOURCE}), not a target; every reading comes from the places of the leg joint, the knee, the ankle and the base of the toes, so the foot is the line from the ankle to the base of the toes and the sole is not read; a foot is down by its speed, not by its height, so the stance reads shorter than a force plate's; a reading below the band is not always a fault: a planted foot that slides less than capture's is not.`,
  ])
}
