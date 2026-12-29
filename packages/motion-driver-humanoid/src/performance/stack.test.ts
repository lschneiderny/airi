import type { PerformanceContext, PerformanceLayer } from './stack'

import { describe, expect, it } from 'vitest'

import { BODY_CHANNELS, channelIndex } from './channels'
import { addHandShape } from './hand-shapes'
import { createBodyPerformer } from './index'
import { fixtureRigs, quietInput } from './performance.test-fixtures'

const traits = fixtureRigs[0].traits
const index = channelIndex('lowerYaw')

/** Never runs. The typecheck fails when a layer can write the performer's hand or rest, or cannot read them. */
export function layerAccess({ hand, rest }: PerformanceContext) {
  const own = Float64Array.from(rest.subarray(0, 26))
  own[0] = hand[0] + rest.length
  hand.slice()[0] = 1
  addHandShape('fist', 1, hand, own, 0)
  // @ts-expect-error A layer cannot assign an element.
  hand[0] += 0.5
  // @ts-expect-error A layer cannot assign an element.
  rest[0] = 0
  // @ts-expect-error A mutating method is not there.
  hand.fill(0)
  // @ts-expect-error A view of part of the buffer reads only.
  rest.subarray(0, 26)[0] = 0
  // @ts-expect-error The buffer would give a writable view.
  new Float32Array(rest.buffer)[0] = 0
  // @ts-expect-error A writable array is another type.
  const writable: Float32Array = hand
  // @ts-expect-error A helper that writes needs a writable array.
  addHandShape('fist', 1, own, rest, 0)
  return writable
}

