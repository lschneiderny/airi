import type { BodyCollider } from './contracts'

import { describe, expect, it } from 'vitest'

import { otherShoulderBranch, solveArmKey } from './arm-key'
import { ARM_START, BODY_CHANNELS, channelIndex, DEG } from './channels'
import { BodyCollision, colliderDistance, easeBackSwing, fitBody, guardBody, proxyColliders } from './collision'
import { createBodyPerformer } from './index'
import { fixtureRigs } from './performance.test-fixtures'
import { BodySkeleton, spineWeights } from './skeleton'

const traits = fixtureRigs[0].traits

describe('canonical geometry', () => {
  it.each([1, 2, 3, 4])('preserves total torso yaw across a %i-bone curve', (count) => {
    const chain = Array.from({ length: count }, (_, i) => ({ x: 0, y: 11 + i, z: 0 }))
    const weights = spineWeights(chain)
    for (let k = 0; k < 3; k++) {
      let sum = 0
      for (let i = 0; i < count; i++)
        sum += weights[i * 3 + k]
      expect(sum).toBeCloseTo(1, 12)
    }
    const skeleton = new BodySkeleton({ ...traits, spineChain: chain })
    const channels = new Float32Array(BODY_CHANNELS.length)
    channels[channelIndex('lowerYaw')] = 0.12
    channels[channelIndex('midYaw')] = -0.07
    channels[channelIndex('upperYaw')] = 0.04
    skeleton.update(channels)
    const head = skeleton.frames.head
    expect(Math.atan2(head[2], head[8])).toBeCloseTo(0.12 - 0.07 + 0.04, 6)
  })

  it.each(['left', 'right'] as const)('hangs the %s arm from its parent link, so a turn of the links above it leaves the shoulder where it was (issue 502)', (side) => {
    // A chain that runs above the shoulders: the arm hangs from the second of four links.
    const chain = [11, 13, 13.6, 14.2].map(y => ({ x: 0, y, z: 0 }))
    const lowered = { ...traits, spineChain: chain, arms: { ...traits.arms, [side]: { ...traits.arms[side], parentLink: 1 } } }
    const shoulder = (rig: typeof traits, upper: number) => {
      const channels = new Float32Array(BODY_CHANNELS.length)
      channels[channelIndex('lowerRoll')] = 0.1
      channels[channelIndex('upperRoll')] = upper
      channels[channelIndex('upperPitch')] = -upper
      const skeleton = new BodySkeleton(rig)
      skeleton.update(channels)
      const at = skeleton.arm(side, channels).shoulder
      return { x: at.x, y: at.y, z: at.z }
    }
    // The upper control also turns the parent link a little, so compare against the parent frame, not a fixed point.
    const skeleton = new BodySkeleton(lowered)
    for (const upper of [0, 0.3]) {
      const channels = new Float32Array(BODY_CHANNELS.length)
      channels[channelIndex('lowerRoll')] = 0.1
      channels[channelIndex('upperRoll')] = upper
      channels[channelIndex('upperPitch')] = -upper
      skeleton.update(channels)
      const frame = skeleton.frames.spine1
      expect(skeleton.armFrame(side)).toBe(frame)
      const arm = traits.arms[side]
      const local = { x: arm.shoulder.x - chain[1].x, y: arm.shoulder.y - chain[1].y, z: arm.shoulder.z - chain[1].z }
      const expected = {
        x: frame[0] * local.x + frame[1] * local.y + frame[2] * local.z + frame[9],
        y: frame[3] * local.x + frame[4] * local.y + frame[5] * local.z + frame[10],
        z: frame[6] * local.x + frame[7] * local.y + frame[8] * local.z + frame[11],
      }
      const at = skeleton.arm(side, channels).shoulder
      expect(Math.hypot(at.x - expected.x, at.y - expected.y, at.z - expected.z)).toBeLessThan(1e-9)
    }
    // Without a parent link the arm hangs from the last link, as before, and the same turn moves its shoulder further.
    const last = { ...traits, spineChain: chain }
    const moved = (rig: typeof traits) => {
      const a = shoulder(rig, 0)
      const b = shoulder(rig, 0.3)
      return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
    }
    expect(moved(last)).toBeGreaterThan(moved(lowered) + 0.1)
  })

  it.each(['left', 'right'] as const)('solves a shoulder-relative arm key back to its target on the %s', (side) => {
    const arm = traits.arms[side]
    const upperLength = Math.hypot(arm.upperArm.x, arm.upperArm.y, arm.upperArm.z)
    const forearmLength = Math.hypot(arm.forearm.x, arm.forearm.y, arm.forearm.z)
    const key = { hand: [0.2, -0.5, 0.45] as const, swivel: 0.2, pron: 0, wflex: 0, wdev: 0 }
    const solution = solveArmKey(key, { side, upperLength, forearmLength })
    expect(solution).not.toBeNull()
    if (!solution)
      throw new Error('Reachable key was refused')
    const channels = new Float32Array(BODY_CHANNELS.length)
    const start = ARM_START[side]
    channels[start + 2] = solution.flex
    channels[start + 3] = solution.abduct
    channels[start + 4] = solution.twist
    channels[start + 5] = solution.elbow
    const skeleton = new BodySkeleton(traits)
    skeleton.update(channels)
    const pose = skeleton.arm(side, channels)
    const length = upperLength + forearmLength
    const target = {
      x: pose.shoulder.x + (side === 'left' ? 1 : -1) * key.hand[0] * length,
      y: pose.shoulder.y + key.hand[1] * length,
      z: pose.shoulder.z + key.hand[2] * length,
    }
    expect(Math.hypot(pose.wrist.x - target.x, pose.wrist.y - target.y, pose.wrist.z - target.z)).toBeLessThan(length * 1e-6)
    expect(solveArmKey({ ...key, hand: [2, 0, 0] }, { side, upperLength, forearmLength })).toBeNull()
  })

  it.each(['left', 'right'] as const)('poses the same %s arm on the shoulder\'s other branch, abducted past 90 degrees', (side) => {
    const arm = traits.arms[side]
    const upperLength = Math.hypot(arm.upperArm.x, arm.upperArm.y, arm.upperArm.z)
    const forearmLength = Math.hypot(arm.forearm.x, arm.forearm.y, arm.forearm.z)
    const skeleton = new BodySkeleton(traits)
    const start = ARM_START[side]
    const posed = (angles: { flex: number, abduct: number, twist: number, elbow: number }) => {
      const channels = new Float32Array(BODY_CHANNELS.length)
      channels.set([angles.flex, angles.abduct, angles.twist, angles.elbow], start + 2)
      skeleton.update(channels)
      const { elbow, wrist } = skeleton.arm(side, channels)
      return [elbow.x, elbow.y, elbow.z, wrist.x, wrist.y, wrist.z]
    }
    // A hand up and behind the head, the elbow swung up and out.
    const solution = solveArmKey({ hand: [0.03, 0.19, -0.28], swivel: -1.5, pron: 0, wflex: 0, wdev: 0 }, { side, upperLength, forearmLength })!
    const other = otherShoulderBranch(solution, side)
    expect(Math.abs(other.abduct)).toBeGreaterThan(Math.PI / 2)
    const [a, b] = [posed(solution), posed(other)]
    expect(Math.max(...a.map((value, i) => Math.abs(value - b[i])))).toBeLessThan((upperLength + forearmLength) * 1e-6)
  })

  it('solves a key to the same arm angles on both sides, so a swivel turns both elbows outward', () => {
    const key = { hand: [-0.05, -0.5, 0.42] as const, swivel: 20 * DEG, pron: 0, wflex: 0, wdev: 0 }
    const rig = (side: 'left' | 'right') => {
      const arm = traits.arms[side]
      return { side, upperLength: Math.hypot(arm.upperArm.x, arm.upperArm.y, arm.upperArm.z), forearmLength: Math.hypot(arm.forearm.x, arm.forearm.y, arm.forearm.z) }
    }
    const left = solveArmKey(key, rig('left'))
    const right = solveArmKey(key, rig('right'))
    expect(left).not.toBeNull()
    expect(right).not.toBeNull()
    for (const angle of ['flex', 'abduct', 'twist', 'elbow'] as const)
      expect(right?.[angle]).toBeCloseTo(left?.[angle] ?? Number.NaN, 6)
    expect(left?.abduct).toBeGreaterThan(solveArmKey({ ...key, swivel: 0 }, rig('left'))?.abduct ?? Infinity)
  })

  it('uses surface distances and outward normals for sphere, capsule and box proxies', () => {
    const base = { bone: 'hips', centre: { x: 0, y: 0, z: 0 }, rotation: { yaw: 0, pitch: 0, roll: 0 } } as const
    const shapes: BodyCollider[] = [
      { ...base, shape: 'sphere', radius: 1 },
      { ...base, shape: 'capsule', radius: 1, length: 2 },
      { ...base, shape: 'box', halfSize: { x: 1, y: 1, z: 1 } },
    ]
    const normal = { x: 0, y: 0, z: 0 }
    for (const shape of shapes) {
      expect(colliderDistance(shape, { x: 2, y: 0, z: 0 }, normal)).toBeCloseTo(1)
      expect(normal).toEqual({ x: 1, y: 0, z: 0 })
      expect(colliderDistance(shape, { x: 0.5, y: 0, z: 0 }, normal)).toBeLessThan(0)
    }
  })

  it.each(fixtureRigs)('corrects an actual arm-body crossing on $name', ({ traits }) => {
    const channels = createBodyPerformer({ traits, seed: 1 }).restChannels()
    const collision = new BodyCollision(traits, channels)
    channels[channelIndex('leftAbduct')] = -15 * DEG
    channels[channelIndex('leftFlex')] = 0
    channels[channelIndex('leftElbow')] = 3 * DEG
    collision.prepare(channels)
    expect(collision.measure('left', channels).depth).toBeGreaterThan(0)
    collision.correct(channels, 1)
    collision.prepare(channels)
    expect(collision.measure('left', channels).depth).toBe(0)
    expect(collision.correction.left).toBeGreaterThan(0)
  })

  it('clears an arm another writer drew without holding it to the joint limits', () => {
    const performer = createBodyPerformer({ traits, seed: 1 })
    const rest = performer.restChannels()
    const collision = new BodyCollision(traits, rest)
    // Into the trunk, with an elbow bent past the performer's 142 degree limit.
    const drawn = rest.slice()
    drawn[channelIndex('leftAbduct')] = -15 * DEG
    drawn[channelIndex('leftFlex')] = 0
    drawn[channelIndex('leftElbow')] = 150 * DEG
    collision.prepare(drawn)
    expect(collision.measure('left', drawn).depth).toBeGreaterThan(0)
    const cleared = drawn.slice()
    performer.clearArms(cleared, { left: true, right: true })
    collision.prepare(cleared)
    expect(collision.measure('left', cleared).depth).toBe(0)
    // The projection turns the arm out by a few degrees; the elbow is not stepped back onto its limit.
    expect(cleared[channelIndex('leftElbow')]).toBeGreaterThan(145 * DEG)
    expect(Math.abs(cleared[channelIndex('leftAbduct')] - drawn[channelIndex('leftAbduct')])).toBeLessThan(10 * DEG)
    // The right arm, already clear, and the hand are left as drawn.
    for (const name of ['rightFlex', 'rightAbduct', 'rightElbow', 'leftPron', 'leftWflex'] as const)
      expect(cleared[channelIndex(name)]).toBe(drawn[channelIndex(name)])
  })

  it('lets a held arm follow its request instead of freezing', () => {
    // Bodies on the hips round where the shoulders go when the trunk leans 60 degrees forward: the upright rest hang
    // clears them, the leaned trunk puts every arm pose inside them, so the arms hold.
    const traits = fixtureRigs[0].traits
    const rest = createBodyPerformer({ traits, seed: 1 }).restChannels()
    const lean = rest.slice()
    for (const name of ['lowerPitch', 'midPitch', 'upperPitch'] as const)
      lean[channelIndex(name)] = 20 * DEG
    const skeleton = new BodySkeleton(traits)
    skeleton.update(lean)
    const shoulder = { ...skeleton.arm('left', lean).shoulder }
    const { upperArm, forearm } = traits.arms.left
    const length = Math.hypot(upperArm.x, upperArm.y, upperArm.z) + Math.hypot(forearm.x, forearm.y, forearm.z)
    const ball = (x: number): BodyCollider => ({ bone: 'hips', shape: 'sphere', radius: 0.4 * length, centre: { x: x - traits.hips.x, y: shoulder.y - traits.hips.y, z: shoulder.z - traits.hips.z }, rotation: { yaw: 0, pitch: 0, roll: 0 } })
    const collision = new BodyCollision({ ...traits, colliders: [ball(shoulder.x), ball(-shoulder.x)] }, rest.slice())
    expect([...collision.body.fit.values()]).toEqual([1, 1])
    const flex = channelIndex('leftFlex')
    let channels = lean
    for (let tick = 1; tick <= 240; tick++) {
      channels = lean.slice()
      channels[flex] = 60 * DEG
      collision.correct(channels, tick)
    }
    expect(collision.collisions.count).toBe(480)
    // The held arm reaches its request at the persistent correction's 0.3 s: 2 s is more than six of them.
    expect(channels[flex]).toBeCloseTo(60 * DEG, 2)
  })

  it.each(fixtureRigs)('moves an arm continuously while it grazes into a proxy and out again on $name', ({ traits }) => {
    const rest = createBodyPerformer({ traits, seed: 1 }).restChannels()
    const collision = new BodyCollision(traits, rest)
    const abduct = channelIndex('leftAbduct')
    const probe = rest.slice()
    probe[channelIndex('leftFlex')] = 0
    probe[channelIndex('leftElbow')] = 3 * DEG
    collision.prepare(probe)
    let clear = 10 * DEG
    let inside = -15 * DEG
    for (let i = 0; i < 40; i++) {
      probe[abduct] = (clear + inside) / 2
      if (collision.measure('left', probe).depth > 0)
        inside = probe[abduct]
      else
        clear = probe[abduct]
    }
    // A slow idle drift (0.6 deg/s) crosses the contact abduction by 0.5 deg and returns.
    const step = 0.005 * DEG
    const path = [...Array.from({ length: 200 }, (_, i) => clear + 0.5 * DEG - i * step), ...Array.from({ length: 200 }, (_, i) => clear - 0.5 * DEG + i * step)]
    const arm = [2, 3, 4, 5].map(j => ARM_START.left + j)
    const output: number[][] = []
    for (const target of path) {
      const channels = probe.slice()
      channels[abduct] = target
      collision.correct(channels, output.length + 1)
      expect(collision.penetration.left).toBe(0)
      output.push(arm.map(index => channels[index]))
    }
    let jerk = 0
    for (let t = 2; t < output.length; t++)
      jerk = Math.max(jerk, ...arm.map((_, j) => Math.abs(output[t][j] - 2 * output[t - 1][j] + output[t - 2][j])))
    // A one-sixteenth guard-blend step is 2-4 deg; the approach itself changes velocity by at most 0.005 deg per tick.
    expect(jerk / DEG).toBeLessThan(0.02)
  })

  it.each(fixtureRigs)('moves an arm continuously through a forced deep forearm contact with no fallback on $name', ({ traits }) => {
    const rest = createBodyPerformer({ traits, seed: 1 }).restChannels()
    const collision = new BodyCollision(traits, rest)
    const arm = [2, 3, 4, 5].map(j => ARM_START.left + j)
    // The forearm folds across the chest from the side in 0.5 s, holds 0.5 s and unfolds: a hand-to-chest gone too deep.
    const key = [0, -20 * DEG, 0, 140 * DEG]
    const ease = (u: number) => u * u * u * (10 - 15 * u + 6 * u * u)
    const input: number[][] = []
    const output: number[][] = []
    for (let tick = 0; tick < 180; tick++) {
      const time = tick / 120
      const s = ease(time < 0.5 ? time / 0.5 : time < 1 ? 1 : Math.max(0, 1.5 - time) / 0.5)
      const channels = rest.slice()
      arm.forEach((index, k) => channels[index] = rest[index] + (key[k] - rest[index]) * s)
      input.push(arm.map(index => channels[index]))
      collision.correct(channels, tick + 1)
      output.push(arm.map(index => channels[index]))
    }
    let speed = 0
    let jerk = 0
    for (let t = 2; t < output.length; t++) {
      for (let j = 0; j < arm.length; j++) {
        speed = Math.max(speed, Math.abs(input[t][j] - input[t - 1][j]))
        jerk = Math.max(jerk, Math.abs(output[t][j] - 2 * output[t - 1][j] + output[t - 2][j]))
      }
    }
    expect(collision.corrector).toEqual({ capHits: 0, guardScans: 0 })
    expect(collision.collisions.count).toBe(0)
    // Stopping the incoming motion dead at the surface changes velocity by at most the input's own per-tick speed; the
    // one-sixteenth guard step jumped by 5 to 8 degrees per tick squared here.
    expect(jerk).toBeLessThan(speed)
  })

  it.each(fixtureRigs.flatMap(rig => (['leg', 'trunk'] as const).map(body => ({ ...rig, body }))))('slows an arm that meets a $body body while she walks over several ticks instead of stopping it in one on $name', ({ traits, body }) => {
    const legs = traits.legs
    if (!legs)
      throw new TypeError('The fixture rigs have leg joints')
    const rest = createBodyPerformer({ traits, seed: 1 }).restChannels()
    const pose = (abduct: number) => {
      const channels = rest.slice()
      channels[channelIndex('leftFlex')] = 0
      channels[channelIndex('leftElbow')] = 3 * DEG
      channels[channelIndex('leftAbduct')] = abduct
      return channels
    }
    // A body where the wrist hangs at -8 degrees of abduction, either a thigh or a trunk proxy that does not turn with the
    // legs; the gait carries the legs with the ankles at bind, so the leg holds still and either body stays there.
    const skeleton = new BodySkeleton(traits)
    skeleton.update(rest)
    const wrist = skeleton.arm('left', pose(-8 * DEG)).wrist
    const thigh: BodyCollider = { bone: 'hips', shape: 'sphere', radius: 0.5, centre: { x: wrist.x - traits.hips.x, y: wrist.y - traits.hips.y, z: wrist.z - traits.hips.z }, rotation: { yaw: 0, pitch: 0, roll: 0 }, ...(body === 'leg' ? { leg: { side: 'left', segment: 'thigh' } as const } : {}) }
    const rig = { ...traits, colliders: [...proxyColliders(traits), thigh] }
    const collision = new BodyCollision(rig, rest)
    const gait = { weight: 1, support: 0, mode: 'walking' as const, walkForm: true, channels: rest, ankles: { left: legs.left.ankle, right: legs.right.ankle } }
    const arm = [2, 3, 4, 5].map(j => ARM_START.left + j)
    // A walking swing speed, 60 deg/s, carries the hanging arm inward from 10 degrees of abduction into the body.
    const speed = 0.5 * DEG
    const output: number[][] = []
    for (let tick = 0; tick < 60; tick++) {
      const channels = pose(10 * DEG - tick * speed)
      collision.correct(channels, tick + 1, gait)
      expect(collision.penetration.left).toBe(0)
      output.push(arm.map(index => channels[index]))
    }
    let jerk = 0
    for (let t = 2; t < output.length; t++)
      jerk = Math.max(jerk, ...arm.map((_, j) => Math.abs(output[t][j] - 2 * output[t - 1][j] + output[t - 2][j])))
    // Stopped dead at the margin, one tick takes 0.6 to 0.9 of the approach speed out on these rigs; eased through the
    // skin, the stop spreads over four or five ticks and none takes half of it.
    expect(collision.corrector).toEqual({ capHits: 0, guardScans: 0 })
    expect(jerk).toBeLessThan(speed / 2)
  })

  it.each(fixtureRigs)('bends the elbow continuously while a walking forearm swings through a contact beside the hip on $name', ({ traits }) => {
    const legs = traits.legs
    if (!legs)
      throw new TypeError('The fixture rigs have leg joints')
    const rest = createBodyPerformer({ traits, seed: 1 }).restChannels()
    const pose = (flex: number) => {
      const channels = rest.slice()
      channels[channelIndex('leftFlex')] = flex
      channels[channelIndex('leftElbow')] = 10 * DEG
      channels[channelIndex('leftAbduct')] = -4 * DEG
      return channels
    }
    // A body beside the hip where the hanging wrist is: its push is mostly abduction, and its flexion part changes sign
    // as the arm swings from in front of it to behind it.
    const skeleton = new BodySkeleton(traits)
    skeleton.update(rest)
    const wrist = skeleton.arm('left', pose(0)).wrist
    const { upperArm, forearm } = traits.arms.left
    const length = Math.hypot(upperArm.x, upperArm.y, upperArm.z) + Math.hypot(forearm.x, forearm.y, forearm.z)
    const side: BodyCollider = { bone: 'hips', shape: 'sphere', radius: 0.1 * length, centre: { x: wrist.x - 0.1 * length - traits.hips.x, y: wrist.y - traits.hips.y, z: wrist.z - traits.hips.z }, rotation: { yaw: 0, pitch: 0, roll: 0 } }
    const collision = new BodyCollision({ ...traits, colliders: [...proxyColliders(traits), side] }, rest)
    const gait = { weight: 1, support: 0, mode: 'walking' as const, walkForm: true, channels: rest, ankles: { left: legs.left.ankle, right: legs.right.ankle } }
    const elbow = ARM_START.left + 5
    const output: number[] = []
    // The arm swings from 12 degrees forward to 12 back at a walking 60 deg/s.
    for (let tick = 0; tick < 48; tick++) {
      const channels = pose(12 * DEG - tick * 0.5 * DEG)
      collision.correct(channels, tick + 1, gait)
      output.push(channels[elbow])
    }
    // The forearm's contact bends the elbow.
    expect(Math.max(...output) / DEG).toBeGreaterThan(10.2)
    let jerk = 0
    for (let t = 2; t < output.length; t++)
      jerk = Math.max(jerk, Math.abs(output[t] - 2 * output[t - 1] + output[t - 2]))
    // The whole turn signed by its flexion part reversed the elbow's push in one tick, 0.11 to 0.13 degrees per tick
    // squared on these rigs; taking the flexion part keeps it near 0.02.
    expect(jerk / DEG).toBeLessThan(0.05)
  })

  it.each(fixtureRigs)('keeps the push\'s speed continuous when the deepest contact moves from the forearm to the upper arm on $name', ({ traits }) => {
    const legs = traits.legs
    if (!legs)
      throw new TypeError('The fixture rigs have leg joints')
    const rest = createBodyPerformer({ traits, seed: 1 }).restChannels()
    const pose = (flex: number, elbow: number) => {
      const channels = rest.slice()
      channels[channelIndex('leftFlex')] = flex
      channels[channelIndex('leftElbow')] = elbow
      channels[channelIndex('leftAbduct')] = 14 * DEG
      return channels
    }
    // Two bodies behind the hip, as a tail is: a large one where the wrist goes 10 degrees into the back swing, and a
    // small one where the upper arm goes at 40.
    const { upperArm, forearm } = traits.arms.left
    const length = Math.hypot(upperArm.x, upperArm.y, upperArm.z) + Math.hypot(forearm.x, forearm.y, forearm.z)
    const skeleton = new BodySkeleton(traits)
    skeleton.update(rest)
    const wrist = skeleton.arm('left', pose(-10 * DEG, 3 * DEG)).wrist
    const swung = skeleton.arm('left', pose(-40 * DEG, 3 * DEG))
    const upper = { x: (swung.shoulder.x + 3 * swung.elbow.x) / 4, y: (swung.shoulder.y + 3 * swung.elbow.y) / 4, z: (swung.shoulder.z + 3 * swung.elbow.z) / 4 }
    const ball = (at: { x: number, y: number, z: number }, radius: number): BodyCollider => ({ bone: 'hips', shape: 'sphere', radius, centre: { x: at.x - traits.hips.x, y: at.y - traits.hips.y, z: at.z - traits.hips.z }, rotation: { yaw: 0, pitch: 0, roll: 0 } })
    const rig = { ...traits, colliders: [...proxyColliders(traits), ball(wrist, 0.24 * length), ball(upper, 0.01 * length)] }
    const collision = new BodyCollision(rig, rest)
    const gait = { weight: 1, support: 0, mode: 'walking' as const, walkForm: true, channels: rest, ankles: { left: legs.left.ankle, right: legs.right.ankle } }
    const arm = [2, 3, 4, 5].map(j => ARM_START.left + j)
    const ease = (u: number) => u * u * (3 - 2 * u)
    // The arm swings 34 degrees back into both bodies in 0.4 s, then the elbow bends 40 degrees in 0.83 s, which carries
    // the forearm forward out of its body while the upper arm stays in its own.
    const input: number[][] = []
    const output: number[][] = []
    const deepest: string[] = []
    for (let tick = 0; tick < 160; tick++) {
      const channels = pose(4 * DEG - 34 * DEG * ease(Math.min(1, tick / 48)), 3 * DEG + 40 * DEG * ease(Math.min(1, Math.max(0, (tick - 60) / 100))))
      input.push(arm.map(index => channels[index]))
      collision.correct(channels, tick + 1, gait)
      expect(collision.penetration.left).toBe(0)
      output.push(arm.map(index => channels[index]))
      collision.prepare(channels, gait)
      // The gait's skin, `SKIN`: the deepest contact the projection pushes.
      const contact = collision.measure('left', channels, 0.1)
      deepest.push(contact.depth > 0 ? (contact.forearm ? 'forearm' : 'upper arm') : 'none')
    }
    expect(deepest.indexOf('forearm')).toBeGreaterThan(0)
    expect(deepest.lastIndexOf('upper arm')).toBeGreaterThan(deepest.lastIndexOf('forearm'))
    const jerk = (series: number[][]) => {
      let most = 0
      for (let t = 62; t < series.length; t++)
        most = Math.max(most, ...arm.map((_, j) => Math.abs(series[t][j] - 2 * series[t - 1][j] + series[t - 2][j])))
      return most
    }
    expect(collision.corrector).toEqual({ capHits: 0, guardScans: 0 })
    expect(collision.collisions.count).toBe(0)
    // While the elbow bends, the arm's speed changes no faster than twice the request's own. Pushing the deepest contact
    // alone changed it four to five times as fast in the tick the deepest moved to the upper arm, whose shorter lever
    // asks a larger turn for the same depth.
    expect(jerk(output)).toBeLessThan(2 * jerk(input))
  })

  it.each(fixtureRigs)('carries leg bodies to where the leg IK puts the leg the gait carries on $name', ({ traits }) => {
    const legs = traits.legs
    if (!legs)
      throw new TypeError('The fixture rigs have leg joints')
    const { hip, knee, ankle } = legs.left
    const at = (point: { x: number, y: number, z: number }) => ({ x: point.x - traits.hips.x, y: point.y - traits.hips.y, z: point.z - traits.hips.z })
    const body = (centre: { x: number, y: number, z: number }, segment: 'thigh' | 'shin'): BodyCollider => ({ bone: 'hips', shape: 'sphere', radius: 0.5, centre: at(centre), rotation: { yaw: 0, pitch: 0, roll: 0 }, leg: { side: 'left', segment } })
    const thighMiddle = { x: (hip.x + knee.x) / 2, y: (hip.y + knee.y) / 2, z: (hip.z + knee.z) / 2 }
    const rig = { ...traits, colliders: [body(thighMiddle, 'thigh'), body(ankle, 'shin')] }
    // The rest hang, which the leg bodies leave room around, so they keep their size (`fitBody`).
    const channels = createBodyPerformer({ traits: rig, seed: 1 }).restChannels()
    const collision = new BodyCollision(rig, channels)
    expect([...collision.body.fit.values()]).toEqual([1, 1])
    const reach = Math.hypot(ankle.x - hip.x, ankle.y - hip.y, ankle.z - hip.z)
    const thigh = Math.hypot(knee.x - hip.x, knee.y - hip.y, knee.z - hip.z)
    const along = (direction: { y: number, z: number }, length: number) => ({ x: hip.x, y: hip.y + direction.y * length, z: hip.z + direction.z * length })
    const gait = (left: { x: number, y: number, z: number }, weight = 1) => ({ weight, support: 0, mode: 'walking' as const, walkForm: true, channels, ankles: { left, right: legs.right.ankle } })

    // The leg swings 30 degrees forward at its bind length: the thigh body leaves its bind place and goes with it. The
    // bind knee is slightly bent, so the thigh lies within about 0.2 units of the hip-to-ankle line it is checked on.
    const swing = { y: -Math.cos(30 * DEG), z: Math.sin(30 * DEG) }
    collision.prepare(channels, gait(along(swing, reach)))
    const swungMiddle = along(swing, thigh / 2)
    expect(collision.distance(swungMiddle.x, swungMiddle.y, swungMiddle.z)).toBeLessThan(-0.25)
    expect(collision.distance(thighMiddle.x, thighMiddle.y, thighMiddle.z)).toBeGreaterThan(0)

    // A target nearer than the leg's reach bends the knee, and the shin carries an ankle body onto the target.
    const below = along({ y: -1, z: 0 }, 0.85 * reach)
    collision.prepare(channels, gait(below))
    expect(collision.distance(below.x, below.y, below.z)).toBeLessThan(-0.45)

    // Without the gait's weight the leg bodies stay where the hips hold them at bind.
    collision.prepare(channels, gait(below, 0))
    expect(collision.distance(ankle.x, ankle.y, ankle.z)).toBeLessThan(-0.45)
  })

  it('falls back to a clear rest pose when the standard guard intersects a body', () => {
    const rest = createBodyPerformer({ traits, seed: 1 }).restChannels()
    const guard = rest.slice()
    const start = ARM_START.left
    guard.set([10 * DEG, 45 * DEG, 0, 20 * DEG], start + 2)
    const skeleton = new BodySkeleton(traits)
    skeleton.update(rest)
    const { elbow } = skeleton.arm('left', guard)
    const origin = traits.spineChain[0]!
    const collider: BodyCollider = {
      bone: 'spine0',
      shape: 'sphere',
      radius: 0.15,
      centre: { x: elbow.x - origin.x, y: elbow.y - origin.y, z: elbow.z - origin.z },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
    }
    const collision = new BodyCollision({ ...traits, colliders: [collider] }, rest)
    expect(collision.measure('left', guard).depth).toBeGreaterThan(0)
    expect(collision.measure('left', rest).depth).toBe(0)
    expect(collision.capabilities.gestures.left).toBe(true)
    expect(collision.distance(elbow.x, elbow.y, elbow.z)).toBeLessThan(0)
  })

  /** A small sphere where the left elbow passes 16 degrees into the back swing: the walk's trail of 10 and its narrowest hang of 14. */
  const onBackSwing = (rest: Float32Array): BodyCollider => {
    const start = ARM_START.left
    const swung = rest.slice()
    swung[start + 3] = Math.max(swung[start + 3], 14 * DEG)
    swung[start + 2] = rest[start + 2] - 10 * DEG - 16 * DEG
    const skeleton = new BodySkeleton(traits)
    skeleton.update(rest)
    const { elbow } = skeleton.arm('left', swung)
    const origin = traits.spineChain[0]!
    return {
      bone: 'spine0',
      shape: 'sphere',
      radius: 0.05,
      centre: { x: elbow.x - origin.x, y: elbow.y - origin.y, z: elbow.z - origin.z },
      rotation: { yaw: 0, pitch: 0, roll: 0 },
    }
  }

  it('measures the room behind the hip outward, so a body on the arm\'s sweep ends it', () => {
    const rest = createBodyPerformer({ traits, seed: 1 }).restChannels()
    const collision = new BodyCollision({ ...traits, colliders: [onBackSwing(rest)] }, rest)
    expect(collision.backSwing.left).toBeLessThan(16 * DEG)
    expect(collision.backSwing.right).toBe(36 * DEG)
  })

  it('guards the arm against rigid clothing on its sweep and keeps the back swing it planned without it', () => {
    const rest = createBodyPerformer({ traits, seed: 1 }).restChannels()
    const clothing = onBackSwing(rest)
    const planned = fitBody(traits, rest)
    const guarded = guardBody({ ...traits, clothing: [clothing] }, rest, planned)
    expect(guarded.backSwing).toEqual(planned.backSwing)
    expect(guarded.capabilities).toEqual(planned.capabilities)
    expect(guarded.fit.get(clothing)).toBe(1)
    expect(guarded.colliders).toHaveLength(planned.colliders.length + 1)
  })

  it('eases a back swing into the room behind the hip without a step in its speed', () => {
    const room = 10 * DEG
    const step = 0.01 * DEG
    let slope = 1
    for (let swung = 0; swung > -40 * DEG; swung -= step) {
      const eased = easeBackSwing(swung, room)
      if (swung >= -room / 2)
        expect(eased).toBe(swung)
      expect(eased).toBeGreaterThan(-room)
      const next = (eased - easeBackSwing(swung - step, room)) / step
      expect(Math.abs(next - slope)).toBeLessThan(0.01)
      slope = next
    }
  })

  it('protects head proxies as well as torso proxies', () => {
    const head: BodyCollider = { bone: 'head', shape: 'sphere', radius: 1.1, centre: { x: 0, y: 0, z: 0 }, rotation: { yaw: 0, pitch: 0, roll: 0 } }
    const rig = { ...traits, colliders: [...proxyColliders(traits), head] }
    const rest = createBodyPerformer({ traits: rig, seed: 1 }).restChannels()
    const collision = new BodyCollision(rig, rest)
    const upper = traits.arms.left.upperArm
    const budget = 0.015 * Math.hypot(upper.x, upper.y, upper.z)
    const depths: number[] = []
    for (let tick = 1; tick <= 2; tick++) {
      const channels = rest.slice()
      channels[channelIndex('leftAbduct')] = 0
      channels[channelIndex('leftFlex')] = 150 * DEG
      channels[channelIndex('leftElbow')] = 20 * DEG
      collision.prepare(channels)
      expect(collision.measure('left', channels).head).toBeGreaterThan(0)
      collision.correct(channels, tick)
      collision.prepare(channels)
      depths.push(collision.measure('left', channels).head)
    }
    // A contact that appears at once may keep half the corrector margin while the guard weight eases in (plan 3.1).
    expect(depths[0]).toBeLessThanOrEqual(budget)
    expect(depths[1]).toBe(0)
  })
})
