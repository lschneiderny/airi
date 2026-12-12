import process from 'node:process'

import { PmxObject } from '@moeru/three-mmd'
import { MOTION_TRACE_CHANNELS } from '@proj-airi/motion-driver-humanoid/motion-trace'
import { WALK_URGENCY } from '@proj-airi/motion-driver-humanoid/types'
import { NaturalMotion } from '@proj-airi/motion-driver-natural/natural-motion'
import { Quaternion, Vector3 } from 'three'
import { expect, it, vi } from 'vitest'

import { QA_IDLE_DRIVE } from '../idle-drive'
import { applyPoseAfterPhysics, applyPoseFrame, parsePoseRecording } from '../pose-recording'
import { parseTrace } from '../read-trace'
import { motion3dScenarios, scriptBeats } from '../scenarios'
import { motion3dFault } from './faults'
import { loadHeadlessMMD } from './loader'
import { runMotion3dScenario } from './run'

it.runIf(process.env.AIRI_QA_MMD_MODEL)('records the stance reason on each change only in a scenario that asks for it', async () => {
  const model = process.env.AIRI_QA_MMD_MODEL
  if (!model)
    throw new Error('AIRI_QA_MMD_MODEL is required')
  const stanceMarkers = async (recordStance: boolean) => {
    const { trace } = await runMotion3dScenario({
      model,
      seed: 1,
      seconds: 1,
      warmupSeconds: 0,
      acts: 'on',
      git: { gitSha: 'test', dirty: false },
      signal: new AbortController().signal,
      scenario: { version: 1, id: 'stance', class: 'idle', seconds: 1, warmupSeconds: 0, recordStance, timeline: () => [{ at: 0.5, kind: 'activity', mode: 'idle', away: true }] },
    })
    return trace.events.flatMap(event => event.kind === 'marker' && event.label.startsWith('stance:') ? [[Math.round(event.t * 60), event.label]] : [])
  }
  expect(await stanceMarkers(true)).toEqual([[0, 'stance:no-sit-slot'], [30, 'stance:no-sleep-slot']])
  expect(await stanceMarkers(false)).toEqual([])
}, 60_000)

it.runIf(process.env.AIRI_QA_MMD_MODEL)('sets a scenario\'s idle drive, names it in the provenance and records the scheduler\'s reports, and sets none with acts off', async () => {
  const model = process.env.AIRI_QA_MMD_MODEL
  if (!model)
    throw new Error('AIRI_QA_MMD_MODEL is required')
  const run = async (acts: 'on' | 'off') => {
    const { trace } = await runMotion3dScenario({
      model,
      seed: 1,
      seconds: 31,
      warmupSeconds: 0,
      acts,
      git: { gitSha: 'test', dirty: false },
      signal: new AbortController().signal,
      scenario: { version: 1, id: 'drive', class: 'idle', seconds: 31, warmupSeconds: 0, idleDrive: { name: 'test-drive', drive: QA_IDLE_DRIVE }, timeline: () => [{ at: 0.5, kind: 'activity', mode: 'idle', away: true }] },
    })
    return { detail: trace.source.detail, idle: trace.events.flatMap(event => event.kind === 'marker' && event.label.startsWith('idle:') ? [[event.t, event.label] as const] : []) }
  }
  const on = await run('on')
  expect(on.detail.idleDrive).toBe('test-drive')
  expect(JSON.parse(String(on.detail.idleDriveValues))).toEqual(QA_IDLE_DRIVE)
  // Away from 0.5 s, she falls asleep 12 to 30 s later (the scheduler's sleep delay) and is still asleep at the end.
  expect(on.idle.map(([, label]) => label)).toEqual(['idle:sleep:start'])
  expect(on.idle[0][0] - 0.5).toBeGreaterThanOrEqual(12 - 1 / 60)
  expect(on.idle[0][0] - 0.5).toBeLessThanOrEqual(30 + 1 / 30)
  const off = await run('off')
  expect(off.idle).toEqual([])
  expect(['idleDrive', 'idleDriveValues'].filter(key => key in off.detail)).toEqual([])
  expect(off.detail.acts).toBe('off')
}, 90_000)

