import type { BodyChannel as BodyChannelName } from './channels'
import type { BodyFootStep, BodyIdleAct, BodyIdleKind, BodyPerformanceInput, BodyRigTraits, BodyScriptedKind } from './contracts'

import { describe, expect, it } from 'vitest'

import { createRandomStream } from '../random'
import { ACT_SCRIPTS, HANDS_KEYS } from './act-scripts'
import { replant } from './acts'
import { armResponse } from './arms'
import { ARM_START, BODY_CHANNELS, BODY_TICK, channelIndex, DEG, JOINT_LIMITS } from './channels'
import { BodyCollision } from './collision'
import { writeArmFormHand } from './gesture-forms'
import { BodySkeleton, createBodyPerformer } from './index'
import { createPerformanceLayers } from './layers'
import { chisaTraits, ellenTraits, fixtureRigs, idleInput, quietInput } from './performance.test-fixtures'
import { UNFITTED_FULL_SUPPORT } from './posture'
import { BodyReach } from './reach'

const c = channelIndex
const START = 1
const rigs = [{ name: 'chisa', traits: chisaTraits }, { name: 'ellen', traits: ellenTraits }] as const

function record(kind: BodyIdleKind, duration: number, extra: Partial<BodyIdleAct> = {}): BodyIdleAct {
  return { seq: 1, kind, start: START, duration, release: null, side: 1, period: 2, count: 2, variant: 0, keys: [], glances: [], phases: [], ...extra }
}

/** A scripted act as Natural resolves it: its variant, its phase lengths and its glances. */
function scripted(kind: BodyScriptedKind, variant: 0 | 1, phases: number[], glances: BodyIdleAct['glances'] = []): BodyIdleAct {
  return record(kind, phases.reduce((sum, seconds) => sum + seconds, 0), { variant, phases, glances })
}

/** The behaviours as Natural starts them, each with the timing and parameters its layer draws. */
const behaviours: readonly { readonly act: BodyIdleAct, readonly releaseAt?: number }[] = [
  { act: record('stretch', 5.2) },
  { act: record('yawn', 5.4) },
  { act: record('look-around', 5.2, { glances: [{ at: 0, x: 0.7, y: 0, hold: 1.8 }, { at: 1.9, x: -0.5, y: 0.22, hold: 1.8 }] }) },
  { act: record('check-in', 3.2) },
  { act: record('peer', 7) },
  { act: record('zone-out', 10) },
  { act: record('nod-off', 8.9, { keys: [{ t: 0, x: 3, y: 0 }, { t: 4.6, x: 2.4, y: 0 }] }) },
  { act: record('sway', 10, { period: 2 }) },
  { act: record('about-to-speak', Infinity), releaseAt: START + 4 },
  { act: record('let-go', 2.6) },
  { act: record('sleep', Infinity), releaseAt: START + 30 },
  { act: record('sigh', 3.4) },
  { act: record('shoulder-roll', 4.5, { count: 2 }) },
  { act: record('shift-stance', 2.5) },
  // A held posture holds 20 to 120 s; its pose is still for the whole hold, so a short one checks the same shift.
  { act: record('contrapposto', 7) },
  { act: record('clasp-hands', 6, { variant: 0 }) },
  { act: record('clasp-hands', 6, { variant: 1 }) },
  { act: record('hair-touch', 2.6) },
  { act: record('heel-rock', 2.2, { count: 2 }) },
  { act: record('heel-rock', 2.2, { count: 2, variant: 1 }) },
  { act: record('arm-swing', 3, { count: 2 }) },
  { act: record('hand-inspect', 3.6, { variant: 0, glances: [{ at: 0.5, x: -0.15, y: -0.5, hold: 2 }] }) },
  { act: record('hand-inspect', 3.6, { variant: 1, glances: [{ at: 0.5, x: -0.15, y: -0.5, hold: 2 }] }) },
  { act: scripted('side-bend', 0, [1.2, 1.4, 1.2]) },
  // Natural's shortest side bend, on her left arm: the arm comes down past the body in 1 s.
  { act: { ...scripted('side-bend', 0, [1, 1, 1]), side: -1 } },
  { act: scripted('neck-stretch', 0, [0.9, 1.5, 0.9]) },
  { act: scripted('neck-stretch', 1, [0.8, 0.8, 0.8, 0.4, 0.9]) },
  { act: scripted('shake-out', 0, [0.35, 1.4, 0.45]) },
  { act: scripted('shake-out', 1, [0.45, 1.7, 0.45]) },
  { act: scripted('look-up', 0, [0.7, 1.7, 0.8], [{ at: 0, x: -0.15, y: 0.35, hold: 2.4 }]) },
  { act: scripted('outfit-look', 0, [0.7, 1.5, 1.2, 0.7], [{ at: 0, x: 0, y: -0.45, hold: 3.4 }]) },
  { act: scripted('shoulder-look', 0, [0.8, 1.4, 0.9], [{ at: 0, x: -1, y: 0.05, hold: 2.2 }]) },
  { act: scripted('fly-follow', 0, [0.5, 0.45, 0.5, 0.4, 0.6], [{ at: 0, x: 0.4, y: 0.3, hold: 0.5 }, { at: 0.5, x: -0.2, y: 0.45, hold: 0.45 }, { at: 0.95, x: -0.5, y: 0.1, hold: 0.5 }, { at: 1.45, x: 0.1, y: 0.2, hold: 0.4 }]) },
  { act: scripted('head-shake', 0, [1, 0.6, 0.6]) },
  // Natural's shortest self-touch phases, each act on one side or the other; the face acts look ahead until the hand leaves.
  { act: scripted('eye-rub', 0, [0.8, 1.2, 0.9], [{ at: 0, x: 0, y: 0, hold: 2 }]) },
  { act: { ...scripted('eye-rub', 0, [0.8, 1.2, 0.9], [{ at: 0, x: 0, y: 0, hold: 2 }]), side: -1 } },
  { act: scripted('cheek-scratch', 0, [0.8, 1, 0.9], [{ at: 0, x: 0, y: 0, hold: 1.8 }]) },
  { act: { ...scripted('lip-tap', 0, [0.8, 1.2, 0.9], [{ at: 0, x: 0, y: 0, hold: 2 }]), side: -1 } },
  { act: scripted('thigh-drum', 0, [0.5, 1.4, 0.5]) },
  { act: { ...scripted('thigh-drum', 0, [0.5, 1.4, 0.5]), side: -1 } },
  // Behind the head, at Natural's shortest phases.
  { act: scripted('nape-scratch', 0, [1, 1.2, 0.4, 0.9], [{ at: 0, x: 0, y: 0, hold: 2.6 }]) },
  { act: { ...scripted('nape-scratch', 0, [1, 1.2, 0.4, 0.9], [{ at: 0, x: 0, y: 0, hold: 2.6 }]), side: -1 } },
  { act: scripted('head-rub', 0, [1, 1.4, 0.4, 0.9], [{ at: 0, x: 0, y: 0, hold: 2.8 }]) },
  { act: { ...scripted('head-rub', 0, [1, 1.4, 0.4, 0.9], [{ at: 0, x: 0, y: 0, hold: 2.8 }]), side: -1 } },
  // Idle variance plan S4b at Natural's shortest phases: the clap and the push stretch, which the named rigs reach, and
  // the wrist glance, on either side, looking at the wrist.
  { act: scripted('clap', 0, [0.6, 0.15, 0.3, 0.7]) },
  { act: scripted('push-stretch', 0, [1.3, 1.5, 1.4]) },
  { act: scripted('wrist-glance', 0, [0.8, 1, 0.8], [{ at: 0, x: 0, y: -0.5, hold: 1.8 }]) },
  { act: { ...scripted('wrist-glance', 0, [0.8, 1, 0.8], [{ at: 0, x: 0, y: -0.5, hold: 1.8 }]), side: -1 } },
]

/**
 * Natural's shortest hands-together phases, on either side; the twiddle glances down at the thumbs. The clasp's play
 * only on a rig that clasps, which the named rigs, without leg joints, cannot; their own test plays them all on the
 * fixture rigs.
 */
const together: readonly BodyIdleAct[] = [
  scripted('hand-rub', 0, [0.8, 2, 0.8]),
  { ...scripted('hand-wring', 0, [0.8, 2, 0.8]), side: -1 },
  scripted('thumb-twiddle', 0, [0.8, 2, 0.8], [{ at: 0.4, x: 0, y: -0.5, hold: 2 }]),
  { ...scripted('clap', 0, [0.6, 0.15, 0.3, 0.7]), side: -1 },
  scripted('push-stretch', 0, [1.3, 1.5, 1.4]),
  // A held posture holds 20 to 120 s; its pose is still for the whole hold, so a short one checks the same contact.
  { ...scripted('clasp-hold', 0, [0.8, 4, 0.8]), side: -1 },
]

/** Hands on hips, both (variant 0) and the lead one (1), with a short hold: its pose is still for the whole hold. */
const onHips: readonly BodyIdleAct[] = [scripted('hands-on-hips', 0, [1, 4, 1]), { ...scripted('hands-on-hips', 1, [1, 4, 1]), side: -1 }]
/** Hands behind the back, with Natural's shortest rise and way home and a short hold. */
const behind = scripted('hands-behind', 0, [0.8, 0.6, 4, 0.6, 0.8])

/** One behaviour from `START`; a behaviour let go early carries Natural's release from `releaseAt`. */
function playing(act: BodyIdleAct, releaseAt?: number) {
  return (t: number): BodyPerformanceInput => {
    const input = quietInput(t)
    if (t < START)
      return input
    const release = act.kind === 'sleep' ? 1.6 : 0.4
    return { ...input, idle: releaseAt !== undefined && t >= releaseAt ? { ...act, release } : act }
  }
}

function run(traits: BodyRigTraits, script: (t: number) => BodyPerformanceInput, seconds: number) {
  const performer = createBodyPerformer({ traits, seed: 5, layers: createPerformanceLayers({ traits, seed: 5 }) })
  const channels: Float32Array[] = []
  const shifts: number[] = []
  let penetration = 0
  let frame = performer.step(script(0))
  for (let tick = 1; tick < seconds / BODY_TICK; tick++) {
    frame = performer.step(script(tick * BODY_TICK))
    channels.push(frame.channels.slice())
    shifts.push(frame.diagnostics.gazeShifts)
    penetration = Math.max(penetration, frame.diagnostics.penetration.left, frame.diagnostics.penetration.right)
  }
  return { channels, shifts, penetration, collisions: frame.diagnostics.collisions.count, corrector: frame.diagnostics.corrector }
}

/** Seconds a behaviour lasts in the script, with its release. */
function span(entry: typeof behaviours[number]) {
  return entry.releaseAt === undefined ? entry.act.duration : entry.releaseAt - START + (entry.act.kind === 'sleep' ? 1.6 : 0.4)
}

