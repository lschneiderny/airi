import type { TalkFit } from '../talk/fit'
import type { TalkQuantity, TalkReading } from '../talk/reading'
import type { CriterionReport, LoadedRun, ReportRequirement } from './report'

import { MOTION_TRACE_CHANNELS } from '@proj-airi/motion-driver-humanoid/motion-trace'

import { readTalk } from '../talk/reading'
import { criterionReport, formatReport, reportOnly, ReportUsageError, requirement } from './report'

export const TALK_FORM_VERSION = 2

const UNITS: Readonly<Record<TalkQuantity, string>> = {
  headTurnMid: 'deg',
  headTurnFast: 'deg',
  headNodMid: 'deg',
  headNodFast: 'deg',
  headTiltMid: 'deg',
  headTiltFast: 'deg',
  headSpeed: 'deg/s',
  headStill: 'share',
  headVigourVariety: 'ratio',
  headVigourCarry: 'r',
  handsAlone: 'share',
  handsTogether: 'r',
  trunkNodSize: 'deg',
  trunkNodVariety: 'ratio',
  trunkTiltSwings: '/min',
  strokeSecondsVariety: 'ratio',
  hipsSpeed: 'deg/s',
  handOnsetResponse: 'ratio',
  headOnsetResponse: 'ratio',
  trunkOnsetResponse: 'ratio',
  strokeRate: '/min',
  strokeTravel: 'arm',
  strokeSpeed: 'arm/s',
  strokeSeconds: 's',
  strokeTravelVariety: 'ratio',
  handSpeed: 'arm/s',
  handsStill: 'share',
  handSideMid: 'arm',
  handSideFast: 'arm',
  handUpMid: 'arm',
  handUpFast: 'arm',
  handForeMid: 'arm',
  handForeFast: 'arm',
  headSideMid: 'leg/1000',
  headSideFast: 'leg/1000',
  headUpMid: 'leg/1000',
  headUpFast: 'leg/1000',
  headForeMid: 'leg/1000',
  headForeFast: 'leg/1000',
  trunkTurnMid: 'deg',
  trunkTurnFast: 'deg',
  trunkNodMid: 'deg',
  trunkNodFast: 'deg',
  trunkTiltMid: 'deg',
  trunkTiltFast: 'deg',
  trunkSpeed: 'deg/s',
  handLoudness: 'r',
  headLoudness: 'r',
  trunkLoudness: 'r',
  trunkNodSeconds: 's',
  trunkNodSpeed: 'deg/s',
  trunkTurnSlow: 'deg',
  trunkNodSlow: 'deg',
  trunkTiltSlow: 'deg',
  hipsTurnMid: 'deg',
  hipsTurnFast: 'deg',
  hipsNodSlow: 'deg',
  hipsNodMid: 'deg',
  hipsNodFast: 'deg',
  hipsTiltSlow: 'deg',
  hipsTiltMid: 'deg',
  hipsTiltFast: 'deg',
  trunkVigourVariety: 'ratio',
  trunkVigourCarry: 'r',
  headTrunkVigour: 'r',
  handHeadVigour: 'r',
  hipsTrunkTurn: 'r',
  hipsTrunkNod: 'r',
  hipsTrunkTilt: 'r',
  trunkLowerTurn: 'share',
  trunkMidTurn: 'share',
  trunkUpperTurn: 'share',
  trunkLowerNod: 'share',
  trunkMidNod: 'share',
  trunkUpperNod: 'share',
  trunkLowerTilt: 'share',
  trunkMidTilt: 'share',
  trunkUpperTilt: 'share',
}

/**
 * The lines of `talk-form`: each passes when every one of its quantities lies inside its band's P5 to P95. A line is
 * judged when a generator fitted to capture makes its quantities, and printed only (`open`) when none does.
 */
