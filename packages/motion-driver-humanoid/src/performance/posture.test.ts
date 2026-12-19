import type { BodyPerformanceInput } from './contracts'

import { describe, expect, it } from 'vitest'

import { BodyArms } from './arms'
import { BodyBreath } from './breath'
import { BODY_CHANNELS, BODY_TICK, channelIndex, DEG, ONE_BONE_TRUNK_SHARE } from './channels'
import { createBodyPerformer } from './index'
import { channelTrace, fixtureRigs, idleInput, lagOf, peakSpeed, quietInput } from './performance.test-fixtures'
import { BodyPosture, drawDepth, STAND_FIT } from './posture'

const traits = fixtureRigs[0].traits
const c = channelIndex

describe('posture performance', () => {
  it('lets the idle head wander a few degrees, and holds it steadier on a sustained target', () => {
    const wander = (kind: 'free' | 'sustained') => {
      const performer = createBodyPerformer({ traits, seed: 1 })
      const trace = channelTrace(performer, 120, t => ({ ...idleInput(t), gaze: { ...idleInput(t).gaze, kind } }))
      const yaw = trace[c('neckYaw')].map((v, i) => (v + trace[c('headYaw')][i]) * 180 / Math.PI).slice(1200)
      const mean = yaw.reduce((s, v) => s + v, 0) / yaw.length
      return Math.sqrt(yaw.reduce((s, v) => s + (v - mean) ** 2, 0) / yaw.length)
    }
    const free = wander('free')
    expect(free).toBeGreaterThan(1.5)
    expect(free).toBeLessThan(6)
    expect(wander('sustained')).toBeLessThan(0.5 * free)
  })

  it('steadies the head against a weight shift: about 0.4 of the trunk roll and 0.5 of its yaw remain at the head', () => {
    const performer = createBodyPerformer({ traits, seed: 1 })
    const trace = channelTrace(performer, 6, t => ({ ...quietInput(t), posture: { amplitude: 0, shiftRate: 0, support: t < 0.5 ? 0 : 1 } }))
    const end = (name: Parameters<typeof c>[0]) => trace[c(name)].at(-1) ?? 0
    const trunkRoll = end('lowerRoll') + end('midRoll') + end('upperRoll')
    const trunkYaw = end('lowerYaw') + end('midYaw') + end('upperYaw')
    expect((trunkRoll + end('neckRoll') + end('headRoll')) / trunkRoll).toBeCloseTo(0.4, 1)
    expect((trunkYaw + end('neckYaw') + end('headYaw')) / trunkYaw).toBeCloseTo(0.5, 1)
  })

  it('steadies the head against breathing: about 0.4 of the trunk pitch remains at the head', () => {
    const performer = createBodyPerformer({ traits, seed: 1 })
    const trace = channelTrace(performer, 12, t => ({ ...quietInput(t), breath: { ...quietInput(t).breath, scale: 1 } }))
    const trunk = trace[c('lowerPitch')].map((v, i) => v + trace[c('midPitch')][i] + trace[c('upperPitch')][i])
    const head = trunk.map((v, i) => v + trace[c('neckPitch')][i] + trace[c('headPitch')][i])
    const range = (values: number[]) => Math.max(...values.slice(600)) - Math.min(...values.slice(600))
    expect(range(head) / range(trunk)).toBeGreaterThan(0.3)
    expect(range(head) / range(trunk)).toBeLessThan(0.5)
  })

  it('settles a head posture shift like a head on a relaxed neck, in 0.8 to 1.5 s with a light follow-through', () => {
    const performer = createBodyPerformer({ traits, seed: 1 })
    const trace = channelTrace(performer, 4, (t) => {
      const input = quietInput(t)
      return { ...input, head: { ...input.head, attitude: { yaw: 0, pitch: t < 0.5 ? 0 : 0.05, roll: 0 } } }
    })
    const head = trace[c('neckPitch')].map((v, i) => v + trace[c('headPitch')][i])
    const final = head.at(-1) ?? 0
    const settled = head.findLastIndex(v => Math.abs(v - final) > 0.02 * final) + 1
    const settleSeconds = (settled - 0.5 * 120) / 120
    expect(settleSeconds).toBeGreaterThanOrEqual(0.8)
    expect(settleSeconds).toBeLessThanOrEqual(1.5)
    const overshoot = (Math.max(...head) - final) / final
    expect(overshoot).toBeGreaterThan(0.02)
    expect(overshoot).toBeLessThan(0.1)
  })

  it('starts a head attitude turn in the neck and lets the head follow with its own response', () => {
    const performer = createBodyPerformer({ traits, seed: 1 })
    const trace = channelTrace(performer, 3, (t) => {
      const input = quietInput(t)
      return { ...input, head: { ...input.head, attitude: { yaw: 0, pitch: t < 0.5 ? 0 : 0.2, roll: 0 } } }
    })
    const neck = trace[c('neckPitch')]
    const head = trace[c('headPitch')]
    const halfway = (values: number[]) => values.findIndex(v => v >= 0.5 * (values.at(-1) ?? 0))
    expect(halfway(neck)).toBeLessThan(halfway(head))
    expect((neck.at(-1) ?? 0) / ((neck.at(-1) ?? 0) + (head.at(-1) ?? 0))).toBeCloseTo(0.35, 2)
  })

  it('moves the trunk\'s share of the head intent without a step when the gaze kind changes', () => {
    const share = { free: 1, sustained: 0.6 }
    for (const [from, to] of [['free', 'sustained'], ['sustained', 'free']] as const) {
      const performer = createBodyPerformer({ traits, seed: 1 })
      const trace = channelTrace(performer, 6, (t) => {
        const input = quietInput(t)
        return { ...input, head: { ...input.head, slow: { ...input.head.slow, yaw: 9 * DEG } }, gaze: { ...input.gaze, kind: t < 3 ? from : to } }
      })
      const trunk = trace[c('lowerYaw')].map((v, i) => v + trace[c('midYaw')][i] + trace[c('upperYaw')][i])
      const steps = trunk.slice(359).map((v, i, values) => i === 0 ? 0 : Math.abs(v - values[i - 1]))
      expect(Math.max(...steps.slice(0, 4)), `${from} to ${to} starts from rest`).toBeLessThan(0.01 * DEG)
      expect(Math.max(...steps), `${from} to ${to}`).toBeLessThan(0.05 * DEG)
      expect((trunk.at(-1) ?? 0) / trunk[359]).toBeCloseTo(share[to] / share[from], 2)
    }
  })

  it('moves the pelvis toward the foot named by support after anticipating and settling', () => {
    for (const support of [-1, 1]) {
      const performer = createBodyPerformer({ traits, seed: 1 })
      const trace = channelTrace(performer, 6, t => ({
        ...quietInput(t),
        posture: { amplitude: 0, shiftRate: 0, support: t < 0.5 ? 0 : support },
      }))[c('pelvisX')]
      const settled = trace.at(-1) ?? 0
      expect(settled * support).toBeLessThan(0)
      expect(trace.slice(60, 80).some(x => x * support > 0)).toBe(true)
      expect(Math.max(...trace.map(x => x / settled))).toBeGreaterThan(1)
      expect(Math.abs(trace[trace.length - 120] - settled)).toBeLessThan(Math.abs(settled) / 100)
    }
  })

  it('transfers weight from pelvis through successive torso links with positive lag', () => {
    const performer = createBodyPerformer({ traits, seed: 1 })
    const trace = channelTrace(performer, 5, t => ({
      ...quietInput(t),
      posture: { amplitude: 0, shiftRate: 0, support: t < 0.5 ? 0 : 0.8 },
    }))
    // The lower trunk rolls with the hips and the links above it roll back (`STAND_FIT.answer`), so each is read toward
    // where it settles.
    const toward = (values: number[]) => values.map(value => value * Math.sign(values.at(-1) ?? 0))
    const channels = [trace[c('pelvisX')], trace[c('lowerRoll')], trace[c('midRoll')], trace[c('upperRoll')]].map(toward)
    for (let i = 1; i < channels.length; i++) {
      expect(peakSpeed(channels[i])).toBeGreaterThan(peakSpeed(channels[i - 1]))
      expect(lagOf(channels[i - 1], channels[i])).toBeGreaterThan(0)
    }
  })

  it('moves each elbow after its upper arm when the weight shifts', () => {
    for (const support of [-1, 1]) {
      const performer = createBodyPerformer({ traits, seed: 1 })
      const trace = channelTrace(performer, 5, t => ({
        ...quietInput(t),
        posture: { amplitude: 0, shiftRate: 0, support: t < 0.5 ? 0 : support },
      }))
      for (const side of ['left', 'right'] as const)
        expect(peakSpeed(trace[c(`${side}Elbow`)]), `${side} support ${support}`).toBeGreaterThan(peakSpeed(trace[c(`${side}Abduct`)]))
    }
  })

  it('tilts the shoulders against the hips and lets the free arm bend and the stance arm hang after the weight arrives', () => {
    const even = 59
    for (const support of [-1, 1]) {
      const stance = support > 0 ? 'right' : 'left'
      const free = support > 0 ? 'left' : 'right'
      // Each shift also re-settles the arms by a few random degrees (`BodyArms`); the mean over seeds is the contrapposto.
      let bend = 0
      let lag = 0
      const seeds = [1, 2, 3, 4, 5, 6]
      for (const seed of seeds) {
        const performer = createBodyPerformer({ traits, seed })
        const trace = channelTrace(performer, 6, t => ({
          ...quietInput(t),
          posture: { amplitude: 0, shiftRate: 0, support: t < 0.5 ? 0 : support },
        }))
        const last = trace[0].length - 1
        const at = (channel: Parameters<typeof c>[0], k = last) => trace[c(channel)][k] / DEG
        // The lower trunk follows the hips part of the way and the links above it roll the shoulders back past level,
        // not as far as the hips roll; the clavicles add next to nothing (`STAND_FIT.answer`).
        const shoulders = at('lowerRoll') + at('midRoll') + at('upperRoll')
        expect(at('lowerRoll') * at('hipsRoll')).toBeGreaterThan(0)
        expect(shoulders * at('hipsRoll')).toBeLessThan(0)
        expect(Math.abs(shoulders)).toBeGreaterThan(0.5 * Math.abs(at('hipsRoll')))
        expect(Math.abs(shoulders)).toBeLessThan(Math.abs(at('hipsRoll')))
        expect(Math.abs(at(`${stance}ClavElev`) - at(`${free}ClavElev`))).toBeLessThan(0.5)
        bend += at(`${free}Elbow`) - at(`${stance}Elbow`) - (at(`${free}Elbow`, even) - at(`${stance}Elbow`, even))
        const half = (values: number[]) => {
          const moved = values.map(value => Math.abs(value - values[even]))
          return moved.findIndex(value => value >= moved[last] / 2) * BODY_TICK
        }
        lag += half(trace[c(`${free}Elbow`)]) - half(trace[c('pelvisX')])
      }
      // Crossed with the legs: the free side's elbow bends and the stance side's straightens, by over 10 degrees between
      // them, and the elbow gets there well after the pelvis.
      expect(bend / seeds.length).toBeGreaterThan(10)
      expect(lag / seeds.length).toBeGreaterThan(0.4)
    }
  })

  it('lifts the free heel as the weight leaves a foot, so the free knee bends forward of the stance knee', () => {
    for (const support of [-1, 1]) {
      const performer = createBodyPerformer({ traits, seed: 1 })
      const trace = channelTrace(performer, 6, t => ({
        ...quietInput(t),
        posture: { amplitude: 0, shiftRate: 0, support: t < 0.5 ? 0 : support },
      }))
      // Positive support stands her on the right foot, so the left heel rises; toe-down is a negative pitch.
      const free = support > 0 ? 'left' : 'right'
      const stance = support > 0 ? 'right' : 'left'
      const last = trace[0].length - 1
      expect(trace[c(`${free}FootPitch`)][last] / DEG).toBeLessThan(-4)
      expect(Math.abs(trace[c(`${stance}FootPitch`)][last]) / DEG).toBeLessThan(0.1)
      // Standing even, both soles stay flat.
      expect(Math.abs(trace[c(`${free}FootPitch`)][30]) / DEG).toBeLessThan(0.1)
    }
  })

  it('centres her weight while another writer carries her feet, and lifts the free heel about its ball once she stands', () => {
    // Library travel hands a planted heel back where it stands; a foot already toe-down about it sank its ball (#437).
    const performer = createBodyPerformer({ traits, seed: 1 })
    const trace = channelTrace(performer, 6, t => ({
      ...quietInput(t),
      posture: { amplitude: 0, shiftRate: 0, support: 1 },
      feetCarried: t < 3,
    }))
    const pitch = trace[c('leftFootPitch')].map(value => value / DEG)
    // On one leg from the start, the free heel never lifts while she is carried.
    expect(Math.min(...pitch.slice(0, 360))).toBeGreaterThan(-0.01)
    // Standing on her own, it rises, eased: no sixth of the full lift arrives in one frame.
    expect(pitch.at(-1)!).toBeLessThan(-4)
    expect(Math.max(...pitch.slice(360).map((value, i) => Math.abs(value - pitch[359 + i]!)))).toBeLessThan(1)
  })

  it('sets the free heel down in time of its own, so no pitch is left moving when the foot goes flat', () => {
    const performer = createBodyPerformer({ traits, seed: 1 })
    const trace = channelTrace(performer, 8, t => ({
      ...quietInput(t),
      posture: { amplitude: 0, shiftRate: 0, support: t < 4 ? 1 : -1 },
    }))
    // The left heel was up while she stood on the right foot; the swap sets it down.
    const pitch = trace[c('leftFootPitch')].map(value => -value / DEG)
    const from = pitch.findIndex((value, i) => i > 480 && value < 0.5)
    const flat = pitch.findIndex((value, i) => i > from && value < 0.01)
    // About ln(50) of the follower's 2 Hz: the heel's tail spans several frames instead of ending in one.
    expect((flat - from) / 120).toBeGreaterThan(0.2)
    // And it lands on flat, so the foot leaves its ball pivot instead of resting on it with a vanishing pitch.
    expect(Math.abs(trace[c('leftFootPitch')].at(-1) ?? 1)).toBe(0)
  })

  it('re-settles each hanging arm by a few degrees at a weight shift, and holds it between shifts', () => {
    const shifted = new BodyArms(traits, 3)
    const held = new BodyArms(traits, 3)
    const a = new Float64Array(BODY_CHANNELS.length)
    const b = new Float64Array(BODY_CHANNELS.length)
    const channels = ['leftElbow', 'leftPron', 'leftWflex', 'rightElbow', 'rightPron', 'rightWflex'] as const
    const difference = () => channels.map(channel => (a[c(channel)] - b[c(channel)]) / DEG)
    let settled: number[] = []
    for (let tick = 0; tick < 6 * 120; tick++) {
      a.fill(0)
      b.fill(0)
      // The weight goes over to one side from the second second on, which is the shift.
      const shoulder = tick < 120 ? 0 : Math.min(1, (tick - 120) / 120)
      shifted.generate(quietInput(tick / 120), a, shoulder, tick < 120 ? 0 : 1)
      held.generate(quietInput(tick / 120), b, shoulder, 0)
      if (tick === 119)
        expect(Math.max(...difference().map(Math.abs))).toBe(0)
      if (tick === 4 * 120)
        settled = difference()
    }
    expect(Math.max(...settled.map(Math.abs))).toBeGreaterThan(0.5)
    expect(Math.max(...settled.map(Math.abs))).toBeLessThanOrEqual(6)
    const later = difference()
    settled.forEach((value, k) => expect(Math.abs(later[k] - value)).toBeLessThan(Math.max(1, Math.abs(value) * 0.6)))
  })

  it('draws a stay\'s depth from one person\'s spread about the median stay, no deeper than over the ankle', () => {
    const { own, median } = STAND_FIT.offset
    expect(drawDepth(0.5)).toBe(own.p50)
    expect(drawDepth(0.25)).toBeCloseTo(own.p25, 9)
    expect(drawDepth(0)).toBe(own.p5)
    // The spread's upper end is past the ankle, where the depth stops.
    expect(own.p95 * median).toBeGreaterThan(1)
    expect(drawDepth(1) * median).toBeCloseTo(1, 9)
    for (let draw = 0.01; draw < 1; draw += 0.01)
      expect(drawDepth(draw)).toBeGreaterThanOrEqual(drawDepth(draw - 0.01))
  })

  it('schedules each shift to the other foot after a fitted leg, longer on the foot she favours, and the first to it after the shortest one', () => {
    const posture = new BodyPosture(traits, 3)
    const out = new Float64Array(BODY_CHANNELS.length)
    const shifts: { at: number, target: number }[] = []
    for (let tick = 0; tick < 2400 / BODY_TICK; tick++) {
      const before = posture.shifts
      out.fill(0)
      posture.step(idleInput(tick * BODY_TICK), out)
      if (posture.shifts !== before)
        shifts.push({ at: tick * BODY_TICK, target: posture.target })
    }
    expect(shifts[0].at).toBeCloseTo(STAND_FIT.leg.shortest, 1)
    expect(Math.sign(shifts[0].target)).toBe(posture.home)
    // Each shift takes her weight to the other foot.
    for (let k = 1; k < shifts.length; k++)
      expect(Math.sign(shifts[k].target)).toBe(-Math.sign(shifts[k - 1].target))
    const legs = shifts.slice(1).map((shift, k) => ({ home: Math.sign(shifts[k].target) === posture.home, seconds: shift.at - shifts[k].at - STAND_FIT.crossingSeconds }))
    expect(Math.min(...legs.map(leg => leg.seconds))).toBeGreaterThanOrEqual(STAND_FIT.leg.shortest - 2 * BODY_TICK)
    expect(Math.max(...legs.map(leg => leg.seconds))).toBeLessThanOrEqual(STAND_FIT.leg.longest + 2 * BODY_TICK)
    for (const side of ['home', 'off'] as const) {
      const sorted = legs.filter(leg => leg.home === (side === 'home')).map(leg => leg.seconds).sort((a, b) => a - b)
      const median = sorted[Math.floor(sorted.length / 2)]
      expect(median, side).toBeGreaterThan(0.8 * STAND_FIT.leg[side].median)
      expect(median, side).toBeLessThan(1.2 * STAND_FIT.leg[side].median)
    }
  })

  it('favours one foot or the other by the seed', () => {
    const homes = new Set(Array.from({ length: 16 }, (_, seed) => new BodyPosture(traits, seed).home))
    expect([...homes].sort()).toEqual([-1, 1])
  })

  it('parks the leg joints\' midpoint, not the hips bone, at the fitted offset, and keeps the standing leg\'s joint at its height', () => {
    // The leg joints sit under the hips bone, so the hips\' roll swings their midpoint toward the stance foot.
    const { legs } = traits
    if (!legs)
      throw new Error('the fixture rig has no leg joints')
    const hang = (traits.hips.y - (legs.left.hip.y + legs.right.hip.y) / 2) / traits.legLength
    expect(hang).toBeGreaterThan(0.03)
    const half = Math.abs(traits.feet.left.ankle.x - traits.feet.right.ankle.x) / (2 * traits.legLength)
    const settle = (rig: typeof traits) => {
      const trace = channelTrace(createBodyPerformer({ traits: rig, seed: 1 }), 12, t => ({ ...quietInput(t), posture: { amplitude: 0, shiftRate: 0, support: 1 } }))
      return { pelvis: trace[c('pelvisX')].at(-1) ?? 0, down: trace[c('pelvisY')].at(-1) ?? 0, roll: trace[c('hipsRoll')].at(-1) ?? 0 }
    }
    const jointed = settle(traits)
    expect(jointed.roll / DEG).toBeCloseTo(-STAND_FIT.answer.hipsRoll * STAND_FIT.offset.median, 3)
    // The midpoint: the pelvis and what the roll swings it on.
    expect(jointed.pelvis - hang * Math.sin(-jointed.roll)).toBeCloseTo(-STAND_FIT.offset.median * half, 5)
    // A rig without leg joints has only its hips bone to place.
    const unjointed = settle({ ...traits, legs: null })
    expect(unjointed.pelvis).toBeCloseTo(-STAND_FIT.offset.median * half, 5)
    // The roll turns about the standing leg's joint: the pelvis comes down by what the roll would lift that joint.
    const width = Math.abs(legs.left.hip.x - legs.right.hip.x) / (2 * traits.legLength)
    expect(width).toBeGreaterThan(0.05)
    expect(unjointed.down - jointed.down).toBeCloseTo(width * Math.sin(-jointed.roll), 5)
  })

  it('lets the trunk\'s answer to her weight go by the gait\'s weight, whatever the gait\'s mode', () => {
    // A finished turn reports idle while its weight still eases out, so the mode says nothing of how much stand is left.
    const settled = (rig: typeof traits, mode: 'idle' | 'walking', weight: number) => {
      const gait = { mode, walkForm: false, weight, support: 0, channels: new Float64Array(BODY_CHANNELS.length), ankles: null }
      const trace = channelTrace(createBodyPerformer({ traits: rig, seed: 1 }), 8, t => ({ ...quietInput(t), gait, posture: { amplitude: 0, shiftRate: 0, support: 1 } }))
      return (channel: Parameters<typeof c>[0]) => (trace[c(channel)].at(-1) ?? 0) / DEG
    }
    const trunk = ['lowerRoll', 'midRoll', 'upperRoll'] as const
    const standing = settled(traits, 'idle', 0)
    for (const channel of trunk)
      expect(Math.abs(standing(channel))).toBeGreaterThan(2)
    const half = settled(traits, 'idle', 0.5)
    for (const channel of trunk)
      expect(half(channel)).toBeCloseTo(standing(channel) / 2, 3)
    for (const mode of ['idle', 'walking'] as const) {
      const carried = settled(traits, mode, 1)
      for (const channel of trunk)
        expect(Math.abs(carried(channel))).toBeLessThan(0.01)
    }
    // A spine under the hips turns with the gait's hips then, so the head has no hip roll of the stand's to steady.
    const under = settled({ ...traits, spineParent: 'hips' }, 'walking', 1)
    expect(Math.abs(under('neckRoll'))).toBeLessThan(0.01)
    expect(Math.abs(under('headRoll'))).toBeLessThan(0.01)
  })

  it('lets the trunk\'s answer to the drift fore and aft go under the gait\'s weight, as the lean does', () => {
    // With the stand's amplitude at zero there is no drift and no lean: under a whole gait the trunk must take the same.
    // The pelvis channel is left to the performer, which hands it to the gait by the gait's weight.
    const pitch = (amplitude: number, weight: number) => {
      const posture = new BodyPosture(traits, 3)
      const gait = { mode: 'walking' as const, walkForm: false, weight, support: 0, channels: new Float64Array(BODY_CHANNELS.length), ankles: null }
      const out = new Float64Array(BODY_CHANNELS.length)
      const fore: number[] = []
      for (let tick = 0; tick < 30 / BODY_TICK; tick++) {
        out.fill(0)
        const input = idleInput(tick * BODY_TICK)
        posture.step({ ...input, gait, posture: { ...input.posture, amplitude } }, out)
        fore.push(out[c('lowerPitch')])
      }
      return fore
    }
    const drifting = pitch(1, 0)
    const still = pitch(0, 0)
    expect(Math.max(...drifting.map((value, i) => Math.abs(value - still[i])))).toBeGreaterThan(0.001)
    expect(pitch(1, 1)).toEqual(pitch(0, 1))
  })

  it('rolls the lower trunk against the world by the fitted answer, whichever bone it hangs from', () => {
    const settled = (rig: typeof traits, lowerBody = 0, upperBody = 0) => {
      const trace = channelTrace(createBodyPerformer({ traits: rig, seed: 1 }), 12, (t) => {
        const quiet = quietInput(t)
        return { ...quiet, owned: { ...quiet.owned, lowerBody, upperBody }, posture: { amplitude: 0, shiftRate: 0, support: 1 } }
      })
      return (channel: Parameters<typeof c>[0]) => (trace[c(channel)].at(-1) ?? 0) / DEG
    }
    const world = -STAND_FIT.answer.lowerRoll * STAND_FIT.offset.median
    // Under the root the channel is the world's roll; under the hips it is what their roll leaves of it.
    expect(settled(traits)('lowerRoll')).toBeCloseTo(world, 3)
    const under = settled({ ...traits, spineParent: 'hips' })
    expect(under('hipsRoll') + under('lowerRoll')).toBeCloseTo(world, 3)
    expect(Math.sign(under('hipsRoll') + under('lowerRoll') + under('midRoll') + under('upperRoll'))).toBe(-Math.sign(under('hipsRoll')))
    // A spine of one bone takes 0.8 of the trunk's channels, and its inherited roll is still cancelled whole.
    const one = settled({ ...traits, spineParent: 'hips', spineChain: [traits.spineChain[0]] })
    expect(one('hipsRoll') + one('lowerRoll')).toBeCloseTo(ONE_BONE_TRUNK_SHARE * world, 3)
    // A clip that owns the lower body leaves the hips none of the stand's roll, so the spine inherits none to cancel.
    expect(settled({ ...traits, spineParent: 'hips' }, 1)('lowerRoll')).toBeCloseTo(world, 3)
    // A clip half way in on both leaves the hips and the trunk the same half, so the whole roll is still cancelled.
    const fading = settled({ ...traits, spineParent: 'hips' }, 0.5, 0.5)
    expect(fading('hipsRoll') + fading('lowerRoll')).toBeCloseTo(world, 3)
  })

  it('rolls the hips with the lateral sway between weight transfers', () => {
    const performer = createBodyPerformer({ traits, seed: 1 })
    const trace = channelTrace(performer, 60, t => ({ ...quietInput(t), posture: { amplitude: 1, shiftRate: 0, support: 0 } }))
    const pelvis = trace[c('pelvisX')]
    const roll = trace[c('hipsRoll')]
    expect(Math.max(...roll) - Math.min(...roll)).toBeGreaterThan(0.1 * Math.PI / 180)
    // Pelvis toward +X (the left foot) loads the left leg, so the free right hip drops: positive roll.
    expect(lagOf(pelvis, roll)).toBeGreaterThan(0)
  })

  it('leans the lower trunk fore and aft without a step in its speed', () => {
    // 60 Hz frames, as the lab's pops report reads them: 30 deg/s between two frames is a pop.
    const pitch = channelTrace(createBodyPerformer({ traits, seed: 1 }), 120, idleInput)[c('lowerPitch')]
    let step = 0
    for (let i = 4; i < pitch.length; i += 2)
      step = Math.max(step, Math.abs(pitch[i] - 2 * pitch[i - 2] + pitch[i - 4]) * 60)
    expect(Math.max(...pitch) - Math.min(...pitch)).toBeGreaterThan(2 * Math.PI / 180)
    expect(step).toBeLessThan(10 * Math.PI / 180)
  })

  it('has aperiodic sway and moving holds over two minutes', () => {
    const trace = channelTrace(createBodyPerformer({ traits, seed: 1 }), 120, idleInput)
    const sway = trace[c('pelvisZ')]
    const mean = sway.reduce((a, b) => a + b, 0) / sway.length
    const variance = sway.reduce((a, b) => a + (b - mean) ** 2, 0) / sway.length
    expect(variance).toBeGreaterThan(1e-9)
    let maxPeak = -1
    for (let lag = 240; lag <= 3600; lag += 12) {
      let sum = 0
      for (let i = lag; i < sway.length; i++)
        sum += (sway[i] - mean) * (sway[i - lag] - mean)
      maxPeak = Math.max(maxPeak, sum / ((sway.length - lag) * variance))
    }
    expect(maxPeak).toBeLessThan(0.85)
    const x = trace[c('pelvisX')]
    const speed = x.slice(1).map((v, i) => Math.hypot(v - x[i], sway[i + 1] - sway[i]))
    const sorted = [...speed].sort((a, b) => a - b)
    const threshold = sorted[Math.floor(sorted.length * 0.95)] / 10
    const holds = speed.filter(v => v < threshold).length / speed.length
    expect(holds).toBeGreaterThan(0.05)
    expect(holds).toBeLessThan(0.8)
  })

  it('breath travels from the torso through both clavicles and arms', () => {
    const performer = createBodyPerformer({ traits, seed: 1 })
    const trace = channelTrace(performer, 16, t => ({ ...quietInput(t), breath: idleInput(t).breath }))
    for (const name of ['lowerPitch', 'midPitch', 'upperPitch', 'leftClavElev', 'rightClavElev', 'leftAbduct', 'rightAbduct'] as const) {
      const values = trace[c(name)].slice(960)
      expect(Math.max(...values) - Math.min(...values)).toBeGreaterThan(0.0001)
    }
    expect(lagOf(trace[c('lowerPitch')], trace[c('upperPitch')])).toBeGreaterThan(0)
  })

  it('speech suppresses periodic breath, raises the chest, and inhales once per pause', () => {
    function run(speaking: boolean) {
      const performer = createBodyPerformer({ traits, seed: 1 })
      const trace = channelTrace(performer, 20, (t) => {
        const input = quietInput(t)
        return { ...input, breath: idleInput(t).breath, voice: { ...input.voice, speaking, slow: 0.6 } }
      })
      return trace[c('midPitch')].slice(16 * 120)
    }
    const idle = run(false)
    const speech = run(true)
    const range = (x: number[]) => Math.max(...x) - Math.min(...x)
    expect(range(speech)).toBeLessThan(range(idle))
    expect(speech.reduce((a, b) => a + b, 0)).toBeLessThan(idle.reduce((a, b) => a + b, 0))
    const performer = createBodyPerformer({ traits, seed: 1 })
    let inhales = 0
    for (let i = 0; i < 1200; i++) {
      const input = quietInput(i / 120)
      const slow = i < 360 || i >= 840 ? 0.7 : 0
      inhales = performer.step({ ...input, voice: { ...input.voice, speaking: true, slow } }).diagnostics.inhales
    }
    expect(inhales).toBe(2)
  })

  it('resting arms differ and a torso yaw impulse produces a decaying pendulum', () => {
    const performer = createBodyPerformer({ traits, seed: 7 })
    const rest = performer.restChannels()
    expect(rest[c('leftFlex')]).not.toBe(rest[c('rightFlex')])
    const baseline = createBodyPerformer({ traits, seed: 7 })
    const signal: number[] = []
    for (let i = 0; i < 1200; i++) {
      const input = quietInput(i / 120)
      const channels = new Float32Array(rest.length)
      channels[c('upperYaw')] = i >= 120 && i < 150 ? 0.25 : 0
      const frame = performer.step({ ...input, gait: { mode: 'idle', walkForm: false, weight: 1, support: 0, channels, ankles: null } })
      const reference = baseline.step(input)
      signal.push(frame.channels[c('leftFlex')] - reference.channels[c('leftFlex')])
    }
    const tail = signal.slice(160, 600)
    expect(Math.max(...tail)).toBeGreaterThan(0.001)
    expect(Math.min(...tail)).toBeLessThan(-0.001)
    const energy = (a: number[]) => a.reduce((sum, v) => sum + v * v, 0)
    expect(energy(signal.slice(600, 840))).toBeLessThan(energy(signal.slice(180, 420)) / 10)
  })
})

