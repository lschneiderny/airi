import type { MMDUpdateOptions, PhysicsFactory } from '@moeru/three-mmd'
import type { ClipMaskBones } from '@proj-airi/motion-driver-humanoid/clip-mask'
import type { BodyActionRequest, BodyDirectorReport } from '@proj-airi/motion-driver-humanoid/director'
import type { MotionTiming, TimeMap } from '@proj-airi/motion-driver-humanoid/retime'
import type { AnimationAction, AnimationMixer } from 'three'

import type { LayerEvent } from './animation-manager'

import { MMD, PmxObject } from '@moeru/three-mmd'
import { decideBody, initialBodyDirectorMemory, NO_BODY_REFRACTORY, NO_WORLD_BODY_INPUT } from '@proj-airi/motion-driver-humanoid/director'
import { planRetime, sourceAt, timeMapDuration } from '@proj-airi/motion-driver-humanoid/retime'
import { WALK_URGENCY } from '@proj-airi/motion-driver-humanoid/types'
import {
  AnimationClip,
  Bone,
  BufferGeometry,
  LoopOnce,
  MeshBasicMaterial,
  Quaternion,
  QuaternionKeyframeTrack,
  Skeleton,
  SkinnedMesh,
  Vector3,
  VectorKeyframeTrack,
} from 'three'
import { describe, expect, it, vi } from 'vitest'

import { createMMDAnimationManager } from './animation-manager'
import { bodyFixture } from './body/fixture'
import { mmdClipMaskBones } from './rig/clip-mask'
import { trackBoneName } from './rig/clip-split'

function createPmx(): PmxObject {
  return {
    bones: [],
    displayFrames: [],
    header: {
      additionalVec4Count: 0,
      boneIndexSize: 4,
      comment: '',
      encoding: PmxObject.Header.Encoding.Utf8,
      englishComment: '',
      englishModelName: '',
      materialIndexSize: 4,
      modelName: '',
      morphIndexSize: 4,
      rigidBodyIndexSize: 4,
      signature: 'PMX',
      textureIndexSize: 4,
      version: 2,
      vertexIndexSize: 4,
    },
    indices: new Uint8Array(),
    joints: [],
    materials: [],
    morphs: [],
    rigidBodies: [],
    softBodies: [],
    textures: [],
    vertices: [],
  }
}

class RecordingMMD extends MMD {
  disposed = false
  gravity = new Vector3()
  mixer?: AnimationMixer
  updates: MMDUpdateOptions[] = []

  constructor(boneNames: string[] = []) {
    const mesh = new SkinnedMesh(new BufferGeometry(), new MeshBasicMaterial())
    mesh.bind(new Skeleton(boneNames.map((name) => {
      const bone = new Bone()
      bone.name = name
      return bone
    })))
    super(createPmx(), mesh)
  }

  override setPhysics(_createPhysics: PhysicsFactory): void {
    this.physics = {
      createHelper: () => {
        throw new Error('No physics helper is used by this test runtime')
      },
      setGravity: gravity => this.gravity.copy(gravity),
      update: () => {},
    }
  }

  override updateAnimation(mixer: AnimationMixer): void {
    this.mixer = mixer
    super.updateAnimation(mixer)
  }

  override beforePhysics(options: MMDUpdateOptions = {}): void {
    this.updates.push({ ...options })
    super.beforePhysics(options)
  }

  override dispose(): void {
    this.disposed = true
    super.dispose()
  }
}