describe('the act layer', () => {
  // Twenty-one behaviours, each beside a still run, take about 13 s per rig.
  it.each(rigs)('plays every behaviour on $name\'s body, from rest and back to it, without a step, and clear of the body', (rig) => {
    const seconds = (entry: typeof behaviours[number]) => START + span(entry) + 4
    for (const entry of behaviours) {
      const label = `${rig.name} ${entry.act.kind}`
      const still = run(rig.traits, quietInput, seconds(entry))
      const acted = run(rig.traits, playing(entry.act, entry.releaseAt), seconds(entry))
      const diff = (tick: number, channel: number) => (acted.channels[tick][channel] - still.channels[tick][channel]) / DEG
      const onset = Math.round(START / BODY_TICK)
      let peak = 0
      let pelvis = 0
      let second = 0
      for (let tick = 2; tick < acted.channels.length; tick++) {
        for (let channel = 0; channel < BODY_CHANNELS.length; channel++) {
          // Pelvis channels are leg lengths; every other channel is an angle.
          if (channel < 3) {
            pelvis = Math.max(pelvis, Math.abs(acted.channels[tick][channel] - still.channels[tick][channel]))
            continue
          }
          peak = Math.max(peak, Math.abs(diff(tick, channel)))
          second = Math.max(second, Math.abs(diff(tick, channel) - 2 * diff(tick - 1, channel) + diff(tick - 2, channel)))
        }
      }
      // Visible: some joint moves at least 1.5 degrees, or the pelvis 0.01 L (a heel raise lifts it 0.012 L).
      expect(peak > 1.5 || pelvis > 0.01, label).toBe(true)
      // Eased: nothing has moved on the first tick, and no joint changes its speed by more than 0.25 deg per tick
      // within one tick (a step of 1 degree would read 1).
      expect(Math.max(...BODY_CHANNELS.map((_, channel) => channel < 3 ? 0 : Math.abs(diff(onset, channel)))), label).toBeLessThan(0.05)
      expect(second, label).toBeLessThan(0.25)
      // Back at rest 3 s after it ends.
      const last = acted.channels.length - 1
      expect(Math.max(...BODY_CHANNELS.map((_, channel) => channel < 3 ? 0 : Math.abs(diff(last, channel)))), label).toBeLessThan(0.5)
      // Clear of the body to a hundred-thousandth of a unit (the corrector's numerical floor).
      expect(acted.penetration, label).toBeLessThan(1e-5)
      expect(acted.collisions, label).toBe(0)
      expect(acted.corrector, label).toEqual({ capHits: 0, guardScans: 0 })
    }
  })

  it.each(fixtureRigs)('cocks $name\'s hip in a contrapposto past the weight shift alone, in proportion to her weight', (rig) => {
    const { traits } = rig
    expect(traits.legIk).toBe(true)
    const act = record('contrapposto', 7, { side: 1 })
    const held = run(traits, t => ({ ...quietInput(t), posture: { ...quietInput(t).posture, support: t < START ? 0 : 1 } }), START + 5)
    const cocked = run(traits, playing(act), START + 5)
    const tick = Math.round((START + 4) / BODY_TICK)
    const delta = (channel: BodyChannelName) => cocked.channels[tick][BODY_CHANNELS.indexOf(channel)] - held.channels[tick][BODY_CHANNELS.indexOf(channel)]
    // The act's own size, a quarter of the stand's offset before it was fitted.
    const lateralGain = UNFITTED_FULL_SUPPORT * Math.abs(traits.feet.left.ankle.x - traits.feet.right.ankle.x) / (2 * traits.legLength)
    // Her weight is on her right foot by then (support 0.95 or more), so each term is near its full size.
    expect(-delta('pelvisX') / (0.25 * lateralGain)).toBeGreaterThan(0.95)
    expect(-delta('pelvisX') / (0.25 * lateralGain)).toBeLessThan(1.001)
    // The fitted stand rolls the hips 7.3 degrees on its own, and their bound leaves free as far as capture rolls them
    // (`HIPS_ROLL_FREE`), so the act's 2 degrees more arrive whole.
    expect(-delta('hipsRoll') / DEG).toBeCloseTo(2, 1)
    expect((delta('lowerRoll') + delta('midRoll') + delta('upperRoll')) / DEG).toBeGreaterThan(2.35)
  })

  // 4e: an act's exit can start from any tick. Each arm behaviour is let go every 0.2 s, and every 0.05 s where a yawn
  // and a hair touch used to finish their reach and spring back.
  it.each(rigs)('lets every arm behaviour go from wherever it is on $name\'s body, eased, at any tick', (rig) => {
    const arms = behaviours.filter(entry => ['stretch', 'yawn', 'clasp-hands', 'hair-touch', 'arm-swing', 'shoulder-roll', 'hand-inspect', 'side-bend', 'shake-out', 'eye-rub', 'cheek-scratch', 'lip-tap', 'thigh-drum', 'nape-scratch', 'head-rub'].includes(entry.act.kind))
    for (const entry of arms) {
      const instants = Array.from({ length: Math.floor(entry.act.duration / 0.2) }, (_, k) => 0.1 + 0.2 * k)
      if (entry.act.kind === 'yawn')
        instants.push(0.95, 1, 1.05, 1.1, 1.15, 1.2)
      if (entry.act.kind === 'hair-touch')
        instants.push(0.5, 0.55, 0.6, 0.65, 0.7, 0.75)
      const seconds = START + entry.act.duration + 3
      const still = run(rig.traits, quietInput, seconds)
      for (const at of instants.filter(at => at < entry.act.duration)) {
        const label = `${rig.name} ${entry.act.kind} ${entry.act.variant} let go ${at.toFixed(2)} s in`
        const acted = run(rig.traits, playing(entry.act, START + at), Math.min(seconds, START + at + 3))
        const diff = (tick: number, channel: number) => (acted.channels[tick][channel] - still.channels[tick][channel]) / DEG
        let second = 0
        for (let tick = 2; tick < acted.channels.length; tick++) {
          for (let channel = 3; channel < BODY_CHANNELS.length; channel++)
            second = Math.max(second, Math.abs(diff(tick, channel) - 2 * diff(tick - 1, channel) + diff(tick - 2, channel)))
        }
        expect(second, label).toBeLessThan(0.25)
        expect(acted.penetration, label).toBeLessThan(1e-5)
        expect(acted.collisions, label).toBe(0)
      }
    }
  })

  // The old path swung straight arms through a mirrored T. A straight elbow reads below about 20 degrees of flexion.
  it.each(rigs)('raises and lowers $name\'s arms through shoulder height with bent elbows, one arm after the other', (rig) => {
    const acted = run(rig.traits, playing(record('stretch', 5.2)), START + 5.2)
    const level = (side: 'left' | 'right') => acted.channels.map(frame => frame[c(`${side}Flex`)] / DEG >= 90)
    for (const side of ['left', 'right'] as const) {
      const up = level(side).indexOf(true)
      const down = level(side).lastIndexOf(true)
      expect(up, side).toBeGreaterThan(0)
      expect(acted.channels[up][c(`${side}Elbow`)] / DEG, `${side} rising`).toBeGreaterThan(45)
      expect(acted.channels[down][c(`${side}Elbow`)] / DEG, `${side} falling`).toBeGreaterThan(45)
    }
    // A mirrored pair reaches shoulder height on the same tick.
    expect(Math.abs(level('left').indexOf(true) - level('right').indexOf(true)) * BODY_TICK).toBeGreaterThan(0.1)
  })

  /** Plays `acts` one after another from `START`, 3.5 s apart; returns each foot step with the support of the tick before it. */
  function replants(traits: BodyRigTraits, acts: readonly BodyIdleAct[], releaseAfterLift?: number) {
    const performer = createBodyPerformer({ traits, seed: 5, layers: createPerformanceLayers({ traits, seed: 5 }) })
    const steps: { step: BodyFootStep, support: number }[] = []
    const supports: { at: number, support: number }[] = []
    let support = 0
    for (let tick = 0; tick < (START + 3.5 * acts.length) / BODY_TICK; tick++) {
      const t = tick * BODY_TICK
      const index = Math.floor((t - START) / 3.5)
      const lifted = steps.at(-1)?.step.startTime
      const input = quietInput(t)
      const act = t >= START ? acts[index] : undefined
      const released = act && releaseAfterLift !== undefined && lifted !== undefined && t >= lifted + releaseAfterLift
      const frame = performer.step(act ? { ...input, idle: released ? { ...act, release: 0.4 } : act } : input)
      for (const step of frame.footSteps)
        steps.push({ step: { ...step }, support })
      support = frame.support
      supports.push({ at: t, support })
    }
    return { steps, supports }
  }

  // Re-pinned so the re-plant reads from the front: it lifts higher and sets the foot down at another width and toe-out
  // (it lifted 0.035 L and landed mostly nearer or farther, which only the side view showed).
  it.each(rigs)('re-plants the foot she takes her weight off on $name\'s body: one 0.5 s step lifting 0.045 L to another width, turned out 8 to 12 degrees, landed by the end (4e act 3)', (rig) => {
    const { steps, supports } = replants(rig.traits, [record('shift-stance', 2.8, { side: 1 })])
    expect(steps).toHaveLength(1)
    const [{ step, support }] = steps
    // Positive support: the right foot carries, so the left steps once its load is down to 5 %.
    expect(step.foot).toBe('left')
    expect(support).toBeGreaterThanOrEqual(0.9)
    expect(step.duration).toBe(0.5)
    expect(step.lift).toBeCloseTo(0.045 * rig.traits.legLength, 9)
    // The left foot goes out toward her left (+x) or in by at least 0.05 L, and its toe turns out to her left.
    const offset = step.offset ?? { x: 0, z: 0 }
    expect(Math.abs(offset.x) / rig.traits.legLength).toBeGreaterThanOrEqual(0.05 - 1e-9)
    expect(step.yaw / DEG).toBeGreaterThanOrEqual(8)
    expect(step.yaw / DEG).toBeLessThanOrEqual(12)
    expect(step.startTime + step.duration).toBeLessThanOrEqual(START + 2.8 + 2 * BODY_TICK)
    // Landed, her weight goes onto the foot she set down instead of back to a half stance.
    const landed = supports.filter(entry => entry.at > step.startTime + step.duration && entry.at <= START + 2.8)
    expect(landed[landed.length - 1].support).toBeLessThan(landed[0].support - 0.1)
  })

  it('sets each re-planted foot down at another width, at least 0.05 L from where it last stood, inside its ranges', () => {
    for (const outward of [1, -1] as const) {
      let last = { out: 0, forward: 0, yaw: 0 }
      for (let seq = 1; seq <= 200; seq++) {
        const next = replant(last, outward, createRandomStream(seq))
        expect(Math.abs(next.out - last.out)).toBeGreaterThanOrEqual(0.05)
        expect(next.out).toBeGreaterThanOrEqual(-0.02)
        expect(next.out).toBeLessThanOrEqual(0.08)
        expect(next.forward).toBeGreaterThanOrEqual(-0.03)
        expect(next.forward).toBeLessThanOrEqual(0.05)
        last = next
      }
    }
  })

  // Tightened for the stand-life pass: the roll draws a circle, forward, up, back and down, and carries the upper arm
  // forward and out with it; it was an up-and-back that the front view read as sway.
  it('rolls one shoulder at a time in a circle that carries the upper arm: the leading clavicle goes forward, up and back with its arm trailing, the other follows small and the head rides along', () => {
    const still = run(chisaTraits, quietInput, START + 4)
    const acted = run(chisaTraits, playing(record('shoulder-roll', 3.2, { count: 1, side: 1 })), START + 4)
    const diff = (channel: Parameters<typeof c>[0]) => acted.channels.map((frame, k) => (frame[c(channel)] - still.channels[k][c(channel)]) / DEG)
    const peak = (values: number[]) => Math.max(...values.map(Math.abs))
    // Side 1 leads with the right shoulder.
    expect(Math.max(...diff('rightClavElev'))).toBeGreaterThan(16)
    expect(Math.min(...diff('rightClavProt'))).toBeLessThan(-8)
    const forward = diff('rightClavProt').indexOf(Math.max(...diff('rightClavProt')))
    const back = diff('rightClavProt').indexOf(Math.min(...diff('rightClavProt')))
    expect(diff('rightClavProt')[forward]).toBeGreaterThan(4)
    expect(forward).toBeLessThan(back)
    expect(peak(diff('leftClavElev'))).toBeLessThan(0.35 * peak(diff('rightClavElev')))
    // The upper arm goes forward and out with the shoulder, then back after it.
    expect(Math.max(...diff('rightFlex'))).toBeGreaterThan(2)
    expect(Math.max(...diff('rightAbduct'))).toBeGreaterThan(2)
    const arm = diff('rightFlex').indexOf(Math.min(...diff('rightFlex')))
    expect(diff('rightFlex')[arm]).toBeLessThan(-3)
    expect(arm).toBeGreaterThan(back)
    expect(peak(diff('headRoll')) + peak(diff('neckRoll'))).toBeGreaterThan(0.5)
    expect(peak(diff('headRoll')) + peak(diff('neckRoll'))).toBeLessThan(3.5)
  })

  it('zones out on one leg with her chest rounded and shoulders forward', () => {
    const still = run(chisaTraits, quietInput, START + 10)
    const acted = run(chisaTraits, playing(record('zone-out', 10, { side: 1 })), START + 10)
    const mid = Math.round((START + 5) / BODY_TICK)
    const diff = (channel: Parameters<typeof c>[0]) => (acted.channels[mid][c(channel)] - still.channels[mid][c(channel)]) / DEG
    expect(diff('midPitch') + diff('upperPitch')).toBeGreaterThan(4)
    expect(diff('leftClavProt')).toBeGreaterThan(3)
    expect(diff('headPitch') + diff('neckPitch')).toBeGreaterThan(5)
    // Her weight on the right leg drops the left hip (the posture's roll).
    expect(diff('hipsRoll')).toBeLessThan(-3)
  })

  it('turns each re-planted foot out and back to near straight in turn, so the front view sees its angle change and its steps never add up', () => {
    const acts = Array.from({ length: 8 }, (_, k) => record('shift-stance', 2.6, { seq: k + 1, side: 1 }))
    const { steps } = replants(chisaTraits, acts)
    expect(steps).toHaveLength(8)
    let last = 0
    for (const { step } of steps) {
      // Side 1 always stands her on the right foot, so the left foot steps; its toe turns out toward her left (+yaw).
      expect(step.foot).toBe('left')
      expect(Math.abs(step.yaw - last) / DEG).toBeGreaterThanOrEqual(5 - 1e-9)
      expect(step.yaw / DEG).toBeGreaterThanOrEqual(0)
      expect(step.yaw / DEG).toBeLessThanOrEqual(12 + 1e-9)
      last = step.yaw
    }
  })

  it('keeps her weight on the stance foot until a step let go in the air has landed', () => {
    const { steps, supports } = replants(chisaTraits, [record('shift-stance', 2.5, { side: 1 })], 0.1)
    expect(steps).toHaveLength(1)
    const { startTime, duration } = steps[0].step
    const airborne = supports.filter(entry => entry.at > startTime + 0.1 && entry.at < startTime + duration)
    expect(airborne.length).toBeGreaterThan(0)
    expect(Math.min(...airborne.map(entry => entry.support))).toBeGreaterThanOrEqual(0.85)
  })

  it.each(['sigh', 'yawn'] as const)('takes one deep breath in a %s (4c\'s sigh inhale)', (kind) => {
    const performer = createBodyPerformer({ traits: chisaTraits, seed: 5, layers: createPerformanceLayers({ traits: chisaTraits, seed: 5 }) })
    const still = createBodyPerformer({ traits: chisaTraits, seed: 5, layers: createPerformanceLayers({ traits: chisaTraits, seed: 5 }) })
    const script = playing(record(kind, kind === 'sigh' ? 3.4 : 5.4))
    let acted = 0
    let quiet = 0
    for (let tick = 0; tick < (START + 6) / BODY_TICK; tick++) {
      acted = performer.step(script(tick * BODY_TICK)).diagnostics.inhales
      quiet = still.step(quietInput(tick * BODY_TICK)).diagnostics.inhales
    }
    expect(acted - quiet).toBe(1)
  })

  it('swings her arms at their own pendulum period, the relaxed upper-arm follower\'s (3f)', () => {
    const entry = record('arm-swing', 3, { count: 2 })
    const still = run(chisaTraits, quietInput, START + 4)
    const acted = run(chisaTraits, playing(entry), START + 4)
    const swing = acted.channels.map((frame, tick) => (frame[c('leftFlex')] - still.channels[tick][c('leftFlex')]) / DEG)
    const peaks = swing.flatMap((value, tick) => tick > 0 && tick < swing.length - 1 && value > 2 && value >= swing[tick - 1] && value > swing[tick + 1] ? [tick * BODY_TICK] : [])
    const period = 1 / armResponse(2, 0, quietInput(0).mood.tension)[0]
    expect(peaks.length).toBeGreaterThanOrEqual(2)
    expect(Math.abs(peaks[1] - peaks[0] - period)).toBeLessThan(0.15)
  })

  it('clasps both hands, rocks her pelvis two to four times with the feet following onto their balls, and lets the far hand go first (4e act 6)', () => {
    const traits = fixtureRigs[0].traits
    const D = 6
    const performer = createBodyPerformer({ traits, seed: 5, layers: createPerformanceLayers({ traits, seed: 5 }) })
    const still = createBodyPerformer({ traits, seed: 5, layers: createPerformanceLayers({ traits, seed: 5 }) })
    const script = playing(record('clasp-hands', D, { side: 1 }))
    const both: number[] = []
    const free = { left: Infinity, right: Infinity }
    const rock: number[] = []
    const pitch: number[] = []
    let last = { acted: new Float32Array(0), still: new Float32Array(0) }
    for (let tick = 1; tick < (START + D + 2) / BODY_TICK; tick++) {
      const t = tick * BODY_TICK
      const frame = performer.step(script(t))
      const base = still.step(quietInput(t))
      const { activation } = frame.diagnostics.gesture
      if (t > START + 1 && t < START + D - 1.5)
        both.push(Math.min(activation.left, activation.right))
      for (const side of ['left', 'right'] as const) {
        if (t > START + 1 && activation[side] === 0)
          free[side] = Math.min(free[side], t)
      }
      rock.push(frame.channels[c('pelvisZ')] - base.channels[c('pelvisZ')])
      pitch.push(frame.channels[c('leftFootPitch')] - base.channels[c('leftFootPitch')])
      last = { acted: frame.channels.slice(), still: base.channels.slice() }
    }
    expect(Math.min(...both)).toBe(1)
    // Natural's side 1 is her right: the left hand lets go first.
    expect(free.left).toBeLessThan(free.right)
    expect(free.right).toBeLessThanOrEqual(START + D)
    const peaks = rock.filter((value, i) => i > 0 && i < rock.length - 1 && Math.abs(value) > 0.006 && Math.abs(value) >= Math.abs(rock[i - 1]) && Math.abs(value) > Math.abs(rock[i + 1]))
    expect(peaks.length).toBeGreaterThanOrEqual(2)
    expect(peaks.length).toBeLessThanOrEqual(4)
    expect(Math.max(...rock.map(Math.abs))).toBeLessThanOrEqual(0.012 + 1e-6)
    expect(Math.max(...rock.map(Math.abs))).toBeGreaterThan(0.01)
    // The heels lift as the pelvis goes forward over the feet, and only then.
    expect(Math.min(...pitch)).toBeLessThan(-0.5 * DEG)
    expect(pitch.every((value, i) => rock[i] > 0 || value > -1e-6)).toBe(true)
    expect(Math.max(...BODY_CHANNELS.map((_, channel) => channel < 3 ? 0 : Math.abs(last.acted[channel] - last.still[channel]) / DEG))).toBeLessThan(0.5)
  })

  it('tucks her hair on Chisa: the fingertips rise to the tuck\'s anchor, sweep back to its second key and come home, the head tilted 4 degrees toward the hand (4e act 8)', () => {
    const traits = chisaTraits
    const D = 2.6
    const rest = createBodyPerformer({ traits, seed: 5 }).restChannels()
    const keys = new BodyReach(traits, rest)
    const skeleton = new BodySkeleton(traits)
    const arm = traits.arms.right
    const length = Math.hypot(arm.upperArm.x, arm.upperArm.y, arm.upperArm.z) + Math.hypot(arm.forearm.x, arm.forearm.y, arm.forearm.z)
    const tip = (channels: Float32Array) => {
      skeleton.update(channels)
      const hand = skeleton.arm('right', channels).hand
      return { x: hand[9] - arm.handLength * hand[1], y: hand[10] - arm.handLength * hand[4], z: hand[11] - arm.handLength * hand[7] }
    }
    const start = ARM_START.right
    const touch = Float64Array.from(rest.subarray(start, start + 26))
    expect(keys.armForm('right', 'hair-touch', touch)).toBe(true)
    const sweep = touch.slice()
    expect(keys.armForm('right', 'hair-sweep', sweep)).toBe(true)
    const keyTip = (pose: Float64Array) => {
      const channels = rest.slice()
      channels.set(pose, start)
      return tip(channels)
    }
    const [touched, swept] = [keyTip(touch), keyTip(sweep)]
    const still = run(traits, quietInput, START + D + 3)
    const acted = run(traits, playing(record('hair-touch', D, { side: 1 })), START + D + 3)
    const nearest = (to: { x: number, y: number, z: number }, from: number, until: number) => {
      let best = Infinity
      for (let tick = Math.round((START + from) / BODY_TICK); tick < Math.round((START + until) / BODY_TICK); tick++) {
        const at = tip(acted.channels[tick - 1])
        best = Math.min(best, Math.hypot(at.x - to.x, at.y - to.y, at.z - to.z) / length)
      }
      return best
    }
    // Natural's side 1 is her right hand: it reaches the anchor before the sweep starts, then the swept key, which lies
    // one ear breadth behind it. The sweep starts at 0.9 s: from 0.8 s it left 0.06 arm lengths short of the anchor.
    expect(nearest(touched, 0.1, 0.9)).toBeLessThan(0.05)
    expect(nearest(swept, 0.9, D - 0.9)).toBeLessThan(0.05)
    expect(swept.z).toBeLessThan(touched.z - 0.05 * length)
    // The head rolls toward the hand: 4 deg shared 0.35 to the neck and 0.65 to the head.
    const roll = (acted.channels[Math.round((START + 1.3) / BODY_TICK) - 1][c('headRoll')] - still.channels[Math.round((START + 1.3) / BODY_TICK) - 1][c('headRoll')]) / DEG
    expect(roll).toBeCloseTo(0.65 * 4, 1)
  })

  it.each(rigs)('holds $name\'s hand up in front of her with the nails toward her eyes, curled or flat, and looks at it while her idle glance holds the gaze (4e act 5)', (rig) => {
    const { traits } = rig
    const D = 3.6
    const glance = { at: 0.5, x: -0.15, y: -0.5, hold: 2 }
    const claimEnd = glance.at + glance.hold + 0.15
    const rest = createBodyPerformer({ traits, seed: 5 }).restChannels()
    const keys = new BodyReach(traits, rest)
    const skeleton = new BodySkeleton(traits)
    const arm = traits.arms.right
    const length = Math.hypot(arm.upperArm.x, arm.upperArm.y, arm.upperArm.z) + Math.hypot(arm.forearm.x, arm.forearm.y, arm.forearm.z)
    const start = ARM_START.right
    for (const variant of [0, 1] as const) {
      const label = `${rig.name} variant ${variant}`
      const form = variant === 0 ? 'nail-curl' : 'nail-flat'
      const key = Float64Array.from(rest.subarray(start, start + 26))
      expect(keys.armForm('right', form, key), label).toBe(true)
      const wrist = keys.wrist('right', key)
      const performer = createBodyPerformer({ traits, seed: 5, layers: createPerformanceLayers({ traits, seed: 5 }) })
      // Natural's idle glance holds the claim over its window and a short tail past it; the test stretches that tail to
      // 0.15 s, past Natural's longest saccade, so the look's release is read with margin. Outside it the gaze is her
      // own, straight ahead.
      const script = (t: number): BodyPerformanceInput => {
        const input = playing(record('hand-inspect', D, { variant, glances: [glance] }))(t)
        const age = t - START
        return { ...input, gaze: { ...input.gaze, idleAct: age >= glance.at && age < claimEnd } }
      }
      let nearest = Infinity
      let worstLook = 0
      let palm = 0
      for (let tick = 0; tick < (START + D + 1) / BODY_TICK; tick++) {
        const t = tick * BODY_TICK
        const frame = performer.step(script(t))
        const age = t - START
        skeleton.update(frame.channels)
        const pose = skeleton.arm('right', frame.channels)
        const hand = [(pose.wrist.x - pose.shoulder.x) / length, (pose.wrist.y - pose.shoulder.y) / length, (pose.wrist.z - pose.shoulder.z) / length]
        // The hand is at its key from when it arrives until it starts home.
        if (age >= 1 && age < D - 1)
          nearest = Math.min(nearest, Math.hypot(hand[0] - wrist[0], hand[1] - wrist[1], hand[2] - wrist[2]))
        // Once the eyes have landed, the gaze line stays on the hand (from the bind eyes; the head moves a little).
        if (age >= glance.at + 0.6 && age < claimEnd) {
          const eyes = traits.eyes!
          const dx = pose.wrist.x - eyes.x
          const dy = pose.wrist.y - eyes.y
          const dz = pose.wrist.z - eyes.z
          const yaw = Math.atan2(dx, dz)
          const pitch = Math.atan2(-dy, Math.hypot(dx, dz))
          worstLook = Math.max(worstLook, Math.hypot(frame.gaze.yaw - yaw, frame.gaze.pitch - pitch) / DEG)
        }
        if (Math.abs(age - 1.8) < BODY_TICK / 2) {
          const toHead = [traits.head.x - pose.wrist.x, traits.head.y - pose.wrist.y, traits.head.z - pose.wrist.z]
          const norm = Math.hypot(...toHead)
          // The hand frame's first column points out of the palm: a hanging right hand's points toward her midline.
          palm = (pose.hand[0] * toHead[0] + pose.hand[3] * toHead[1] + pose.hand[6] * toHead[2]) / norm
        }
      }
      expect(nearest, label).toBeLessThan(0.05)
      expect(worstLook, label).toBeLessThan(6)
      // Curled, the palm faces her eyes; flat, the back of the hand does.
      if (variant === 0)
        expect(palm, label).toBeGreaterThan(0.5)
      else
        expect(palm, label).toBeLessThan(-0.5)
    }
  })

  it.each(rigs)('lifts $name\'s forearm across the front, the back of the wrist toward her eyes, and looks at the wrist while her idle glance holds the gaze (wrist glance)', (rig) => {
    const { traits } = rig
    const phases = [0.8, 1, 0.8]
    const glance = { at: 0, x: 0, y: -0.5, hold: 1.8 }
    const claimEnd = glance.at + glance.hold + 0.15
    const rest = createBodyPerformer({ traits, seed: 5 }).restChannels()
    const keys = new BodyReach(traits, rest)
    const skeleton = new BodySkeleton(traits)
    const arm = traits.arms.right
    const length = Math.hypot(arm.upperArm.x, arm.upperArm.y, arm.upperArm.z) + Math.hypot(arm.forearm.x, arm.forearm.y, arm.forearm.z)
    const key = Float64Array.from(rest.subarray(ARM_START.right, ARM_START.right + 26))
    expect(keys.armForm('right', 'wrist-glance', key), rig.name).toBe(true)
    const wrist = keys.wrist('right', key)
    const performer = createBodyPerformer({ traits, seed: 5, layers: createPerformanceLayers({ traits, seed: 5 }) })
    const script = (t: number): BodyPerformanceInput => {
      const input = playing(scripted('wrist-glance', 0, phases, [glance]))(t)
      const age = t - START
      return { ...input, gaze: { ...input.gaze, idleAct: age >= glance.at && age < claimEnd } }
    }
    let nearest = Infinity
    let worstLook = 0
    let palm = 0
    const eyes = traits.eyes!
    for (let tick = 0; tick < (START + phases[0] + phases[1] + phases[2] + 1) / BODY_TICK; tick++) {
      const t = tick * BODY_TICK
      const frame = performer.step(script(t))
      const age = t - START
      skeleton.update(frame.channels)
      const pose = skeleton.arm('right', frame.channels)
      // The hand holds its key from when it arrives until it starts home, and the eyes stay on the wrist meanwhile.
      if (age >= phases[0] + 0.2 && age < phases[0] + phases[1]) {
        const hand = [(pose.wrist.x - pose.shoulder.x) / length, (pose.wrist.y - pose.shoulder.y) / length, (pose.wrist.z - pose.shoulder.z) / length]
        nearest = Math.min(nearest, Math.hypot(hand[0] - wrist[0], hand[1] - wrist[1], hand[2] - wrist[2]))
        const [dx, dy, dz] = [pose.wrist.x - eyes.x, pose.wrist.y - eyes.y, pose.wrist.z - eyes.z]
        worstLook = Math.max(worstLook, Math.hypot(frame.gaze.yaw - Math.atan2(dx, dz), frame.gaze.pitch - Math.atan2(-dy, Math.hypot(dx, dz))) / DEG)
      }
      if (Math.abs(age - phases[0] - phases[1] / 2) < BODY_TICK / 2) {
        const toEyes = [eyes.x - pose.wrist.x, eyes.y - pose.wrist.y, eyes.z - pose.wrist.z]
        // The hand frame's first column points out of the palm.
        palm = (pose.hand[0] * toEyes[0] + pose.hand[3] * toEyes[1] + pose.hand[6] * toEyes[2]) / Math.hypot(...toEyes)
      }
    }
    expect(nearest, rig.name).toBeLessThan(0.05)
    expect(worstLook, rig.name).toBeLessThan(6)
    expect(palm, rig.name).toBeLessThan(-0.5)
  })

  it('leaves the gaze to whatever glance outranks the hand inspect\'s own (4e act 5, the idle-act claim)', () => {
    const D = 3.6
    const glance = { at: 0.5, x: -0.15, y: -0.5, hold: 2 }
    const performer = createBodyPerformer({ traits: chisaTraits, seed: 5, layers: createPerformanceLayers({ traits: chisaTraits, seed: 5 }) })
    // A chat read holds the claim the whole time: the input gaze stays on the camera and `idleAct` never turns on.
    const script = playing(record('hand-inspect', D, { glances: [glance] }))
    let pitch = 0
    for (let tick = 0; tick < (START + D) / BODY_TICK; tick++)
      pitch = Math.max(pitch, Math.abs(performer.step(script(tick * BODY_TICK)).gaze.pitch))
    expect(pitch / DEG).toBeLessThan(2)
  })

  it.each(rigs)('raises $name onto the balls of both feet two or three times: toes down 14 degrees, pelvis up 0.012 L, shoulders up 2 at each top (4e act 11)', (rig) => {
    const still = run(rig.traits, quietInput, START + 3)
    const acted = run(rig.traits, playing(record('heel-rock', 2.2, { count: 2 })), START + 3)
    const diff = (channel: number) => acted.channels.map((frame, tick) => frame[channel] - still.channels[tick][channel])
    for (const side of ['left', 'right'] as const) {
      const feet = diff(c(`${side}FootPitch`))
      const tops = feet.filter((value, i) => i > 0 && i < feet.length - 1 && value < -7 * DEG && value <= feet[i - 1] && value < feet[i + 1])
      expect(tops.length, side).toBe(2)
      expect(Math.min(...feet) / DEG, side).toBeCloseTo(-14, 1)
    }
    expect(Math.max(...diff(c('pelvisY')))).toBeCloseTo(0.012, 4)
  })

  it('bounces her on the heels twice as often as a rock, each raise 0.6 of its size (heel rock, variant 1)', () => {
    // The behaviour's two, and a three at Natural's shortest, 0.3 s a raise, measured as end minus start as the host
    // does, which rounds below 1.8.
    for (const [count, seconds] of [[2, 2.2], [3, 61.8 - 60]] as const) {
      const still = run(chisaTraits, quietInput, START + 3)
      const acted = run(chisaTraits, playing(record('heel-rock', seconds, { count, variant: 1 })), START + 3)
      const feet = acted.channels.map((frame, tick) => (frame[c('leftFootPitch')] - still.channels[tick][c('leftFootPitch')]) / DEG)
      const tops = feet.filter((value, i) => i > 0 && i < feet.length - 1 && value < -4 && value <= feet[i - 1] && value < feet[i + 1])
      expect(tops.length, `${count}`).toBe(2 * count)
      expect(Math.min(...feet), `${count}`).toBeCloseTo(-14 * 0.6, 1)
    }
  })

  it('carries an arm swing on through the elbow and the wrist, each after the joint above it', () => {
    const entry = record('arm-swing', 3, { count: 2 })
    const still = run(chisaTraits, quietInput, START + 4)
    const acted = run(chisaTraits, playing(entry), START + 4)
    const period = 1 / armResponse(2, 0, quietInput(0).mood.tension)[0]
    const half = Math.round(period / 2 / BODY_TICK)
    for (const side of ['left', 'right'] as const) {
      const diff = (channel: Parameters<typeof c>[0]) => acted.channels.map((frame, k) => (frame[c(channel)] - still.channels[k][c(channel)]) / DEG)
      const flex = diff(`${side}Flex`)
      const elbow = diff(`${side}Elbow`)
      const wrist = diff(`${side}Wdev`)
      const top = flex.indexOf(Math.max(...flex))
      // The forearm swings up through the elbow and peaks after the upper arm.
      const bend = elbow.indexOf(Math.max(...elbow.slice(top - half, top + half)), top - half)
      expect(elbow[bend], side).toBeGreaterThan(6)
      expect(bend, side).toBeGreaterThan(top)
      // The hand is dragged back (ulnar) on the way forward and whips on past the forearm after the peak.
      expect(Math.max(...wrist.slice(top - half, top)), side).toBeGreaterThan(3)
      expect(Math.min(...wrist.slice(top, top + half)), side).toBeLessThan(-3)
    }
  })

  it('flicks each hand open at its arm\'s forward peaks of an arm swing (4e act 7)', () => {
    const entry = record('arm-swing', 3, { count: 2 })
    const still = run(chisaTraits, quietInput, START + 4)
    const acted = run(chisaTraits, playing(entry), START + 4)
    for (const side of ['left', 'right'] as const) {
      // Flexion is forward on both sides: each arm's forward peak is its own flexion peak.
      const swing = acted.channels.map((frame, tick) => (frame[c(`${side}Flex`)] - still.channels[tick][c(`${side}Flex`)]) / DEG)
      // Opening uncurls the fingers: the index's middle joint curls less than at rest.
      const open = acted.channels.map((frame, tick) => (still.channels[tick][c(`${side}Index1`)] - frame[c(`${side}Index1`)]) / DEG)
      const forward = swing.flatMap((value, tick) => tick > 0 && tick < swing.length - 1 && value > 2 && value >= swing[tick - 1] && value > swing[tick + 1] ? [tick] : [])
      const flicks = open.flatMap((value, tick) => tick > 0 && tick < open.length - 1 && value > 2 && value >= open[tick - 1] && value > open[tick + 1] ? [tick] : [])
      expect(forward.length, side).toBeGreaterThanOrEqual(2)
      expect(flicks.length, side).toBe(forward.length)
      // Each flick peaks within 0.15 s of its forward peak (the finger followers' lag included).
      flicks.forEach((tick, k) => expect(Math.abs(tick - forward[k]) * BODY_TICK, `${side} ${k}`).toBeLessThan(0.15))
    }
  })

  it('turns her head and trunk to architecture 4e\'s 35 degrees for a look-around\'s widest glance', () => {
    const entry = behaviours.find(b => b.act.kind === 'look-around')!
    const acted = run(chisaTraits, playing(entry.act), START + 2)
    const turn = Math.max(...acted.channels.map(frame => (frame[c('neckYaw')] + frame[c('headYaw')] + frame[c('lowerYaw')] + frame[c('midYaw')] + frame[c('upperYaw')]) / DEG))
    expect(turn).toBeGreaterThan(20)
  })

  it('brings her hand to her mouth while she yawns', () => {
    const performer = createBodyPerformer({ traits: chisaTraits, seed: 5, layers: createPerformanceLayers({ traits: chisaTraits, seed: 5 }) })
    const script = playing(record('yawn', 5.4))
    let held = 0
    for (let tick = 0; tick < (START + 3) / BODY_TICK; tick++)
      held = Math.max(held, performer.step(script(tick * BODY_TICK)).diagnostics.gesture.activation.right)
    expect(held).toBe(1)
  })

  it('holds her gaze still while she sleeps, whatever Natural\'s free gaze does', () => {
    const wandering = (t: number): BodyPerformanceInput => {
      const input = playing(record('sleep', Infinity))(t)
      const shift = Math.floor(t / 3)
      return { ...input, gaze: { ...input.gaze, kind: 'free', yaw: (shift % 2 ? 8 : -8) * DEG, saccadeSeq: shift } }
    }
    const asleep = run(chisaTraits, wandering, 40)
    const from = Math.round((START + 0.5) / BODY_TICK)
    expect(asleep.shifts.at(-1)).toBe(asleep.shifts[from])
    const awake = run(chisaTraits, (t: number) => ({ ...wandering(t), idle: null }), 40)
    expect(awake.shifts.at(-1)).toBeGreaterThan(awake.shifts[from] + 5)
  })
})