describe('posture and breath hooks for the performance layers', () => {
  type Hooks = Partial<Pick<BodyPosture, 'suppressHeadCue' | 'tempo' | 'amplitude'>>
  const run = (hooks: Hooks, seconds: number, script: (t: number) => BodyPerformanceInput = idleInput) => {
    const posture = Object.assign(new BodyPosture(traits, 1), hooks)
    const trace: { channels: Float64Array, target: number }[] = []
    for (let tick = 0; tick < seconds * 120; tick++) {
      const out = new Float64Array(BODY_CHANNELS.length)
      posture.step(script(tick / 120), out)
      trace.push({ channels: out, target: posture.target })
    }
    return trace
  }

  it('drops Natural\'s head cue from the accent while the cue layer plays the cue, and keeps the other accents', () => {
    const cue = (t: number) => {
      const input = idleInput(t)
      return { ...input, head: { ...input.head, terms: { ...input.head.terms, cue: { yaw: 0, pitch: 0.1, roll: 0 }, emphasis: { yaw: 0.02, pitch: 0, roll: 0 } } } }
    }
    const noCue = (t: number) => {
      const input = cue(t)
      return { ...input, head: { ...input.head, terms: { ...input.head.terms, cue: { yaw: 0, pitch: 0, roll: 0 } } } }
    }
    const suppressed = run({ suppressHeadCue: true }, 2, cue)
    expect(suppressed.map(f => [...f.channels])).toEqual(run({}, 2, noCue).map(f => [...f.channels]))
    expect(run({}, 2, cue).at(-1)?.channels[c('headPitch')]).toBeGreaterThan((suppressed.at(-1)?.channels[c('headPitch')] ?? 0) + 2 * DEG)
  })

  it('scales sway by the emotion amplitude and the shift rate by its tempo, and is exact at 1', () => {
    const neutral = run({ tempo: 1, amplitude: 1 }, 30)
    expect(neutral.map(f => [...f.channels])).toEqual(run({}, 30).map(f => [...f.channels]))
    const half = run({ amplitude: 0.5 }, 30)
    const sway = (trace: typeof neutral) => Math.max(...trace.map(f => Math.abs(f.channels[c('lowerYaw')])))
    expect(sway(half) / sway(neutral)).toBeCloseTo(0.5, 6)
    const firstShift = (trace: typeof neutral) => trace.findIndex(f => f.target !== trace[0].target)
    expect(firstShift(run({ tempo: 2 }, 30)) / firstShift(neutral)).toBeCloseTo(0.5, 1)
  })

  it('scales the breath by the emotion\'s depth and sighs one inhale 1.4 times a phrase inhale', () => {
    const breathe = (depth: number, sigh: boolean) => {
      const breath = new BodyBreath()
      breath.depth = depth
      return Array.from({ length: 360 }, (_, tick) => {
        if (sigh && tick === 12)
          breath.sigh()
        const out = new Float64Array(BODY_CHANNELS.length)
        breath.step({ ...quietInput(), breath: { phase: 0, period: 4, scale: 1 } }, out)
        return out[c('lowerPitch')]
      })
    }
    const base = breathe(1, false)
    breathe(0.5, false).forEach((v, i) => expect(v).toBeCloseTo(0.5 * base[i], 12))
    const sighed = breathe(1, true)
    const extension = Math.max(...sighed.map((v, i) => base[i] - v))
    expect(extension / (0.6 * DEG)).toBeCloseTo(1.4 * 0.7, 2)
    expect(Math.abs(sighed[359] - base[359])).toBeLessThan(0.5 * extension)
  })
})