describe('createMMDAnimationManager', () => {
  it('forwards runtime feature gates, gravity, and disposal to MMD', async () => {
    const mmd = new RecordingMMD()
    const manager = createMMDAnimationManager(mmd, { physicsEnabled: false })

    manager.setGravity(3.5)
    manager.setIKEnabled(false)
    await manager.init()
    manager.update(1 / 60)

    expect(mmd.gravity.toArray()).toEqual([0, -3.5, 0])
    expect(mmd.updates).toEqual([
      { grant: true, ik: false, physics: false },
    ])

    manager.setPhysicsEnabled(true)
    manager.setGrantEnabled(false)
    manager.update(1 / 30)

    expect(mmd.updates[1]).toEqual({ grant: false, ik: false, physics: true })

    manager.dispose()
    manager.update(1)

    expect(mmd.disposed).toBe(true)
    expect(mmd.updates).toHaveLength(2)
  })

  it('gives Ammo the prepared garment collision masks when it builds physics', async () => {
    const { mmd: fixture } = bodyFixture(0, Math.PI, {
      arms: true,
      bodies: true,
      skin: true,
      extraBodies: [
        { name: 'upper-arm', bone: '左腕', position: [2, 15, 0], radius: 0.3, collisionMask: 0xFFFF },
        { name: 'forearm', bone: '左ひじ', position: [3, 14, 0], radius: 0.3, collisionMask: 0xFFFB },
      ],
    })
    const rigidBodies = fixture.pmx.rigidBodies.map(body => body.name === 'skirt' ? { ...body, collisionGroup: 2 } : body)
    const mmd = new MMD({ ...fixture.pmx, rigidBodies }, fixture.mesh)
    const skirt = mmd.pmx.rigidBodies.find(body => body.name === 'skirt')!
    const forearm = mmd.pmx.rigidBodies.find(body => body.name === 'forearm')!
    const groupsAtInstall: boolean[] = []
    const setPhysics = mmd.setPhysics.bind(mmd)
    vi.spyOn(mmd, 'setPhysics').mockImplementation((createPhysics) => {
      groupsAtInstall.push(
        (forearm.collisionMask & (1 << skirt.collisionGroup)) !== 0
        && (skirt.collisionMask & (1 << forearm.collisionGroup)) !== 0,
      )
      setPhysics(createPhysics)
    })
    const manager = createMMDAnimationManager(mmd)
    try {
      await manager.init()
      expect(groupsAtInstall).toEqual([true])
    }
    finally {
      manager.dispose()
    }
  })

  it('installs the secondary solver when QA selects it and reports the backend and its updates', async () => {
    const { mmd } = bodyFixture(0, Math.PI, { hair: true })
    const bullet = createMMDAnimationManager(new RecordingMMD())
    const secondary = createMMDAnimationManager(mmd, { physicsBackend: 'secondary' })
    try {
      expect(secondary.snapshot().physics).toBeNull()
      await bullet.init()
      await secondary.init()
      expect(bullet.snapshot().physics).toEqual({ backend: 'bullet', updates: null })
      expect(secondary.snapshot().physics).toEqual({ backend: 'secondary', updates: 0 })
      secondary.update(1 / 60)
      secondary.update(1 / 60)
      expect(secondary.snapshot().physics).toEqual({ backend: 'secondary', updates: 2 })
    }
    finally {
      bullet.dispose()
      secondary.dispose()
    }
  })

  it('returns a completed one-shot action to the configured idle motion', async () => {
    const mmd = new RecordingMMD()
    const manager = createMMDAnimationManager(mmd)
    const idle = new AnimationClip('idle', 1, [])
    const gesture = new AnimationClip('gesture', 0.1, [])

    manager.registerClip('idle', idle)
    manager.registerClip('gesture', gesture)
    await manager.init()
    manager.setIdleMotion('idle', 0)
    manager.playAction('gesture', { crossfade: 0 })
    // Four simulation frames cover the one-shot and the queued idle transition.
    for (let frame = 0; frame < 4; frame++)
      manager.update(0.05)

    const idleAction = mmd.mixer?.existingAction(idle)
    const gestureAction = mmd.mixer?.existingAction(gesture)
    expect(idleAction?.isRunning()).toBe(true)
    expect(gestureAction?.isRunning()).toBe(false)
  })
})

const maskBones: ClipMaskBones = { hips: 'センター', leftUpperArm: '左腕', rightUpperArm: '右腕' }
const boneNames = ['センター', '左腕', '右腕']
const rotate = (bone: string, duration: number) => new QuaternionKeyframeTrack(`.bones[${bone}].quaternion`, [0, duration], [0, 0, 0, 1, 0.5, 0, 0, Math.sqrt(0.75)])
const move = (bone: string, duration: number) => new VectorKeyframeTrack(`.bones[${bone}].position`, [0, duration], [0, 0, 0, 0, 1, 0])
const trackBones = (clip: AnimationClip) => clip.tracks.map(track => trackBoneName(track)!).sort()

function axisAngle(axis: 'x' | 'y' | 'z', degrees: number) {
  return new Quaternion().setFromAxisAngle(new Vector3(axis === 'x' ? 1 : 0, axis === 'y' ? 1 : 0, axis === 'z' ? 1 : 0), degrees * Math.PI / 180)
}
const hold = (bone: string, duration: number, pose: Quaternion) => new QuaternionKeyframeTrack(`.bones[${bone}].quaternion`, [0, duration], [...pose.toArray(), ...pose.toArray()])
function degreesBetween(a: Quaternion, b: Quaternion): number {
  return a.angleTo(b) * 180 / Math.PI
}

/** The base holds both arms 40 degrees from the bind pose, far enough that a drift toward bind shows. */
const BASE_POSE = axisAngle('z', 40)
const WAVE_POSE = axisAngle('x', -60)
const WAVE2_POSE = axisAngle('x', 60)
const BIND_POSE = new Quaternion()
const FRAME = 1 / 60

