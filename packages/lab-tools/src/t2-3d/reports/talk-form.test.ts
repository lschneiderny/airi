import type { MotionTraceBone } from '@proj-airi/motion-driver-humanoid/motion-trace'

import type { Quat } from '../metrics'

import { MOTION_TRACE_CHANNELS } from '@proj-airi/motion-driver-humanoid/motion-trace'
import { BODY_TICK, TalkHead } from '@proj-airi/motion-driver-humanoid/performance'
import { HZ, multiply } from '@proj-airi/qa-tools/t2-3d/metrics/math'
import { describe, expect, it } from 'vitest'

import { readTalkFit } from '../talk/fit'
import { ReportUsageError } from './report'
import { formatTalkForm, talkFormReport } from './talk-form'
import { loadedRun, rotX, rotY, trace } from './test-runs'

const DEG = Math.PI / 180
const SECONDS = 44
const rotZ = (a: number): Quat => [0, 0, Math.sin(a / 2), Math.cos(a / 2)]

/** A run that talks from 2 s to 42 s, with the chest nodding 3, 6 and 9 degrees in turn and the head as given. */
function run(head: 'talking' | 'still', level = 0.5) {
  const talkHead = new TalkHead(1)
  const frames = Array.from({ length: SECONDS * HZ + 1 }, (): Quat => {
    for (let tick = 0; tick < 1 / HZ / BODY_TICK; tick++)
      talkHead.advance(BODY_TICK)
    const [turn, nod, tilt] = talkHead.value
    return head === 'talking' ? multiply(multiply(rotY(turn), rotX(nod)), rotZ(tilt)) : [0, 0, 0, 1]
  })
  const chest = (t: number) => rotX([3, 6, 9][Math.floor(t) % 3] * DEG * (1 - Math.cos(2 * Math.PI * t)) / 2)
  const world = (bone: MotionTraceBone, t: number): Quat => {
    if (bone === 'hips' || bone === 'spine')
      return [0, 0, 0, 1]
    return bone === 'neck' || bone === 'head' ? multiply(chest(t), frames[Math.round(t * HZ)]) : chest(t)
  }
  const input = trace({ seconds: SECONDS, scenario: 'talk', world })
  const voice = MOTION_TRACE_CHANNELS.indexOf('voiceLevel')
  for (let frame = 2 * HZ; frame < 42 * HZ; frame++)
    input.channels[frame * MOTION_TRACE_CHANNELS.length + voice] = level
  return loadedRun(input, null, null)
}

function line(report: ReturnType<typeof talkFormReport>, id: string) {
  const found = report.requirements.find(requirement => requirement.id === id)
  if (!found)
    throw new Error(`Missing line ${id}`)
  return found
}

describe('talk-form version 1', () => {
  const fit = readTalkFit()

  it('passes a head that moves as the fitted talking head does', () => {
    const report = talkFormReport(run('talking'), fit)
    expect(line(report, 'head-motion').status).toBe('PASS')
    expect(report.verdict).toBe('PASS')
    expect(report.detail.seconds).toBeCloseTo(40, 9)
  })

  it('fails a head that is still, and names each quantity outside the takes\' range', () => {
    const report = talkFormReport(run('still'), fit)
    const head = line(report, 'head-motion')
    expect(head.status).toBe('FAIL')
    for (const quantity of ['headTurnMid', 'headTurnFast', 'headNodMid', 'headNodFast', 'headTiltMid', 'headTiltFast', 'headSpeed', 'headStill'])
      expect(head.value).toMatch(new RegExp(`${quantity} \\S+ \\S+ OUTSIDE`))
    expect(report.verdict).toBe('FAIL')
  })

  it('prints the lines without a fitted generator and leaves them out of the verdict', () => {
    const report = talkFormReport(run('talking'), fit)
    // The hands and the hips of this run do not move at all, which is outside every take.
    // The chest's nods are printed too, inside the takes' range or not: no generator is fitted to them.
    expect(line(report, 'trunk-nod').status).toBe('REPORT')
    for (const id of ['hands-together', 'trunk-tilt', 'hips']) {
      expect(line(report, id).status, id).toBe('REPORT')
      expect(line(report, id).pass, id).toBe(false)
    }
    expect(report.verdict).toBe('PASS')
    expect(formatTalkForm(report)).toContain('REPORT hips: hipsSpeed 0.000 deg/s OUTSIDE')
  })

  it('refuses a run without a stretch of talk', () => {
    expect(() => talkFormReport(run('talking', 0), fit)).toThrow(ReportUsageError)
  })
})
