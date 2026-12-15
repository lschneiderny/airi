import type { SimulatedCaptureRun } from './simulated-capture'

import { Bone, BufferGeometry, Quaternion, Skeleton, SkinnedMesh, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'

import { PoseRecorder } from './pose-recording'
import { applySimulatedFrame, checkCaptureRig, checkReplayPair, parseSimulatedCapture, SimulatedCaptureRecorder, SimulatedCaptureRefusal } from './simulated-capture'
import { checkReplaySide, poseBinding, sealCapture } from './simulated-capture-check'

const NAMES = ['center', 'arm', 'hair', 'skirt', 'grant']
const [CENTER, ARM, HAIR, SKIRT, GRANT] = [0, 1, 2, 3, 4]
const OWNED = [HAIR, SKIRT]
const FRAMES = 5
const ASSET = 'a'.repeat(64)
const X = new Vector3(1, 0, 0)

function rig(): SkinnedMesh {
  const bones = NAMES.map((name) => {
    const bone = new Bone()
    bone.name = name
    return bone
  })
  bones[CENTER].add(bones[ARM])
  bones[ARM].add(bones[HAIR])
  bones[CENTER].add(bones[SKIRT])
  bones[SKIRT].position.set(0, -1, 0)
  bones[CENTER].add(bones[GRANT])
  const mesh = new SkinnedMesh(new BufferGeometry())
  mesh.add(bones[CENTER])
  mesh.bind(new Skeleton(bones))
  return mesh
}

/**
 * A run of five frames: the arm turns by `arm` a frame, and its physics turns the hair by `hang` a frame. The skirt
 * keeps its rotation and slides, so it gets a translation track and no rotation track.
 */
function run({ arm = 0.1, hang = 0.3, gitSha = 'c0ffee' } = {}) {
  const mesh = rig()
  const { bones } = mesh.skeleton
  const poses = new PoseRecorder(mesh, { physicsOwned: OWNED, afterPhysics: [] })
  const capture = new SimulatedCaptureRecorder()
  for (let frame = 0; frame < FRAMES; frame++) {
    bones[ARM].quaternion.setFromAxisAngle(X, arm * frame)
    bones[GRANT].position.y = 0
    poses.posed()
    bones[HAIR].quaternion.setFromAxisAngle(X, hang * frame)
    bones[SKIRT].position.x = 0.01 * frame
    // A bone the model moves after physics, as an append-move grant from a physics bone does: the pose recording
    // keeps no position of it.
    bones[GRANT].position.y = hang * frame
    poses.stepped()
    capture.onFrame(frame, mesh)
  }
  const source = { scenario: { id: 'walk', class: 'walk' as const, seed: 1 }, gitSha, dirty: false }
  const pose = poses.finish({ source, assetSha256: ASSET, hz: 60, scoredFrom: 0 })
  const runInfo: SimulatedCaptureRun = {
    source: { scenario: source.scenario, scenarioVersion: 3, seconds: 1, warmupSeconds: 0, recipe: {}, gitSha, dirty: false },
    solver: { backend: 'secondary', hangDegrees: hang },
    assetSha256: ASSET,
    pose: poseBinding(pose),
    hz: 60,
    scoredFrom: 0,
    capturedAt: '2026-12-13T10:00:00.000Z',
    omitted: ['morphs'],
  }
  const simulated = sealCapture(capture.finish(mesh, runInfo))
  return { mesh, pose, simulated, files: { poseHeader: pose.header, poseData: pose.data, captureHeader: simulated.header, captureData: simulated.data } }
}

describe('simulatedCaptureRecorder', () => {
  it('gives each moved bone a track and puts every frame back as the run left it, after physics included', () => {
    const { simulated } = run()
    expect(simulated.header.tracks).toEqual({ rotation: [ARM, HAIR], translation: [SKIRT, GRANT] })
    const capture = parseSimulatedCapture(simulated.header, simulated.data)
    const mesh = rig()
    checkCaptureRig(capture, mesh)
    for (const frame of [3, 0, 4, 1]) {
      applySimulatedFrame(capture, frame, mesh)
      const { bones } = mesh.skeleton
      expect(bones[HAIR].quaternion.angleTo(new Quaternion().setFromAxisAngle(X, 0.3 * frame))).toBeLessThan(1e-6)
      expect(bones[SKIRT].position.x).toBeCloseTo(0.01 * frame, 6)
      expect(bones[ARM].quaternion.angleTo(new Quaternion().setFromAxisAngle(X, 0.1 * frame))).toBeLessThan(1e-6)
      expect(bones[GRANT].position.y).toBeCloseTo(0.3 * frame, 6)
    }
  })

  it('refuses a frame out of order', () => {
    const recorder = new SimulatedCaptureRecorder()
    expect(() => recorder.onFrame(1, rig())).toThrow(SimulatedCaptureRefusal)
  })
})

describe('parseSimulatedCapture', () => {
  it('refuses a float block of the right length that its header does not hash', () => {
    const one = run({ hang: 0.3 })
    const other = run({ hang: 0.1 })
    expect(other.simulated.data.byteLength).toBe(one.simulated.data.byteLength)
    expect(() => checkReplaySide({ ...one.files, captureData: other.files.captureData })).toThrow(/not the one it was sealed with/)
  })

  it('refuses a header relabelled or rearranged since it was sealed, whatever order its keys are in', () => {
    const { files, simulated } = run()
    const { header } = simulated
    const reordered = Object.fromEntries(Object.entries(header).reverse())
    expect(() => checkReplaySide({ ...files, captureHeader: reordered })).not.toThrow()
    expect(() => checkReplaySide({ ...files, captureHeader: { ...header, solver: { backend: 'secondary', hangDegrees: 30 } } })).toThrow(/sealed/)
    const [first, second] = header.tracks.rotation
    expect(() => checkReplaySide({ ...files, captureHeader: { ...header, tracks: { ...header.tracks, rotation: [second, first] } } })).toThrow(/sealed/)
  })

  it('refuses a pose recording whose header changed since the capture', () => {
    const { files, pose } = run()
    expect(() => checkReplaySide({ ...files, poseHeader: { ...pose.header, scoredFrom: 1 } })).toThrow(/another recording's header/)
  })

  it('refuses a truncated float block', () => {
    const { simulated } = run()
    expect(() => parseSimulatedCapture(simulated.header, simulated.data.slice(0, -4))).toThrow(/truncated/)
  })

  it('refuses a track of a bone it does not capture, and a hang setting under Bullet', () => {
    const { simulated } = run()
    expect(() => parseSimulatedCapture({ ...simulated.header, tracks: { rotation: [ARM], translation: [] } }, simulated.data)).toThrow(SimulatedCaptureRefusal)
    expect(() => parseSimulatedCapture({ ...simulated.header, solver: { backend: 'bullet', hangDegrees: 8 } }, simulated.data)).toThrow(SimulatedCaptureRefusal)
  })

  it('refuses a mesh of another rig', () => {
    const { simulated } = run()
    const mesh = rig()
    mesh.skeleton.bones[HAIR].name = 'braid'
    expect(() => checkCaptureRig(parseSimulatedCapture(simulated.header, simulated.data), mesh)).toThrow(/rig/)
  })
})

describe('checkReplaySide and checkReplayPair', () => {
  it('pairs two runs of one body motion whose physics differ', () => {
    const a = checkReplaySide(run({ hang: 0.3 }).files)
    const b = checkReplaySide(run({ hang: 0.1, gitSha: 'f1bed0' }).files)
    expect(() => checkReplayPair(a.capture, b.capture)).not.toThrow()
  })

  it('refuses a capture beside another run\'s pose recording', () => {
    const one = run({ arm: 0.1 })
    const other = run({ arm: 0.2 })
    expect(() => checkReplaySide({ ...one.files, captureHeader: other.files.captureHeader, captureData: other.files.captureData })).toThrow(/another recording/)
  })

  it('refuses two runs whose body motion before physics differs', () => {
    const a = checkReplaySide(run({ arm: 0.1 }).files)
    const b = checkReplaySide(run({ arm: 0.2 }).files)
    expect(() => checkReplayPair(a.capture, b.capture)).toThrow(/body motion/)
  })

  it('refuses two runs of different recipes', () => {
    const a = checkReplaySide(run().files)
    const other = run()
    const { sha256: _seal, ...header } = other.simulated.header
    const resealed = sealCapture({ header: { ...header, source: { ...header.source, recipe: { pep: 0.5 } } }, data: other.simulated.data })
    const b = checkReplaySide({ ...other.files, captureHeader: resealed.header })
    expect(() => checkReplayPair(a.capture, b.capture)).toThrow(/recipes/)
  })

  it('pairs one recipe whatever order its knobs are listed in', () => {
    const withRecipe = (recipe: Record<string, string | number>) => {
      const { simulated, files } = run()
      const { sha256: _seal, ...header } = simulated.header
      return checkReplaySide({ ...files, captureHeader: sealCapture({ header: { ...header, source: { ...header.source, recipe } }, data: simulated.data }).header })
    }
    expect(() => checkReplayPair(withRecipe({ energy: 0.4, pep: 0.5 }).capture, withRecipe({ pep: 0.5, energy: 0.4 }).capture)).not.toThrow()
    expect(() => checkReplayPair(withRecipe({ walkStyle: '{"armSwing":1,"head":0.5}' }).capture, withRecipe({ walkStyle: '{"head":0.5,"armSwing":1}' }).capture)).not.toThrow()
    expect(() => checkReplayPair(withRecipe({ walkStyle: '{"armSwing":1}' }).capture, withRecipe({ walkStyle: '{"armSwing":0.5}' }).capture)).toThrow(/recipes/)
    expect(() => checkReplayPair(withRecipe({ walkStyle: '{"armSwing":1e400}' }).capture, withRecipe({ walkStyle: '{"armSwing":null}' }).capture)).toThrow(/recipes/)
  })

  it('pairs a run whose skeleton took a secondary fault with its clean control, and nothing else that differs', () => {
    const withRecipe = (recipe: Record<string, string | number>) => {
      const { simulated, files } = run()
      const { sha256: _seal, ...header } = simulated.header
      return checkReplaySide({ ...files, captureHeader: sealCapture({ header: { ...header, source: { ...header.source, recipe } }, data: simulated.data }).header })
    }
    expect(() => checkReplayPair(withRecipe({ secondaryFault: 'flip:hair_1@5' }).capture, withRecipe({}).capture)).not.toThrow()
    expect(() => checkReplayPair(withRecipe({ secondaryFault: 'flip:hair_1@5', pep: 0.5 }).capture, withRecipe({}).capture)).toThrow(/recipes/)
  })
})