function actionsOf(mmd: RecordingMMD, clipName: string): AnimationAction[] {
  const actions: AnimationAction[] = Reflect.get(mmd.mixer!, '_actions')
  return actions.filter(action => action.getClip().name === clipName)
}

async function layerRig() {
  const mmd = new RecordingMMD(boneNames)
  const manager = createMMDAnimationManager(mmd, { maskBones })
  const events: LayerEvent[] = []
  manager.onLayerEvent(event => events.push(event))
  const baseClip = new AnimationClip('base', 2, [hold('左腕', 2, BASE_POSE), hold('右腕', 2, BASE_POSE), move('センター', 2)])
  manager.registerClip('base', baseClip)
  const gesture = { layer: 'upper', split: true, animatedBones: ['左腕'] } as const
  manager.registerClip('wave', new AnimationClip('wave', 0.5, [hold('左腕', 0.5, WAVE_POSE)]), gesture)
  manager.registerClip('wave2', new AnimationClip('wave2', 0.5, [hold('左腕', 0.5, WAVE2_POSE)]), gesture)
  await manager.init()
  manager.setIdleMotion('base', 0)
  const run = (frames: number, delta = 0.05) => {
    for (let frame = 0; frame < frames; frame++)
      manager.update(delta)
  }
  const arm = (name: '左腕' | '右腕') => mmd.mesh.skeleton.bones.find(bone => bone.name === name)!.quaternion.clone()
  run(2)
  return { mmd, manager, events, run, baseClip, arm }
}

