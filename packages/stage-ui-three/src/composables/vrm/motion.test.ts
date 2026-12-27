import type { MotionLibrary } from '@proj-airi/motion-library'

import type { VRMMotionStatus } from '../../stores/vrm-motion'

import { loadMotionLibrary, MotionLibraryError } from '@proj-airi/motion-library'
import { AnimationMixer, Quaternion, Vector3 } from 'three'
import { beforeAll, describe, expect, it } from 'vitest'

import { VRMMotion } from './motion'
import { createRig } from './test-rig'

let library: MotionLibrary

beforeAll(async () => {
  library = await loadMotionLibrary()
})

function setup(options: { omit?: Parameters<typeof createRig>[1], loadLibrary?: () => Promise<MotionLibrary>, metaVersion?: '0' | '1', groupYaw?: number } = {}) {
  const rig = createRig(options.metaVersion ?? '1', options.omit)
  rig.group.rotation.y = options.groupYaw ?? 0
  const mixer = new AnimationMixer(rig.group)
  const statuses: Omit<VRMMotionStatus, 'modelId'>[] = []
  const motion = new VRMMotion(rig.vrm, mixer, { loadLibrary: options.loadLibrary ?? (async () => library) })
  motion.onStatus = status => statuses.push(status)
  /** Plays `seconds` of frames as the stage does: the motion, then the humanoid copies the normalized pose. */
  function play(seconds: number) {
    for (let t = 0; t < seconds; t += 1 / 60) {
      motion.update(1 / 60)
      rig.vrm.humanoid.update()
    }
    rig.group.updateMatrixWorld(true)
  }
  /** How far the left hand hangs below the left shoulder; about zero in the T-pose. */
  function handDrop() {
    const node = (bone: 'leftHand' | 'leftUpperArm') => rig.vrm.humanoid.getNormalizedBoneNode(bone)!.getWorldPosition(new Vector3())
    return node('leftUpperArm').y - node('leftHand').y
  }
  return { ...rig, mixer, motion, statuses, play, handDrop }
}

