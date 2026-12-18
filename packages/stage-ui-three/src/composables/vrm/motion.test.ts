import type { MotionLibrary } from '@proj-airi/motion-library'

import type { VRMMotionStatus } from '../../stores/vrm-motion'

import { loadMotionLibrary, MotionLibraryError } from '@proj-airi/motion-library'
import { AnimationMixer, Vector3 } from 'three'
import { beforeAll, describe, expect, it } from 'vitest'

import { VRMMotion } from './motion'
import { createRig } from './test-rig'

let library: MotionLibrary

beforeAll(async () => {
  library = await loadMotionLibrary()
})

function setup(options: { omit?: Parameters<typeof createRig>[1], loadLibrary?: () => Promise<MotionLibrary>, metaVersion?: '0' | '1' } = {}) {
  const rig = createRig(options.metaVersion ?? '1', options.omit)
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

  it('ignores a load that a newer mode replaced', async () => {
    const pending = Promise.withResolvers<MotionLibrary>()
    const { motion } = setup({ loadLibrary: () => pending.promise })
    const natural = motion.setMode('natural')
    await motion.setMode('animation')
    pending.resolve(library)
    await natural
    expect(motion.status).toMatchObject({ mode: 'animation', state: 'ready' })
  })
})
