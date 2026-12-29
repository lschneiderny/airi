import type { StageLook } from './stage-director'

import { NO_CAPABILITIES } from '@proj-airi/character-mind'
import { describe, expect, it } from 'vitest'

import { createSceneOperations } from '../../features/performance/scene-handle'
import { StageDirector } from './stage-director'

/** A director on a stage whose renderer a test changes. Every effect lands in `log`, in order. */
function directedStage(renderer = 'live2d') {
  const log: unknown[][] = []
  const stage = {
    renderer,
    log,
    look: { value: null as StageLook | null },
    /** Runs while the named effect is handled, before the director goes on. */
    during: {} as Record<string, () => void>,
  }
  const record = (name: string) => (...args: unknown[]) => {
    log.push([name, ...args])
    stage.during[name]?.()
    return undefined
  }
  const operations = createSceneOperations({
    renderer: () => stage.renderer,
    capabilities: () => NO_CAPABILITIES,
    live2d: { playMotion: record('motion group'), executeExpression: async () => {}, mood: () => null },
    mmd: () => undefined,
    vrm: () => ({
      setExpression: () => {},
      performAct: (label) => {
        record('library act')(label)
        return true
      },
    }),
    vrmBody: () => undefined,
    vrmReady: () => true,
    spine: () => undefined,
    tachie: () => undefined,
  })
  const director = new StageDirector({
    look: stage.look,
    conductor: {
      gesture: record('gesture'),
      action: record('action'),
      emotion: record('emotion'),
      expression: record('expression'),
      syncActiveTurns: record('active turns'),
    },
    scene: () => operations(stage.renderer),
    feel: record('feel'),
  })
  return Object.assign(stage, { director })
}

describe('stage director', () => {
  it('delivers the parts of one ACT cue in order, each to the renderer selected by then', () => {
    const stage = directedStage()
    let attentionAtMotion: string | undefined
    stage.during['motion group'] = () => {
      attentionAtMotion = stage.look.value?.attention
    }
    stage.during.gesture = () => {
      stage.renderer = 'mmd'
    }
    stage.during.action = () => {
      stage.renderer = 'vrm'
    }
    const gesture = { kind: 'nod', count: 2 } as const

    stage.director.act({ emotion: { name: 'happy', intensity: 0.7 }, expression: 'smile', look: 'screen', motion: 'Nod', gesture, action: 'wave' }, 'turn')

    expect(attentionAtMotion).toBe('screen')
    expect(stage.log).toEqual([
      ['motion group', 'Nod'],
      ['gesture', 'nod', 2, 'act', 'turn'],
      ['action', 'wave', gesture],
      ['library act', 'wave'],
      ['feel', { emotion: { name: 'happy', intensity: 0.7 }, expression: 'smile', source: 'act', turnId: 'turn', motionHandled: true }],
    ])
  })

  it('asks a VRM for its library nod without an action, and queues no feeling for a cue that names none', () => {
    const stage = directedStage('vrm')
    stage.director.act({ gesture: { kind: 'nod', count: 1 } }, 'turn')
    expect(stage.log).toEqual([['gesture', 'nod', 1, 'act', 'turn'], ['library act', 'nod']])
  })

  it('keeps a look through later cues of its turn, writes a repeated look again, and drops it for a cue of another turn', () => {
    const { director, look } = directedStage()
    director.act({ look: 'away' }, 'first')
    const written = look.value
    expect(written).toEqual({ turnId: 'first', attention: 'aside' })
    director.act({ gesture: { kind: 'nod', count: 1 } }, 'first')
    expect(look.value).toBe(written)
    // A new object, so the stage's watch on the look runs again.
    director.act({ look: 'away' }, 'first')
    expect(look.value).toEqual(written)
    expect(look.value).not.toBe(written)
    director.act({ look: 'you' }, 'second')
    expect(look.value).toEqual({ turnId: 'second', attention: 'camera' })
    director.act({}, 'first')
    expect(look.value).toBeNull()
  })

  it('ends a look before the turn end that it belongs to, also when the cue arrived after its turn ended', () => {
    const stage = directedStage()
    const looks: unknown[] = []
    stage.during['active turns'] = () => looks.push(stage.look.value?.turnId)

    stage.director.act({ look: 'away' }, 'first')
    stage.director.syncTurns(['first', 'second'])
    stage.director.syncTurns(['first'])
    stage.director.syncTurns([])
    stage.director.act({ look: 'away' }, 'first')
    stage.director.syncTurns([])

    expect(looks).toEqual(['first', 'first', undefined, undefined])
    expect(stage.log).toEqual([['active turns', ['first', 'second']], ['active turns', ['first']], ['active turns', []], ['active turns', []]])
  })
})