it.runIf(process.env.AIRI_QA_MMD_MODEL)('hands a scenario\'s scripted beats to Natural at the frame each arrives, and names them in the provenance', async () => {
  const model = process.env.AIRI_QA_MMD_MODEL
  if (!model)
    throw new Error('AIRI_QA_MMD_MODEL is required')
  const beats = { bpm: 120, jitterSeconds: 0.02 }
  const sent = vi.spyOn(NaturalMotion.prototype, 'beat')
  try {
    const { trace } = await runMotion3dScenario({
      model,
      seed: 1,
      seconds: 6,
      warmupSeconds: 2,
      acts: 'on',
      git: { gitSha: 'test', dirty: false },
      signal: new AbortController().signal,
      scenario: { version: 1, id: 'beats', class: 'idle', seconds: 6, warmupSeconds: 2, idleDrive: { name: 'test-drive', drive: QA_IDLE_DRIVE }, music: true, beats, timeline: () => [] },
    })
    // The last frame is at 7 59/60 s of the run, 5 59/60 s of scored time.
    const expected = scriptBeats(1, -2, 6, beats).onsets.filter(onset => onset.at <= 6 - 1 / 60 + 1e-9)
    expect(sent.mock.calls.map(([intervalSeconds]) => intervalSeconds)).toEqual(expected.map(onset => onset.intervalSeconds))
    expect(JSON.parse(String(trace.source.detail.beats))).toEqual(beats)
  }
  finally {
    sent.mockRestore()
  }
}, 90_000)

