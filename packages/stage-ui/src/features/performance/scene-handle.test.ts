import type { PerformerCapabilities } from '@proj-airi/character-mind'

import type { CueConductor, StageFeeling, StageSceneHandle } from './scene-handle'

import { NO_CAPABILITIES } from '@proj-airi/character-mind'
import { createQueue } from '@proj-airi/stream-kit'
import { describe, expect, it } from 'vitest'

import { Emotion } from '../../constants/emotions'
import { selectStagePerformanceRenderer } from './renderer'
import { createSceneOperations } from './scene-handle'

const face: PerformerCapabilities = { ...NO_CAPABILITIES, face: true }

/** A stage whose renderer and faces a test changes at will. Every effect a cue has lands in `log`, in order. */
function sceneStage(renderer: string | undefined, { faces = {}, viewer = true }: { faces?: Partial<Record<'live2d' | 'mmd', PerformerCapabilities>>, viewer?: boolean } = {}) {
  const log: unknown[][] = []
  const stage = {
    renderer,
    log,
    /** Runs while the conductor or a scene handles the named effect, before the cue returns. */
    during: {} as Record<string, () => void>,
    /** What the Live2D context's expression request resolves with. */
    executed: Promise.resolve(true),
  }
  const record = (name: string) => (...args: unknown[]) => {
    log.push([name, ...args])
    stage.during[name]?.()
  }
  const selected = () => selectStagePerformanceRenderer(stage.renderer, {
    scene: undefined,
    capabilities: faces.live2d ?? NO_CAPABILITIES,
    expressionBackend: undefined,
  }, {
    scene: undefined,
    capabilities: faces.mmd ?? NO_CAPABILITIES,
    expressionBackend: undefined,
  })
  const operations = createSceneOperations({
    renderer: () => stage.renderer,
    capabilities: () => selected().capabilities,
    live2d: {
      playMotion: record('motion group'),
      executeExpression: (request) => {
        record('live2d expression')(request)
        return stage.executed
      },
    },
    mmd: () => ({ setClassicEmotion: record('classic emotion') }),
    vrm: () => viewer
      ? {
          setExpression: record('vrm preset'),
          performAct: (label) => {
            record('vrm act')(label)
            return true
          },
        }
      : undefined,
    spine: () => ({ setEmotion: record('spine animation') }),
    tachie: () => ({ setEmotion: record('tachie image') }),
  })
  const conductor: CueConductor = {
    emotion: record('mind emotion'),
    expression: (...args) => {
      record('mind expression')(...args)
      return undefined
    },
    action: record('mind action'),
  }
  const select = (): StageSceneHandle => ({ ...selected(), ...operations(stage.renderer) })
  return Object.assign(stage, { select, conductor })
}

function feeling(name: Emotion | undefined, rest: Partial<StageFeeling> = {}): StageFeeling {
  return { source: 'act', turnId: 'turn', ...name && { emotion: { name, intensity: 0.7 } }, ...rest }
}