describe('createMMDAnimationManager layers', () => {
  it('registers a clip\'s own upper and lower partitions without listing them as motions or reporting them to the pipeline', async () => {
    const { manager, run } = await layerRig()
    expect(manager.availableClips().sort()).toEqual(['base', 'wave', 'wave2'])
    manager.playLayer('wave', { seq: 1, layer: 'upper', loop: true })
    run(8)
    expect([...manager.pipeline.clean.clipWeights.keys()].sort()).toEqual(['base', 'wave', 'wave2'])
  })

  it('leaves the base identity untouched while an upper layer plays', async () => {
    const { manager, run } = await layerRig()
    const before = manager.snapshot()
    manager.playLayer('wave', { seq: 1, layer: 'upper' })
    run(8)
    expect(manager.snapshot()).toMatchObject({ idle: before.idle, currentAction: before.currentAction, actionsStarted: before.actionsStarted, layer: { seq: 1, name: 'wave', state: 'playing' } })
  })

  it('keeps the base pose on bones the gesture does not animate and moves the animated bone to the gesture', async () => {
    const { manager, run, arm } = await layerRig()
    expect(degreesBetween(arm('右腕'), BIND_POSE)).toBeCloseTo(40, 3)
    manager.playLayer('wave', { seq: 1, layer: 'upper', loop: true })
    let previousDistance = 0
    for (let frame = 1; frame <= 45; frame++) {
      run(1, FRAME)
      // (i) the bone the gesture does not animate stays on the pure base pose and never drifts toward bind.
      expect(degreesBetween(arm('右腕'), BASE_POSE)).toBeLessThan(0.1)
      expect(degreesBetween(arm('右腕'), BIND_POSE)).toBeGreaterThan(39.9)
      // (ii) the animated bone eases monotonically from the base pose to the gesture pose.
      const distance = degreesBetween(arm('左腕'), BASE_POSE)
      expect(distance).toBeGreaterThanOrEqual(previousDistance - 1e-6)
      previousDistance = distance
    }
    expect(degreesBetween(arm('左腕'), WAVE_POSE)).toBeLessThan(0.5)
  })

  it('splits the base by the gesture\'s animated bones', async () => {
    const { mmd, manager, run } = await layerRig()
    manager.playLayer('wave', { seq: 1, layer: 'upper', loop: true })
    run(11)
    const [yielded] = actionsOf(mmd, 'base#yield(wave)')
    const [kept] = actionsOf(mmd, 'base#keep(wave)')
    expect(trackBones(yielded!.getClip())).toEqual(['左腕'])
    expect(trackBones(kept!.getClip())).toEqual(['センター', '右腕'])
    expect(kept!.time).toBeCloseTo(yielded!.time, 6)
  })

  it('reports the nominal weights of the base and the gesture to the pipeline while partitions play', async () => {
    const { manager, run } = await layerRig()
    manager.playLayer('wave', { seq: 1, layer: 'upper', loop: true })
    run(8)
    expect(manager.pipeline.clean.clipWeights.get('base')).toBe(1)
    expect(manager.pipeline.clean.clipWeights.get('wave')).toBeCloseTo(1, 6)
  })

  it('finishes once and restores the full base pose when the layer ends', async () => {
    const { mmd, manager, events, run, baseClip, arm } = await layerRig()
    manager.playLayer('wave', { seq: 1, layer: 'upper' })
    run(120, FRAME)
    expect(events).toEqual([{ seq: 1, state: 'playing' }, { seq: 1, state: 'finished' }])
    expect(manager.snapshot().layer).toBeNull()
    for (const name of ['base#yield(wave)', 'base#keep(wave)', 'wave#upper'])
      expect(actionsOf(mmd, name).every(action => !action.isScheduled())).toBe(true)
    // (iii) both arms are back on the pure base pose, with the base one running action again.
    expect(degreesBetween(arm('左腕'), BASE_POSE)).toBeLessThan(0.1)
    expect(degreesBetween(arm('右腕'), BASE_POSE)).toBeLessThan(0.1)
    const base = mmd.mixer!.existingAction(baseClip)!
    expect([base.enabled, base.isRunning(), base.weight, base.getEffectiveWeight()]).toEqual([true, true, 1, 1])
  })

  it('reports failed for a replaced layer and for a layer stopped before it finished', async () => {
    const { manager, events, run } = await layerRig()
    manager.playLayer('wave', { seq: 1, layer: 'upper', loop: true })
    run(8)
    manager.playLayer('wave', { seq: 2, layer: 'upper', loop: true })
    run(8)
    manager.stopLayer(2)
    run(10)
    expect(events).toEqual([
      { seq: 1, state: 'playing' },
      { seq: 1, state: 'failed' },
      { seq: 2, state: 'playing' },
      { seq: 2, state: 'failed' },
    ])
    expect(manager.snapshot().layer).toBeNull()
    expect(manager.playLayer('missing', { seq: 3, layer: 'full' })).toBe(false)
    expect(events.at(-1)).toEqual({ seq: 3, state: 'failed' })
  })

  it('crossfades a replaced layer instead of snapping the arm', async () => {
    const { manager, events, run, arm } = await layerRig()
    manager.playLayer('wave', { seq: 1, layer: 'upper', loop: true })
    run(30, FRAME)
    expect(degreesBetween(arm('左腕'), WAVE_POSE)).toBeLessThan(0.5)
    manager.playLayer('wave2', { seq: 2, layer: 'upper', loop: true })
    let previous = arm('左腕')
    let largestStep = 0
    for (let frame = 0; frame < 60; frame++) {
      run(1, FRAME)
      const current = arm('左腕')
      largestStep = Math.max(largestStep, degreesBetween(current, previous))
      previous = current
      expect(degreesBetween(arm('右腕'), BASE_POSE)).toBeLessThan(0.1)
    }
    expect(largestStep).toBeLessThan(25)
    expect(degreesBetween(arm('左腕'), WAVE2_POSE)).toBeLessThan(0.5)
    expect(events).toContainEqual({ seq: 1, state: 'failed' })
    expect(events.filter(event => event.seq === 1 && event.state === 'failed')).toHaveLength(1)
    expect(manager.snapshot().layer).toMatchObject({ seq: 2, name: 'wave2' })
  })

  it('crossfades a layer replaced by the same clip without snapping either', async () => {
    const { manager, run, arm } = await layerRig()
    manager.playLayer('wave', { seq: 1, layer: 'upper', loop: true })
    run(30, FRAME)
    manager.playLayer('wave', { seq: 2, layer: 'upper', loop: true })
    let previous = arm('左腕')
    for (let frame = 0; frame < 60; frame++) {
      run(1, FRAME)
      const current = arm('左腕')
      expect(degreesBetween(current, previous)).toBeLessThan(25)
      previous = current
    }
    manager.stopLayer(2)
    run(60, FRAME)
    expect(manager.snapshot().layer).toBeNull()
    expect(degreesBetween(arm('左腕'), BASE_POSE)).toBeLessThan(0.1)
  })

  it('plays a dance once even when asked to loop, and says so in the event', async () => {
    const { mmd, manager, events, run } = await layerRig()
    manager.registerClip('dance', new AnimationClip('dance', 1, [rotate('左腕', 1), move('センター', 1)]))
    manager.playLayer('dance', { seq: 4, layer: 'full', loop: true, kind: 'dance' })
    run(4)
    expect(actionsOf(mmd, 'dance')[0]!.loop).toBe(LoopOnce)
    expect(events[0]).toEqual({ seq: 4, state: 'playing', notes: ['loop-ignored'] })
  })

  it('takes over every bone a full layer keys and leaves the others on the base', async () => {
    const { mmd, manager, run, arm } = await layerRig()
    manager.registerClip('dance', new AnimationClip('dance', 1, [rotate('左腕', 1), move('センター', 1)]))
    manager.playLayer('dance', { seq: 5, layer: 'full', kind: 'dance' })
    run(16)
    expect(trackBones(actionsOf(mmd, 'base#yield(dance)')[0]!.getClip())).toEqual(['センター', '左腕'])
    expect(trackBones(actionsOf(mmd, 'base#keep(dance)')[0]!.getClip())).toEqual(['右腕'])
    expect(degreesBetween(arm('右腕'), BASE_POSE)).toBeLessThan(0.1)
  })

  it('re-partitions a swapped base during a layer so no partition of the old base keeps playing', async () => {
    const { mmd, manager, run } = await layerRig()
    const walkClip = new AnimationClip('walk', 2, [hold('左腕', 2, BASE_POSE), move('センター', 2)])
    manager.registerClip('walk', walkClip)
    manager.playLayer('wave', { seq: 1, layer: 'upper', loop: true })
    run(8)
    manager.setBaseMotion('walk', 0.2)
    run(10)
    expect(manager.snapshot().idle).toBe('walk')
    const live = (name: string) => actionsOf(mmd, name).filter(action => action.isScheduled())
    expect(live('base#keep(wave)')).toHaveLength(0)
    expect(live('base#yield(wave)')).toHaveLength(0)
    expect(trackBones(live('walk#keep(wave)')[0]!.getClip())).toEqual(['センター'])
    expect(live('walk#keep(wave)')[0]!.weight).toBe(1)
    expect(live('walk#yield(wave)')[0]!.weight).toBeCloseTo(0, 6)
    manager.stopLayer(1)
    run(10)
    const walk = mmd.mixer!.existingAction(walkClip)!
    expect([walk.enabled, walk.isRunning(), walk.weight]).toEqual([true, true, 1])
    expect(live('walk#keep(wave)')).toHaveLength(0)
  })

  it('does not play partitions cut from a clip that was re-registered', async () => {
    const { mmd, manager, run } = await layerRig()
    manager.playLayer('wave', { seq: 1, layer: 'upper' })
    run(40)
    manager.registerClip('base', new AnimationClip('base', 2, [rotate('左腕', 2), move('センター', 2)]))
    manager.setBaseMotion('base', 0)
    run(2)
    manager.playLayer('wave', { seq: 2, layer: 'upper', loop: true })
    run(10)
    const keeps = actionsOf(mmd, 'base#keep(wave)').filter(action => action.isScheduled())
    expect(keeps).toHaveLength(1)
    expect(trackBones(keeps[0]!.getClip())).toEqual(['センター'])
  })

  it('keeps the gait on and the root unowned while a real body sees an upper layer over its base', async () => {
    const fixture = bodyFixture(0, Math.PI, { arms: true })
    const { mmd, body, rig, setInput } = fixture
    setInput({ rootMotion: true })
    const manager = createMMDAnimationManager(mmd, { maskBones: mmdClipMaskBones(rig), physicsEnabled: false })
    manager.pipeline.poseStages.push(...body.poseStages)
    const idle = new AnimationClip('idle', 2, [hold('左腕', 2, BASE_POSE), hold('右腕', 2, BASE_POSE)])
    const wave = new AnimationClip('wave', 0.5, [hold('左腕', 0.5, WAVE_POSE)])
    manager.registerClip('idle', idle)
    manager.registerClip('wave', wave, { layer: 'upper', split: true, animatedBones: ['左腕'] })
    // The scene registers real clip names with the body and nothing else.
    body.registerClip('idle', idle)
    body.registerClip('wave', wave)
    await manager.init()
    manager.setIdleMotion('idle', 0)
    for (let frame = 0; frame < 4; frame++)
      manager.update(FRAME)
    manager.playLayer('wave', { seq: 1, layer: 'upper', loop: true })
    for (let frame = 0; frame < 40; frame++) {
      manager.update(FRAME)
      const owned = body.ownership()
      expect([owned.root, owned.leftLegIk, owned.rightLegIk]).toEqual([0, 0, 0])
      expect(body.diagnostics.locomotion?.enabled).toBe(true)
    }
    expect(body.ownership().leftArm).toBeGreaterThan(0)
  })
})

