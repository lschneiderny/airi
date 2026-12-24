import type { MotionLibrary } from '@proj-airi/motion-library'

import type { MMDStageAssemblyInputs, MMDStageDirection } from './stage-assembly'

import { NO_WORLD_BODY_INPUT } from '@proj-airi/motion-driver-humanoid/director'
import { loadMotionLibrary } from '@proj-airi/motion-library'
import { defaultExpressionPerformanceSettings } from '@proj-airi/stage-shared/expression-performance'
import { AnimationMixer } from 'three'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { bodyFixture } from './body/fixture'
import { MMDBodyPose } from './body/pose'
import { MMDFramePipeline } from './frame-pipeline'
import { MMDNaturalAdapter } from './natural/adapter'
import { MMDStageAssembly } from './stage-assembly'
import { MMDStagePerformer } from './stage-performer'
import { MMDStanceDirector } from './stance'

let library: MotionLibrary

beforeAll(async () => {
  library = await loadMotionLibrary()
})

const NO_DIRECTION: MMDStageDirection = {
  performance: { mode: 'idle' },
  slots: {},
  idleMotionName: '',
  isRegistered: () => false,
  baseEligible: undefined,
  actionRequest: null,
  actionFeedback: null,
  dragging: false,
  world: undefined,
}

/** A host on the fixture rig whose every closure records its name; the performer, Natural and the pipeline are real. */
function recordingHost(overrides: Partial<MMDStageAssemblyInputs> = {}) {
  const fixture = bodyFixture()
  const { mmd, rig, input } = fixture
  const calls: string[] = []
  const record = (name: string) => () => {
    calls.push(name)
  }
  const performer = new MMDStagePerformer()
  performer.attachNatural(new MMDNaturalAdapter('assembly-test'))
  performer.load()
  const answerErrands = performer.answerErrands.bind(performer)
  vi.spyOn(performer, 'answerErrands').mockImplementation((directorMs) => {
    calls.push('answerErrands')
    answerErrands(directorMs)
  })
  const mixer = new AnimationMixer(mmd.mesh)
  let pipeline: MMDFramePipeline | undefined
  let naturalOpen = true
  const inputs: MMDStageAssemblyInputs = {
    mmd,
    rig,
    modelKey: 'assembly-test',
    root: { setPose: () => {} },
    performer,
    animator: {
      bind: (stages) => {
        pipeline = new MMDFramePipeline({ mmd, mixer, poseStages: stages.pose, surfaceStages: stages.surface })
        pipeline.options.physics = false
        return pipeline
      },
      layerClip: () => {
        calls.push('layerClip')
        return null
      },
      update: (delta) => {
        calls.push('update')
        pipeline?.step(delta)
      },
    },
    directorSeed: 7,
    direction: () => {
      calls.push('direction')
      return NO_DIRECTION
    },
    body: (layerClip) => {
      calls.push('body')
      return { ...input, energy: undefined, stance: undefined, rest: undefined, armRestHangDeg: undefined, layerClip, fullLayerPlaying: undefined, libraryActPlaying: undefined, walkStyle: undefined, walkBaseline: undefined }
    },
    natural: {
      begin: () => {
        calls.push('natural.begin')
        if (!naturalOpen)
          return null
        return () => {
          calls.push('natural.input')
          return { performance: { mode: 'idle', attention: 'camera', away: false }, energy: 0.5, pep: 0, voice: { speaking: false, speechActiveOrRecent: false, level: 0 }, cursor: null, chat: null, placement: null, emotionStrengths: {} }
        }
      },
      performanceSettings: () => {
        calls.push('natural.performanceSettings')
        return defaultExpressionPerformanceSettings
      },
      idleDrive: () => {
        calls.push('natural.idleDrive')
        return null
      },
      travelGuarded: true,
      advanced: record('natural.advanced'),
    },
    trace: {
      pose: () => new MMDBodyPose(mmd, rig),
      begin: () => {
        calls.push('trace.begin')
        return 0
      },
      channels: () => {
        calls.push('trace.channels')
        return {}
      },
      end: record('trace.end'),
    },
    stages: {
      'classic-gaze': record('classic-gaze'),
      'classic-face': record('classic-face'),
      'lip-sync': record('lip-sync'),
      'bone-morphs': record('bone-morphs'),
      'morphs': record('morphs'),
    },
    steps: {
      'directed': record('directed'),
      'answered': record('answered'),
      'before-step': record('before-step'),
    },
    library: { style: () => undefined, onEnd: () => {} },
    libraryTravel: null,
    ...overrides,
  }
  return { fixture, inputs, calls, closeNatural: () => {
    naturalOpen = false
  } }
}

const FRAME_STEP_CALLS = ['before-step', 'layerClip', 'update', 'natural.begin', 'natural.performanceSettings', 'natural.idleDrive', 'natural.input', 'natural.advanced', 'body', 'classic-gaze', 'classic-face', 'lip-sync', 'bone-morphs', 'morphs', 'trace.begin', 'trace.channels', 'trace.end']

