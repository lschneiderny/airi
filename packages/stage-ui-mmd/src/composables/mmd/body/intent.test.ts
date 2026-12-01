import type { BodyGazeGoal } from '@proj-airi/motion-driver-humanoid/performance'

import { ACT_SCRIPTS } from '@proj-airi/motion-driver-humanoid/performance'
import { IDLE_SCRIPTED_KINDS, idleScriptPhaseCounts } from '@proj-airi/motion-driver-natural/idle-scripts'
import { NaturalMotion } from '@proj-airi/motion-driver-natural/natural-motion'
import { describe, expect, it } from 'vitest'

import { bodyIdleAct, MMDBodyIntent } from './intent'

const owned = { root: 0, leftLegIk: 0, rightLegIk: 0, lowerBody: 0, leftArm: 0, rightArm: 0, leftFingers: 0, rightFingers: 0, upperBody: 0, head: 0 }

function mapper() {
  const natural = new NaturalMotion({ seed: 1 })
  const frame = natural.advance(0)
  const intent = new MMDBodyIntent()
  const capture = (gaze: BodyGazeGoal) => intent.capture({ intent: natural.bodyIntent(), frame, dt: 1 / 60, gaze, viewerYaw: 0, energy: 0.5, stance: 'stand', rest: 'none', dragging: false, owned, armLift: { left: 0, right: 0 }, eyeLimits: { yaw: 0.35, pitch: 0.25 } })
  const tick = (alpha: number) => intent.tick({ alpha, facingYaw: 0, allowTurn: false, rootVelocity: { x: 0, y: 0, z: 0 }, gait: null }).gaze
  return { capture, tick }
}

