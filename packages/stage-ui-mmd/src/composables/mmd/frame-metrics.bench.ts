import { bench, describe } from 'vitest'

import { MMDFrameMetrics } from './frame-metrics'

// The VRM frame stages (VRM_FRAME_STAGES in stage-ui-three) and the MMD engine stages with one pose stage.
const vrmStages = ['vrm.travel', 'vrm.motion', 'three-vrm.materials', 'vrm.frameHooks', 'vrm.runtimeHook', 'three-vrm.humanoid', 'vrm.footMeasure', 'vrm.placement', 'three-vrm.lookAt', 'vrm.blink', 'vrm.lipSync', 'vrm.emote', 'three-vrm.expression', 'three-vrm.nodeConstraint', 'three-vrm.springBone', 'render']
const mmdStages = ['beforeUpdate', 'restore', 'commands', 'mixer.update', 'updateAnimation', 'pose', 'capture', 'beforePhysics', 'physics.update', 'afterPhysics', 'render']

/** Frames between two diagnostics publications: 60 fps against the 10 Hz snapshot. */
const framesPerPublication = 6
const sampleCount = 4096

/** Fixed stage times, so every run of either revision reads the same history. */
function stageTimes(seed: number): Float64Array {
  let state = seed >>> 0
  return Float64Array.from({ length: sampleCount }, () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return Math.round(state / 4294967296 * 400) / 100
  })
}

/** Metrics with full 600-sample rings and a running measurement, as during desktop travel. */
function warmMetrics(stages: string[], times: Float64Array) {
  const metrics = new MMDFrameMetrics()
  metrics.startMeasurement()
  let next = 0
  const frame = () => {
    for (const id of stages)
      metrics.recordStage(id, times[next++ % sampleCount])
    metrics.recordFrame(1 / 60)
  }
  for (let warm = 0; warm < 700; warm++)
    frame()
  return { metrics, frame }
}

for (const [name, stages, seed] of [['VRM', vrmStages, 1], ['MMD', mmdStages, 2]] as const) {
  describe(`${name} desktop travel`, () => {
    const times = stageTimes(seed)
    const published = warmMetrics(stages, times)
    bench('six frames and one diagnostics publication', () => {
      for (let frame = 0; frame < framesPerPublication; frame++)
        published.frame()
      published.metrics.timings()
      published.metrics.measurement()
    })

    const recorded = warmMetrics(stages, times)
    bench('six frames without a publication', () => {
      for (let frame = 0; frame < framesPerPublication; frame++)
        recorded.frame()
    })
  })
}
