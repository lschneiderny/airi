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

function setup(options: { omit?: Parameters<typeof createRig>[1], loadLibrary?: () => Promise<MotionLibrary> } = {}) {
  const rig = createRig('1', options.omit)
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