describe('vrm motion', () => {
  it('plays Natural through the library performer with the arms down and the feet calibrated', async () => {
    const { motion, play, handDrop, mixer } = setup()
    await motion.setMode('natural')
    play(1)
    expect(motion.status).toEqual({ mode: 'natural', state: 'ready', failure: null, travel: { available: true } })
    expect(handDrop()).toBeGreaterThan(0.2)
    expect(mixer.stats.actions.inUse).toBe(0)
  })

  it('reads the same rest and poses the same arms and feet whichever way the model group is turned at load', async () => {
    const straight = setup()
    // The loader turns a VRM 1.0 with a look-at half a turn before the motion reads its rest (issue 551).
    const turned = setup({ groupYaw: Math.PI })
    expect(turned.motion.rig!.rest.leftFoot![0]).toBeCloseTo(0.1)
    expect(turned.motion.rig!.rest.rightFoot![0]).toBeCloseTo(-0.1)
    for (const { motion, play } of [straight, turned]) {
      await motion.setMode('natural')
      play(1)
    }
    expect(turned.handDrop()).toBeGreaterThan(0.3)
    for (const bone of ['leftHand', 'rightHand', 'leftFoot', 'rightFoot'] as const) {
      const inModel = (rig: typeof turned) => rig.vrm.scene.worldToLocal(rig.vrm.humanoid.getRawBoneNode(bone)!.getWorldPosition(new Vector3()))
      expect(inModel(turned).distanceTo(inModel(straight))).toBeLessThan(1e-6)
    }
  })

  it('waves, turns her head toward a look and reacts to a touch under Natural, and refuses acts in the animation mode', async () => {
    const { motion, play, vrm } = setup()
    await motion.setMode('animation')
    expect(motion.perform({ kind: 'nod' })).toBe(false)
    await motion.setMode('natural')
    play(0.5)
    const head = () => vrm.humanoid.getNormalizedBoneNode('head')!.getWorldDirection(new Vector3())
    const ahead = head()
    // Something to her left at head height: the head follows the eyes toward it.
    motion.look(new Vector3(2, 1.4, 1))
    play(1)
    expect(head().angleTo(ahead)).toBeGreaterThan(15 * Math.PI / 180)
    motion.look(null)
    play(1.5)
    const hand = () => vrm.humanoid.getNormalizedBoneNode('rightHand')!.getWorldPosition(new Vector3()).y
    const resting = hand()
    expect(motion.perform({ kind: 'wave', target: motion.toLibrary(new Vector3(-1, 1.5, 3))! })).toBe(true)
    play(1)
    expect(hand()).toBeGreaterThan(resting + 0.3)
    expect(motion.perform({ kind: 'touch', region: 'head' })).toBe(true)
    play(3)
    expect(Math.abs(hand() - resting)).toBeLessThan(0.05)
  })

  it('reports the act that plays, the groups it holds and a touch that cuts a bow short', async () => {
    const { motion, play } = setup()
    expect(motion.library).toBeNull()
    await motion.setMode('natural')
    play(0.5)
    expect(motion.library).toMatchObject({ share: 1, act: null, interrupted: null, interruptions: 0 })
    expect(motion.perform({ kind: 'bow' })).toBe(true)
    play(0.6)
    const bowing = motion.library!
    expect(bowing.act).toMatch(/^bow/)
    expect(bowing.actGroups).toEqual(expect.arrayContaining(['hips', 'legs', 'leftArm', 'rightArm']))
    expect(bowing.actTime).toBeGreaterThan(0)
    expect(motion.perform({ kind: 'touch', region: 'head' })).toBe(true)
    play(0.2)
    const touched = motion.library!
    expect(touched.interrupted).toMatchObject({ id: bowing.act, by: touched.act })
    expect(touched.act).not.toBe(bowing.act)
    expect(touched.interruptions).toBe(1)
    // A later frame without a cut keeps the last one for the next snapshot.
    play(0.5)
    expect(motion.library!.interrupted).toEqual(touched.interrupted)
    await motion.setMode('animation')
    expect(motion.library).toBeNull()
  })

  it('beats her speech under Natural, and replays no stress that already sounded after she is placed anew', async () => {
    const { motion, play, vrm } = setup()
    await motion.setMode('natural')
    play(0.5)
    const hands = () => (['leftHand', 'rightHand'] as const).map(bone => vrm.humanoid.getNormalizedBoneNode(bone)!.getWorldPosition(new Vector3()))
    const moved = (from: Vector3[]) => Math.max(...hands().map((hand, i) => hand.distanceTo(from[i]!)))
    let resting = hands()
    let beat = 0
    motion.speak([{ in: 0.3, strength: 0.8 }])
    for (let t = 0; t < 1.6; t += 0.1) {
      play(0.1)
      beat = Math.max(beat, moved(resting))
    }
    expect(beat).toBeGreaterThan(0.05)
    // A drag places her while the clip still plays: the stress that sounded must not start a second beat.
    motion.place(0)
    play(0.1)
    resting = hands()
    let after = 0
    for (let t = 0; t < 1.2; t += 0.1) {
      play(0.1)
      after = Math.max(after, moved(resting))
    }
    expect(after).toBeLessThan(beat / 4)
  })

  it('plays a touch reaction once: placing her anew after it does not play it again', async () => {
    const { motion, play, vrm } = setup()
    await motion.setMode('natural')
    play(0.5)
    const hands = () => (['leftHand', 'rightHand'] as const).map(bone => vrm.humanoid.getNormalizedBoneNode(bone)!.getWorldPosition(new Vector3()))
    const moved = (from: Vector3[]) => Math.max(...hands().map((hand, i) => hand.distanceTo(from[i]!)))
    let resting = hands()
    let reaction = 0
    expect(motion.perform({ kind: 'touch', region: 'head' })).toBe(true)
    for (let t = 0; t < 3; t += 0.1) {
      play(0.1)
      reaction = Math.max(reaction, moved(resting))
    }
    expect(reaction).toBeGreaterThan(0.1)
    // A drag places her after the reaction ended: the new performer must not hear the old touch as a new one.
    motion.place(0)
    play(0.1)
    resting = hands()
    let after = 0
    for (let t = 0; t < 2; t += 0.1) {
      play(0.1)
      after = Math.max(after, moved(resting))
    }
    expect(after).toBeLessThan(reaction / 4)
  })

  it('hands a performer that finishes loading only the stresses still to come', async () => {
    const load = Promise.withResolvers<MotionLibrary>()
    const quiet = setup()
    const { motion, play, vrm } = setup({ loadLibrary: () => load.promise })
    const hands = (model: typeof vrm) => (['leftHand', 'rightHand'] as const).map(bone => model.humanoid.getNormalizedBoneNode(bone)!.getWorldPosition(new Vector3()))
    const loading = motion.setMode('natural')
    await quiet.motion.setMode('natural')
    // Her speech starts while Natural loads; its stress sounds before the library is ready.
    motion.speak([{ in: 0.3, strength: 0.8 }])
    play(0.6)
    quiet.play(0.6)
    load.resolve(library)
    await loading
    let apart = 0
    for (let t = 0; t < 1.5; t += 0.1) {
      play(0.1)
      quiet.play(0.1)
      const [left, right] = hands(vrm)
      const [quietLeft, quietRight] = hands(quiet.vrm)
      apart = Math.max(apart, left!.distanceTo(quietLeft!), right!.distanceTo(quietRight!))
    }
    // Like a model that heard no speech: no beat for the stress that already sounded.
    expect(apart).toBeLessThan(0.02)
  })

  it('faces the viewer again in the animation mode after an act turned her, and keeps her attention across modes', async () => {
    const { motion, play, vrm } = setup()
    await motion.setMode('natural')
    play(0.5)
    const head = () => vrm.humanoid.getNormalizedBoneNode('head')!.getWorldDirection(new Vector3())
    const ahead = head()
    expect(motion.perform({ kind: 'wave', target: motion.toLibrary(new Vector3(-4, 1.5, 0))! })).toBe(true)
    play(2)
    await motion.setMode('animation')
    play(0.1)
    expect(vrm.scene.rotation.y).toBe(0)
    // A look the host set stays across a mode switch; the host sends it again only when the point moves.
    motion.look(new Vector3(2, 1.4, 1))
    await motion.setMode('natural')
    play(1)
    expect(head().angleTo(ahead)).toBeGreaterThan(15 * Math.PI / 180)
  })

  it.each(['1', '0'] as const)('leads her eyes toward a new goal to her side on the first update, on a VRM %s rig, and lets go without one', async (metaVersion) => {
    const { motion, play, vrm } = setup({ metaVersion })
    await motion.setMode('natural')
    play(0.5)
    const lead = new Vector3()
    expect(motion.eyeLead(lead)).toBeNull()
    const goalX = 4 * motion.travelRoot.legLength
    motion.setTravel({ goal: { x: goalX, urgency: 0.6 }, facing: 0 })
    motion.update(1 / 60)
    expect(motion.eyeLead(lead)).not.toBeNull()
    const head = vrm.humanoid.getNormalizedBoneNode('head')!.getWorldPosition(new Vector3())
    // Toward the goal's side of her, in the world the stage draws: a VRM 0 rig stands mirrored, stage x to world -x.
    const drawn = metaVersion === '0' ? -1 : 1
    expect(Math.sign(lead.x - head.x)).toBe(drawn * Math.sign(goalX - motion.travelRoot.rootX))
    expect(lead.distanceTo(head)).toBeGreaterThan(motion.travelRoot.legLength)
    motion.setTravel(null)
    play(0.1)
    expect(motion.eyeLead(lead)).toBeNull()
  })

  // Issue 647: a walk asked for from the chat led her head while the beat of her reply played, and the beat's end turned
  // her drawn head 45 degrees in one frame.
  it.each([
    { side: 1, frames: [1 / 60] },
    { side: -1, frames: [1 / 60] },
    { side: 1, frames: [0.017, 0.033, 0.018, 0.031] },
    { side: -1, frames: [0.017, 0.033, 0.018, 0.031] },
  ])('turns her head no faster than into any walk when speech stops on a beat as she sets off: side $side, frames $frames', async ({ side, frames }) => {
    /** Walks to a goal at her side, `speaking` or not: the fastest turn of her head on her hips, degrees per 1/60 s, and the end. */
    async function walk(speaking: boolean) {
      const { motion, vrm } = setup()
      await motion.setMode('natural')
      const bone = (name: 'head' | 'hips') => vrm.humanoid.getNormalizedBoneNode(name)!.getWorldQuaternion(new Quaternion())
      const onHips = () => bone('hips').invert().multiply(bone('head'))
      const goalX = side * 4 * motion.travelRoot.legLength
      let [time, fastest, beats] = [0, 0, false]
      let before: Quaternion | null = null
      for (let index = 0; time < 8; index++) {
        const delta = frames[index % frames.length]!
        const next = time + delta
        if (time < 1 && next >= 1) {
          motion.setTravel({ goal: { x: goalX, urgency: 0.6 }, facing: 0 })
          if (speaking)
            motion.speak([{ in: 0.42, strength: 0.7 }])
        }
        if (speaking && time < 1.27 && next >= 1.27) {
          beats = motion.library!.act?.startsWith('beat-') === true && motion.library!.actWeight! > 0.9
          motion.cancelSpeech()
        }
        motion.update(delta)
        vrm.humanoid.update()
        time = next
        const now = onHips()
        if (before)
          fastest = Math.max(fastest, now.angleTo(before) * 180 / Math.PI / (delta * 60))
        before = now
      }
      return { fastest, beats, root: motion.travelRoot, head: onHips() }
    }
    const ordinary = await walk(false)
    const cut = await walk(true)
    expect(cut.beats).toBe(true)
    expect(ordinary.fastest).toBeGreaterThan(2)
    expect(cut.fastest).toBeLessThanOrEqual(ordinary.fastest)
    // The walk and where her head ends are those of a walk without speech.
    expect(cut.root).toEqual(ordinary.root)
    expect(cut.head.angleTo(ordinary.head) * 180 / Math.PI).toBeLessThan(0.1)
  })

  it('holds a safe standing pose when the library is unavailable and recovers on retry', async () => {
    let fail = true
    const { motion, play, handDrop, statuses } = setup({
      loadLibrary: async () => {
        if (fail)
          throw new MotionLibraryError([{ id: 'idle-breathe', reasons: ['failed to fetch'] }])
        return library
      },
    })
    await motion.setMode('natural')
    play(0.5)
    expect(motion.status.state).toBe('failed')
    expect(motion.status.failure).toEqual({ reason: 'library', message: expect.stringContaining('idle-breathe') })
    // Visible and calm instead of the T-pose.
    expect(handDrop()).toBeGreaterThan(0.2)
    fail = false
    await motion.retry()
    play(0.5)
    expect(motion.status).toMatchObject({ mode: 'natural', state: 'ready', failure: null })
    expect(statuses.map(status => status.state)).toEqual(['loading', 'failed', 'loading', 'ready'])
  })

  it('marks a library file that did not arrive as unreachable, which only a reload can fetch again', async () => {
    const { motion } = setup({
      loadLibrary: async () => {
        throw new TypeError('Failed to fetch dynamically imported module')
      },
    })
    await motion.setMode('natural')
    expect(motion.status.failure).toEqual({ reason: 'unreachable', message: expect.stringContaining('dynamically imported') })
  })

  it('fails Natural on a library without its rest loop', async () => {
    const { motion } = setup({ loadLibrary: async () => ({ ...library, tracks: new Map([...library.tracks].filter(([id]) => id !== 'idle-breathe')) }) })
    await motion.setMode('natural')
    expect(motion.status.failure).toMatchObject({ reason: 'library' })
  })

  it('releases the mixer when switching to Natural and the performer when switching back', async () => {
    const { motion, mixer, play } = setup()
    await motion.setMode('animation')
    play(0.5)
    expect(mixer.stats.actions.inUse).toBe(1)
    await motion.setMode('natural')
    expect(mixer.stats.actions.inUse).toBe(0)
    play(0.5)
    await motion.setMode('animation')
    expect(motion.status).toMatchObject({ mode: 'animation', state: 'ready' })
    expect(mixer.stats.actions.inUse).toBe(1)
  })

  it('keeps standing Natural on a rig without a shin and says why it cannot walk', async () => {
    const { motion, play, handDrop } = setup({ omit: ['leftLowerLeg'] })
    await motion.setMode('natural')
    play(1)
    expect(motion.status).toMatchObject({ state: 'ready', travel: { available: false, reason: 'missing-leg-bones', bones: ['leftLowerLeg'] } })
    expect(handDrop()).toBeGreaterThan(0.2)
  })

  it.each(['0', '1'] as const)('walks a VRM %s root to the stage host\'s goal on the scene node and places it on a drag', async (metaVersion) => {
    const { motion, play, vrm } = setup({ metaVersion })
    await motion.setMode('natural')
    const goalX = 3 * motion.travelRoot.legLength
    motion.setTravel({ goal: { x: goalX, urgency: 0.5 }, facing: 0 })
    play(8)
    expect(motion.walks).toBe(true)
    const { rootX, mode } = motion.travelRoot
    expect(mode).toBe('idle')
    expect(Math.abs(rootX - goalX)).toBeLessThan(0.3 * motion.travelRoot.legLength)
    // A rig that faces -Z carries a negated root; the stage turns its group half a turn, so both stand at +x.
    expect(vrm.scene.position.x).toBeCloseTo(metaVersion === '0' ? -rootX : rootX, 6)
    motion.place(-1)
    expect(motion.travelRoot).toMatchObject({ rootX: -1, mode: 'idle' })
    expect(vrm.scene.position.x).toBeCloseTo(metaVersion === '0' ? 1 : -1, 6)
  })

  // Issue 648: a grab in mid-stride drew her facing the viewer on the next frame, 90 degrees round.
  it.each([
    { side: 1, metaVersion: '1', released: 1, teleport: 0 },
    { side: -1, metaVersion: '0', released: 1, teleport: 0 },
    { side: 1, metaVersion: '1', released: 0.2, teleport: 0 },
    // Placed once, elsewhere, as a teleport does.
    { side: 1, metaVersion: '1', released: 1 / 60, teleport: 3 },
  ] as const)('keeps her heading when a placement takes her in mid-stride and turns her on her feet after it: side $side, VRM $metaVersion, released after $released s, $teleport away', async ({ side, metaVersion, released, teleport }) => {
    const { motion, play, vrm } = setup({ metaVersion })
    await motion.setMode('natural')
    motion.setTravel({ goal: { x: side * 6 * motion.travelRoot.legLength, urgency: 0.6 }, facing: 0 })
    play(2.5)
    expect(motion.travelRoot.mode).toBe('walking')
    const heading = vrm.scene.rotation.y
    expect(Math.abs(heading)).toBeGreaterThan(80 * Math.PI / 180)
    const bones = ['hips', 'spine', 'head', 'leftUpperLeg', 'rightUpperLeg', 'leftLowerLeg', 'rightLowerLeg'] as const
    const drawn = () => bones.map(name => vrm.humanoid.getNormalizedBoneNode(name)!.getWorldQuaternion(new Quaternion()))
    const grabbedAt = motion.travelRoot.rootX + teleport
    const lastMove = Math.round(released * 60)
    // The host asks for no facing while the drag holds her.
    motion.setTravel({ goal: null, facing: null })
    let before = drawn()
    let fastest = 0
    // Until 0.4 s after the release: she settles for 0.5 s before she turns.
    for (let frame = 1; frame <= lastMove + 24; frame++) {
      const x = grabbedAt + Math.min(frame, lastMove - 1) * 0.01
      // The pointer moves her on every frame until the release, which places her once more at its last place.
      if (frame <= lastMove)
        motion.place(x)
      if (frame === lastMove)
        motion.setTravel({ goal: null, facing: 0 })
      // A release resets her spring bones before the next frame, so the scene must stand as drawn already.
      expect(vrm.scene.rotation.y).toBeCloseTo(heading, 9)
      play(1 / 60)
      expect(vrm.scene.rotation.y).toBeCloseTo(heading, 9)
      // Her root stays with the pointer; standing, her hips sway a little about it.
      expect(Math.abs(motion.travelRoot.rootX - x)).toBeLessThan(0.02)
      const now = drawn()
      fastest = Math.max(fastest, ...now.map((turn, i) => turn.angleTo(before[i]!) * 180 / Math.PI))
      before = now
    }
    // Her legs swing back from the stride over half a second, 1.4 degrees a frame at most. Any part of a snap or of an early turn exceeds twice that.
    expect(fastest).toBeLessThan(3)
    fastest = 0
    for (let frame = 1; frame <= 240; frame++) {
      play(1 / 60)
      const now = drawn()
      fastest = Math.max(fastest, ...now.map((turn, i) => turn.angleTo(before[i]!) * 180 / Math.PI))
      before = now
    }
    // The library's own turn on the spot, as after an arrival, reaches about 10 degrees a frame.
    expect(fastest).toBeLessThan(12)
    expect(Math.abs(vrm.scene.rotation.y)).toBeLessThan(20 * Math.PI / 180)
  })

  // Each placement once stood her anew in the rest's opening pose, which a move or release late in the ease drew at once.
  it('draws no step when a drag that held her still moves her again and lets her go', async () => {
    const { motion, play, vrm } = setup()
    await motion.setMode('natural')
    motion.setTravel({ goal: { x: 6 * motion.travelRoot.legLength, urgency: 0.6 }, facing: 0 })
    play(2.5)
    const heading = vrm.scene.rotation.y
    const x = motion.travelRoot.rootX
    // Held still, she also looks at something in front of the stage.
    motion.look(new Vector3(x + 3, 1.4, 3))
    motion.setTravel({ goal: null, facing: null })
    const bones = ['hips', 'spine', 'head', 'leftUpperLeg', 'rightUpperLeg', 'leftLowerLeg', 'rightLowerLeg'] as const
    const drawn = () => bones.map(name => vrm.humanoid.getNormalizedBoneNode(name)!.getWorldQuaternion(new Quaternion()))
    let before = drawn()
    let fastest = 0
    // Taken, held still for 2 s, moved, held still until just before an ease from that move would end, and released.
    const placements = new Map([[0, x], [120, x + 0.1], [149, x + 0.1]])
    for (let frame = 0; frame < 149 + 24; frame++) {
      const place = placements.get(frame)
      if (place !== undefined)
        motion.place(place)
      if (frame === 149)
        motion.setTravel({ goal: null, facing: 0 })
      play(1 / 60)
      expect(Math.abs(vrm.scene.rotation.y - heading) * 180 / Math.PI).toBeLessThan(1)
      const now = drawn()
      fastest = Math.max(fastest, ...now.map((turn, i) => turn.angleTo(before[i]!) * 180 / Math.PI))
      before = now
    }
    expect(fastest).toBeLessThan(3)
  })

  it.each(['before the grab', 'during the hold'] as const)('plays a wave asked for %s without turning to it until the release', async (asked) => {
    const { motion, play, vrm } = setup()
    await motion.setMode('natural')
    motion.setTravel({ goal: { x: 6 * motion.travelRoot.legLength, urgency: 0.6 }, facing: 0 })
    play(2.5)
    const heading = vrm.scene.rotation.y
    const turned = () => Math.abs(vrm.scene.rotation.y - heading) * 180 / Math.PI
    /** At the camera, a quarter turn to her side. */
    const wave = () => motion.perform({ kind: 'wave', target: motion.toLibrary(new Vector3(motion.travelRoot.rootX, 1.4, 5))! })
    if (asked === 'before the grab')
      wave()
    motion.place(motion.travelRoot.rootX)
    motion.setTravel({ goal: null, facing: null, turnToWave: false })
    play(1)
    if (asked === 'during the hold')
      wave()
    let waved = motion.library!.act?.startsWith('wave') === true
    for (let frame = 0; frame < 180; frame++) {
      play(1 / 60)
      waved ||= motion.library!.act?.startsWith('wave') === true
      expect(turned()).toBeLessThan(1)
    }
    expect(waved).toBe(true)
    motion.setTravel({ goal: null, facing: null, turnToWave: true })
    wave()
    play(2)
    expect(turned()).toBeGreaterThan(20)
  })

  it('ignores a load that a newer mode replaced', async () => {
    const pending = Promise.withResolvers<MotionLibrary>()
    const { motion } = setup({ loadLibrary: () => pending.promise })
    const natural = motion.setMode('natural')
    await motion.setMode('animation')
    pending.resolve(library)
    await natural
    expect(motion.status).toMatchObject({ mode: 'animation', state: 'ready' })
  })

  describe('travel measurement', () => {
    /** Frames as the stage plays them, with the contact measurement after the humanoid update, and a take every 6th frame (10 Hz). */
    function measured(context: ReturnType<typeof setup>, seconds: number) {
      const takes: NonNullable<ReturnType<VRMMotion['takeMeasure']>>[] = []
      let framePeak = 0
      for (let frame = 1; frame <= Math.round(seconds * 60); frame++) {
        context.motion.update(1 / 60)
        context.vrm.humanoid.update()
        context.motion.measure()
        const take = frame % 6 === 0 ? context.motion.takeMeasure() : null
        if (take) {
          framePeak = Math.max(framePeak, take.feet.skate)
          takes.push(take)
        }
      }
      return { takes, framePeak }
    }

    it.each(['0', '1'] as const)('reports a VRM %s walk, its arrival turn and its contacts on the final skeleton', async (metaVersion) => {
      const context = setup({ metaVersion })
      const { motion } = context
      await motion.setMode('natural')
      const leg = motion.travelRoot.legLength
      motion.setTravel({ goal: { x: 3 * leg, urgency: 0.5 }, facing: 0 })
      const walk = measured(context, 8)
      expect(walk.takes.at(-1)!.mode).toBe('idle')
      // She walked along +X; arrived, the host drops the goal and asks her to face the viewer again.
      expect(Math.abs(walk.takes.at(-1)!.root.yaw)).toBeGreaterThan(Math.PI / 4)
      motion.setTravel({ goal: null, facing: 0 })
      const rest = measured(context, 4)
      const modes = [...walk.takes, ...rest.takes].map(take => take.mode)
      expect(modes).toContain('walking')
      expect(rest.takes[0]!.mode).toBe('turning')
      expect(rest.takes.at(-1)).toMatchObject({ mode: 'idle', weight: 1, feet: { contact: 1 } })
      expect(Math.abs(rest.takes.at(-1)!.root.yaw)).toBeLessThan(20 * Math.PI / 180)
      const pivots = new Set([...walk.takes, ...rest.takes].flatMap(take => [take.feet.pivots.left, take.feet.pivots.right]))
      expect(pivots).toEqual(new Set(['heel', 'ball', null]))
      // Each take holds the largest per-frame skate since the previous one, and a take starts a new window.
      for (const take of [...walk.takes, ...rest.takes])
        expect(take.skatePeak).toBeGreaterThanOrEqual(take.feet.skate)
      expect(motion.takeMeasure()?.skatePeak).toBe(0)
    })

    it('measures a planted foot that slips on the raw skeleton', async () => {
      const context = setup()
      const { motion, vrm } = context
      await motion.setMode('natural')
      measured(context, 0.5)
      const before = motion.takeMeasure()!
      expect(before.feet.pivots.left).not.toBeNull()
      const foot = vrm.humanoid.getRawBoneNode('leftFoot')!
      // A slip the pose did not ask for: the drawn foot moves 0.02 along the ground after the humanoid update.
      foot.position.x += 0.02
      foot.updateMatrixWorld(true)
      motion.measure()
      const slipped = motion.takeMeasure()!
      expect(slipped.feet.skate).toBeCloseTo(0.02, 3)
      expect(slipped.skatePeak).toBeCloseTo(0.02, 3)
      expect(slipped.feet.errorL).toBeGreaterThanOrEqual(0.02 - 1e-4)
    })

    it('reports nothing outside Natural, after a mode switch or on a rig it cannot walk, and starts afresh after a placement', async () => {
      const context = setup()
      const { motion } = context
      await motion.setMode('animation')
      measured(context, 0.2)
      expect(motion.takeMeasure()).toBeNull()
      await motion.setMode('natural')
      expect(motion.takeMeasure()).toBeNull()
      measured(context, 0.2)
      expect(motion.takeMeasure()).not.toBeNull()
      motion.place(2)
      expect(motion.travelRoot.rootX).toBe(2)
      expect(motion.takeMeasure()).toBeNull()
      /** Frames until her feet are measured again, and that first measurement. */
      const firstMeasured = () => {
        for (let frame = 1; frame <= 60; frame++) {
          motion.update(1 / 60)
          context.vrm.humanoid.update()
          motion.measure()
          const take = motion.takeMeasure()
          if (take)
            return { frame, errors: [take.feet.errorL, take.feet.errorR], skate: take.feet.skate }
        }
        return null
      }
      // Her feet slide while the pose she was placed in eases out, so they are measured afresh from its end.
      const eased = firstMeasured()
      expect(eased).toMatchObject({ errors: [0, 0], skate: 0 })
      expect(eased!.frame).toBeGreaterThanOrEqual(30)
      // Placed again as she stands, she keeps her stance and nothing eases: only the landings start over.
      motion.place(3)
      // Her rest has swayed her root by now; the drawn root still lands there, to rounding.
      expect(motion.travelRoot.rootX).toBe(3)
      expect(context.vrm.scene.position.x).toBeCloseTo(3, 12)
      expect(motion.takeMeasure()).toBeNull()
      expect(firstMeasured()).toEqual({ frame: 1, errors: [0, 0], skate: 0 })
      measured(context, 0.3)
      const placed = motion.takeMeasure()!
      // Standing, her hips sway a little about where she was placed.
      expect(Math.abs(placed.root.x - 3)).toBeLessThan(0.02)
      // The library's rounding moves a held foot by less than this.
      expect(Math.max(placed.feet.errorL, placed.feet.errorR)).toBeLessThan(1e-5)
      await motion.setMode('animation')
      expect(motion.takeMeasure()).toBeNull()

      const shinless = setup({ omit: ['leftLowerLeg'] })
      await shinless.motion.setMode('natural')
      measured(shinless, 0.2)
      expect(shinless.motion.travelStatus).toMatchObject({ available: false })
      expect(shinless.motion.takeMeasure()).toBeNull()
    })
  })
})
