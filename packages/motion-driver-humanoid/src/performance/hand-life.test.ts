import type { BodyPerformanceInput } from './contracts'

import { describe, expect, it } from 'vitest'

import { ARM_START, BODY_CHANNELS, BODY_TICK, DEG, limitChannel } from './channels'
import { addFidget, FIDGET_KINDS, HandLife, handStyleMix, REST_HANDS, REST_KINDS } from './hand-life'
import { idleInput } from './performance.test-fixtures'

const start = ARM_START.left
function closure(hand: ArrayLike<number>, at = 0) {
  let sum = 0
  for (let j = 12; j < 24; j++)
    sum += hand[at + j]
  return sum / 12
}

/**
 * Runs a hand life for `seconds` and records the left hand's closure, how far its fingers sit from the rest shape of
 * its kind (articulation, fidgets, and tremor), and the moves and fidgets seen.
 */
function run(seconds: number, input: (time: number) => BodyPerformanceInput, seed = 1) {
  const life = new HandLife(seed)
  const base = new Float64Array(BODY_CHANNELS.length)
  const ride = new Float64Array(BODY_CHANNELS.length)
  const closures: number[] = []
  const apart: number[] = []
  let fidgets = 0
  let last: string | null = null
  const kinds = new Set<string>()
  for (let tick = 0; tick * BODY_TICK < seconds; tick++) {
    const time = tick * BODY_TICK
    life.step('left', input(time), 1, start, base, ride)
    life.step('right', input(time), 1, ARM_START.right, base, ride)
    closures.push(closure(base, start))
    const rest = REST_HANDS[life.kind('left')]
    apart.push(Math.sqrt(Array.from({ length: 12 }, (_, i) => (base[start + 12 + i] + ride[start + 12 + i] - rest[12 + i]) ** 2).reduce((a, b) => a + b, 0) / 12))
    const fidget = life.fidget('left')
    if (fidget && fidget !== last)
      fidgets++
    last = fidget
    kinds.add(life.kind('left'))
  }
  return { closures, apart, fidgets, kinds }
}

/** Ticks in which the rest closure changes faster than 3 degrees a second: the hand is moving. */
function movingShare(closures: readonly number[]): number {
  let moving = 0
  for (let i = 1; i < closures.length; i++)
    moving += Math.abs(closures[i] - closures[i - 1]) / BODY_TICK > 3 * DEG ? 1 : 0
  return moving / (closures.length - 1)
}

const tense = (time: number) => ({ ...idleInput(time), mood: { valence: -0.3, arousal: 0.6, tension: 0.9 } })
const speaking = (time: number) => ({ ...idleInput(time), voice: { speaking: true, level: 0.5, slow: 0.5, onsetSeq: 0, emphasis: null } })