describe('stage scene handle', () => {
  it.each([
    ['live2d', true, [['motion group', 'Nod']]],
    ['mmd', false, [['mind action', 'wave', { kind: 'nod', count: 1 }]]],
    ['vrm', false, [['vrm act', 'wave']]],
    ['spine', false, []],
    ['tachie', false, []],
    ['godot', false, []],
    ['disabled', false, []],
    [undefined, false, []],
  ])('plays only the immediate cues that %s supports, without waiting', (renderer, playsMotion, effects) => {
    const stage = sceneStage(renderer)
    expect(stage.select().cue({ kind: 'motion', group: 'Nod' }, stage.conductor)).toBe(playsMotion)
    stage.select().cue({ kind: 'exposed-action', label: 'wave', gesture: { kind: 'nod', count: 1 } }, stage.conductor)
    stage.select().cue({ kind: 'library-act', label: 'wave', gesture: { kind: 'nod', count: 1 } }, stage.conductor)
    expect(stage.log).toEqual(effects)
  })

  it.each([
    ['a library label over the gesture', 'bow', 'nod', [['vrm act', 'bow']]],
    ['the library nod for a nod gesture', undefined, 'nod', [['vrm act', 'nod']]],
    ['the library nod when the label names no library act', 'backflip', 'nod', [['vrm act', 'nod']]],
    ['nothing for another gesture', 'backflip', 'shake', []],
  ] as const)('requests %s on VRM', (_case, label, gesture, effects) => {
    const stage = sceneStage('vrm')
    stage.select().cue({ kind: 'library-act', label, gesture: { kind: gesture, count: 1 } }, stage.conductor)
    expect(stage.log).toEqual(effects)
  })

  it.each([
    ['live2d', Emotion.Love, [['motion group', 'Happy'], ['live2d expression', { name: 'smile' }]]],
    ['mmd', Emotion.Love, [['classic emotion', 'love', 0.7]]],
    ['vrm', Emotion.Flustered, [['vrm preset', 'neutral', 0.7]]],
    ['spine', Emotion.Love, [['spine animation', 'love', 0.7]]],
    ['tachie', Emotion.Love, [['tachie image', 'happy', 0.7]]],
    ['tachie', Emotion.Flustered, [['tachie image', 'awkward', 0.7]]],
    ['tachie', Emotion.Sleepy, [['tachie image', 'neutral', 0.7]]],
    ['tachie', Emotion.Sad, [['tachie image', 'sad', 0.7]]],
    ['godot', Emotion.Happy, []],
    ['disabled', Emotion.Happy, []],
    [undefined, Emotion.Happy, []],
  ])('shows a feeling on %s without a declared face through its own %s path', async (renderer, name, effects) => {
    const stage = sceneStage(renderer)
    await stage.select().cue({ kind: 'feeling', feeling: feeling(name, { expression: 'smile' }) }, stage.conductor)
    expect(stage.log).toEqual(effects)
  })

  it.each(['mmd', 'vrm', 'spine', 'tachie', 'godot'])('drops an expression without an emotion on %s', async (renderer) => {
    const stage = sceneStage(renderer)
    await stage.select().cue({ kind: 'feeling', feeling: feeling(undefined, { expression: 'smile' }) }, stage.conductor)
    expect(stage.log).toEqual([])
  })

  it.each(['live2d', 'mmd'])('sends a feeling on %s with a declared face to the mind, emotion first', async (renderer) => {
    const stage = sceneStage(renderer, { faces: { live2d: face, mmd: face } })
    await stage.select().cue({ kind: 'feeling', feeling: feeling(Emotion.Happy, { expression: 'smile', source: 'devtools', motionHandled: true }) }, stage.conductor)
    expect(stage.log).toEqual([
      ['mind emotion', 'happy', 0.7, 'devtools', 'turn'],
      ['mind expression', 'smile', undefined, 'act', 'turn'],
    ])
  })

  it('keeps the explicit Live2D motion and still executes the expression', async () => {
    const stage = sceneStage('live2d')
    await stage.select().cue({ kind: 'feeling', feeling: feeling(Emotion.Happy, { expression: 'smile', motionHandled: true }) }, stage.conductor)
    expect(stage.log).toEqual([['live2d expression', { name: 'smile' }]])
  })

  it('requests one MMD action, then one VRM act, when the action itself selects a VRM', () => {
    const stage = sceneStage('mmd')
    stage.during['mind action'] = () => stage.renderer = 'vrm'
    stage.select().cue({ kind: 'exposed-action', label: 'wave' }, stage.conductor)
    stage.select().cue({ kind: 'library-act', label: 'wave' }, stage.conductor)
    expect(stage.log).toEqual([['mind action', 'wave', undefined], ['vrm act', 'wave']])
  })

  it.each([
    ['mmd', 'live2d', { live2d: NO_CAPABILITIES }, [['classic emotion', 'happy', 0.7], ['live2d expression', { name: 'smile' }]]],
    ['live2d', 'mmd', { mmd: face }, [['motion group', 'Happy'], ['mind expression', 'smile', undefined, 'act', 'turn']]],
    ['live2d', 'vrm', {}, [['motion group', 'Happy']]],
  ] as const)('reads the renderer and its face again after the emotion, when %s becomes %s', async (from, to, faces, effects) => {
    const stage = sceneStage(from, { faces })
    stage.during['classic emotion'] = () => stage.renderer = to
    stage.during['motion group'] = () => stage.renderer = to
    await stage.select().cue({ kind: 'feeling', feeling: feeling(Emotion.Happy, { expression: 'smile' }) }, stage.conductor)
    expect(stage.log).toEqual(effects)
  })

  it('plays queued feelings on the renderer of their own turn, starts the first at once, and survives a missing VRM viewer', async () => {
    const stage = sceneStage('live2d', { viewer: false })
    const expression = Promise.withResolvers<boolean>()
    stage.executed = expression.promise
    const errors: unknown[] = []
    const queue = createQueue<StageFeeling>({ handlers: [ctx => stage.select().cue({ kind: 'feeling', feeling: ctx.data }, stage.conductor)] })
    queue.on('error', (_payload, error) => {
      errors.push(error)
      stage.renderer = 'spine'
    })
    const drained = new Promise<void>(resolve => queue.on('drain', resolve))

    queue.enqueue(feeling(Emotion.Happy, { expression: 'smile' }))
    queue.enqueue(feeling(Emotion.Sad))
    queue.enqueue(feeling(Emotion.Angry))
    const first = [['motion group', 'Happy'], ['live2d expression', { name: 'smile' }]]
    expect(stage.log).toEqual(first)

    stage.renderer = 'vrm'
    // A missing viewer drops a library act silently and fails a feeling, which the queue skips.
    stage.select().cue({ kind: 'library-act', label: 'wave' }, stage.conductor)
    expression.resolve(true)
    await drained
    expect(errors).toEqual([expect.any(TypeError)])
    expect(stage.log).toEqual([...first, ['spine animation', 'angry', 0.7]])
  })
})
