import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'

import type { Quat } from '../metrics'

import { MOTION_TRACE_CHANNELS } from '@proj-airi/motion-driver-humanoid/motion-trace'
import { BODY_TICK, TalkHead, TalkTrunk } from '@proj-airi/motion-driver-humanoid/performance'
import { HZ, multiply } from '@proj-airi/qa-tools/t2-3d/metrics/math'
import { describe, expect, it } from 'vitest'

import { readTalkFit } from '../talk/fit'
import { ReportUsageError } from './report'
import { formatTalkForm, talkFormReport } from './talk-form'
import { loadedRun, rotX, rotY, trace } from './test-runs'

const SECONDS = 124
const rotZ = (a: number): Quat => [0, 0, Math.sin(a / 2), Math.cos(a / 2)]
const turned = ([turn, nod, tilt]: Iterable<number>): Quat => multiply(multiply(rotY(turn), rotX(nod)), rotZ(tilt))
const STILL: Quat = [0, 0, 0, 1]

/**
 * A run that talks from 2 s to 122 s. `talking`: the head, the chest and the hips move as the fitted generators do,
 * the trunk by the head's vigour. `still`: nothing moves.
 */
function run(body: 'talking' | 'still', level = 0.5) {
  const [talkHead, talkTrunk] = [new TalkHead(1), new TalkTrunk(1)]
  const frames = Array.from({ length: SECONDS * HZ + 1 }, () => {
    for (let tick = 0; tick < 1 / HZ / BODY_TICK; tick++) {
      talkHead.advance(BODY_TICK)
      talkTrunk.advance(BODY_TICK, talkHead.level)
    }
    return body === 'talking' ? { head: turned(talkHead.value), chest: turned(talkTrunk.chest), hips: turned(talkTrunk.hips) } : { head: STILL, chest: STILL, hips: STILL }
  })
  const world = (bone: MotionTraceBone, t: number): Quat => {
    const frame = frames[Math.round(t * HZ)]
    if (bone === 'hips')
      return frame.hips
    if (bone === 'spine')
      return STILL
    return bone === 'neck' || bone === 'head' ? multiply(frame.chest, frame.head) : frame.chest
  }
  const input = trace({ seconds: SECONDS, scenario: 'talk', world })
  const voice = MOTION_TRACE_CHANNELS.indexOf('voiceLevel')
  for (let frame = 2 * HZ; frame < 122 * HZ; frame++)
    input.channels[frame * MOTION_TRACE_CHANNELS.length + voice] = level
  return loadedRun(input, null, null)
}

function line(report: ReturnType<typeof talkFormReport>, id: string) {
  const found = report.requirements.find(requirement => requirement.id === id)
  if (!found)
    throw new Error(`Missing line ${id}`)
  return found
}

describe('talk-form version 2', () => {
  const fit = readTalkFit()

  it('passes a head, a chest and hips that move as the fitted generators do', () => {
    const report = talkFormReport(run('talking'), fit)
    for (const id of ['head-motion', 'trunk-motion', 'trunk-vigour', 'hips', 'hips-trunk'])
      expect(line(report, id).status, `${id}: ${line(report, id).value}`).toBe('PASS')
    expect(report.detail.seconds).toBeCloseTo(120, 9)
    expect(formatTalkForm(report)).toContain('inside the P5 to P95 over the takes of 30 speakers')
  })

  it('fails a body that is still, and names each quantity outside the speakers\' range', () => {
    const report = talkFormReport(run('still'), fit)
    const head = line(report, 'head-motion')
    expect(head.status).toBe('FAIL')
    for (const quantity of ['headTurnMid', 'headTurnFast', 'headNodMid', 'headNodFast', 'headTiltMid', 'headTiltFast', 'headSpeed', 'headStill'])
      expect(head.value).toMatch(new RegExp(`${quantity} \\S+ \\S+ OUTSIDE`))
    for (const id of ['trunk-motion', 'hips'])
      expect(line(report, id).status, id).toBe('FAIL')
    expect(formatTalkForm(report)).toContain('hipsSpeed 0.000 deg/s OUTSIDE')
    expect(report.verdict).toBe('FAIL')
  })

  it('prints the lines without a fitted generator and leaves them out of the verdict', () => {
    const report = talkFormReport(run('talking'), fit)
    // The hands of this run do not move at all, which is outside every take.
    for (const id of ['hands-together', 'hand-strokes', 'hand-travel']) {
      expect(line(report, id).status, id).toBe('REPORT')
      expect(line(report, id).pass, id).toBe(false)
    }
    const judged = report.requirements.filter(requirement => requirement.status !== 'REPORT')
    expect(judged.map(requirement => requirement.id)).toEqual(['head-motion', 'trunk-motion', 'trunk-nod', 'trunk-tilt', 'trunk-vigour', 'hips', 'hips-trunk', 'head-travel'])
    expect(report.verdict).toBe(judged.every(requirement => requirement.pass) ? 'PASS' : 'FAIL')
  })

  it('says whose range a quantity is judged against when the speakers do not give it', () => {
    const one = { ...fit, bands: { ...fit.bands, headSpeed: { ...fit.bands.headSpeed, over: 'performer' as const, speakers: null } } }
    const head = line(talkFormReport(run('talking'), one), 'head-motion')
    expect(head.value).toMatch(/headSpeed [^,]+, one performer\)/)
    expect(head.rule).toContain('or of one performer where a quantity says so')
  })

  it('refuses a run without a stretch of talk', () => {
    expect(() => talkFormReport(run('talking', 0), fit)).toThrow(ReportUsageError)
  })
})
