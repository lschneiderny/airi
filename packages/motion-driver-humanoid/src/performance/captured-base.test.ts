import type { GaitStyle } from '../locomotion'
import type { CapturedLife } from './captured-base'
import type { BodyPerformanceInput } from './contracts'
import type { PerformanceLayer } from './stack'

import { describe, expect, it } from 'vitest'

import { defaultCapturedLibrary } from '../captured'
import { createLocomotion } from '../locomotion'
import { NEUTRAL_GAIT_STYLE } from '../locomotion/style'
import { WALK_URGENCY } from '../types'
import { BodyCapturedBase } from './captured-base'
import { BODY_CHANNELS, BODY_TICK, channelIndex, DEG } from './channels'
import { createBodyPerformer } from './index'
import { fixtureRigs, quietInput } from './performance.test-fixtures'

const traits = fixtureRigs[0].traits
const library = defaultCapturedLibrary()
const life: CapturedLife = { rate: 1, amplitude: 1, shift: 1 }
const c = channelIndex
/** Seconds one stride of the test walk takes. */
const STRIDE = 1.2

function walking(time: number, style: GaitStyle = NEUTRAL_GAIT_STYLE, weight = 1): NonNullable<BodyPerformanceInput['gait']> {
  return { mode: 'walking', walkForm: true, weight, support: 0, stride: time / STRIDE % 1, style, channels: new Float64Array(BODY_CHANNELS.length), ankles: null }
}

/** Every tick's offsets over `seconds`, standing or under `gait`. */
function play(seconds: number, options: { seed?: number, life?: CapturedLife, gait?: (time: number) => BodyPerformanceInput['gait'] } = {}) {
  const base = new BodyCapturedBase(library, traits, options.seed ?? 1)
  const frames: { offset: Float32Array, support: number }[] = []
  for (let tick = 0; tick < seconds / BODY_TICK; tick++) {
    base.step(BODY_TICK, options.gait?.(tick * BODY_TICK) ?? null, options.life ?? life)
    frames.push({ offset: base.offset.slice(), support: base.support })
  }
  return frames
}

const largestStep = (frames: ReturnType<typeof play>, channel: number) => Math.max(...frames.slice(1).map((frame, i) => Math.abs(frame.offset[channel] - frames[i].offset[channel])))
const range = (frames: ReturnType<typeof play>, channel: number) => Math.max(...frames.map(frame => frame.offset[channel])) - Math.min(...frames.map(frame => frame.offset[channel]))

