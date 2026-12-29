import type { ScenarioHost } from './scenario-sink'

import { readLive2DRigProfile } from '@proj-airi/stage-ui-live2d/composables/live2d/natural-motion/rig-profile'
import { NaturalTraceRecorder } from '@proj-airi/stage-ui-live2d/composables/live2d/natural-motion/trace'
import { describe, expect, it } from 'vitest'

import { LIVE2D_NEUTRAL_DRIVE } from './mind-activity'
import { runScenarioSink } from './scenario-sink'

/** A model with one head channel, so a scenario runs without a rig. */
function createHost(): ScenarioHost {
  const parameters = { ids: ['ParamAngleX'], minimumValues: [-30], maximumValues: [30], defaultValues: [0] }
  const values = [0]
  const model = {
    coreModel: {
      getParameterValueByIndex: (index: number) => values[index],
      setParameterValueByIndex: (index: number, value: number) => {
        values[index] = value
      },
    },
    updateFocus: () => {},
  }
  const recorder = new NaturalTraceRecorder(parameters)
  return {
    model,
    rigProfile: readLive2DRigProfile(parameters, undefined),
    recorder,
    modelId: null,
    applySlots: () => {},
    onSpeech: () => {},
    setMuted: () => {},
    frame: (adapter, simTime) => {
      adapter.frame(simTime)
      model.updateFocus()
      recorder.sample(simTime, index => values[index])
    },
    dispose: () => {},
  }
}

/** Plays the markers at 0.5 s and returns each cue the mind heard, with its time. */
function hear(...markers: string[]) {
  const heard: unknown[][] = []
  runScenarioSink({
    version: 1,
    id: 'act',
    seed: 1,
    durationSeconds: 1,
    levels: ['t2'],
    events: markers.map(marker => ({ kind: 'act' as const, at: 0.5, marker })),
  }, {
    level: 't2',
    simHz: 60,
    catalog: [],
    createHost,
    mind: {
      drive: LIVE2D_NEUTRAL_DRIVE,
      onStep: (step, simTime) => {
        for (const stimulus of step.stimuli) {
          if (stimulus.kind === 'emotion')
            heard.push([stimulus.emotion, stimulus.nominal, stimulus.source, stimulus.turnId, simTime])
          else if (stimulus.kind === 'cue-gesture' || stimulus.kind === 'expression-request')
            heard.push([stimulus.kind])
        }
      },
    },
  })
  return heard
}

describe('the ACT markers of a T2 scenario', () => {
  // `stage-emotion-routing.browser.test.ts` in stage-ui sends the same two markers through the app stage.
  it('sends the mind only the emotions, on the frame of the markers and in marker order', () => {
    expect(hear(
      '<|ACT {"emotion":{"name":" Happy ","intensity":0.7},"look":"away","gesture":"nod","action":"wave"}|>',
      '<|ACT sad strong|>',
    )).toEqual([
      ['happy', 0.7, 'act', undefined, 0.5],
      ['sad', 0.9, 'act', undefined, 0.5],
    ])
  })

  it.each(['<|ACT {"gesture":"nod"}|>', '<|ACT {"emotion":"bored"}|>', '<|ACT happy'])('rejects %s, which names no known emotion', (marker) => {
    expect(() => hear(marker)).toThrow(`[qa-tools] ACT marker has no recognized emotion: ${marker}`)
  })
})
