import type { TalkFit } from '../talk/fit'
import type { TalkQuantity, TalkReading } from '../talk/reading'
import type { CriterionReport, LoadedRun, ReportRequirement } from './report'

import { MOTION_TRACE_CHANNELS } from '@proj-airi/motion-driver-humanoid/motion-trace'

import { readTalk } from '../talk/reading'
import { criterionReport, formatReport, reportOnly, ReportUsageError, requirement } from './report'

export const TALK_FORM_VERSION = 1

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
}

/** The lines of `talk-form`: each passes when every one of its quantities lies inside the capture takes' P5 to P95. */
const LINES: readonly { id: string, rule: string, quantities: readonly TalkQuantity[], open?: string }[] = [
  { id: 'head-motion', rule: 'the head turns, nods and tilts against the chest as much, as fast and as seldom still as a talking person\'s, and its vigour changes as much from second to second', quantities: ['headTurnMid', 'headTurnFast', 'headNodMid', 'headNodFast', 'headTiltMid', 'headTiltFast', 'headSpeed', 'headStill', 'headVigourVariety', 'headVigourCarry'] },
  { id: 'hands-together', rule: 'the two hands stroke together as often as a talking person\'s', quantities: ['handsAlone', 'handsTogether'], open: 'the fitted share of strokes made together is not in the generator: it breaks gesture rules that tests hold' },
  { id: 'trunk-nod', rule: 'the chest\'s nods are as large, as varied, as long and as fast as a talking person\'s', quantities: ['trunkNodSize', 'trunkNodVariety', 'trunkNodSeconds', 'trunkNodSpeed'], open: 'a person\'s nod is a swing of about a second, which a stroke\'s pulse does not make, and no generator makes one while she talks yet' },
  { id: 'trunk-tilt', rule: 'the chest tilts to the side as often as a talking person\'s', quantities: ['trunkTiltSwings'], open: 'no generator makes the chest tilt with speech yet' },
  { id: 'stroke-length', rule: 'the hands\' strokes vary in length as a talking person\'s do', quantities: ['strokeSecondsVariety'], open: 'the strokes\' lengths are not fitted yet' },
  { id: 'hips', rule: 'the hips turn as fast as a talking person\'s', quantities: ['hipsSpeed'], open: 'the hips are the stand\'s to move, and talking adds nothing to them' },
  { id: 'onset-lock', rule: 'hands, head and trunk move no more after a voice onset than a talking person\'s', quantities: ['handOnsetResponse', 'headOnsetResponse', 'trunkOnsetResponse'], open: 'every stroke starts on a voice onset by design' },
  { id: 'hand-strokes', rule: 'the hands stroke as often, as far, as fast and as long as a talking person\'s, and are still as much of the time', quantities: ['strokeRate', 'strokeTravel', 'strokeSpeed', 'strokeSeconds', 'strokeTravelVariety', 'handSpeed', 'handsStill'], open: 'the strokes\' rate, size and speed are not fitted to capture yet' },
  { id: 'hand-travel', rule: 'the hands travel to the side, up and forward as far as a talking person\'s, at each rate', quantities: ['handSideMid', 'handSideFast', 'handUpMid', 'handUpFast', 'handForeMid', 'handForeFast'], open: 'the strokes\' paths are not fitted to capture yet' },
  { id: 'head-travel', rule: 'the head travels over the hips to the side, up and forward as far as a talking person\'s, at each rate', quantities: ['headSideMid', 'headSideFast', 'headUpMid', 'headUpFast', 'headForeMid', 'headForeFast'], open: 'the trunk and the hips carry the head, and neither is fitted to capture yet' },
  { id: 'trunk-motion', rule: 'the chest turns, nods and tilts as much as a talking person\'s, at each rate', quantities: ['trunkTurnMid', 'trunkTurnFast', 'trunkNodMid', 'trunkNodFast', 'trunkTiltMid', 'trunkTiltFast', 'trunkSpeed'], open: 'the chest\'s motion while she talks is not fitted to capture yet' },
  { id: 'loudness', rule: 'hands, head and trunk follow the loudness of speech as far as a talking person\'s', quantities: ['handLoudness', 'headLoudness', 'trunkLoudness'], open: 'no generator reads the voice\'s loudness beyond its onsets' },
]

/**
 * `talk-form` version 1: a `talk` run's body, read inside its stretches of talk as the capture takes are read
 * (`readTalk`), against the takes' P5 to P95 of each quantity (`fixtures/motion3d/talk-v1.json`). The lines with a
 * fitted generator behind them are judged; the others are printed with their bars and left out of the verdict.
 */
export function talkFormReport(run: LoadedRun, fit: TalkFit): CriterionReport<TalkReading> {
  const level = run.p.channels[MOTION_TRACE_CHANNELS.indexOf('voiceLevel')]
  const reading = readTalk(run.input, level)
  const { values } = reading
  if (!values)
    throw new ReportUsageError(`${run.dir} has no stretch of talk long enough to read`)
  const requirements = LINES.map((line): ReportRequirement => {
    const inside = (quantity: TalkQuantity) => values[quantity] >= fit.bands[quantity].p5 && values[quantity] <= fit.bands[quantity].p95
    const text = line.quantities.map(quantity => `${quantity} ${values[quantity].toFixed(3)} ${UNITS[quantity]}${inside(quantity) ? '' : ' OUTSIDE'} (${fit.bands[quantity].p5.toFixed(3)} to ${fit.bands[quantity].p95.toFixed(3)})`).join(', ')
    const judged = requirement(line.id, `${line.rule}: each quantity inside the capture takes' P5 to P95`, text, line.quantities.every(inside))
    return line.open ? reportOnly(judged, line.open) : judged
  })
  const constants = [{ name: 'takes', value: fit.takes.length, unit: 'capture takes of one performer', source: 'fixtures/motion3d/talk-v1.json' }]
  return criterionReport('talk-form', TALK_FORM_VERSION, [run.dir], constants, requirements, reading)
}

export function formatTalkForm(report: CriterionReport<TalkReading>): string {
  return formatReport(report, [`talk read: ${report.detail.seconds.toFixed(1)} s`])
}