describe('captured base', () => {
  it('plays the same stand for the same seed and another for another', () => {
    const first = play(30)
    expect(play(30).map(frame => [...frame.offset])).toEqual(first.map(frame => [...frame.offset]))
    expect(play(30, { seed: 2 }).at(-1)?.offset).not.toEqual(first.at(-1)?.offset)
  })

  it('moves every channel without a step through the seams between stands and between strides', () => {
    const standing = play(120)
    // Walk in, walk for ten strides and stop, as the gait's weight ramps.
    const weight = (time: number) => Math.max(0, Math.min(1, time / 0.3, (14 - time) / 0.3))
    const walked = play(16, { gait: time => walking(time, NEUTRAL_GAIT_STYLE, weight(time)) })
    for (let channel = 3; channel < BODY_CHANNELS.length; channel++) {
      // A stand turns no joint faster than 60 degrees a second (the head, looking down), a stride none faster than 240;
      // a seam that stepped by one degree would read 120.
      expect(largestStep(standing, channel) / BODY_TICK, `standing ${BODY_CHANNELS[channel]}`).toBeLessThan(60 * DEG)
      expect(largestStep(walked, channel) / BODY_TICK, `walking ${BODY_CHANNELS[channel]}`).toBeLessThan(240 * DEG)
    }
    // The pelvis's sideways shift between stands, leg lengths a second: a weight shift peaks near 0.1.
    expect(largestStep(standing, c('pelvisX')) / BODY_TICK).toBeLessThan(0.2)
  })

  it('shifts her weight from foot to foot at Natural\'s shift rate, and stays on one stand\'s side without it', () => {
    const side = (frames: ReturnType<typeof play>) => new Set(frames.filter((_, i) => i % 120 === 0).map(frame => Math.sign(Math.round(frame.support * 8))))
    expect(side(play(300))).toEqual(new Set([-1, 0, 1]))
    expect(side(play(300, { life: { rate: 1, amplitude: 1, shift: 0 } })).size).toBe(1)
  })

  it('holds the stand still at an amplitude of 0 and stops at a rate of 0', () => {
    const still = play(4, { life: { rate: 1, amplitude: 0, shift: 0 } })
    const live = play(4)
    expect(range(still, c('headYaw'))).toBe(0)
    expect(range(live, c('headYaw'))).toBeGreaterThan(0.1 * DEG)
    const stopped = play(4, { life: { rate: 0, amplitude: 1, shift: 1 } })
    expect(range(stopped, c('headYaw'))).toBe(0)
  })

  it('swings the arms against each other through a stride and sizes the swing, the twists and the list by the walk style', () => {
    const neutral = play(6, { gait: time => walking(time) })
    // Opposite arms: the left arm is forward when the right is back.
    const left = neutral.map(frame => frame.offset[c('leftFlex')])
    const right = neutral.map(frame => frame.offset[c('rightFlex')])
    const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length
    const together = mean(left.map((value, i) => (value - mean(left)) * (right[i] - mean(right))))
    expect(together).toBeLessThan(0)
    expect(range(neutral, c('leftFlex')) / DEG).toBeGreaterThan(10)
    const styled = play(6, { gait: time => walking(time, { ...NEUTRAL_GAIT_STYLE, armSwing: 0.5, torsoTwist: 1.5, pelvisTwist: 2, pelvisList: 2 }) })
    expect(range(styled, c('leftFlex')) / range(neutral, c('leftFlex'))).toBeCloseTo(0.5, 3)
    expect(range(styled, c('upperYaw')) / range(neutral, c('upperYaw'))).toBeCloseTo(1.5, 3)
    expect(range(styled, c('hipsYaw')) / range(neutral, c('hipsYaw'))).toBeCloseTo(2, 3)
    expect(range(styled, c('hipsRoll')) / range(neutral, c('hipsRoll'))).toBeCloseTo(2, 3)
    // What no style sizes is the capture's.
    expect(range(styled, c('headPitch'))).toBeCloseTo(range(neutral, c('headPitch')), 6)
  })

  it('blends from the pose it left when the gait restarts its stride at another phase', () => {
    // A new goal during a stop: the stride phase jumps by almost half a stride while the walk still has its weight.
    const walked = play(6, { gait: time => walking(time + (time >= 3 ? 0.46 * STRIDE : 0)) })
    for (let channel = 3; channel < BODY_CHANNELS.length; channel++)
      expect(largestStep(walked, channel) / BODY_TICK, BODY_CHANNELS[channel]).toBeLessThan(240 * DEG)
    // The jump is real: half a stride on, the arm that swung forward swings back.
    const flex = c('leftFlex')
    expect(Math.abs(walked[3 * 120 + 60].offset[flex] - walked[3 * 120 - 1].offset[flex])).toBeGreaterThan(3 * DEG)
  })

  it('stays continuous when the gait planner restarts a walk during its stop, whenever the new goal comes', () => {
    const legLength = 10
    const bind = { left: { x: 1, y: 1, z: 0 }, right: { x: -1, y: 1, z: 0 } }
    const yaw = Math.PI / 2
    const place = (foot: 'left' | 'right') => ({ position: { x: Math.sin(yaw) * bind[foot].z + Math.cos(yaw) * bind[foot].x, y: 1, z: -Math.sin(yaw) * bind[foot].x }, yaw })
    let restarts = 0
    // Gait seed 7 restarts on the other foot, half a stride on; seed 8 on the same foot, 0.05 of a stride on.
    for (const [seed, delay] of [7, 8].flatMap(seed => Array.from({ length: 40 }, (_, k) => [seed, 1 + k / 80] as const))) {
      const locomotion = createLocomotion({ traits: { legLength, footBaselineY: 1, hipToAnkleY: legLength, bindAnkles: bind }, seed })
      locomotion.rebase({ x: 0, yaw })
      const base = new BodyCapturedBase(library, traits, 1)
      let planted = { left: place('left'), right: place('right') }
      let stopAt = -1
      let before: Float32Array | null = null
      let mode = 'idle'
      let fastest = 0
      for (let tick = 0; tick < 8 * 120; tick++) {
        const now = tick * BODY_TICK
        const frame = locomotion.step({ now, goalX: stopAt >= 0 && now >= stopAt + delay ? 80 : 30, urgency: WALK_URGENCY, arriveFacing: yaw, enabled: true, idleSupport: 0, plantedFeet: planted }, BODY_TICK)
        planted = { left: frame.feet.left.target, right: frame.feet.right.target }
        if (stopAt < 0 && now > 2 && frame.mode !== 'walking')
          stopAt = now
        if (frame.mode === 'starting' && mode === 'stopping')
          restarts++
        mode = frame.mode
        base.step(BODY_TICK, { mode: frame.mode, walkForm: frame.walkForm, weight: frame.weight, support: frame.support, stride: frame.stride, style: frame.style, channels: new Float64Array(BODY_CHANNELS.length), ankles: null }, life)
        if (before) {
          for (let channel = 3; channel < BODY_CHANNELS.length; channel++)
            fastest = Math.max(fastest, Math.abs(base.offset[channel] - before[channel]) / BODY_TICK)
        }
        before = base.offset.slice()
      }
      expect(fastest, `gait seed ${seed}, goal ${delay.toFixed(4)} s into the stop`).toBeLessThan(240 * DEG)
    }
    // Some of the goals arrive while the stop still has the walk's weight.
    expect(restarts).toBeGreaterThan(5)
  })

  it('keeps a rig\'s own arm clearance and gives the standing pelvis to the gait', () => {
    const wide = { ...traits, arms: { left: { ...traits.arms.left, restAbduct: 20 * DEG }, right: { ...traits.arms.right, restAbduct: 20 * DEG } } }
    const base = new BodyCapturedBase(library, wide, 1)
    base.step(BODY_TICK, null, life)
    // The captured hang is a few degrees from the side: on a rig that rests wider, the capture adds its movement only.
    expect(Math.abs(base.offset[c('leftAbduct')]) / DEG).toBeLessThan(4)
    const walked = play(2, { gait: time => walking(time) })
    expect(walked.every(frame => frame.offset[0] === 0 && frame.offset[1] === 0 && frame.offset[2] === 0 && frame.support === 0)).toBe(true)
  })
})