it.runIf(process.env.AIRI_QA_MMD_MODEL)('turns toward six gaze targets with increasing head yaw on each side and looks back at the camera after each look', async () => {
  const model = process.env.AIRI_QA_MMD_MODEL
  if (!model)
    throw new Error('AIRI_QA_MMD_MODEL is required')
  const yaw = (rotation: Quaternion) => {
    const forward = new Vector3(0, 0, 1).applyQuaternion(rotation)
    return Math.atan2(forward.x, forward.z)
  }
  const meanDegrees = (angles: number[]) => Math.atan2(
    angles.reduce((sum, angle) => sum + Math.sin(angle), 0),
    angles.reduce((sum, angle) => sum + Math.cos(angle), 0),
  ) * 180 / Math.PI
  for (const side of [-1, 1]) {
    let previous = 0
    for (const magnitude of [15, 40, 80]) {
      const targetDegrees = side * magnitude
      const { trace } = await runMotion3dScenario({
        model,
        seed: 8,
        seconds: 6,
        warmupSeconds: 0,
        acts: 'on',
        git: { gitSha: 'test', dirty: false },
        signal: new AbortController().signal,
        scenario: {
          version: 1,
          id: `gaze-${targetDegrees}`,
          class: 'gaze',
          seconds: 6,
          warmupSeconds: 0,
          timeline: () => [{ at: 1, kind: 'gaze', cursor: { x: 3 * Math.sin(targetDegrees * Math.PI / 180), y: 0 } }],
        },
      })
      const decoded = parseTrace(trace)
      const head = trace.rig.bones.indexOf('head')
      const eyes = ['leftEye', 'rightEye'].map(name => trace.rig.bones.findIndex(bone => bone === name))
      expect(head).toBeGreaterThanOrEqual(0)
      expect(eyes.every(index => index >= 0)).toBe(true)
      const orientations = (frame: number) => {
        const world: Quaternion[] = []
        const local: Quaternion[] = []
        for (let bone = 0; bone < trace.rig.bones.length; bone++) {
          const rotation = new Quaternion().fromArray(decoded.rot, (frame * trace.rig.bones.length + bone) * 4)
          const parent = trace.rig.parents[bone]
          const ancestor = parent < 0
            ? new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), decoded.root[frame * 4 + 3])
            : world[parent].clone()
          local.push(rotation)
          world.push(ancestor.multiply(rotation))
        }
        return { world, local }
      }
      const before = yaw(orientations(59).world[head]) * 180 / Math.PI
      // The look runs from the first sustained gaze-shift marker after the cue to the next marker of another kind. The body
      // aims at the cursor only while Natural fixates it, so the run's last second can fall after Natural released the cursor.
      const shifts = trace.events.flatMap(event => event.kind === 'marker' && event.label.startsWith('gaze-shift:')
        ? [{ t: event.t, kind: event.label.split(':')[3] }]
        : [])
      // Seed 8 is the smallest seed whose draws on the mind's cursor stream engage Natural at all six targets, including the
      // medium-distance 80-degree cursor it may also ignore.
      const start = shifts.find(shift => shift.t >= 1 && shift.kind === 'sustained')
      if (!start)
        throw new Error(`no sustained look toward ${targetDegrees} degrees after the cue`)
      // A look that never ends is the body staring at the cursor while Natural looks away.
      const end = shifts.find(shift => shift.t > start.t && shift.kind !== 'sustained')
      if (!end)
        throw new Error(`the look toward ${targetDegrees} degrees never ends`)
      const endFrame = Math.round(end.t * trace.hz)
      const look = Array.from({ length: trace.hz / 4 }, (_, frame) => orientations(endFrame - trace.hz / 4 + frame))
      const headYawDegrees = meanDegrees(look.map(frame => yaw(frame.world[head])))
      const eyeYawDegrees = meanDegrees(look.flatMap(frame => eyes.map(eye => yaw(frame.local[eye]))))
      const eyeWorldYawDegrees = meanDegrees(look.flatMap(frame => eyes.map(eye => yaw(frame.world[eye]))))
      const gazeYawDegrees = (frame: number) => meanDegrees(eyes.map(eye => yaw(orientations(frame).world[eye])))
      const backFrame = Array.from({ length: trace.hz }, (_, frame) => endFrame + 1 + frame)
        .find(frame => frame < trace.frames && Math.abs(gazeYawDegrees(frame)) < 5)
      process.stdout.write(`GAZE_BASELINE ${JSON.stringify({ targetDegrees, lookStart: start.t, lookEnd: end.t, headYawDegrees, eyeYawDegrees, eyeWorldYawDegrees, headBeforeDegrees: before, backSeconds: backFrame === undefined ? null : (backFrame - endFrame) / trace.hz })}\n`)
      expect(side * (headYawDegrees - before)).toBeGreaterThanOrEqual(3)
      expect(side * headYawDegrees).toBeGreaterThan(previous)
      expect(Math.abs(eyeWorldYawDegrees - targetDegrees)).toBeLessThanOrEqual(5)
      expect(backFrame, `gaze back within 5 degrees of the camera within 1 s after the look toward ${targetDegrees} degrees`).toBeDefined()
      previous = side * headYawDegrees
      const wall = MOTION_TRACE_CHANNELS.indexOf('wall')
      expect(decoded.channels[wall]).toBe(0)
      for (let frame = 0; frame < trace.frames; frame++)
        expect(decoded.channels[frame * MOTION_TRACE_CHANNELS.length + wall]).toBe(decoded.channels[frame * MOTION_TRACE_CHANNELS.length])
    }
  }
}, 90_000)