/**
 * The #331 retiming fixture. A two-second full-body clip with a speech cue at 0.37 s, a beat at 0.83 s and a foot plant
 * from 1.1 to 1.4 s, all in seconds from the clip start. The director accepts the request and the scene plays the
 * layer once it reaches `playing`, feeding layer events back on the next frame as `MMD.vue` does.
 */
const ACT_TIMING: MotionTiming = { audio: 'common-start', points: [0.37, 0.83], intervals: [[1.1, 1.4]] }
const ACT_CUES = [0.37, 0.83, 1.1, 1.4]
const RATES = [30, 60, 144]

interface DirectedRun {
  /** Updates of the director and the mixer, each with its director time, playback seconds and shown clip time. */
  updates: { nowMs: number, playback: number | null, clipTime: number | null, goalX: number | null }[]
  /** The director time each phase began, the feedback events, and what the director reported. */
  phases: { phase: string, nowMs: number }[]
  events: LayerEvent[]
  reports: BodyDirectorReport[]
  /** Busy refusals of a probe request sent each update, with the director time they were sent. */
  retries: { nowMs: number, retryAfterMs: number | null }[]
}

async function directedRun(options: { rate: number, timeMap: TimeMap | undefined, durationMs: number, speakingUntilMs?: number, seconds?: number, walkGoal?: boolean }): Promise<DirectedRun> {
  const mmd = new RecordingMMD(boneNames)
  const manager = createMMDAnimationManager(mmd, { maskBones })
  const events: LayerEvent[] = []
  manager.onLayerEvent(event => events.push(event))
  manager.registerClip('base', new AnimationClip('base', 2, [hold('左腕', 2, BASE_POSE), hold('右腕', 2, BASE_POSE)]))
  const act = new AnimationClip('act', 2, [hold('左腕', 2, WAVE_POSE), hold('右腕', 2, WAVE2_POSE)])
  manager.registerClip('act', act, { layer: 'full', split: true, animatedBones: ['左腕', '右腕'] })
  await manager.init()
  manager.setIdleMotion('base', 0)

  const request: BodyActionRequest = { seq: 1, clipId: 'act', kind: 'action', layer: 'full', loop: false, durationMs: options.durationMs, source: 'tool' }
  const run: DirectedRun = { updates: [], phases: [], events, reports: [], retries: [] }
  let memory = initialBodyDirectorMemory
  let feedback: LayerEvent | null = null
  let played = false
  let playback: number | null = null
  const frames = Math.round((options.seconds ?? 6) * options.rate)
  // With a walk goal she starts walking first and the action arrives on the next frame.
  const requestFrame = options.walkGoal ? 1 : 0
  for (let frame = 0; frame < frames; frame++) {
    const nowMs = frame * 1000 / options.rate
    const speaking = nowMs < (options.speakingUntilMs ?? 0)
    // A probe request one sequence ahead reads the director's retry time without replacing the performance.
    const probe: BodyActionRequest = { ...request, seq: frame + 2, clipId: 'other' }
    const decided = decideBody({
      ...NO_WORLD_BODY_INPUT,
      // A walk goal requested with the action waits as a pending goal and is issued again once the clip ends.
      ...(options.walkGoal ? { ground: { minX: -20, maxX: 20 }, rootX: 4, locomotionMode: frame <= requestFrame ? 'walking' : 'idle', debugGoal: { seq: 1, x: 10, urgency: WALK_URGENCY } } : {}),
      nowMs,
      speaking,
      performance: { mode: speaking ? 'talking' : 'idle' },
      away: false,
      slots: { sit: true, sleep: true },
      attend: { untilMs: null, touchSeq: 0, chatSeq: 0, chatOpenSeq: 0 },
      refractory: NO_BODY_REFRACTORY,
      dragging: false,
      idle: { settled: false, asleep: false },
      // No probe on the frame feedback ends the action, which the director would then accept.
      actionRequest: frame === requestFrame ? request : memory.performing?.request.seq === 1 && (feedback === null || feedback.state === 'playing') ? probe : null,
      actionFeedback: feedback === null || feedback.state === 'playing' ? null : { seq: feedback.seq, state: feedback.state },
    }, memory)
    memory = decided.memory
    run.reports.push(...decided.reports)
    if (frame > requestFrame && decided.memory.lastActionSeq === probe.seq && decided.memory.actionRefusal === 'busy')
      run.retries.push({ nowMs, retryAfterMs: decided.memory.actionRetryAfterMs })
    const phase = decided.intent.action?.seq === 1 ? decided.intent.action.phase : 'none'
    if (run.phases.at(-1)?.phase !== phase)
      run.phases.push({ phase, nowMs })
    if (phase === 'playing' && !played) {
      played = true
      playback = 0
      manager.playLayer('act', { seq: 1, layer: 'full', kind: 'action', timeMap: options.timeMap })
    }
    const before = events.length
    manager.update(1 / options.rate)
    if (playback !== null)
      playback = (frame + 1 - Math.round(run.phases.find(entry => entry.phase === 'playing')!.nowMs * options.rate / 1000)) / options.rate
    feedback = events.length > before ? events[events.length - 1] : null
    const action = mmd.mixer?.existingAction(act)
    run.updates.push({ nowMs, playback, clipTime: action && played ? action.time : null, goalX: decided.intent.locomotion.goalX })
  }
  manager.dispose()
  return run
}