describe('mmd stage assembly frame order', () => {
  it('runs the director section, then the host step before the pipeline, then the pipeline stages in order', () => {
    const { inputs, calls } = recordingHost()
    const assembly = new MMDStageAssembly(inputs)
    assembly.frame({ delta: 1 / 60, naturalSeconds: 0, directorMs: 0 })
    expect(calls).toEqual(['direction', 'directed', 'answerErrands', 'answered', ...FRAME_STEP_CALLS])
  })

  it('skips the director section of a frame without direction', () => {
    const { inputs, calls } = recordingHost()
    const assembly = new MMDStageAssembly(inputs)
    assembly.frame({ delta: 1 / 60, naturalSeconds: 0, directorMs: null })
    expect(calls).toEqual(FRAME_STEP_CALLS)
  })

  it('ends the natural stage when the host opens no Natural input this frame', () => {
    const { inputs, calls, closeNatural } = recordingHost()
    const assembly = new MMDStageAssembly(inputs)
    closeNatural()
    assembly.frame({ delta: 1 / 60, naturalSeconds: 0, directorMs: null })
    expect(calls).toEqual(['before-step', 'layerClip', 'update', 'natural.begin', 'body', 'classic-gaze', 'classic-face', 'lip-sync', 'bone-morphs', 'morphs', 'trace.begin', 'trace.channels', 'trace.end'])
  })

  it('hands the director the director seed in place of the seed the host world carries', () => {
    const update = vi.spyOn(MMDStanceDirector.prototype, 'update')
    // The headless runner's world carries the no-world seed through its spread of NO_WORLD_BODY_INPUT.
    const world = { ...NO_WORLD_BODY_INPUT, seed: 99 }
    const { inputs } = recordingHost({ direction: () => ({ ...NO_DIRECTION, world }) })
    const assembly = new MMDStageAssembly(inputs)
    assembly.frame({ delta: 1 / 60, naturalSeconds: 0, directorMs: 0 })
    expect(update).toHaveBeenCalledTimes(1)
    expect(update.mock.calls[0]?.[0].world?.seed).toBe(7)
    update.mockRestore()
  })
})

/** A load the test resolves by hand. */
function deferredLoad() {
  let resolve: (value: MotionLibrary) => void = () => {}
  const promise = new Promise<MotionLibrary>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

/** An assembly with library travel whose loads the test resolves in order, and the `walks` reports it made. */
function travelHost(rigOverride?: (rig: MMDStageAssemblyInputs['rig']) => MMDStageAssemblyInputs['rig']) {
  const loads: ReturnType<typeof deferredLoad>[] = []
  const walks: boolean[] = []
  const host = recordingHost()
  const assembly = new MMDStageAssembly({
    ...host.inputs,
    rig: rigOverride ? rigOverride(host.inputs.rig) : host.inputs.rig,
    libraryTravel: {
      load: () => {
        const load = deferredLoad()
        loads.push(load)
        return load.promise
      },
      walks: attached => walks.push(attached),
    },
  })
  return { assembly, loads, walks }
}

describe('mmd stage assembly library travel', () => {
  it('reports the library walking her once its load resolves, and the hand-back', async () => {
    const { assembly, loads, walks } = travelHost()
    const wanted = assembly.syncLibraryTravel(true)
    expect(walks).toEqual([])
    loads[0]?.resolve(library)
    await wanted
    expect(walks).toEqual([true])
    await assembly.syncLibraryTravel(false)
    expect(walks).toEqual([true, false])
  })

  it('reports nothing for a load that resolves after travel was no longer wanted', async () => {
    const { assembly, loads, walks } = travelHost()
    const wanted = assembly.syncLibraryTravel(true)
    await assembly.syncLibraryTravel(false)
    loads[0]?.resolve(library)
    await wanted
    expect(walks).toEqual([])
  })

  it('reports nothing for a load that resolves after dispose', async () => {
    const { assembly, loads, walks } = travelHost()
    const wanted = assembly.syncLibraryTravel(true)
    assembly.dispose()
    loads[0]?.resolve(library)
    await wanted
    expect(walks).toEqual([])
  })

  it('reports the library letting go when disposed while it walks her, once', async () => {
    const { assembly, loads, walks } = travelHost()
    const wanted = assembly.syncLibraryTravel(true)
    loads[0]?.resolve(library)
    await wanted
    assembly.dispose()
    assembly.dispose()
    expect(walks).toEqual([true, false])
  })

  it('hands travel back while the first load is pending, attaches each resolved load, and reports it once', async () => {
    const { assembly, loads, walks } = travelHost()
    const setLibraryTravel = vi.spyOn(assembly.body, 'setLibraryTravel')
    const first = assembly.syncLibraryTravel(true)
    await assembly.syncLibraryTravel(false)
    expect(setLibraryTravel.mock.calls).toEqual([[null]])
    const second = assembly.syncLibraryTravel(true)
    expect(loads).toHaveLength(2)
    loads[0]?.resolve(library)
    await first
    expect(setLibraryTravel.mock.calls).toEqual([[null], [library]])
    expect(walks).toEqual([true])
    loads[1]?.resolve(library)
    await second
    expect(setLibraryTravel.mock.calls).toEqual([[null], [library], [library]])
    expect(walks).toEqual([true])
  })

  it('keeps the generated gait and its claim when the attach throws on a rig without hips', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { assembly, loads, walks } = travelHost(rig => ({ ...rig, bones: { ...rig.bones, hips: undefined } }))
    const wanted = assembly.syncLibraryTravel(true)
    loads[0]?.resolve(library)
    await expect(wanted).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(1)
    expect(walks).toEqual([])
    await assembly.syncLibraryTravel(true)
    expect(loads).toHaveLength(1)
    warn.mockRestore()
  })
})