describe('pep sway', () => {
  type Rotation = BodyPerformanceInput['head']['attitude']
  const withSway = (input: BodyPerformanceInput, sway: Rotation): BodyPerformanceInput =>
    ({ ...input, head: { ...input.head, terms: { ...input.head.terms, sway } } })

  it('leans the trunk from the waist by a third of the sway roll and keeps the head\'s world tilt at the sway, feet planted', () => {
    const roll = 6 * DEG
    const run = (size: number) => channelTrace(createBodyPerformer({ traits, seed: 1 }), 4, t => withSway(quietInput(t), { yaw: 0, pitch: 0, roll: t < 0.5 ? 0 : size }))
    const still = run(0)
    const swayed = run(roll)
    // The change the sway makes at the end, after the steadying reflex has had 3.5 s to act on it.
    const moved = (name: Parameters<typeof c>[0]) => (swayed[c(name)].at(-1) ?? 0) - (still[c(name)].at(-1) ?? 0)
    const trunk = moved('lowerRoll') + moved('midRoll') + moved('upperRoll')
    expect(trunk / roll).toBeCloseTo(1 / 3, 6)
    expect(moved('lowerRoll')).toBeGreaterThan(moved('midRoll'))
    expect(moved('midRoll')).toBeGreaterThan(moved('upperRoll'))
    // The head's own share is the rest of the roll, so the steadying reflex does not cancel the intended lean.
    expect((trunk + moved('neckRoll') + moved('headRoll')) / roll).toBeCloseTo(1, 6)
    for (const name of ['pelvisX', 'pelvisY', 'pelvisZ', 'hipsYaw', 'hipsPitch', 'hipsRoll', 'leftFootPitch', 'rightFootPitch'] as const)
      expect(swayed[c(name)]).toEqual(still[c(name)])
  })

  it('adds the sway\'s yaw and pitch to the head only', () => {
    const run = (sway: Rotation) => channelTrace(createBodyPerformer({ traits, seed: 1 }), 2, t => withSway(quietInput(t), sway))
    const still = run({ yaw: 0, pitch: 0, roll: 0 })
    const turned = run({ yaw: -0.01, pitch: 0.02, roll: 0 })
    const moved = (name: Parameters<typeof c>[0]) => (turned[c(name)].at(-1) ?? 0) - (still[c(name)].at(-1) ?? 0)
    expect(moved('neckYaw') + moved('headYaw')).toBeCloseTo(-0.01, 6)
    expect(moved('neckPitch') + moved('headPitch')).toBeCloseTo(0.02, 6)
    for (const name of ['lowerYaw', 'midYaw', 'upperYaw', 'lowerPitch', 'midPitch', 'upperPitch', 'lowerRoll', 'midRoll', 'upperRoll'] as const)
      expect(turned[c(name)]).toEqual(still[c(name)])
  })
})