describe('hand life', () => {
  it('keeps every rest hand inside the joint limits and orders them by closure', () => {
    for (const kind of REST_KINDS) {
      for (let j = 9; j < 26; j++) {
        const c = start + j
        expect(Math.abs(limitChannel(c, REST_HANDS[kind][j]) - REST_HANDS[kind][j]) / DEG).toBeLessThan(3)
      }
    }
    const closures = REST_KINDS.map(kind => closure(REST_HANDS[kind]))
    expect(closures).toEqual([...closures].sort((a, b) => a - b))
  })

  it('weighs every state\'s styles to one, with Neutral most at the neutral mood', () => {
    for (const input of [idleInput(), tense(0), speaking(0)]) {
      const mix = handStyleMix(input)
      expect(Object.values(mix).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 9)
    }
    const neutral = handStyleMix(idleInput())
    expect(Math.max(...Object.values(neutral))).toBe(neutral.Neutral)
  })

  it('holds a still hand most of the time and re-settles it between rest kinds', () => {
    const { closures, kinds } = run(600, idleInput)
    // The Still takes' hands are still 97 to 99 percent of the time; fidgets and re-settles take a few percent here.
    expect(movingShare(closures)).toBeLessThan(0.08)
    expect(movingShare(closures)).toBeGreaterThan(0.002)
    expect(kinds.size).toBeGreaterThan(1)
  }, 30_000)

  it('moves and fidgets more when tense', () => {
    const calm = [1, 2, 3].map(seed => run(300, idleInput, seed))
    const tight = [1, 2, 3].map(seed => run(300, tense, seed))
    const share = (runs: typeof calm) => runs.reduce((sum, r) => sum + movingShare(r.closures), 0)
    expect(share(tight)).toBeGreaterThan(share(calm))
    expect(tight.reduce((s, r) => s + r.fidgets, 0)).toBeGreaterThan(calm.reduce((s, r) => s + r.fidgets, 0))
  }, 30_000)

  it('articulates while she speaks and brings the articulation home after', () => {
    // A long idle run, so its hands have made idle moves too.
    const quiet = run(300, idleInput).apart
    const mean = (xs: readonly number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
    for (const seed of [1, 2, 3, 4]) {
      const talk = run(30, time => (time < 20 ? speaking(time) : idleInput(time)), seed)
      const during = talk.apart.slice(Math.round(2 / BODY_TICK), Math.round(20 / BODY_TICK))
      expect(mean(during), `seed ${seed}`).toBeGreaterThan(2.5 * mean(quiet))
      // Within 1.5 s of the end of speech the hand rides as an idle hand does.
      const after = talk.apart.slice(Math.round(21.5 / BODY_TICK))
      expect(mean(after), `seed ${seed}`).toBeLessThan(2 * mean(quiet))
    }
  }, 30_000)

  it('goes home within a second when speech ends, from a move under way or a hold', () => {
    // Twelve seeds end their speech mid-move or mid-hold; each used to keep its articulation for a while.
    for (let seed = 1; seed <= 12; seed++) {
      const life = new HandLife(seed)
      const base = new Float64Array(BODY_CHANNELS.length)
      const ride = new Float64Array(BODY_CHANNELS.length)
      for (let tick = 0; tick * BODY_TICK < 21; tick++) {
        const input = tick * BODY_TICK < 20 ? speaking(tick * BODY_TICK) : idleInput(tick * BODY_TICK)
        life.step('left', input, 1, start, base, ride)
      }
      const rest = REST_HANDS[life.kind('left')]
      const apart = Math.sqrt(Array.from({ length: 12 }, (_, i) => (base[start + 12 + i] - rest[12 + i]) ** 2).reduce((a, b) => a + b, 0) / 12)
      expect(apart / DEG, `seed ${seed}`).toBeLessThan(0.5)
    }
  })

  it('starts to articulate when speech starts, even during a fidget', () => {
    // An idle move waits for a fidget to end, so a move and a fidget never overlap unless speech starts a move under it.
    let overlapped = 0
    let seen = 0
    for (let seed = 1; seed <= 40 && seen < 8; seed++) {
      const life = new HandLife(seed)
      const base = new Float64Array(BODY_CHANNELS.length)
      const ride = new Float64Array(BODY_CHANNELS.length)
      let onset = -1
      for (let tick = 0; tick * BODY_TICK < 200; tick++) {
        const time = tick * BODY_TICK
        // Speech starts on the first tick a fidget is under way.
        if (onset < 0 && life.fidget('left'))
          onset = time
        life.step('left', onset >= 0 ? speaking(time) : tense(time), 1, start, base, ride)
        if (onset >= 0 && life.moving('left') && life.fidget('left')) {
          overlapped++
          break
        }
        if (onset >= 0 && !life.fidget('left'))
          break
      }
      seen += onset >= 0 ? 1 : 0
    }
    expect(seen).toBe(8)
    expect(overlapped).toBeGreaterThan(2)
  })

  it('draws no fidget while she dozes', () => {
    const dozing = (time: number) => {
      const input = tense(time)
      return { ...input, directive: { ...input.directive, rest: 'doze' as const } }
    }
    expect(run(300, dozing).fidgets).toBe(0)
    expect(run(300, tense).fidgets).toBeGreaterThan(0)
  }, 30_000)

  it('starts and ends each fidget at the rest hand', () => {
    for (const kind of FIDGET_KINDS) {
      const out = new Float64Array(26)
      addFidget({ kind, seconds: 1.8, count: 2, finger: 0, t: 0 }, out)
      expect(Math.max(...out.map(Math.abs))).toBeLessThan(1e-9)
      addFidget({ kind, seconds: 1.8, count: 2, finger: 0, t: 1.8 }, out)
      expect(Math.max(...out.map(Math.abs))).toBeLessThan(0.5 * DEG)
      out.fill(0)
      addFidget({ kind, seconds: 1.8, count: 2, finger: 0, t: 0.66 }, out)
      expect(Math.max(...out.map(Math.abs))).toBeGreaterThan(5 * DEG)
    }
  })

  it('plays the same hands for the same seed', () => {
    expect(run(60, idleInput, 7).closures).toEqual(run(60, idleInput, 7).closures)
  })
})