it.runIf(process.env.AIRI_QA_MMD_MODEL)('records a pose that, applied to the loaded model, gives the run\'s pose back within 0.001 degrees', async () => {
  const model = process.env.AIRI_QA_MMD_MODEL
  if (!model)
    throw new Error('AIRI_QA_MMD_MODEL is required')
  // The run's own pose at the end of each frame: every bone's local and world transform, and the mesh's.
  const seen: { local: Quaternion[], world: Quaternion[], position: Vector3[], root: Vector3 }[] = []
  const { trace, pose } = await runMotion3dScenario({
    model,
    seed: 1,
    seconds: 5,
    warmupSeconds: 1,
    acts: 'on',
    git: { gitSha: 'test', dirty: false },
    signal: new AbortController().signal,
    scenario: { version: 1, id: 'pose', class: 'walk', seconds: 5, warmupSeconds: 1, timeline: () => [{ at: 0.5, kind: 'goal', x: 8, urgency: WALK_URGENCY }] },
    recordPose: true,
    onFrame: (_, mesh) => seen.push({
      local: mesh.skeleton.bones.map(bone => bone.quaternion.clone()),
      world: mesh.skeleton.bones.map(bone => bone.getWorldQuaternion(new Quaternion())),
      position: mesh.skeleton.bones.map(bone => bone.getWorldPosition(new Vector3())),
      root: mesh.position.clone(),
    }),
  })
  if (!pose)
    throw new Error('the run returned no pose recording')
  const recording = parsePoseRecording(JSON.parse(JSON.stringify(pose.header)), pose.data)
  const { rig, tracks } = recording.header
  expect(recording.header.frames).toBe(trace.frames)
  expect(rig.assetSha256).toBe(trace.rig.assetSha256)
  const loaded = await loadHeadlessMMD(model)
  try {
    const { mesh } = loaded.mmd
    const { bones } = mesh.skeleton
    const owned = new Set(rig.physicsOwned)
    const afterPhysics = new Set(tracks.afterPhysics)
    // The recording poses the bones a trace leaves out: a bone the model turns by a grant has a track.
    expect(tracks.rotation.some(index => loaded.mmd.pmx.bones[index].appendTransform !== undefined)).toBe(true)
    // Physics moved the run's physics-owned bones and not the fresh model's, so a bone below one is compared by its local rotation only.
    const belowPhysics = bones.map((_, index) => {
      for (let parent = loaded.mmd.pmx.bones[index].parentBoneIndex; parent >= 0; parent = loaded.mmd.pmx.bones[parent].parentBoneIndex) {
        if (owned.has(parent))
          return true
      }
      return false
    })
    // The angle of the rotation between two bone rotations. `Quaternion.angleTo` reads a float32 rotation's length error as up to 0.02 degrees.
    const turnBetween = (a: Quaternion, b: Quaternion) => {
      const between = a.clone().conjugate().multiply(b)
      return 2 * Math.atan2(Math.hypot(between.x, between.y, between.z), Math.abs(between.w))
    }
    let turn = 0
    let offset = 0
    for (let frame = 0; frame < recording.header.frames; frame++) {
      applyPoseFrame(recording, frame, mesh)
      mesh.updateMatrixWorld(true)
      bones.forEach((bone, index) => {
        // A bone solved after physics holds its solved rotation at the end of the run's frame; the recording sets that next.
        if (owned.has(index) || afterPhysics.has(index))
          return
        turn = Math.max(turn, turnBetween(bone.quaternion, seen[frame].local[index]))
        if (belowPhysics[index])
          return
        turn = Math.max(turn, turnBetween(bone.getWorldQuaternion(new Quaternion()), seen[frame].world[index]))
        offset = Math.max(offset, bone.getWorldPosition(new Vector3()).distanceTo(seen[frame].position[index]))
      })
      applyPoseAfterPhysics(recording, frame, mesh)
      for (const index of afterPhysics)
        turn = Math.max(turn, turnBetween(bones[index].quaternion, seen[frame].local[index]))
    }
    process.stdout.write(`POSE_RECORDING ${JSON.stringify({ frames: recording.header.frames, bones: bones.length, physicsOwned: owned.size, rotationTracks: tracks.rotation.length, translationTracks: tracks.translation.length, afterPhysics: afterPhysics.size, bytes: pose.data.byteLength, largestTurnDegrees: turn * 180 / Math.PI, largestOffset: offset, walked: seen[seen.length - 1].root.x })}\n`)
    // She walked, so the mesh's own motion is part of what came back.
    expect(Math.abs(seen[seen.length - 1].root.x)).toBeGreaterThan(1)
    expect(turn * 180 / Math.PI).toBeLessThanOrEqual(0.001)
    expect(offset).toBeLessThanOrEqual(0.001)
  }
  finally {
    loaded.dispose()
  }
}, 90_000)