describe('mmd body intent mapping', () => {
  it('hands a jumping gaze target to the first tick of the frame whole, and blends continuous pursuit across ticks', () => {
    const { capture, tick } = mapper()
    capture({ yaw: 0, pitch: 0, kind: 'sustained' })
    tick(1)
    capture({ yaw: 0.6, pitch: -0.2, kind: 'sustained' })
    expect(tick(0.5)).toMatchObject({ yaw: 0.6, pitch: -0.2 })
    tick(1)
    capture({ yaw: 0.62, pitch: -0.2, kind: 'sustained' })
    expect(tick(0.5).yaw).toBeCloseTo(0.61, 12)
  })

  it('hands the performer Natural\'s sway head term in radians, with the signs of the other head terms', () => {
    const natural = new NaturalMotion({ seed: 1 })
    const frame = natural.advance(0)
    const intent = new MMDBodyIntent()
    const base = natural.bodyIntent()
    intent.capture({ intent: { ...base, head: { ...base.head, sway: [0.1, 0.2, 0.3] } }, frame, dt: 1 / 60, gaze: { yaw: 0, pitch: 0, kind: 'sustained' }, viewerYaw: 0, energy: 0.5, stance: 'stand', rest: 'none', dragging: false, owned, armLift: { left: 0, right: 0 }, eyeLimits: { yaw: 0.35, pitch: 0.25 } })
    const { sway } = intent.tick({ alpha: 1, facingYaw: 0, allowTurn: false, rootVelocity: { x: 0, y: 0, z: 0 }, gait: null }).head.terms
    const span = Math.PI / 6
    expect(sway.yaw).toBeCloseTo(0.1 * span, 12)
    expect(sway.pitch).toBeCloseTo(-0.2 * span, 12)
    expect(sway.roll).toBeCloseTo(-0.3 * span, 12)
  })

  it('tells the performer when her own idle act holds the gaze, and only then', () => {
    const natural = new NaturalMotion({ seed: 1 })
    const frame = natural.advance(0)
    const intent = new MMDBodyIntent()
    const base = natural.bodyIntent()
    const idleAct = (claim: typeof base.gaze.claim) => {
      intent.capture({ intent: { ...base, gaze: { ...base.gaze, claim } }, frame, dt: 1 / 60, gaze: { yaw: 0, pitch: 0, kind: 'sustained' }, viewerYaw: 0, energy: 0.5, stance: 'stand', rest: 'none', dragging: false, owned, armLift: { left: 0, right: 0 }, eyeLimits: { yaw: 0.35, pitch: 0.25 } })
      return intent.tick({ alpha: 1, facingYaw: 0, allowTurn: false, rootVelocity: { x: 0, y: 0, z: 0 }, gait: null }).gaze.idleAct
    }
    expect(idleAct('idle-act')).toBe(true)
    expect(idleAct('chat-sent')).toBe(false)
    expect(idleAct(null)).toBe(false)
  })

  it('gives every scripted kind a body script with as many phases as Natural times, variant for variant', () => {
    expect(Object.keys(ACT_SCRIPTS).sort()).toEqual([...IDLE_SCRIPTED_KINDS].sort())
    for (const kind of IDLE_SCRIPTED_KINDS)
      expect(ACT_SCRIPTS[kind].map(script => script.phases.length), kind).toEqual(idleScriptPhaseCounts(kind))
  })

  it('gives the performer an idle behaviour in its own seconds, with a release only when it was let go early', () => {
    const base = { seq: 3, kind: 'yawn', intentId: null, start: 100, end: 105.5, releasedAt: null, releaseSeconds: 0, side: -1, period: 2, tone: 0, count: 1, variant: 0, keys: [], glances: [], phases: [] } as const
    expect(bodyIdleAct(base)).toMatchObject({ seq: 3, kind: 'yawn', start: 100, duration: 5.5, release: null, side: -1 })
    // A scripted act carries Natural's phases, so the performer plays the same timing record from the same start.
    expect(bodyIdleAct({ ...base, kind: 'neck-stretch', phases: [1, 2, 0.5], end: 103.5 })).toMatchObject({ start: 100, duration: 3.5, phases: [1, 2, 0.5] })
    expect(bodyIdleAct({ ...base, releasedAt: 102, releaseSeconds: 0.4 }).release).toBe(0.4)
    expect(bodyIdleAct({ ...base, releasedAt: 105.5, releaseSeconds: 0 }).release).toBeNull()
    expect(bodyIdleAct({ ...base, kind: 'sleep', end: Number.POSITIVE_INFINITY, releasedAt: 900, releaseSeconds: 1.6 }).release).toBe(1.6)
  })

  it('blends the groove phase across the ticks of a frame, unwrapped across the seam, and never from or to null', () => {
    const natural = new NaturalMotion({ seed: 1 })
    const frame = natural.advance(0)
    const intent = new MMDBodyIntent()
    const phaseAt = (groovePhase: number | null, alpha: number) => {
      const base = natural.bodyIntent()
      intent.capture({ intent: { ...base, idle: { ...base.idle, groovePhase } }, frame, dt: 1 / 60, gaze: { yaw: 0, pitch: 0, kind: 'sustained' }, viewerYaw: 0, energy: 0.5, stance: 'stand', rest: 'none', dragging: false, owned, armLift: { left: 0, right: 0 }, eyeLimits: { yaw: 0.35, pitch: 0.25 } })
      return intent.tick({ alpha, facingYaw: 0, allowTurn: false, rootVelocity: { x: 0, y: 0, z: 0 }, gait: null }).groovePhase
    }
    expect(phaseAt(null, 0.5)).toBeNull()
    // A phase that appears is taken whole on the first tick.
    expect(phaseAt(3, 0.5)).toBe(3)
    expect(phaseAt(3.2, 0.5)).toBeCloseTo(3.1, 12)
    // Across the seam the blend takes the short way: 3.2 to -3.0 is 0.083 forward.
    expect(phaseAt(-3, 0.5)).toBeCloseTo(3.2 + (2 * Math.PI - 6.2) / 2, 12)
    expect(phaseAt(null, 0.5)).toBeNull()
  })
})