describe('performance layer stack', () => {
  it('orders later mixed layers above early overrides and ignores unmasked channels', () => {
    const mask = new Float64Array(BODY_CHANNELS.length)
    mask[index] = 1
    const early = new Float64Array(BODY_CHANNELS.length).fill(1)
    early[index] = 0.12
    const late = new Float64Array(BODY_CHANNELS.length)
    late[index] = -0.04
    const additive = new Float64Array(BODY_CHANNELS.length)
    additive[channelIndex('upperYaw')] = 0.03
    const layers: PerformanceLayer[] = [
      { id: 'cue', order: 'cue', mode: 'override', mask, enterSeconds: 0, step: () => ({ channels: late, additive, weight: 1, sequence: 0 }), reset() {} },
      { id: 'emotion', order: 'emotion', mode: 'override', mask, enterSeconds: 0, step: () => ({ channels: early, weight: 1, sequence: 0 }), reset() {} },
    ]
    const frame = createBodyPerformer({ traits, seed: 1, layers }).step(quietInput())
    expect(frame.channels[index]).toBeCloseTo(-0.04)
    expect(frame.channels[channelIndex('upperYaw')]).toBeCloseTo(0.03)
    expect(frame.channels[channelIndex('midYaw')]).toBe(0)
  })

  it('preserves position across repeated cuts and settles to the final target', () => {
    const mask = new Float64Array(BODY_CHANNELS.length)
    mask[index] = 1
    const channels = new Float64Array(BODY_CHANNELS.length)
    channels[index] = 0.1
    let sequence = 0
    const layer: PerformanceLayer = {
      id: 'act',
      order: 'act',
      mode: 'override',
      mask,
      enterSeconds: 0,
      step: () => ({ channels, weight: 1, sequence }),
      reset() {},
    }
    const performer = createBodyPerformer({ traits, seed: 1, layers: [layer] })
    let previous = performer.step(quietInput()).channels[index]
    for (const target of [-0.1, 0.15, -0.05]) {
      channels[index] = target
      sequence++
      const atCut = performer.step(quietInput()).channels[index]
      expect(atCut).toBe(previous)
      for (let tick = 0; tick < 10; tick++)
        previous = performer.step(quietInput()).channels[index]
    }
    for (let i = 0; i < 600; i++)
      previous = performer.step(quietInput()).channels[index]
    expect(previous).toBeCloseTo(-0.05, 5)
  })

  it('lets an act plan support and gaze before generators on the same tick', () => {
    const mask = new Float64Array(BODY_CHANNELS.length)
    const channels = new Float64Array(BODY_CHANNELS.length)
    const layer: PerformanceLayer = {
      id: 'planned-act',
      order: 'act',
      mode: 'override',
      mask,
      plan: () => ({ support: 1, gaze: { yaw: 0.6, pitch: 0, kind: 'sustained' } }),
      step: () => ({ channels, weight: 1, sequence: 0 }),
      reset() {},
    }
    const performer = createBodyPerformer({ traits, seed: 1, layers: [layer] })
    const input = quietInput()
    const frame = performer.step(input)
    expect(frame.diagnostics.shiftTarget).toBe(1)
    expect(frame.gaze.yaw).toBeGreaterThan(0)
    expect(input.posture.support).toBe(0)
    expect(input.gaze.yaw).toBe(0)
  })

  it('merges arm-form and head-cue plans before any layer steps on the same tick', () => {
    const mask = new Float64Array(BODY_CHANNELS.length)
    const channels = new Float64Array(BODY_CHANNELS.length)
    const seen: unknown[] = []
    const layers: PerformanceLayer[] = [
      { id: 'emotion', order: 'emotion', mode: 'additive', mask, plan: () => ({ armForm: { side: 'left', form: 'hand-to-chest' } }), step: (context) => {
        seen.push({ ...context.plan })
        return { channels, weight: 0, sequence: 0 }
      }, reset() {} },
      { id: 'cue', order: 'cue', mode: 'additive', mask, plan: () => ({ suppressHeadCue: true }), step: () => ({ channels, weight: 0, sequence: 0 }), reset() {} },
    ]
    createBodyPerformer({ traits, seed: 1, layers }).step(quietInput())
    expect(seen).toEqual([{ support: null, gaze: null, armForm: { side: 'left', form: 'hand-to-chest' }, armOffsets: null, suppressHeadCue: true, suppressHeadEmphasis: false, holdGaze: false, holdHead: false }])
  })

  it('gives the arm followers Natural\'s mood tension at the neutral K and moves it by a layer\'s K from 0.40', () => {
    const mask = new Float64Array(BODY_CHANNELS.length)
    const channels = new Float64Array(BODY_CHANNELS.length)
    const followerTension = (followerK: number | null) => {
      const seen: number[] = []
      const layers: PerformanceLayer[] = [
        { id: 'rest', order: 'act', mode: 'additive', mask, enterSeconds: 0, step: () => ({ channels, weight: 1, sequence: 0, modulation: { tempo: 1, amplitude: 1, breath: 1, sighSeq: 0, ...(followerK === null ? {} : { followerK }) } }), reset() {} },
        { id: 'recorder', order: 'cue', mode: 'additive', mask, step: (context) => {
          seen.push(context.tension)
          return { channels, weight: 0, sequence: 0 }
        }, reset() {} },
      ]
      const performer = createBodyPerformer({ traits, seed: 1, layers })
      for (let tick = 0; tick < 3; tick++)
        performer.step(quietInput())
      return seen.at(-1)
    }
    // quietInput's mood tension is 0.4: a layer without a K, and one at the neutral 0.40, leave it exactly as it is.
    expect(followerTension(null)).toBe(0.4)
    expect(followerTension(0.4)).toBe(0.4)
    // 4f's rest (K 0.2) and doze (K 0.1) loosen the arms by their K's distance from the neutral.
    expect(followerTension(0.2)).toBeCloseTo(0.2, 12)
    expect(followerTension(0.1)).toBeCloseTo(0.1, 12)
  })

  it('reports the latest layer report and the gesture weight it applied per arm', () => {
    const mask = new Float64Array(BODY_CHANNELS.length)
    mask[channelIndex('rightElbow')] = 0.5
    const channels = new Float64Array(BODY_CHANNELS.length)
    const gesture = { unitSeq: 2, strokeSeq: 5, form: 'beat', hand: 'right', phase: 'stroke', plannedHit: 0.1 } as const
    const layer: PerformanceLayer = {
      id: 'gesture',
      order: 'gesture',
      mode: 'override',
      mask,
      enterSeconds: 0,
      step: () => ({ channels, weight: 1, sequence: 0, gesture, cue: { seq: 1, kind: 'nod' } }),
      reset() {},
    }
    const performer = createBodyPerformer({ traits, seed: 1, layers: [layer] })
    const frame = performer.step(quietInput())
    expect(frame.diagnostics.gesture).toEqual({ ...gesture, activation: { left: 0, right: 0.5 } })
    expect(frame.diagnostics.cue).toEqual({ seq: 1, kind: 'nod' })
    expect(frame.diagnostics.emotion).toEqual({ seq: 0, emotion: null, phase: null })
    expect(createBodyPerformer({ traits, seed: 1 }).step(quietInput()).diagnostics.gesture.activation).toEqual({ left: 0, right: 0 })
  })
})
