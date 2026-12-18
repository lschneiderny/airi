import type { BodyCollider, BodyPerformanceInput } from './contracts'

import { describe, expect, it } from 'vitest'

import { createRandomStream } from '../random'
import { BODY_CHANNELS, BODY_TICK, channelIndex, DEG, JOINT_LIMITS } from './channels'
import { BodyColliders, BodyCollision, KEY_HEADROOM, proxyColliders } from './collision'
import { createBodyPerformer, createPerformanceLayers } from './index'
import { channelTrace, chisaTraits, fixtureRigs, idleInput, quietInput } from './performance.test-fixtures'
import { BodySkeleton } from './skeleton'

const traits = fixtureRigs[0].traits
const c = channelIndex

describe('performer invariants', () => {
  it('fits a proxy the rest hang lies in, so the arms keep the rig\'s own rest and move', () => {
    // A shoulder bar such as a hair-collision chest body: a horizontal capsule wider than the shoulders, around the
    // shoulder joints, which no projection of a hanging arm clears.
    const { left, right } = traits.arms
    const span = Math.hypot(left.shoulder.x - right.shoulder.x, left.shoulder.y - right.shoulder.y, left.shoulder.z - right.shoulder.z)
    const chest = traits.spineChain[traits.spineChain.length - 1]
    const bar: BodyCollider = { bone: 'spine2', shape: 'capsule', radius: 0.4 * span, length: 1.3 * span, centre: { x: 0, y: left.shoulder.y - chest.y - 0.2 * span, z: left.shoulder.z - chest.z }, rotation: { yaw: 0, pitch: 0, roll: Math.PI / 2 } }
    const rig = { ...traits, colliders: [...proxyColliders(traits), bar] }
    const natural = createBodyPerformer({ traits, seed: 1 }).restChannels()
    const performer = createBodyPerformer({ traits: rig, seed: 1 })
    const rest = performer.restChannels()
    for (const name of ['leftFlex', 'leftAbduct', 'rightFlex', 'rightAbduct'] as const)
      expect(rest[c(name)]).toBeCloseTo(natural[c(name)], 6)
    const collision = new BodyCollision(rig, rest)
    expect(rig.colliders.slice(0, -1).every(proxy => collision.body.fit.get(proxy) === 1)).toBe(true)
    expect(collision.body.fit.get(bar)).toBeLessThan(1)
    expect(collision.capabilities.gestures).toEqual({ left: true, right: true })
    const flex = channelTrace(performer, 4)[c('leftFlex')]
    expect(Math.max(...flex) - Math.min(...flex)).toBeGreaterThan(0.2 * DEG)
    expect(performer.step(idleInput(4)).diagnostics.collisions.count).toBe(0)
  })

  it('leaves out a proxy fitted to nothing, so it no longer repels the arm', () => {
    // A body round the rest elbow: no scale clears the hang, so its fit reaches 0.
    const rest = createBodyPerformer({ traits, seed: 1 }).restChannels()
    const skeleton = new BodySkeleton(traits)
    skeleton.update(rest)
    const elbow = { ...skeleton.arm('left', rest).elbow }
    const chest = traits.spineChain[traits.spineChain.length - 1]
    const ball: BodyCollider = { bone: 'spine2', shape: 'sphere', radius: 0.5, centre: { x: elbow.x - chest.x, y: elbow.y - chest.y, z: elbow.z - chest.z }, rotation: { yaw: 0, pitch: 0, roll: 0 } }
    const proxies = proxyColliders(traits)
    const plain = new BodyCollision({ ...traits, colliders: proxies }, rest.slice())
    const collision = new BodyCollision({ ...traits, colliders: [...proxies, ball] }, rest.slice())
    expect(collision.body.fit.size).toBe(proxies.length + 1)
    expect(collision.body.fit.get(ball)).toBe(0)
    for (const side of ['left', 'right'] as const)
      expect(collision.measure(side, rest).depth).toBe(0)
    expect(collision.distance(elbow.x, elbow.y, elbow.z)).toBe(plain.distance(elbow.x, elbow.y, elbow.z))
  })

  it('rests each arm at the rig\'s own abduction and fits the proxies to that rest, not to the default hang', () => {
    // A ball beside the default rest elbow, toward the body: the default hang leans on it, and a rest 10 degrees
    // further out clears it.
    const natural = createBodyPerformer({ traits, seed: 1 }).restChannels()
    const skeleton = new BodySkeleton(traits)
    skeleton.update(natural)
    const elbow = { ...skeleton.arm('left', natural).elbow }
    const chest = traits.spineChain[traits.spineChain.length - 1]
    const ball: BodyCollider = { bone: 'spine2', shape: 'sphere', radius: 0.3, centre: { x: elbow.x - 0.75 - chest.x, y: elbow.y - chest.y, z: elbow.z - chest.z }, rotation: { yaw: 0, pitch: 0, roll: 0 } }
    const colliders = [...proxyColliders(traits), ball]
    const wide = { ...traits, arms: { ...traits.arms, left: { ...traits.arms.left, restAbduct: traits.arms.left.restAbduct + 10 * DEG } } }
    const rest = createBodyPerformer({ traits: wide, seed: 1 }).restChannels()
    // The seed's offsets ride on the rig's abduction; the other side and every other angle keep the default pose.
    expect(rest[c('leftAbduct')] - natural[c('leftAbduct')]).toBeCloseTo(10 * DEG, 6)
    expect(rest[c('rightAbduct')]).toBe(natural[c('rightAbduct')])
    expect(rest[c('leftFlex')]).toBe(natural[c('leftFlex')])

    const atDefault = new BodyCollision({ ...traits, colliders }, natural.slice())
    expect(atDefault.body.fit.get(ball)).toBeGreaterThan(0)
    expect(atDefault.body.fit.get(ball)).toBeLessThan(1)
    // At the rig's own rest the ball keeps its size, so the corrector still keeps an arm out of it.
    const atRigRest = new BodyCollision({ ...wide, colliders }, rest.slice())
    expect(atRigRest.body.fit.get(ball)).toBe(1)
    expect(atRigRest.measure('left', natural, KEY_HEADROOM).depth).toBeGreaterThan(0)
    expect(atRigRest.measure('left', rest, KEY_HEADROOM).depth).toBe(0)
  })

  it('keys each collider\'s fit by the collider itself, whatever its place in the list', () => {
    // A ball beside the rest elbow, which the fit shrinks, between the trunk and the head proxies.
    const rest = createBodyPerformer({ traits, seed: 1 }).restChannels()
    const skeleton = new BodySkeleton(traits)
    skeleton.update(rest)
    const elbow = { ...skeleton.arm('left', rest).elbow }
    const chest = traits.spineChain[traits.spineChain.length - 1]
    const ball: BodyCollider = { bone: 'spine2', shape: 'sphere', radius: 0.3, centre: { x: elbow.x - 0.75 - chest.x, y: elbow.y - chest.y, z: elbow.z - chest.z }, rotation: { yaw: 0, pitch: 0, roll: 0 } }
    const [trunk, head] = proxyColliders(traits)
    const forward = new BodyCollision({ ...traits, colliders: [trunk, ball, head] }, rest.slice())
    const reordered = new BodyCollision({ ...traits, colliders: [ball, head, trunk] }, rest.slice())
    expect(forward.body.fit.get(ball)).toBeGreaterThan(0)
    expect(forward.body.fit.get(ball)).toBeLessThan(1)
    for (const collider of [trunk, ball, head])
      expect(reordered.body.fit.get(collider)).toBe(forward.body.fit.get(collider))
  })

  it('reads the rest the corrector starts from and never writes it', () => {
    // The left elbow bent past its limit: a constructor that corrected its start clamped it in the caller's buffer.
    const given = createBodyPerformer({ traits, seed: 1 }).restChannels()
    given[c('leftElbow')] = JOINT_LIMITS[c('leftElbow')][1] + 20 * DEG
    const before = given.slice()
    // eslint-disable-next-line no-new -- the constructor is the call under test.
    new BodyCollision(traits, given)
    expect(given).toEqual(before)
  })

  it('keeps every collider as given in the query, which fits nothing', () => {
    const natural = createBodyPerformer({ traits, seed: 1 }).restChannels()
    const skeleton = new BodySkeleton(traits)
    skeleton.update(natural)
    const elbow = { ...skeleton.arm('left', natural).elbow }
    const chest = traits.spineChain[traits.spineChain.length - 1]
    const ball: BodyCollider = { bone: 'spine2', shape: 'sphere', radius: 0.5, centre: { x: elbow.x - chest.x, y: elbow.y - chest.y, z: elbow.z - chest.z }, rotation: { yaw: 0, pitch: 0, roll: 0 } }
    const whole = new BodyColliders(traits, [ball])
    whole.prepare(natural)
    expect(whole.list).toEqual([ball])
    expect(whole.measure('left', natural).depth).toBeGreaterThan(0.5)
  })

  it('searches the arm forms again for another seed of the same rig, whose rest hang differs', () => {
    // Bodies beside the thighs, near the rest hands: whether the hair tuck is reachable depends on the seed's rest hang.
    const ball: BodyCollider = { bone: 'hips', shape: 'sphere', radius: 0.8, centre: { x: 2.4, y: -2, z: 1.4 }, rotation: { yaw: 0, pitch: 0, roll: 0 } }
    const rig = { ...chisaTraits, colliders: [...chisaTraits.colliders, ball, { ...ball, centre: { ...ball.centre, x: -2.4 } }] }
    const hairTouch = (traits: typeof rig, seed: number) => createBodyPerformer({ traits, seed }).step(quietInput(0)).capabilities.hairTouch
    expect(hairTouch({ ...rig }, 3)).toBe(true)
    expect(hairTouch({ ...rig }, 1)).toBe(false)
    // One traits object: the second seed must not reuse the first seed's answer.
    expect([hairTouch(rig, 1), hairTouch(rig, 3)]).toEqual([false, true])
  })

  it('moves a performer as it would alone, whatever an earlier performer on the same rig solved', () => {
    // An angry stance raises the shoulders before the thinking hand; no key an earlier performer solved may carry it over.
    const held = (emotion: 'angry' | 'think') => (time: number): BodyPerformanceInput => ({ ...idleInput(time), held: { emotion, strength: 1, level: 1, side: 1 } })
    const performer = (rig: typeof chisaTraits) => createBodyPerformer({ traits: rig, seed: 1, layers: createPerformanceLayers({ traits: rig, seed: 1 }) })
    const alone = channelTrace(performer({ ...chisaTraits }), 6, held('think'))
    const rig = { ...chisaTraits }
    const earlier = performer(rig)
    channelTrace(earlier, 10, time => held(time < 4 ? 'angry' : 'think')(time))
    expect(channelTrace(performer(rig), 6, held('think'))).toEqual(alone)
    earlier.reset()
    expect(channelTrace(earlier, 6, held('think'))).toEqual(alone)
  })

  it('counts no corrector fallback while the arms clear the proxies on their own', () => {
    const performer = createBodyPerformer({ traits, seed: 1 })
    let frame = performer.step(idleInput(0))
    for (let i = 1; i < 480; i++)
      frame = performer.step(idleInput(i / 120))
    expect(frame.diagnostics.corrector).toEqual({ capHits: 0, guardScans: 0 })
    expect(frame.diagnostics.collisions.count).toBe(0)
  })

  it('keeps a neutral toe at zero when the rig has a deforming toe bone', () => {
    const rig = { ...traits, feet: { ...traits.feet, left: { ...traits.feet.left, toeBend: true } } }
    const performer = createBodyPerformer({ traits: rig, seed: 1 })
    const frame = performer.step(quietInput())
    expect(frame.channels[c('leftToeBend')]).toBe(0)
    expect(performer.restChannels()[c('leftToeBend')]).toBe(0)
  })

  it('replays bit-equal seeds and resets the complete state, while distinct seeds differ', () => {
    const first = createBodyPerformer({ traits, seed: 1 })
    const twin = createBodyPerformer({ traits, seed: 1 })
    const other = createBodyPerformer({ traits, seed: 2 })
    const saved: number[][] = []
    let different = false
    for (let i = 0; i < 720; i++) {
      const input = idleInput(i / 120)
      const a = first.step(input).channels.slice()
      expect(a).toEqual(twin.step(input).channels)
      const differentSeed = other.step(input).channels
      different ||= a.some((x, j) => x !== differentSeed[j])
      saved.push(Array.from(a))
    }
    expect(different).toBe(true)
    first.reset()
    for (let i = 0; i < saved.length; i++)
      expect(Array.from(first.step(idleInput(i / 120)).channels)).toEqual(saved[i])
  })

  it('agrees at common display times through a 30/60/120/144 Hz interpolating clock', () => {
    function run(hz: number) {
      const performer = createBodyPerformer({ traits, seed: 1 })
      const samples: number[][] = []
      let tick = 0
      let frame: Float32Array = performer.restChannels()
      for (let display = 1; display <= hz * 6; display++) {
        const from = (display - 1) / hz
        const to = display / hz
        while ((tick + 1) * BODY_TICK <= to + 1e-10) {
          const time = (tick + 1) * BODY_TICK
          const fraction = (time - from) / (to - from)
          const yaw = from * 0.08 + (to * 0.08 - from * 0.08) * fraction
          const input = idleInput(time)
          frame = performer.step({ ...input, gaze: { ...input.gaze, yaw } }).channels
          tick++
        }
        if (display % hz === 0)
          samples.push(Array.from(frame))
      }
      return samples
    }
    const reference = run(120)
    expect(reference[0]).not.toEqual(reference[5])
    for (const hz of [30, 60, 144]) {
      const samples = run(hz)
      for (let t = 0; t < samples.length; t++) {
        for (let j = 0; j < BODY_CHANNELS.length; j++)
          expect(Math.abs(samples[t][j] - reference[t][j])).toBeLessThan(1e-6)
      }
    }
  })

  it('keeps all channels finite, within anatomical bounds, and continuous under random target cuts', () => {
    const performer = createBodyPerformer({ traits, seed: 11 })
    const random = createRandomStream(27)
    let previous = performer.restChannels()
    let maxChange = 0
    let finite = true
    let eyeYaw = 0
    let eyePitch = 0
    const minima = new Float64Array(BODY_CHANNELS.length).fill(Infinity)
    const maxima = new Float64Array(BODY_CHANNELS.length).fill(-Infinity)
    for (let tick = 0; tick < 3600; tick++) {
      const input = idleInput(tick / 120)
      const frame = performer.step({
        ...input,
        head: { ...input.head, attitude: { yaw: random() * 3 - 1.5, pitch: random() * 2 - 1, roll: random() - 0.5 } },
        gaze: { ...input.gaze, yaw: (random() * 2 - 1) * Math.PI, pitch: random() - 0.5, saccadeSeq: tick },
        posture: { amplitude: random() * 2, shiftRate: 1, support: random() * 2 - 1 },
      })
      for (let j = 0; j < frame.channels.length; j++) {
        finite &&= Number.isFinite(frame.channels[j])
        minima[j] = Math.min(minima[j], frame.channels[j])
        maxima[j] = Math.max(maxima[j], frame.channels[j])
        maxChange = Math.max(maxChange, Math.abs(frame.channels[j] - previous[j]))
      }
      eyeYaw = Math.max(eyeYaw, Math.abs(frame.eyes.yaw))
      eyePitch = Math.max(eyePitch, Math.abs(frame.eyes.pitch))
      previous = frame.channels.slice()
    }
    expect(finite).toBe(true)
    for (let j = 0; j < minima.length; j++) {
      expect(minima[j]).toBeGreaterThanOrEqual(JOINT_LIMITS[j][0] - 1e-7)
      expect(maxima[j]).toBeLessThanOrEqual(JOINT_LIMITS[j][1] + 1e-7)
    }
    expect(eyeYaw).toBeLessThanOrEqual(traits.eyeYawLimit)
    expect(eyePitch).toBeLessThanOrEqual(traits.eyePitchLimit)
    expect(maxChange).toBeGreaterThan(1e-5)
    expect(maxChange).toBeLessThan(12 * DEG)
  })

  it.each(fixtureRigs)('clears torso and head proxies for 60 seconds of extremes on $name', ({ traits }) => {
    const performer = createBodyPerformer({ traits, seed: 1 })
    const checker = new BodyCollision(traits, performer.restChannels())
    let maxDepth = 0
    let movement = 0
    for (let tick = 0; tick < 60 * 120; tick++) {
      const input = idleInput(tick / 120)
      const support = tick % 960 < 480 ? -1 : 1
      const frame = performer.step({
        ...input,
        posture: { ...input.posture, support },
        gaze: { ...input.gaze, yaw: support * 80 * DEG, pitch: Math.sin(tick / 240) * 20 * DEG, saccadeSeq: Math.floor(tick / 480) },
      })
      checker.prepare(frame.channels)
      maxDepth = Math.max(maxDepth, checker.measure('left', frame.channels).depth, checker.measure('right', frame.channels).depth)
      movement = Math.max(movement, Math.abs(frame.channels[c('hipsRoll')]))
    }
    expect(movement).toBeGreaterThan(DEG)
    expect(maxDepth).toBe(0)
  })

  it('clears the arms against the trunk another writer shows, and keeps its own trunk', () => {
    // Another writer leans her trunk well over to her left: the left arm would hang into the hips and thigh.
    const trunk = new Float32Array(BODY_CHANNELS.length)
    trunk[c('hipsRoll')] = 6 * DEG
    for (const name of ['lowerRoll', 'midRoll', 'upperRoll'] as const)
      trunk[c(name)] = -8 * DEG
    const checker = new BodyCollision(chisaTraits, createBodyPerformer({ traits: chisaTraits, seed: 1 }).restChannels())
    const alone = createBodyPerformer({ traits: chisaTraits, seed: 1 })
    const depth = (given: boolean) => {
      const performer = createBodyPerformer({ traits: chisaTraits, seed: 1 })
      let deepest = 0
      for (let tick = 0; tick < 2 * 120; tick++) {
        const frame = performer.step({ ...quietInput(tick / 120), trunk: given ? trunk : null })
        if (given) {
          const own = alone.step(quietInput(tick / 120)).channels
          for (let k = c('hipsYaw'); k <= c('headRoll'); k++)
            expect(frame.channels[k]).toBe(own[k])
        }
        // Measured against the trunk she shows, whoever drives it.
        const shown = frame.channels.slice()
        shown.set(trunk.subarray(c('hipsYaw'), c('headRoll') + 1), c('hipsYaw'))
        checker.prepare(shown)
        deepest = Math.max(deepest, checker.measure('left', shown).depth, checker.measure('right', shown).depth)
      }
      return deepest
    }
    expect(depth(false)).toBeGreaterThan(0)
    expect(depth(true)).toBe(0)
  })

  it('keeps follower state warm under clip ownership without scaling it twice', () => {
    const visible = createBodyPerformer({ traits, seed: 9 })
    const owned = createBodyPerformer({ traits, seed: 9 })
    let travelled = 0
    for (let i = 0; i < 600; i++) {
      const input = idleInput(i / 120)
      const hidden: BodyPerformanceInput = { ...input, owned: { ...input.owned, leftArm: i < 500 ? 1 : 0 } }
      const a = visible.step(input).channels
      const b = owned.step(hidden).channels
      expect(b).toEqual(a)
      travelled += Math.abs(a[c('leftFlex')])
    }
    expect(travelled).toBeGreaterThan(1)
  })

  it('drops pelvis translation without leg IK while retaining weight rotation', () => {
    const performer = createBodyPerformer({ traits: { ...traits, legIk: false }, seed: 1 })
    let rotation = 0
    for (let i = 0; i < 600; i++) {
      const input = quietInput(i / 120)
      const frame = performer.step({ ...input, posture: { ...input.posture, support: 1 } })
      expect(frame.pelvis).toEqual({ x: 0, y: 0, z: 0 })
      rotation = frame.channels[c('hipsRoll')]
    }
    expect(rotation).toBeLessThan(-DEG)
  })
})