describe('performer with a captured base', () => {
  it('fades the capture out of a channel a layer overrides and leaves it on the others', () => {
    const mask = new Float64Array(BODY_CHANNELS.length)
    mask[c('upperYaw')] = 1
    const channels = new Float64Array(BODY_CHANNELS.length)
    channels[c('upperYaw')] = 0.1
    const layer: PerformanceLayer = { id: 'act', order: 'act', mode: 'override', mask, enterSeconds: 0, step: () => ({ channels, weight: 1, sequence: 0 }), reset() {} }
    const posed = createBodyPerformer({ traits, seed: 1, layers: [layer], captured: library })
    const bare = createBodyPerformer({ traits, seed: 1, layers: [layer] })
    let headMoved = 0
    for (let tick = 0; tick < 600; tick++) {
      const frame = posed.step(quietInput(tick * BODY_TICK))
      const reference = bare.step(quietInput(tick * BODY_TICK))
      expect(frame.channels[c('upperYaw')]).toBeCloseTo(reference.channels[c('upperYaw')], 6)
      headMoved = Math.max(headMoved, Math.abs(frame.channels[c('headYaw')] - reference.channels[c('headYaw')]))
    }
    expect(headMoved).toBeGreaterThan(0.2 * DEG)
  })

  it('gives the captured stand\'s weight side up to a support a layer plans, centred and partial ones too', () => {
    const settled = (support: number | null, captured: boolean) => {
      const performer = createBodyPerformer({ traits, seed: 1, captured: captured ? library : undefined })
      let frame = performer.step(quietInput(0))
      for (let tick = 1; tick < 8 * 120; tick++)
        frame = performer.step({ ...quietInput(tick * BODY_TICK), posture: { amplitude: 1, shiftRate: 0, support } })
      return frame
    }
    // Seed 1's first stand has her weight to one side: the pelvis is off the middle while nothing plans a support.
    expect(Math.abs(settled(null, true).channels[0] - settled(null, false).channels[0])).toBeGreaterThan(1e-3)
    for (const support of [1, 0.5, 0]) {
      expect(settled(support, true).channels[0], `support ${support}`).toBeCloseTo(settled(support, false).channels[0], 4)
      expect(settled(support, true).support, `support ${support}`).toBeCloseTo(support, 2)
    }
  })
})
