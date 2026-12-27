import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { useMMDMotionDiagnostics } from '../../stores/motion-diagnostics'
import { MMDUsageTotals } from './frame-metrics'
import { createSceneFrameMeter, SceneFrameMeter } from './scene-frame-meter'

describe('scene frame meter', () => {
  let pinia: ReturnType<typeof createPinia>
  let store: ReturnType<typeof useMMDMotionDiagnostics>
  let nowMs: number
  let publishes: boolean

  beforeEach(() => {
    pinia = createPinia()
    store = useMMDMotionDiagnostics(pinia)
    nowMs = 0
    publishes = true
  })
  afterEach(() => disposePinia(pinia))

  function meter() {
    return new SceneFrameMeter(store, { publishes: () => publishes, engineStages: new Set(['three-vrm.humanoid', 'render']), now: () => nowMs })
  }

  const instances = new Map<string, object>()

  /** One frame of the model `key` (by default one instance per key): three steps and the interval, as the VRM model reports them. */
  function frame(scene: SceneFrameMeter, key: string, instance = instances.get(key) ?? instances.set(key, {}).get(key)!) {
    nowMs += 1000 / 60
    if (!scene.beginFrame(key, instance))
      return false
    scene.recordStage('vrm.motion', 0.5)
    scene.recordStage('three-vrm.humanoid', 1)
    scene.recordStage('render', 2)
    scene.recordFrame(1 / 60)
    return true
  }

  it('times no frame and adds no usage until a measurement runs', () => {
    const scene = meter()
    expect(frame(scene, 'model-a')).toBe(false)
    scene.recordStage('vrm.motion', 0.5)
    scene.recordFrame(1 / 60)
    expect(store.drainUsage(new MMDUsageTotals())).toBe(false)
    store.publish()
    expect(store.snapshot.measurement).toBeNull()
  })

  it('measures frames and stages of the shown model from start to stop', () => {
    const scene = meter()
    frame(scene, 'model-a')
    store.command({ type: 'command', name: 'startMeasurement' })
    expect(frame(scene, 'model-a')).toBe(true)
    expect(frame(scene, 'model-a')).toBe(true)
    store.command({ type: 'command', name: 'stopMeasurement' })
    expect(frame(scene, 'model-a')).toBe(false)
    store.publish()
    expect(store.snapshot.measurement).toMatchObject({ state: 'done', frames: 2, frameStageMs: { meanMs: 0.5, p95Ms: 0.5, maxMs: 0.5 }, stages: { 'vrm.motion': { meanMs: 0.5 }, 'render': { meanMs: 2 } } })
  })

  it('ends a running measurement without a result when another model shows', () => {
    const scene = meter()
    frame(scene, 'model-a')
    store.command({ type: 'command', name: 'startMeasurement' })
    frame(scene, 'model-a')
    expect(frame(scene, 'model-b')).toBe(false)
    store.publish()
    expect(store.snapshot.measurement).toBeNull()
    expect(store.snapshot.loadedModelKey).toBe('model-b')
  })

  it('ends a running measurement without a result when the same model loads again', () => {
    const scene = meter()
    frame(scene, 'model-a')
    store.command({ type: 'command', name: 'startMeasurement' })
    frame(scene, 'model-a')
    expect(frame(scene, 'model-a', {})).toBe(false)
    store.publish()
    expect(store.snapshot.measurement).toBeNull()
  })

  it('ends a running measurement and publishes no model once the scene unloads', () => {
    const scene = meter()
    frame(scene, 'model-a')
    store.command({ type: 'command', name: 'startMeasurement' })
    frame(scene, 'model-a')
    scene.unload()
    expect(store.snapshot.loadedModelKey).toBeNull()
    expect(store.snapshot.measurement).toBeNull()
  })

  it('publishes the model key at most ten times a second, and never where another publisher owns the snapshot', () => {
    const scene = meter()
    const seen: (string | null)[] = []
    let last = store.snapshot
    const sample = () => {
      if (store.snapshot !== last) {
        last = store.snapshot
        seen.push(store.snapshot.loadedModelKey)
      }
    }
    for (let n = 0; n < 60; n += 1) {
      frame(scene, 'model-a')
      sample()
    }
    // One second of frames: the first frame publishes at once, then one publish per 100 ms.
    expect(seen.length).toBeGreaterThanOrEqual(10)
    expect(seen.length).toBeLessThanOrEqual(11)
    expect(new Set(seen)).toEqual(new Set(['model-a']))

    publishes = false
    const before = seen.length
    for (let n = 0; n < 60; n += 1) {
      frame(scene, 'model-b')
      sample()
    }
    expect(seen.length).toBe(before)
  })

  it('reads the store only once a model shows, so a meter loaded after its Pinia ended stays inert', () => {
    // The VRM stage loads the meter with a dynamic import, which can resolve after the stage and its Pinia went away.
    const ended = createPinia()
    setActivePinia(ended)
    disposePinia(ended)
    const scene = createSceneFrameMeter({ publishes: () => true, engineStages: new Set() })
    expect(() => scene.unload()).not.toThrow()
  })
})