/**
 * Emits each scheduled cue once, on the first update whose clock reaches it, and records the update it emitted on.
 * `clock` reads an update's time on the cue schedule's clock, or null before that clock starts.
 */
function emitCues<T>(schedule: readonly number[], updates: readonly T[], clock: (update: T) => number | null): { cue: number, update: T }[] {
  const emitted: { cue: number, update: T }[] = []
  let previous = Number.NEGATIVE_INFINITY
  for (const update of updates) {
    const now = clock(update)
    if (now === null)
      continue
    for (const cue of schedule) {
      if (cue - 1e-9 > previous && cue - 1e-9 <= now)
        emitted.push({ cue, update })
    }
    previous = now
  }
  return emitted
}

/** The playback seconds of the update that delivers each cue: the first at or after its time. */
function firstEligible(updates: DirectedRun['updates'], cue: number): DirectedRun['updates'][number] {
  return updates.find(update => update.playback !== null && update.playback >= cue - 1e-9)!
}

/**
 * An unretimed clip ends on the mixer's own clock: on the first update at or after 2 s, or the one after it when the
 * mixer's summed steps land a rounding error short of the clip's end.
 */
function expectOriginalEnd(updates: DirectedRun['updates'], frame: number): void {
  const end = updates.find(update => update.clipTime === 2)!
  expect(end.playback).toBeGreaterThanOrEqual(2 - 1e-9)
  expect(end.playback! - 2).toBeLessThan(frame + 1e-9)
}