const LINES: readonly { id: string, rule: string, quantities: readonly TalkQuantity[], open?: string }[] = [
  { id: 'head-motion', rule: 'the head turns, nods and tilts against the chest as much, as fast and as seldom still as a talking person\'s, and its vigour changes as much from second to second', quantities: ['headTurnMid', 'headTurnFast', 'headNodMid', 'headNodFast', 'headTiltMid', 'headTiltFast', 'headSpeed', 'headStill', 'headVigourVariety', 'headVigourCarry'] },
  { id: 'trunk-motion', rule: 'the chest turns, nods and tilts as much as a talking person\'s, at each rate', quantities: ['trunkTurnMid', 'trunkTurnFast', 'trunkNodSlow', 'trunkNodMid', 'trunkNodFast', 'trunkTiltSlow', 'trunkTiltMid', 'trunkTiltFast', 'trunkSpeed'] },
  { id: 'trunk-nod', rule: 'the chest\'s nods are as large, as varied, as long and as fast as a talking person\'s', quantities: ['trunkNodSize', 'trunkNodVariety', 'trunkNodSeconds', 'trunkNodSpeed'] },
  { id: 'trunk-tilt', rule: 'the chest tilts to the side as often as a talking person\'s', quantities: ['trunkTiltSwings'] },
  { id: 'trunk-vigour', rule: 'the chest\'s vigour changes from second to second as a talking person\'s, and rises and falls with the head\'s as far', quantities: ['trunkVigourVariety', 'trunkVigourCarry', 'headTrunkVigour'] },
  { id: 'hips', rule: 'the hips turn, nod and tilt as much as a talking person\'s, at each rate', quantities: ['hipsTurnMid', 'hipsTurnFast', 'hipsNodSlow', 'hipsNodMid', 'hipsNodFast', 'hipsTiltSlow', 'hipsTiltMid', 'hipsTiltFast', 'hipsSpeed'] },
  { id: 'hips-trunk', rule: 'the chest\'s motion is the hips\' own as far as a talking person\'s', quantities: ['hipsTrunkTurn', 'hipsTrunkNod', 'hipsTrunkTilt'] },
  { id: 'head-travel', rule: 'the head travels over the hips to the side, up and forward as far as a talking person\'s, at each rate', quantities: ['headSideMid', 'headSideFast', 'headUpMid', 'headUpFast', 'headForeMid', 'headForeFast'] },
  { id: 'trunk-turn-slow', rule: 'the chest turns slowly as much as a talking person\'s', quantities: ['trunkTurnSlow'], open: 'the phrase\'s hold turns the trunk toward the hand that gestures, and its size is not fitted to capture' },
  { id: 'hands-together', rule: 'the two hands stroke together as often as a talking person\'s', quantities: ['handsAlone', 'handsTogether'], open: 'the fitted share of strokes made together is not in the generator: it breaks gesture rules that tests hold' },
  { id: 'stroke-length', rule: 'the hands\' strokes vary in length as a talking person\'s do', quantities: ['strokeSecondsVariety'], open: 'the strokes\' lengths are not fitted yet' },
  { id: 'onset-lock', rule: 'hands, head and trunk move no more after a voice onset than a talking person\'s', quantities: ['handOnsetResponse', 'headOnsetResponse', 'trunkOnsetResponse'], open: 'every stroke starts on a voice onset by design, and the trunk turns into each one' },
  { id: 'hand-strokes', rule: 'the hands stroke as often, as far, as fast and as long as a talking person\'s, and are still as much of the time', quantities: ['strokeRate', 'strokeTravel', 'strokeSpeed', 'strokeSeconds', 'strokeTravelVariety', 'handSpeed', 'handsStill'], open: 'the strokes\' rate, size and speed are not fitted to capture yet' },
  { id: 'hand-travel', rule: 'the hands travel to the side, up and forward as far as a talking person\'s, at each rate', quantities: ['handSideMid', 'handSideFast', 'handUpMid', 'handUpFast', 'handForeMid', 'handForeFast'], open: 'the strokes\' paths are not fitted to capture yet' },
  { id: 'hand-vigour', rule: 'the hands\' vigour rises and falls with the head\'s as far as a talking person\'s', quantities: ['handHeadVigour'], open: 'the hands\' vigour is each stroke\'s own, and nothing ties it to the head\'s' },
  { id: 'loudness', rule: 'hands, head and trunk follow the loudness of speech as far as a talking person\'s', quantities: ['handLoudness', 'headLoudness', 'trunkLoudness'], open: 'no generator reads the voice\'s loudness beyond its onsets' },
]

/**
 * `talk-form` version 2: a `talk` run's body, read inside its stretches of talk as the capture takes are read
 * (`readTalk`), against each quantity's band of `fixtures/motion3d/talk-v2.json`: the P5 to P95 over the takes of
 * many speakers, or one performer's range where the file says so. The lines with a fitted generator behind them are
 * judged; the others are printed with their bars and left out of the verdict.
 */
export function talkFormReport(run: LoadedRun, fit: TalkFit): CriterionReport<TalkReading> {
  const level = run.p.channels[MOTION_TRACE_CHANNELS.indexOf('voiceLevel')]
  const reading = readTalk(run.input, level)
  const { values } = reading
  if (!values)
    throw new ReportUsageError(`${run.dir} has no stretch of talk long enough to read`)
  const speakers = new Set(fit.takes.speakers.map(take => take.speaker)).size
  const requirements = LINES.map((line): ReportRequirement => {
    const inside = (quantity: TalkQuantity) => values[quantity] >= fit.bands[quantity].p5 && values[quantity] <= fit.bands[quantity].p95
    const whose = (quantity: TalkQuantity) => fit.bands[quantity].over === 'speakers' ? '' : ', one performer'
    const text = line.quantities.map(quantity => `${quantity} ${values[quantity].toFixed(3)} ${UNITS[quantity]}${inside(quantity) ? '' : ' OUTSIDE'} (${fit.bands[quantity].p5.toFixed(3)} to ${fit.bands[quantity].p95.toFixed(3)}${whose(quantity)})`).join(', ')
    const over = line.quantities.every(quantity => fit.bands[quantity].over === 'speakers') ? `the takes of ${speakers} speakers` : 'the takes of the speakers, or of one performer where a quantity says so'
    const judged = requirement(line.id, `${line.rule}: each quantity inside the P5 to P95 over ${over}`, text, line.quantities.every(inside))
    return line.open ? reportOnly(judged, line.open) : judged
  })
  const constants = [
    { name: 'speakers', value: speakers, unit: `speakers of the set with many, ${fit.takes.speakers.length} takes`, source: 'fixtures/motion3d/talk-v2.json' },
    { name: 'one performer', value: fit.takes.performer.length, unit: 'capture takes of the one performer', source: 'fixtures/motion3d/talk-v2.json' },
  ]
  return criterionReport('talk-form', TALK_FORM_VERSION, [run.dir], constants, requirements, reading)
}

export function formatTalkForm(report: CriterionReport<TalkReading>): string {
  return formatReport(report, [`talk read: ${report.detail.seconds.toFixed(1)} s`])
}