describe('the sway on the beat', () => {
  const sway = record('sway', 10, { period: 2 })
  /** The sway from `START`; `phase` gives Natural's bound phase at `t` seconds after the act's first tick, or null. */
  function swaying(phase: (age: number) => number | null) {
    let first: number | null = null
    return (t: number): BodyPerformanceInput => {
      const input = quietInput(t)
      if (t < START)
        return input
      first ??= t
      return { ...input, idle: sway, groovePhase: phase(t - first) }
    }
  }
  const closedForm = (age: number) => 2 * Math.PI * age / sway.period
  const largest = (a: Float32Array[], b: Float32Array[]) => Math.max(...a.map((tick, i) => Math.max(...tick.map((value, channel) => Math.abs(value - b[i][channel])))))

  it('plays a bound sway at Natural\'s phase and an unbound one at its closed form', () => {
    const unbound = run(chisaTraits, swaying(() => null), START + 12)
    // Natural's phase at the closed form's rate and origin draws the same body.
    expect(largest(run(chisaTraits, swaying(closedForm), START + 12).channels, unbound.channels)).toBeLessThan(1e-5)
    // Half a cycle later is the other side.
    expect(largest(run(chisaTraits, swaying(age => closedForm(age) + Math.PI), START + 12).channels, unbound.channels)).toBeGreaterThan(1e-3)
  })

  it('carries a bound sway on at its last rate when the phase stops, and never binds one that started without it', () => {
    const steady = run(chisaTraits, swaying(age => closedForm(age) + 1), START + 12)
    const stopped = run(chisaTraits, swaying(age => age < 5 ? closedForm(age) + 1 : null), START + 12)
    expect(largest(stopped.channels, steady.channels)).toBeLessThan(1e-4)
    const unbound = run(chisaTraits, swaying(() => null), START + 12)
    const late = run(chisaTraits, swaying(age => age < 1 ? null : closedForm(age) + 1), START + 12)
    expect(largest(late.channels, unbound.channels)).toBe(0)
  })
})