describe('createMMDAnimationManager retimed actions', () => {
  it.each(RATES)('plays the #331 clip on its map at %i Hz: each protected cue once on its first eligible update, ending at 2.2 s', async (rate) => {
    const map = planRetime({ sourceSeconds: 2, timing: ACT_TIMING, endSeconds: 2.2, pace: [{ start: 0.5, end: 0.7, weight: 3 }] })
    const durationMs = timeMapDuration(map) * 1000
    const run = await directedRun({ rate, timeMap: map, durationMs, walkGoal: true })
    const frame = 1 / rate

    // The director accepted the retimed duration and the clip shows the map's source time on every update.
    expect(durationMs).toBeCloseTo(2200, 9)
    for (const update of run.updates.filter(entry => entry.playback !== null && entry.playback <= 2.2))
      expect(update.clipTime).toBeCloseTo(sourceAt(map, update.playback!), 9)
    // With a common start the cues run on the playback clock; each is emitted once.
    const emitted = emitCues(ACT_CUES, run.updates, update => update.playback)
    expect(emitted.map(entry => entry.cue)).toEqual(ACT_CUES)
    for (const { cue, update } of emitted) {
      expect(update).toBe(firstEligible(run.updates, cue))
      // Less than one update of quantization: the clip shows a time at or after the protected one, short of where the
      // map stands one update after the cue.
      expect(update.playback! - cue).toBeLessThan(frame)
      expect(update.clipTime!).toBeGreaterThanOrEqual(cue - 1e-9)
      expect(update.clipTime!).toBeLessThan(sourceAt(map, cue + frame))
    }
    // A free gap plays off the identity between the protected cue and beat.
    expect(run.updates.some(update => update.playback !== null && update.playback > 0.37 && update.playback < 0.83 && Math.abs(update.clipTime! - update.playback) > 0.02)).toBe(true)

    // The mixer finishes on the first update at or after 2.2 s, and the director ends the performance the next frame.
    const finished = run.events.findIndex(event => event.state === 'finished')
    expect(run.events.map(event => event.state)).toEqual(['playing', 'finished'])
    expect(finished).toBe(1)
    const end = run.updates.find(update => update.clipTime === 2)!
    expect(end.playback).toBeGreaterThanOrEqual(2.2 - 1e-9)
    expect(end.playback! - frame).toBeLessThan(2.2 - 1e-9)
    expect(firstEligible(run.updates, 2.2)).toBe(end)
    const started = run.phases.find(entry => entry.phase === 'playing')!.nowMs
    const ended = run.phases.find(entry => entry.phase === 'none' && entry.nowMs > started)!.nowMs
    expect(ended - started).toBeGreaterThanOrEqual(2200 - 1e-6)
    expect(ended - started).toBeLessThan(2200 + 2 * 1000 * frame)
    expect(run.reports).toEqual([{ kind: 'clip-ended', clip: 'action', source: 'tool' }])
    // The walk waits through the whole retimed action and resumes on the frame the director lets go.
    expect(run.updates[0].goalX).toBe(10)
    expect(run.updates.slice(1).filter(update => update.nowMs < ended).every(update => update.goalX === null)).toBe(true)
    expect(run.updates.find(update => update.nowMs === ended)?.goalX).toBe(10)
    // A request during playback is refused with the retimed time left; the watchdog would allow 2 s beyond it.
    const playingRetries = run.retries.filter(entry => entry.nowMs > started && entry.nowMs < ended)
    expect(playingRetries.length).toBeGreaterThan(2 * rate)
    for (const retry of playingRetries)
      expect(retry.retryAfterMs).toBeCloseTo(Math.max(0, 2200 - (retry.nowMs - started)), 6)
  })

  it.each(RATES)('keeps an unmarked clip on its own timing at %i Hz, identical to a layer played without a map', async (rate) => {
    const map = planRetime({ sourceSeconds: 2, timing: null, endSeconds: 2.2 })
    const mapped = await directedRun({ rate, timeMap: map, durationMs: timeMapDuration(map) * 1000 })
    const plain = await directedRun({ rate, timeMap: undefined, durationMs: 2000 })

    expect(timeMapDuration(map)).toBe(2)
    expect(mapped).toEqual(plain)
    expectOriginalEnd(mapped.updates, 1 / rate)
  })

  it.each(RATES)('holds an action behind independently playing speech past the beat at %i Hz with its original two seconds', async (rate) => {
    // Audio starts with the request on its own clock; speech holds the full-body action in settling until 1 s.
    const audio = Object.freeze([0.37, 0.83])
    const map = planRetime({ sourceSeconds: 2, timing: { ...ACT_TIMING, audio: 'independent' }, endSeconds: 2.2 })
    const run = await directedRun({ rate, timeMap: map, durationMs: timeMapDuration(map) * 1000, speakingUntilMs: 1000 })
    const frame = 1 / rate

    expect(map).toEqual({ playback: [0, 2], source: [0, 2] })
    const started = run.phases.find(entry => entry.phase === 'playing')!.nowMs
    expect(run.phases[0]).toEqual({ phase: 'settling', nowMs: 0 })
    expect(started).toBeGreaterThanOrEqual(1000)
    // While she waits the director keeps the full original duration, and the beat has already played on the audio clock.
    const waitingRetries = run.retries.filter(entry => entry.nowMs < started)
    expect(waitingRetries.length).toBeGreaterThan(rate - 2)
    for (const retry of waitingRetries)
      expect(retry.retryAfterMs).toBe(2000)
    for (const retry of run.retries.filter(entry => entry.nowMs >= started))
      expect(retry.retryAfterMs).toBeCloseTo(Math.max(0, 2000 - (retry.nowMs - started)), 6)
    // The audio's cues run on its own clock from the request; each is emitted once, both before the clip starts, and
    // nothing replays them when it does.
    const emitted = emitCues(audio, run.updates, update => update.nowMs / 1000)
    expect(emitted.map(entry => entry.cue)).toEqual([0.37, 0.83])
    for (const { cue, update } of emitted) {
      expect(update.nowMs / 1000 - cue).toBeLessThan(frame)
      expect(update.nowMs / 1000 - cue).toBeGreaterThanOrEqual(-1e-9)
      expect(update.nowMs).toBeLessThan(started)
      expect(update.clipTime).toBeNull()
    }
    // Nothing on the clip replays an expired cue: the clip runs at its own speed from its actual start.
    for (const update of run.updates.filter(entry => entry.playback !== null && entry.playback <= 2))
      expect(update.clipTime).toBeCloseTo(update.playback!, 9)
    expectOriginalEnd(run.updates, frame)
    const ended = run.phases.find(entry => entry.phase === 'none' && entry.nowMs > started)!.nowMs
    expect(ended - started).toBeGreaterThanOrEqual(2000 - 1e-6)
    expect(ended - started).toBeLessThan(2000 + 2 * 1000 * frame)
    expect(audio).toEqual([0.37, 0.83])
  })

  it('stops a retimed layer early with failed and replaces it like any other layer', async () => {
    const { manager, events, run } = await layerRig()
    const map = planRetime({ sourceSeconds: 0.5, timing: { audio: 'none', points: [0.2], intervals: [] }, endSeconds: 1 })
    manager.playLayer('wave', { seq: 1, layer: 'upper', timeMap: map })
    run(5, FRAME)
    manager.playLayer('wave2', { seq: 2, layer: 'upper', timeMap: map })
    run(5, FRAME)
    manager.stopLayer(2)
    run(30, FRAME)

    expect(events).toEqual([
      { seq: 1, state: 'playing' },
      { seq: 1, state: 'failed' },
      { seq: 2, state: 'playing' },
      { seq: 2, state: 'failed' },
    ])
    expect(manager.snapshot().layer).toBeNull()
  })
})