it.runIf(process.env.AIRI_QA_MMD_MODEL)('holds every bone physics does not drive, and her place, from a hold cue on while the simulated bones still move', async () => {
  const model = process.env.AIRI_QA_MMD_MODEL
  if (!model)
    throw new Error('AIRI_QA_MMD_MODEL is required')
  const { mmd, dispose } = await loadHeadlessMMD(model)
  const simulated = new Set(mmd.pmx.rigidBodies.flatMap(body => body.physicsMode !== 0 && body.boneIndex >= 0 ? [body.boneIndex] : []))
  // A bone transformed after physics may follow a simulated bone, so the hold does not promise it stands still.
  const held = mmd.pmx.bones.flatMap((bone, i) => simulated.has(i) || (bone.flag & PmxObject.Bone.Flag.TransformAfterPhysics) !== 0 ? [] : [i])
  dispose()
  const frames: { held: number[], simulated: number[] }[] = []
  await runMotion3dScenario({
    model,
    seed: 1,
    seconds: 3,
    warmupSeconds: 0,
    acts: 'on',
    git: { gitSha: 'test', dirty: false },
    signal: new AbortController().signal,
    scenario: { version: 1, id: 'hold', class: 'walk', seconds: 3, warmupSeconds: 0, timeline: () => [{ at: 0.1, kind: 'goal', x: 5, urgency: WALK_URGENCY }, { at: 1, kind: 'hold' }] },
    onFrame: (frame, mesh) => {
      const bones = mesh.skeleton.bones
      frames[frame] = {
        held: [mesh.position.x, mesh.quaternion.y, ...held.flatMap(i => [...bones[i].position.toArray(), ...bones[i].quaternion.toArray()])],
        simulated: [...simulated].flatMap(i => bones[i].quaternion.toArray()),
      }
    },
  })
  // The hold starts at frame 60 and holds from the next frame on.
  expect(frames[59].held).not.toEqual(frames[0].held)
  for (let frame = 61; frame < 180; frame++)
    expect(frames[frame].held).toEqual(frames[60].held)
  expect(frames[61].simulated).not.toEqual(frames[179].simulated)
}, 90_000)

it.runIf(process.env.AIRI_QA_MMD_MODEL)('breaks exactly the bones a fault names, and a run without a fault records none', async () => {
  const model = process.env.AIRI_QA_MMD_MODEL
  if (!model)
    throw new Error('AIRI_QA_MMD_MODEL is required')
  const fault = motion3dFault('arms-swing-x3')
  if (!fault)
    throw new Error('the fault arms-swing-x3 is gone')
  const walk = motion3dScenarios.find(scenario => scenario.id === 'walk')
  if (!walk)
    throw new Error('the walk scenario is gone')
  // Every bone's local rotation and position at the end of each frame, by name.
  const run = async (broken: typeof fault | null) => {
    const frames: Map<string, number[]>[] = []
    const { trace, pose } = await runMotion3dScenario({
      model,
      seed: 1,
      seconds: 3,
      warmupSeconds: 1,
      acts: 'on',
      fault: broken,
      git: { gitSha: 'test', dirty: false },
      signal: new AbortController().signal,
      scenario: walk,
      recordPose: true,
      onFrame: (_, mesh) => frames.push(new Map(mesh.skeleton.bones.map(bone => [bone.name, [...bone.quaternion.toArray(), ...bone.position.toArray()]]))),
    })
    if (!pose)
      throw new Error('the run returned no pose recording')
    return { frames, detail: trace.source.detail, posed: new Set(pose.header.rig.bones.filter((_, index) => !pose.header.rig.physicsOwned.includes(index))) }
  }
  const plain = await run(null)
  const broken = await run(fault)
  expect('fault' in plain.detail).toBe(false)
  expect(broken.detail.fault).toBe('arms-swing-x3')
  const changed = new Set<string>()
  plain.frames.forEach((frame, index) => {
    for (const [name, values] of frame) {
      if (plain.posed.has(name) && values.some((value, k) => Math.abs(value - (broken.frames[index].get(name)?.[k] ?? Number.NaN)) > 1e-6))
        changed.add(name)
    }
  })
  // A bone that copies a named bone through a grant (a twist or shoulder helper) follows it, as the model defines.
  const loaded = await loadHeadlessMMD(model)
  const bones = loaded.mmd.pmx.bones
  loaded.dispose()
  const follows = (name: string): boolean => {
    const source = bones.find(bone => bone.name === name)?.appendTransform?.parentIndex
    return source !== undefined && source >= 0 && (fault.bones.includes(bones[source].name) || follows(bones[source].name))
  }
  expect([...changed].filter(name => !fault.bones.includes(name) && !follows(name))).toEqual([])
  expect(fault.bones.filter(name => changed.has(name)).length).toBeGreaterThan(0)
}, 120_000)