describe('the scripted acts (idle variance plan 3.1)', () => {
  const entries = behaviours.filter(entry => entry.act.phases.length > 0)
  /** Each tick's channel offsets from a still run, degrees, and the gaze, with `idleAct` set while a glance runs. */
  function perform(act: BodyIdleAct, claim = true) {
    const seconds = START + act.duration + 1
    const still = run(chisaTraits, quietInput, seconds).channels
    const performer = createBodyPerformer({ traits: chisaTraits, seed: 5, layers: createPerformanceLayers({ traits: chisaTraits, seed: 5 }) })
    const ticks: { age: number, deg: (channel: BodyChannelName) => number, yaw: number, pitch: number }[] = []
    performer.step(quietInput(0))
    for (let tick = 1; tick < seconds / BODY_TICK; tick++) {
      const t = tick * BODY_TICK
      const age = t - START
      const input = playing(act)(t)
      const looking = claim && act.glances.some(glance => age >= glance.at && age < glance.at + glance.hold)
      const frame = performer.step({ ...input, gaze: { ...input.gaze, idleAct: looking } })
      const channels = frame.channels.slice()
      const rest = still[tick - 1]
      ticks.push({ age, deg: channel => (channels[c(channel)] - rest[c(channel)]) / DEG, yaw: frame.gaze.yaw / DEG, pitch: frame.gaze.pitch / DEG })
    }
    return ticks
  }
  const entry = (kind: BodyScriptedKind, variant = 0) => entries.find(e => e.act.kind === kind && e.act.variant === variant)!.act
  const sum = (deg: (channel: BodyChannelName) => number, ...names: BodyChannelName[]) => names.reduce((total, name) => total + deg(name), 0)
  const extent = (values: number[]) => [Math.min(...values), Math.max(...values)] as const
  /** Sign changes of a series that swings past `floor` degrees each way. */
  const swings = (values: number[], floor: number) => values.reduce((count, value, i) => {
    const last = values.slice(0, i).reverse().find(previous => Math.abs(previous) > floor)
    return Math.abs(value) > floor && last !== undefined && Math.sign(last) !== Math.sign(value) ? count + 1 : count
  }, 0)

  it('has a script for every scripted kind, each ending at rest', () => {
    for (const kind of Object.keys(ACT_SCRIPTS) as BodyScriptedKind[]) {
      expect([...entries.map(e => e.act), ...together, ...onHips, behind].some(act => act.kind === kind), kind).toBe(true)
      for (const script of ACT_SCRIPTS[kind])
        expect(script.phases.at(-1)!.to, kind).toEqual({})
    }
  })

  it('bends her trunk away from the arm she raises over her head (side bend)', () => {
    const ticks = perform(entry('side-bend'))
    const roll = extent(ticks.map(t => sum(t.deg, 'lowerRoll', 'midRoll', 'upperRoll')))
    // Side +1 raises her right arm; a negative roll bends the top of her trunk toward her left.
    expect(roll[0]).toBeLessThan(-7)
    expect(Math.max(...ticks.map(t => t.deg('rightFlex')))).toBeGreaterThan(80)
    expect(Math.max(...ticks.map(t => Math.abs(t.deg('leftFlex'))))).toBeLessThan(10)
  })

  it('tilts her head toward one shoulder, or rolls it from one shoulder through down to the other (neck stretch)', () => {
    const tilt = perform(entry('neck-stretch', 0)).map(t => sum(t.deg, 'neckRoll', 'headRoll'))
    expect(extent(tilt)[1]).toBeGreaterThan(12)
    expect(extent(tilt)[0]).toBeGreaterThan(-1)
    const mirrored = perform({ ...entry('neck-stretch', 0), side: -1 }).map(t => sum(t.deg, 'neckRoll', 'headRoll'))
    expect(extent(mirrored)[0]).toBeLessThan(-12)
    const roll = perform(entry('neck-stretch', 1))
    const rolls = extent(roll.map(t => sum(t.deg, 'neckRoll', 'headRoll')))
    expect(rolls[0]).toBeLessThan(-12)
    expect(rolls[1]).toBeGreaterThan(12)
    expect(Math.max(...roll.map(t => sum(t.deg, 'neckPitch', 'headPitch')))).toBeGreaterThan(10)
  })

  it('shakes her hands out at the wrists, or circles them (shake out)', () => {
    const act = entry('shake-out', 0)
    const shaking = perform(act).filter(t => t.age >= act.phases[0] && t.age < act.phases[0] + act.phases[1])
    for (const side of ['left', 'right'] as const) {
      expect(swings(shaking.map(t => t.deg(`${side}Wflex`)), 2), side).toBeGreaterThanOrEqual(4)
    }
    const circling = perform(entry('shake-out', 1))
    for (const name of ['rightWflex', 'rightWdev', 'leftWflex', 'leftWdev'] as const) {
      const [low, high] = extent(circling.map(t => t.deg(name)))
      expect(high - low, name).toBeGreaterThan(10)
    }
  })

  it('looks up, down at herself turning each way, or over her shoulder while the claim holds, and not without it', () => {
    expect(Math.min(...perform(entry('look-up')).map(t => t.pitch))).toBeLessThan(-25)
    const outfit = perform(entry('outfit-look'))
    expect(Math.max(...outfit.map(t => t.pitch))).toBeGreaterThan(30)
    const turn = extent(outfit.map(t => sum(t.deg, 'lowerYaw', 'midYaw', 'upperYaw')))
    expect(turn[0]).toBeLessThan(-5)
    expect(turn[1]).toBeGreaterThan(5)
    const shoulder = perform(entry('shoulder-look'))
    // Side +1 looks over her right shoulder: negative yaw is toward her right.
    expect(Math.min(...shoulder.map(t => t.yaw))).toBeLessThan(-40)
    expect(Math.min(...shoulder.map(t => sum(t.deg, 'lowerYaw', 'midYaw', 'upperYaw')))).toBeLessThan(-12)
    expect(Math.max(...perform(entry('look-up'), false).map(t => Math.abs(t.pitch)))).toBeLessThan(2)
  })

  it('follows something only she sees from point to point (fly follow)', () => {
    const act = entry('fly-follow')
    const ticks = perform(act)
    const at = (seconds: number) => ticks.reduce((best, t) => Math.abs(t.age - seconds) < Math.abs(best.age - seconds) ? t : best)
    const landed = act.glances.map(glance => at(glance.at + glance.hold - 0.05).yaw)
    expect(Math.max(...landed) - Math.min(...landed)).toBeGreaterThan(20)
  })

  it('shakes her head side to side, then lifts it (head shake)', () => {
    const act = entry('head-shake')
    const ticks = perform(act)
    expect(swings(ticks.filter(t => t.age < act.phases[0]).map(t => sum(t.deg, 'neckYaw', 'headYaw')), 5)).toBeGreaterThanOrEqual(3)
    expect(Math.min(...ticks.map(t => sum(t.deg, 'neckPitch', 'headPitch')))).toBeLessThan(-4)
  })

  it.each(rigs)('takes $name\'s hand to her eye, her cheek, her lips or her thigh, and rubs, scratches, taps or drums there (self-touch)', (rig) => {
    const { traits } = rig
    const rest = createBodyPerformer({ traits, seed: 5 }).restChannels()
    const keys = new BodyReach(traits, rest)
    const skeleton = new BodySkeleton(traits)
    const arm = traits.arms.right
    const length = Math.hypot(arm.upperArm.x, arm.upperArm.y, arm.upperArm.z) + Math.hypot(arm.forearm.x, arm.forearm.y, arm.forearm.z)
    /** The end of the hand, a hand length from the wrist along it: the index fingertip of a key that touches with it. */
    const tip = (channels: Float32Array, side: 'left' | 'right') => {
      skeleton.update(channels)
      const hand = skeleton.arm(side, channels).hand
      return { x: hand[9] - arm.handLength * hand[1], y: hand[10] - arm.handLength * hand[4], z: hand[11] - arm.handLength * hand[7] }
    }
    const keyTip = (side: 'left' | 'right', form: 'eye-rub' | 'cheek-scratch' | 'lip-tap' | 'thigh-drum') => {
      const pose = Float64Array.from(rest.subarray(ARM_START[side], ARM_START[side] + 26))
      expect(keys.armForm(side, form, pose), `${rig.name} ${side} ${form}`).toBe(true)
      const channels = rest.slice()
      channels.set(pose, ARM_START[side])
      return tip(channels, side)
    }
    // Where each key puts the hand: at the eye on the arm's own side (her right is -x), on the cheek below it, on the
    // lips at the midline, and on the side of the thigh, nearer her midline than the hanging hand.
    const eye = keyTip('right', 'eye-rub')
    const cheek = keyTip('right', 'cheek-scratch')
    const lips = keyTip('right', 'lip-tap')
    expect(Math.abs(eye.y - traits.eyes!.y) / length).toBeLessThan(0.03)
    expect(eye.x).toBeLessThan(0)
    expect(cheek.x).toBeLessThan(0)
    expect(cheek.y).toBeLessThan(eye.y - 0.04 * length)
    expect(Math.abs(lips.x) / length).toBeLessThan(0.03)
    expect(lips.y).toBeLessThan(cheek.y)
    expect(Math.abs(keyTip('right', 'thigh-drum').x)).toBeLessThan(Math.abs(tip(rest, 'right').x))
    // Each act's hand reaches its key and plays its motion there: the wrist swings the fingertips across the eye and the
    // cheek, the index taps the lips, and every finger drums, the little finger first. A tapping or drumming finger's
    // downstroke comes back to the key's curl, so it lands on the skin.
    const motions = { 'eye-rub': ['Wdev'], 'cheek-scratch': ['Wdev'], 'lip-tap': ['Index0'], 'thigh-drum': ['Index0', 'Middle0', 'Ring0', 'Little0'] } as const
    for (const { act } of behaviours.filter(entry => entry.act.kind in motions)) {
      const kind = act.kind as keyof typeof motions
      const side = act.side > 0 ? 'right' : 'left'
      const label = `${rig.name} ${side} ${kind}`
      const target = keyTip(side, kind)
      const seconds = START + act.duration + 1
      const still = run(traits, quietInput, seconds).channels
      const acted = run(traits, playing(act), seconds).channels
      const [from, until] = [act.phases[0], act.phases[0] + act.phases[1]]
      const playingTicks = acted.flatMap((_, i) => {
        const age = (i + 1) * BODY_TICK - START
        return age >= from && age < until ? [i] : []
      })
      const off = (i: number) => {
        const at = tip(acted[i], side)
        return Math.hypot(at.x - target.x, at.y - target.y, at.z - target.z) / length
      }
      expect(Math.min(...playingTicks.map(off)), label).toBeLessThan(0.05)
      // The gesture arms' reach brings the hand to its key by the end of the rise, so the motion starts on the skin, not
      // in the air while a relaxed arm catches up (a joint-space blend on the act layer arrived 0.05 to 0.07 A short).
      expect(off(Math.round((START + from) / BODY_TICK) - 1), `${label} at its key when the motion starts`).toBeLessThan(0.04)
      const lags: number[] = []
      const hz = ACT_SCRIPTS[kind][0].phases[1].wave!.hz
      for (const name of motions[kind]) {
        const channel = c(`${side}${name}`)
        const values = playingTicks.map(i => (acted[i][channel] - still[i][channel]) / DEG)
        const mean = values.reduce((total, value) => total + value, 0) / values.length
        expect(swings(values.map(value => value - mean), 2), `${label} ${name}`).toBeGreaterThanOrEqual(2)
        if (name !== 'Wdev') {
          // The held key's hand is the form's own, so the hand's life does not show through it.
          const pose = Float64Array.from(rest.subarray(ARM_START[side], ARM_START[side] + 26))
          writeArmFormHand(kind, side, pose)
          const j = channel - ARM_START[side]
          expect(Math.abs(Math.max(...playingTicks.map(i => acted[i][channel])) - pose[j]) / DEG, `${label} ${name} downstroke`).toBeLessThan(1.5)
        }
        // The finger's lag at the drum's rate: sin(wt - lag) projects onto cos(wt) as -sin(lag) and onto sin(wt) as cos(lag).
        const [cos, sin] = values.reduce(([re, im], value, k) => [re + (value - mean) * Math.cos(2 * Math.PI * hz * k * BODY_TICK), im + (value - mean) * Math.sin(2 * Math.PI * hz * k * BODY_TICK)], [0, 0])
        lags.push(Math.atan2(-cos, sin) / DEG)
      }
      // Index, middle, ring, little: each finger lags the one after it by about a sixth of a turn.
      for (let f = 0; f < lags.length - 1; f++) {
        const lag = ((lags[f] - lags[f + 1]) % 360 + 360) % 360
        expect(lag, `${label} ${motions[kind][f]}`).toBeGreaterThan(20)
        expect(lag, `${label} ${motions[kind][f]}`).toBeLessThan(100)
      }
    }
  })

  it('holds a self-touch key\'s hand wherever the rest hand under it has gone (self-touch)', () => {
    // The rest hand lives (hand life) and re-settles between rest kinds; the key's hand counts from it, so the same act
    // cued a minute apart holds the same fingers.
    const act = entry('eye-rub')
    const knuckle = (start: number) => {
      const performer = createBodyPerformer({ traits: chisaTraits, seed: 5, layers: createPerformanceLayers({ traits: chisaTraits, seed: 5 }) })
      const at = start + act.phases[0] + 0.5 * act.phases[1]
      let value = 0
      for (let tick = 0; tick * BODY_TICK <= at; tick++) {
        const t = tick * BODY_TICK
        value = performer.step(t < start ? quietInput(t) : { ...quietInput(t), idle: { ...act, start } }).channels[c('rightIndex0')]
      }
      return value / DEG
    }
    expect(Math.abs(knuckle(1) - knuckle(75))).toBeLessThan(2)
  })

  it.each(rigs)('takes $name\'s hand up behind her head to the nape or the back of the head, clear of the head and neck on the way, and scratches or rubs there', (rig) => {
    const { traits } = rig
    const rest = createBodyPerformer({ traits, seed: 5 }).restChannels()
    const keys = new BodyReach(traits, rest)
    const skeleton = new BodySkeleton(traits)
    const collision = new BodyCollision(traits, rest)
    const arm = traits.arms.right
    const length = Math.hypot(arm.upperArm.x, arm.upperArm.y, arm.upperArm.z) + Math.hypot(arm.forearm.x, arm.forearm.y, arm.forearm.z)
    const tip = (channels: Float32Array, side: 'left' | 'right') => {
      skeleton.update(channels)
      const hand = skeleton.arm(side, channels).hand
      return { x: hand[9] - arm.handLength * hand[1], y: hand[10] - arm.handLength * hand[4], z: hand[11] - arm.handLength * hand[7] }
    }
    const keyTip = (side: 'left' | 'right', form: 'nape-scratch' | 'head-rub') => {
      const pose = Float64Array.from(rest.subarray(ARM_START[side], ARM_START[side] + 26))
      expect(keys.armForm(side, form, pose), `${rig.name} ${side} ${form}`).toBe(true)
      const channels = rest.slice()
      channels.set(pose, ARM_START[side])
      return tip(channels, side)
    }
    // Each key puts the fingertips behind the head on the arm's own side (her right is -x): the nape at the head bone's
    // height, the back of the head above it.
    for (const side of ['left', 'right'] as const) {
      const sigma = side === 'left' ? 1 : -1
      const nape = keyTip(side, 'nape-scratch')
      const back = keyTip(side, 'head-rub')
      for (const at of [nape, back]) {
        expect((traits.head.z - at.z) / length, `${rig.name} ${side}`).toBeGreaterThan(0.1)
        expect(sigma * (at.x - traits.head.x), `${rig.name} ${side}`).toBeGreaterThan(0)
      }
      expect(Math.abs(nape.y - traits.head.y) / length).toBeLessThan(0.03)
      expect((back.y - nape.y) / length).toBeGreaterThan(0.1)
    }
    // Each act takes the hand there and plays its motion: the fingers curl on the nape, the forearm turns on the back
    // of the head. All the way there and home, no palm sample from the wrist to the knuckles comes inside the body.
    const motions = { 'nape-scratch': ['Index0', 'Little0'], 'head-rub': ['Pron'] } as const
    for (const { act } of behaviours.filter(entry => entry.act.kind in motions)) {
      const kind = act.kind as keyof typeof motions
      const side = act.side > 0 ? 'right' : 'left'
      const label = `${rig.name} ${side} ${kind}`
      const target = keyTip(side, kind)
      const seconds = START + act.duration + 1
      const still = run(traits, quietInput, seconds).channels
      const acted = run(traits, playing(act), seconds).channels
      const [from, until] = [act.phases[0], act.phases[0] + act.phases[1]]
      const playingTicks = acted.flatMap((_, i) => {
        const age = (i + 1) * BODY_TICK - START
        return age >= from && age < until ? [i] : []
      })
      expect(Math.min(...playingTicks.map((i) => {
        const at = tip(acted[i], side)
        return Math.hypot(at.x - target.x, at.y - target.y, at.z - target.z) / length
      })), label).toBeLessThan(0.05)
      // The fingertips touch the head through the motion, within 0.03 A of its surface at their nearest.
      expect(Math.min(...playingTicks.map((i) => {
        collision.prepare(acted[i])
        const at = tip(acted[i], side)
        return collision.distance(at.x, at.y, at.z) / length
      })), `${label} touch`).toBeLessThan(0.03)
      /** How deep, arm lengths, a palm sample from the wrist to the knuckles goes inside the body at worst. */
      const palmInside = (frames: Float32Array[]) => {
        let inside = 0
        for (const channels of frames) {
          collision.prepare(channels)
          skeleton.update(channels)
          const { hand } = skeleton.arm(side, channels)
          for (let k = 0; k <= 2; k++) {
            const along = arm.handLength * k / 4
            inside = Math.max(inside, -collision.distance(hand[9] - along * hand[1], hand[10] - along * hand[4], hand[11] - along * hand[7]))
          }
        }
        return inside / length
      }
      expect(palmInside(acted), `${label} palm inside the body`).toBeLessThanOrEqual(0)
      // Let go just after the hand arrives or halfway through the motion, standing live, while a free or a held look
      // 30 degrees to either side takes the gaze from the act's claim, the hand still comes off the head clear of it.
      for (const at of [0.1, act.phases[1] / 2]) {
        for (const look of ['free', 'sustained'] as const) {
          for (const yaw of [-30, 30]) {
            const releaseAt = START + from + at
            const script = (t: number): BodyPerformanceInput => {
              const input = idleInput(t)
              if (t < START)
                return input
              if (t < releaseAt)
                return { ...input, idle: act, gaze: { ...input.gaze, idleAct: true } }
              return { ...input, idle: { ...act, release: 0.4 }, gaze: { ...input.gaze, yaw: yaw * DEG, kind: look, saccadeSeq: 1 } }
            }
            expect(palmInside(run(traits, script, releaseAt + 3).channels), `${label} let go ${at.toFixed(2)} s into the motion, ${look} look ${yaw}`).toBeLessThanOrEqual(0)
          }
        }
      }
      // A reaction's short glance taken with the let-go still moves the eyes while the head waits for the hand: the gaze
      // line reaches it within its 0.5 s and the rendered eyes turn most of their 20 degrees toward it, and the hand comes
      // off clear.
      {
        const releaseAt = START + from + 0.1
        const performer = createBodyPerformer({ traits, seed: 5, layers: createPerformanceLayers({ traits, seed: 5 }) })
        const frames: Float32Array[] = []
        let reached = 0
        let eyes = 0
        for (let tick = 0; tick * BODY_TICK < releaseAt + 3; tick++) {
          const t = tick * BODY_TICK
          const input = idleInput(t)
          const glancing = t >= releaseAt && t < releaseAt + 0.5
          const frame = performer.step(t < START
            ? input
            : t < releaseAt
              ? { ...input, idle: act, gaze: { ...input.gaze, idleAct: true } }
              : { ...input, idle: { ...act, release: 0.4 }, gaze: { ...input.gaze, yaw: glancing ? -30 * DEG : 0, saccadeSeq: glancing ? 1 : 2 } })
          frames.push(frame.channels.slice())
          if (glancing) {
            reached = Math.min(reached, frame.gaze.yaw / DEG)
            eyes = Math.min(eyes, frame.eyes.yaw / DEG)
          }
        }
        expect(reached, `${label} glance`).toBeLessThan(-25)
        expect(eyes, `${label} glance eyes`).toBeLessThan(-15)
        expect(palmInside(frames), `${label} glance palm inside the body`).toBeLessThanOrEqual(0)
      }
      for (const name of motions[kind]) {
        const channel = c(`${side}${name}`)
        const values = playingTicks.map(i => (acted[i][channel] - still[i][channel]) / DEG)
        const mean = values.reduce((total, value) => total + value, 0) / values.length
        expect(swings(values.map(value => value - mean), 2), `${label} ${name}`).toBeGreaterThanOrEqual(2)
      }
    }
  })

  it('holds her head straight ahead through a face act while her free gaze looks away (self-touch)', () => {
    const act = entry('cheek-scratch')
    const glance = act.glances[0]
    /**
     * The head's turn and pitch on the neck through the scratch, degrees, with the free gaze at `yaw` and at `pitch` for
     * the act's first 0.3 s (level after), and with Natural's claim or not.
     */
    const head = (yaw: number, pitch: number, claim: boolean) => {
      const performer = createBodyPerformer({ traits: chisaTraits, seed: 5, layers: createPerformanceLayers({ traits: chisaTraits, seed: 5 }) })
      const turns: number[] = []
      for (let tick = 0; tick < (START + act.duration) / BODY_TICK; tick++) {
        const t = tick * BODY_TICK
        const input = playing(act)(t)
        const age = t - START
        const gaze = { ...input.gaze, yaw: yaw * DEG, pitch: (age < 0.3 ? pitch : 0) * DEG, kind: 'free' as const, idleAct: claim && age >= glance.at && age < glance.at + glance.hold }
        const frame = performer.step({ ...input, gaze })
        if (age >= act.phases[0] && age < act.phases[0] + act.phases[1])
          turns.push((frame.channels[c('neckYaw')] + frame.channels[c('headYaw')]) / DEG, (frame.channels[c('neckPitch')] + frame.channels[c('headPitch')]) / DEG)
      }
      return turns
    }
    const ahead = head(0, 0, true)
    const apart = (a: number[], b: number[]) => Math.max(...a.map((value, i) => Math.abs(value - b[i])))
    // Without the claim the free gaze turns her head well away; with it the head stays where the key was solved, also
    // when the act starts while she looks down.
    expect(apart(head(-30, 0, false), ahead)).toBeGreaterThan(10)
    expect(apart(head(-30, 0, true), ahead)).toBeLessThan(2)
    expect(apart(head(0, 15, true), ahead)).toBeLessThan(2)
    expect(apart(head(0, -15, true), ahead)).toBeLessThan(2)
  })

  it('plays no self-touch act a rig cannot reach: the eye rub on a rig without eye bones', () => {
    const { traits } = fixtureRigs[0]
    expect(createBodyPerformer({ traits, seed: 5 }).step(quietInput(0)).capabilities.selfTouch['eye-rub']).toBe(false)
    const act = entry('eye-rub')
    const seconds = START + act.duration
    const still = run(traits, quietInput, seconds).channels
    const acted = run(traits, playing(act), seconds).channels
    expect(Math.max(...acted.map((tick, i) => Math.max(...BODY_CHANNELS.map((_, channel) => Math.abs(tick[channel] - still[i][channel])))))).toBe(0)
  })

  it('plays no tap, drum or nape scratch on a hand that lacks finger bones, whose joints those acts play in (self-touch)', () => {
    const partial = { ...chisaTraits, arms: { left: { ...chisaTraits.arms.left, fingers: 'partial' }, right: { ...chisaTraits.arms.right, fingers: 'partial' } } } as const
    const { selfTouch } = createBodyPerformer({ traits: partial, seed: 5 }).step(quietInput(0)).capabilities
    expect(selfTouch).toEqual({ 'eye-rub': true, 'cheek-scratch': true, 'lip-tap': false, 'thigh-drum': false, 'nape-scratch': false, 'head-rub': true })
  })

  /** Each hands-together kind's phase at its key, and the channel its motion swings there (none for a held key). */
  const togetherPlay = { 'hand-rub': [1, 'Elbow'], 'hand-wring': [1, 'Pron'], 'thumb-twiddle': [1, 'Thumb0'], 'clap': [2, null], 'push-stretch': [1, null], 'clasp-hold': [1, null] } as const

  it.each(fixtureRigs)('brings $name\'s hands together at their two-hand key and rubs, wrings, twiddles, claps or pushes them there, palms together and clear of the body (hands together)', (rig) => {
    const { traits } = rig
    const rest = createBodyPerformer({ traits, seed: 5 }).restChannels()
    const skeleton = new BodySkeleton(traits)
    const collision = new BodyCollision(traits, rest)
    const arm = traits.arms.right
    const length = Math.hypot(arm.upperArm.x, arm.upperArm.y, arm.upperArm.z) + Math.hypot(arm.forearm.x, arm.forearm.y, arm.forearm.z)
    /** Each hand's palm from the wrist to the knuckles, four samples. */
    const palms = (channels: Float32Array) => {
      skeleton.update(channels)
      return (['left', 'right'] as const).map((side) => {
        const { hand } = skeleton.arm(side, channels)
        const along = traits.arms[side].handLength / 4
        return [0, 1, 2, 3].map(k => [hand[9] - k * along * hand[1], hand[10] - k * along * hand[4], hand[11] - k * along * hand[7]])
      })
    }
    /** The nearest the two palms come, arm lengths. */
    const gap = (channels: Float32Array) => {
      const [left, right] = palms(channels)
      return Math.min(...left.flatMap(p => right.map(q => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2])))) / length
    }
    /** How deep, arm lengths, a palm sample goes inside the body at worst. */
    const inside = (frames: Float32Array[]) => Math.max(0, ...frames.flatMap((channels) => {
      collision.prepare(channels)
      return palms(channels).flat().map(p => -collision.distance(p[0], p[1], p[2]) / length)
    }))
    /** The palms' gap with both arms at `form`'s key. */
    const keyGap = (form: typeof HANDS_KEYS[keyof typeof HANDS_KEYS]) => {
      const keyed = rest.slice()
      for (const side of ['left', 'right'] as const) {
        const pose = Float64Array.from(rest.subarray(ARM_START[side], ARM_START[side] + 26))
        writeArmFormHand(form, side, pose)
        expect(new BodyReach(traits, rest).armForm(side, form, pose), `${rig.name} ${form} ${side}`).toBe(true)
        keyed.set(pose, ARM_START[side])
      }
      return gap(keyed)
    }
    for (const act of together) {
      const kind = act.kind as keyof typeof togetherPlay
      const [phase, motion] = togetherPlay[kind]
      const label = `${rig.name} ${kind}`
      const atKey = keyGap(HANDS_KEYS[kind])
      const seconds = START + act.duration + 3
      const still = run(traits, quietInput, seconds)
      const acted = run(traits, playing(act), seconds)
      const diff = (tick: number, channel: number) => (acted.channels[tick][channel] - still.channels[tick][channel]) / DEG
      let second = 0
      for (let tick = 2; tick < acted.channels.length; tick++) {
        for (let channel = 3; channel < BODY_CHANNELS.length; channel++)
          second = Math.max(second, Math.abs(diff(tick, channel) - 2 * diff(tick - 1, channel) + diff(tick - 2, channel)))
      }
      expect(second, label).toBeLessThan(0.25)
      expect(acted.penetration, label).toBeLessThan(1e-5)
      expect(acted.collisions, label).toBe(0)
      expect(acted.corrector, label).toEqual({ capHits: 0, guardScans: 0 })
      const last = acted.channels.length - 1
      expect(Math.max(...BODY_CHANNELS.map((_, channel) => channel < 3 ? 0 : Math.abs(diff(last, channel)))), label).toBeLessThan(0.5)
      // At the key the palms stay within 0.025 A of its spacing, and no palm goes inside the body.
      const from = act.phases.slice(0, phase).reduce((total, seconds) => total + seconds, 0)
      const until = from + act.phases[phase]
      const playingTicks = acted.channels.flatMap((_, i) => {
        const age = (i + 1) * BODY_TICK - START
        return age >= from && age < until ? [i] : []
      })
      for (const i of playingTicks)
        expect(Math.abs(gap(acted.channels[i]) - atKey), `${label} palms apart at ${((i + 1) * BODY_TICK).toFixed(2)} s`).toBeLessThan(0.025)
      expect(inside(acted.channels), `${label} palm inside the body`).toBe(0)
      // The clap's hands are apart until the beat (the end of its second phase), where they meet palm to palm.
      if (kind === 'clap') {
        expect(gap(acted.channels[Math.round((START + act.phases[0]) / BODY_TICK) - 1]) - atKey, label).toBeGreaterThan(0.05)
        const beat = acted.channels[Math.round((START + act.phases[0] + act.phases[1]) / BODY_TICK) - 1]
        expect(Math.abs(gap(beat) - atKey), `${label} at the beat`).toBeLessThan(0.025)
        skeleton.update(beat)
        const [left, right] = (['left', 'right'] as const).map((side) => {
          const { hand } = skeleton.arm(side, beat)
          return [hand[0], hand[3], hand[6]]
        })
        // The hand frame's first column points out of the right palm and into the left, so facing palms align them.
        expect(left[0] * right[0] + left[1] * right[1] + left[2] * right[2], `${label} palms facing`).toBeGreaterThan(Math.cos(20 * DEG))
      }
      // The push's fingertips cross each other's, interlaced, through the hold.
      if (kind === 'push-stretch') {
        for (const i of playingTicks) {
          skeleton.update(acted.channels[i])
          const [left, right] = (['left', 'right'] as const).map((side) => {
            const { hand } = skeleton.arm(side, acted.channels[i])
            return (hand[9] - traits.arms[side].handLength * hand[1]) / traits.arms[side].handLength
          })
          expect(right - left, `${label} fingertips crossed at ${((i + 1) * BODY_TICK).toFixed(2)} s`).toBeGreaterThan(0.3)
        }
      }
      // Both arms play the motion.
      for (const side of ['left', 'right'] as const) {
        if (!motion)
          break
        const channel = c(`${side}${motion}`)
        const values = playingTicks.map(i => diff(i, channel))
        const mean = values.reduce((total, value) => total + value, 0) / values.length
        expect(swings(values.map(value => value - mean), 2), `${label} ${side}`).toBeGreaterThanOrEqual(2)
      }
      // Let go every 0.2 s, the hands part eased and clear of the body.
      for (let at = 0.1; at < act.duration; at += 0.2) {
        const gone = run(traits, playing(act, START + at), START + at + 2)
        let rough = 0
        for (let tick = 2; tick < gone.channels.length; tick++) {
          for (let channel = 3; channel < BODY_CHANNELS.length; channel++) {
            const d = (k: number) => (gone.channels[k][channel] - still.channels[k][channel]) / DEG
            rough = Math.max(rough, Math.abs(d(tick) - 2 * d(tick - 1) + d(tick - 2)))
          }
        }
        expect(rough, `${label} let go ${at.toFixed(1)} s in`).toBeLessThan(0.25)
        expect(gone.penetration, `${label} let go ${at.toFixed(1)} s in`).toBeLessThan(1e-5)
        expect(inside(gone.channels), `${label} let go ${at.toFixed(1)} s in, palm inside the body`).toBe(0)
      }
    }
  })

  it('brings a hands-together act\'s arms home over its last phase, or over its own release when let go early (hands together)', () => {
    const traits = fixtureRigs.find(rig => rig.name === 'ellen')!.traits
    // The push stretch's way home (1.4 s) is longer than its own release (1 s).
    const act = scripted('push-stretch', 0, [1.3, 1.5, 1.4])
    /** Seconds from `from` until neither arm carries a gesture layer's weight. */
    const freed = (releaseAt: number | undefined, from: number) => {
      const performer = createBodyPerformer({ traits, seed: 5, layers: createPerformanceLayers({ traits, seed: 5 }) })
      const script = playing(act, releaseAt)
      for (let tick = 0; tick * BODY_TICK < from + 3; tick++) {
        const { activation } = performer.step(script(tick * BODY_TICK)).diagnostics.gesture
        if (tick * BODY_TICK > from && activation.left === 0 && activation.right === 0)
          return tick * BODY_TICK - from
      }
      return Infinity
    }
    // Each is its time home, then the weight's exit: played out, 1.74 s from the last phase's start (1.34 s when the
    // hold kept the early time); let go during the hold, 1.34 s from the release (1.74 s over the way home), after
    // which a speech gesture can take either arm.
    expect(freed(undefined, START + 2.8), 'played out').toBeGreaterThan(1.6)
    expect(freed(START + 2, START + 2), 'let go').toBeLessThan(1.5)
  })

  it('plays no hands-together act on a rig that cannot clasp, and no twiddle without the thumbs\' bones (hands together)', () => {
    // The named test rigs have no leg joints, so no clasp height (6.3).
    expect(createBodyPerformer({ traits: chisaTraits, seed: 5 }).step(quietInput(0)).capabilities.hands).toEqual({ 'hand-rub': false, 'hand-wring': false, 'thumb-twiddle': false, 'clap': true, 'push-stretch': true, 'clasp-hold': false, 'hands-on-hips': false, 'hands-behind': false })
    const act = together[0]
    const seconds = START + act.duration
    const still = run(chisaTraits, quietInput, seconds).channels
    const acted = run(chisaTraits, playing(act), seconds).channels
    expect(Math.max(...acted.map((tick, i) => Math.max(...BODY_CHANNELS.map((_, channel) => Math.abs(tick[channel] - still[i][channel])))))).toBe(0)
    const { traits } = fixtureRigs[0]
    const partial = { ...traits, arms: { left: { ...traits.arms.left, fingers: 'partial' }, right: { ...traits.arms.right, fingers: 'partial' } } } as const
    expect(createBodyPerformer({ traits: partial, seed: 5 }).step(quietInput(0)).capabilities.hands).toEqual({ 'hand-rub': true, 'hand-wring': true, 'thumb-twiddle': false, 'clap': true, 'push-stretch': true, 'clasp-hold': true, 'hands-on-hips': true, 'hands-behind': true })
  })

  it('gives a group a clip owns up, as every act does', () => {
    const act = entry('side-bend')
    const seconds = START + act.duration
    const own = (input: BodyPerformanceInput): BodyPerformanceInput => ({ ...input, owned: { ...input.owned, rightArm: 1 } })
    const still = run(chisaTraits, t => own(quietInput(t)), seconds).channels
    const owned = run(chisaTraits, t => own(playing(act)(t)), seconds).channels
    const flex = Math.max(...owned.map((tick, i) => Math.abs(tick[c('rightFlex')] - still[i][c('rightFlex')]) / DEG))
    // The act writes nothing to the owned arm; under 1 deg is other layers answering its trunk bend (100 if not given up).
    expect(flex).toBeLessThan(2)
  })

  it('keeps the look while Natural\'s claim outlasts the phase by its saccade', () => {
    const act = entry('look-up')
    const [glance] = act.glances
    const performer = createBodyPerformer({ traits: chisaTraits, seed: 5, layers: createPerformanceLayers({ traits: chisaTraits, seed: 5 }) })
    const end = glance.at + glance.hold
    let pitch = 0
    for (let tick = 0; tick < (START + end + 0.04) / BODY_TICK; tick++) {
      const t = tick * BODY_TICK
      const input = playing(act)(t)
      const frame = performer.step({ ...input, gaze: { ...input.gaze, idleAct: t - START >= glance.at && t - START < end + 0.05 } })
      pitch = frame.gaze.pitch / DEG
    }
    expect(pitch).toBeLessThan(-25)
  })

  it('plays from Natural\'s start, so an act it first sees a tick late ends when Natural ends it', () => {
    const act = entry('neck-stretch', 0)
    const lag = 2 * BODY_TICK
    const onTime = perform(act)
    const late = perform({ ...act, start: START - lag })
    const deg = (t: (typeof onTime)[number]) => sum(t.deg, 'neckRoll', 'headRoll')
    for (const age of [0.5, 1.5, act.duration - 0.3]) {
      const index = Math.round(age / BODY_TICK) + Math.round(START / BODY_TICK) - 1
      expect(deg(late[index]), `${age} s`).toBeCloseTo(deg(onTime[index + 2]), 3)
    }
  })
})

describe('the hands on the hips and behind the back', () => {
  it.each(fixtureRigs)('rests $name\'s hand on her hip, the palm on the pelvis, the fingers forward and down, the elbow out (hip)', (rig) => {
    const { traits } = rig
    const rest = createBodyPerformer({ traits, seed: 5 }).restChannels()
    const reach = new BodyReach(traits, rest)
    const skeleton = new BodySkeleton(traits)
    const collision = new BodyCollision(traits, rest)
    const legs = traits.legs!
    const hips = { x: (legs.left.hip.x + legs.right.hip.x) / 2, y: (legs.left.hip.y + legs.right.hip.y) / 2, z: (legs.left.hip.z + legs.right.hip.z) / 2 }
    // ANSUR II's women: iliocristale height 99.57 cm, trochanterion 84.54, lateral malleolus 6.27.
    const crest = hips.y + (99.57 - 84.54) / (84.54 - 6.27) * traits.legLength
    for (const side of ['left', 'right'] as const) {
      const label = `${rig.name} ${side}`
      const sigma = side === 'left' ? 1 : -1
      const arm = traits.arms[side]
      const length = Math.hypot(arm.upperArm.x, arm.upperArm.y, arm.upperArm.z) + Math.hypot(arm.forearm.x, arm.forearm.y, arm.forearm.z)
      const pose = Float64Array.from(rest.subarray(ARM_START[side], ARM_START[side] + 26))
      expect(reach.armForm(side, 'hip', pose), label).toBe(true)
      const channels = rest.slice()
      channels.set(pose, ARM_START[side])
      skeleton.update(channels)
      const { hand } = skeleton.arm(side, channels)
      // The hand frame's -y points along the hand and its -sigma x out of the palm.
      const fingers = { x: -hand[1], y: -hand[4], z: -hand[7] }
      const normal = { x: -sigma * hand[0], y: -sigma * hand[3], z: -sigma * hand[6] }
      const palm = { x: hand[9] + arm.handLength / 2 * fingers.x, y: hand[10] + arm.handLength / 2 * fingers.y, z: hand[11] + arm.handLength / 2 * fingers.z }
      // On her own side of the pelvis, between the hip joints and the crest, on the body's surface and not inside it.
      expect(sigma * (palm.x - hips.x), label).toBeGreaterThan(0)
      expect(palm.y, label).toBeGreaterThan(hips.y)
      expect(palm.y, label).toBeLessThan(crest)
      const gap = collision.distance(palm.x, palm.y, palm.z) / length
      expect(gap, label).toBeGreaterThanOrEqual(0)
      expect(gap, label).toBeLessThan(0.05)
      const toward = { x: hips.x - palm.x, y: hips.y - palm.y, z: hips.z - palm.z }
      expect((normal.x * toward.x + normal.y * toward.y + normal.z * toward.z) / Math.hypot(toward.x, toward.y, toward.z), label).toBeGreaterThan(0.5)
      expect(fingers.z, label).toBeGreaterThan(0)
      expect(fingers.y, label).toBeLessThan(0)
      expect(pose[3] / DEG, label).toBeGreaterThan(25)
      expect(pose[3] / DEG, label).toBeLessThan(70)
      for (let j = 2; j <= 8; j++) {
        const [min, max] = JOINT_LIMITS[ARM_START[side] + j]
        expect(Math.min(pose[j] - min, max - pose[j]) / DEG, `${label} ${BODY_CHANNELS[ARM_START[side] + j]}`).toBeGreaterThanOrEqual(2)
      }
    }
  })

  it.each(fixtureRigs)('puts $name\'s hands on her hips, both or the lead one, holds them still and lets go smoothly at any time (hands on hips)', (rig) => {
    const { traits } = rig
    for (const act of onHips) {
      const label = `${rig.name} variant ${act.variant}`
      const seconds = START + act.duration + 3
      const still = run(traits, quietInput, seconds)
      const acted = run(traits, playing(act), seconds)
      const diff = (tick: number, channel: number) => (acted.channels[tick][channel] - still.channels[tick][channel]) / DEG
      let second = 0
      for (let tick = 2; tick < acted.channels.length; tick++) {
        for (let channel = 3; channel < BODY_CHANNELS.length; channel++)
          second = Math.max(second, Math.abs(diff(tick, channel) - 2 * diff(tick - 1, channel) + diff(tick - 2, channel)))
      }
      expect(second, label).toBeLessThan(0.25)
      expect(acted.penetration, label).toBeLessThan(1e-5)
      expect(acted.collisions, label).toBe(0)
      expect(acted.corrector, label).toEqual({ capHits: 0, guardScans: 0 })
      const last = acted.channels.length - 1
      expect(Math.max(...BODY_CHANNELS.map((_, channel) => channel < 3 ? 0 : Math.abs(diff(last, channel)))), label).toBeLessThan(0.5)
      // Mid-hold the lead arm (side -1 is her left) is out at the key; the other is too for both hands, and hangs for one.
      const mid = Math.round((START + act.phases[0] + act.phases[1] / 2) / BODY_TICK) - 1
      const lead = act.side === -1 ? 'left' : 'right'
      const other = lead === 'left' ? 'right' : 'left'
      expect(diff(mid, c(`${lead}Abduct`)), label).toBeGreaterThan(15)
      expect(diff(mid, c(`${lead}Elbow`)), label).toBeGreaterThan(40)
      if (act.variant === 0)
        expect(diff(mid, c(`${other}Elbow`)), label).toBeGreaterThan(40)
      else
        expect(Math.abs(diff(mid, c(`${other}Elbow`))), label).toBeLessThan(5)
      for (let at = 0.1; at < act.duration; at += 0.5) {
        const gone = run(traits, playing(act, START + at), START + at + 2)
        let rough = 0
        for (let tick = 2; tick < gone.channels.length; tick++) {
          for (let channel = 3; channel < BODY_CHANNELS.length; channel++) {
            const d = (k: number) => (gone.channels[k][channel] - still.channels[k][channel]) / DEG
            rough = Math.max(rough, Math.abs(d(tick) - 2 * d(tick - 1) + d(tick - 2)))
          }
        }
        expect(rough, `${label} let go ${at.toFixed(1)} s in`).toBeLessThan(0.25)
        expect(gone.penetration, `${label} let go ${at.toFixed(1)} s in`).toBeLessThan(1e-5)
        expect(gone.collisions, `${label} let go ${at.toFixed(1)} s in`).toBe(0)
        expect(Math.abs(gone.channels.at(-1)![c(`${lead}Elbow`)] - still.channels[gone.channels.length - 1][c(`${lead}Elbow`)]) / DEG, `${label} let go ${at.toFixed(1)} s in, home`).toBeLessThan(1)
      }
    }
  })

  it.each(fixtureRigs)('keeps $name\'s palms on her hips through a long hold while she breathes and sways, after a while idle, standing square (hands on hips)', (rig) => {
    const { traits } = rig
    const rest = createBodyPerformer({ traits, seed: 5 }).restChannels()
    const skeleton = new BodySkeleton(traits)
    const collision = new BodyCollision(traits, rest)
    // Half a minute of idle first; the arm generator redraws its hanging pose (at about 67 s for this seed) mid-hold.
    const from = 30
    const act = { ...scripted('hands-on-hips', 0, [1, 49, 1]), start: from }
    const played = run(traits, t => t < from ? idleInput(t) : { ...idleInput(t), idle: act }, from + 50)
    const gaps: number[] = []
    for (let i = Math.round((from + 1.5) / BODY_TICK); i < Math.round((from + 49.5) / BODY_TICK); i += 6) {
      skeleton.update(played.channels[i])
      collision.prepare(played.channels[i])
      for (const side of ['left', 'right'] as const) {
        const arm = traits.arms[side]
        const { hand } = skeleton.arm(side, played.channels[i])
        const half = arm.handLength / 2
        const length = Math.hypot(arm.upperArm.x, arm.upperArm.y, arm.upperArm.z) + Math.hypot(arm.forearm.x, arm.forearm.y, arm.forearm.z)
        gaps.push(collision.distance(hand[9] - half * hand[1], hand[10] - half * hand[4], hand[11] - half * hand[7]) / length)
      }
    }
    // The palm's middle, arm lengths from the body's proxies; the arm's idle noise and the trunk's sway still move it.
    // With the key's offsets from the rest arm it went 0.082 to 0.117 off, and with weight shifts 0.070 to 0.091.
    expect(Math.min(...gaps), rig.name).toBeGreaterThan(-0.015)
    expect(Math.max(...gaps), rig.name).toBeLessThan(0.08)
  })

  /** Each hand's samples from the wrist to the fingertip, four, and the arm's length. */
  const handSamples = (traits: BodyRigTraits, skeleton: BodySkeleton, channels: Float32Array, side: 'left' | 'right') => {
    const arm = traits.arms[side]
    const { hand } = skeleton.arm(side, channels)
    const along = arm.handLength / 3
    return [0, 1, 2, 3].map(k => [hand[9] - k * along * hand[1], hand[10] - k * along * hand[4], hand[11] - k * along * hand[7]] as const)
  }

  it.each(fixtureRigs)('holds $name\'s hands behind her back, low, the elbows bent back, clear of the body (back hold)', (rig) => {
    const { traits } = rig
    const rest = createBodyPerformer({ traits, seed: 5 }).restChannels()
    const reach = new BodyReach(traits, rest)
    const skeleton = new BodySkeleton(traits)
    const collision = new BodyCollision(traits, rest)
    const channels = rest.slice()
    for (const side of ['left', 'right'] as const) {
      const pose = Float64Array.from(rest.subarray(ARM_START[side], ARM_START[side] + 26))
      expect(reach.armForm(side, 'back-hold', pose), `${rig.name} ${side}`).toBe(true)
      expect(pose[2] / DEG, `${rig.name} ${side} flex`).toBeLessThan(-15)
      for (let j = 2; j <= 8; j++) {
        const [min, max] = JOINT_LIMITS[ARM_START[side] + j]
        expect(Math.min(pose[j] - min, max - pose[j]) / DEG, `${rig.name} ${side} ${BODY_CHANNELS[ARM_START[side] + j]}`).toBeGreaterThanOrEqual(2)
      }
      channels.set(pose, ARM_START[side])
    }
    skeleton.update(channels)
    collision.prepare(channels)
    for (const side of ['left', 'right'] as const) {
      const arm = traits.arms[side]
      const length = Math.hypot(arm.upperArm.x, arm.upperArm.y, arm.upperArm.z) + Math.hypot(arm.forearm.x, arm.forearm.y, arm.forearm.z)
      const samples = handSamples(traits, skeleton, channels, side)
      // Behind her hips, near the midline, and clear of the body.
      expect(samples[0][2], `${rig.name} ${side}`).toBeLessThan(traits.hips.z)
      expect(Math.abs(samples[0][0] - traits.hips.x) / length, `${rig.name} ${side}`).toBeLessThan(0.1)
      for (const [x, y, z] of samples)
        expect(collision.distance(x, y, z) / length, `${rig.name} ${side}`).toBeGreaterThanOrEqual(0)
    }
    // The right hand lies behind the left, as the clasp's lies over it.
    expect(skeleton.arm('right', channels).hand[11], rig.name).toBeLessThan(skeleton.arm('left', channels).hand[11])
  })

  it.each(fixtureRigs)('puts $name\'s hands behind her back, holds them and lets go smoothly at any time (hands behind)', (rig) => {
    const { traits } = rig
    const act = behind
    const seconds = START + act.duration + 3
    const still = run(traits, quietInput, seconds)
    const acted = run(traits, playing(act), seconds)
    const diff = (tick: number, channel: number) => (acted.channels[tick][channel] - still.channels[tick][channel]) / DEG
    let second = 0
    for (let tick = 2; tick < acted.channels.length; tick++) {
      for (let channel = 3; channel < BODY_CHANNELS.length; channel++)
        second = Math.max(second, Math.abs(diff(tick, channel) - 2 * diff(tick - 1, channel) + diff(tick - 2, channel)))
    }
    expect(second, rig.name).toBeLessThan(0.25)
    expect(acted.penetration, rig.name).toBeLessThan(1e-5)
    expect(acted.collisions, rig.name).toBe(0)
    expect(acted.corrector, rig.name).toEqual({ capHits: 0, guardScans: 0 })
    const last = acted.channels.length - 1
    expect(Math.max(...BODY_CHANNELS.map((_, channel) => channel < 3 ? 0 : Math.abs(diff(last, channel)))), rig.name).toBeLessThan(0.5)
    const mid = Math.round((START + act.phases[0] + act.phases[1] + act.phases[2] / 2) / BODY_TICK) - 1
    for (const side of ['left', 'right'] as const) {
      expect(diff(mid, c(`${side}Flex`)), `${rig.name} ${side}`).toBeLessThan(-15)
      expect(diff(mid, c(`${side}Elbow`)), `${rig.name} ${side}`).toBeGreaterThan(40)
    }
    for (let at = 0.1; at < act.duration; at += 0.5) {
      const gone = run(traits, playing(act, START + at), START + at + 2.5)
      let rough = 0
      for (let tick = 2; tick < gone.channels.length; tick++) {
        for (let channel = 3; channel < BODY_CHANNELS.length; channel++) {
          const d = (k: number) => (gone.channels[k][channel] - still.channels[k][channel]) / DEG
          rough = Math.max(rough, Math.abs(d(tick) - 2 * d(tick - 1) + d(tick - 2)))
        }
      }
      expect(rough, `${rig.name} let go ${at.toFixed(1)} s in`).toBeLessThan(0.25)
      expect(gone.penetration, `${rig.name} let go ${at.toFixed(1)} s in`).toBeLessThan(1e-5)
      expect(gone.collisions, `${rig.name} let go ${at.toFixed(1)} s in`).toBe(0)
      expect(Math.abs(gone.channels.at(-1)![c('rightElbow')] - still.channels[gone.channels.length - 1][c('rightElbow')]) / DEG, `${rig.name} let go ${at.toFixed(1)} s in, home`).toBeLessThan(1)
    }
  })

  it.each(fixtureRigs)('keeps $name\'s hands behind her back and clear of it through a long hold while she breathes and sways, after a while idle (hands behind)', (rig) => {
    const { traits } = rig
    const rest = createBodyPerformer({ traits, seed: 5 }).restChannels()
    const skeleton = new BodySkeleton(traits)
    const collision = new BodyCollision(traits, rest)
    const from = 30
    const act = { ...scripted('hands-behind', 0, [0.8, 0.6, 49, 0.6, 0.8]), start: from }
    const played = run(traits, t => t < from ? idleInput(t) : { ...idleInput(t), idle: act }, from + 50)
    const gaps: number[] = []
    for (let i = Math.round((from + 1.5) / BODY_TICK); i < Math.round((from + 49.5) / BODY_TICK); i += 6) {
      skeleton.update(played.channels[i])
      collision.prepare(played.channels[i])
      for (const side of ['left', 'right'] as const) {
        const arm = traits.arms[side]
        const length = Math.hypot(arm.upperArm.x, arm.upperArm.y, arm.upperArm.z) + Math.hypot(arm.forearm.x, arm.forearm.y, arm.forearm.z)
        gaps.push(Math.min(...handSamples(traits, skeleton, played.channels[i], side).map(([x, y, z]) => collision.distance(x, y, z) / length)))
      }
    }
    // The hand's nearest sample, arm lengths from the body's proxies: 0.041 to 0.090 on the fixture rigs.
    expect(Math.min(...gaps), rig.name).toBeGreaterThan(0)
  })
})
