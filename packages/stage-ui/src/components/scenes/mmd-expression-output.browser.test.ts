import type { PerformanceState } from '@proj-airi/stage-shared/performance-state'
import type { ResolvedMMDModel } from '@proj-airi/stage-ui-mmd/utils/mmd-loader'
import type { ComponentInternalInstance } from 'vue'

import { defaultExpressionPerformanceSettings } from '@proj-airi/stage-shared/expression-performance'
import { resetModelScopedSettingsForTesting, setActiveDisplayModelForSettings } from '@proj-airi/stage-shared/storage'
import { MMDScene } from '@proj-airi/stage-ui-mmd'
import { loadMMDAnimationClip } from '@proj-airi/stage-ui-mmd/composables/mmd'
import { MMDStanceDirector } from '@proj-airi/stage-ui-mmd/composables/mmd/stance'
import { useMMD, useMMDExpressionStore, useMMDPerformanceSettings } from '@proj-airi/stage-ui-mmd/stores'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render } from 'vitest-browser-vue'
import { defineComponent, getCurrentInstance, h, nextTick, reactive, ref, watch } from 'vue'

import { loadMMDModelFromSource } from '../../../../stage-ui-mmd/src/utils/mmd-loader'

/** PMX 2.0: one skinned triangle, a chain of `bones`, one material and one vertex morph. No external assets. */
function modelBlob(morphName: string, bones = ['root']) {
  const buffer = new ArrayBuffer(1024)
  const view = new DataView(buffer)
  let offset = 0
  const byte = (value: number) => view.setUint8(offset++, value)
  const int = (value: number) => {
    view.setInt32(offset, value, true)
    offset += 4
  }
  const floats = (...values: number[]) => {
    for (const value of values) {
      view.setFloat32(offset, value, true)
      offset += 4
    }
  }
  const text = (value: string) => {
    const bytes = new TextEncoder().encode(value)
    int(bytes.length)
    new Uint8Array(buffer, offset, bytes.length).set(bytes)
    offset += bytes.length
  }
  // UTF-8, no additional UVs, one-byte indices throughout.
  ;[0x50, 0x4D, 0x58, 0x20].forEach(byte)
  floats(2)
  ;[8, 1, 0, 1, 1, 1, 1, 1, 1].forEach(byte)
  ;[morphName, '', '', ''].forEach(text)
  int(3)
  for (const position of [[0, 1, 0], [-1, -1, 0], [1, -1, 0]]) {
    floats(...position, 0, 0, 1, 0, 0)
    byte(0) // BDEF1, root bone.
    byte(0)
    floats(1)
  }
  int(3)
  ;[0, 1, 2].forEach(byte)
  int(0) // Textures.
  int(1) // Material.
  text('surface')
  text('')
  floats(1, 1, 1, 1, 0, 0, 0, 1, 0.5, 0.5, 0.5)
  byte(1) // Double-sided.
  floats(0, 0, 0, 1, 0)
  ;[255, 255, 0, 1, 0].forEach(byte) // No maps; shared toon 0.
  text('')
  int(3)
  int(bones.length)
  bones.forEach((bone, index) => {
    text(bone)
    text('')
    floats(0, index, 0)
    byte(index === 0 ? 255 : index - 1)
    int(0)
    byte(0)
    byte(0)
    floats(0, 1, 0)
  })
  int(1) // Vertex morph.
  text(morphName)
  text('')
  byte(4)
  byte(1)
  int(1)
  byte(0)
  floats(0.5, 0, 0)
  int(0) // Display frames.
  int(0) // Rigid bodies.
  int(0) // Joints.
  return new Blob([buffer.slice(0, offset)], { type: 'application/octet-stream' })
}

/** Bone names in the Shift-JIS bytes of a VMD. */
const vmdBones = {
  root: [0x72, 0x6F, 0x6F, 0x74],
  センター: [0x83, 0x5A, 0x83, 0x93, 0x83, 0x5E, 0x81, 0x5B],
  左腕: [0x8D, 0xB6, 0x98, 0x72],
}

/** VMD 2: one second in which one bone moves and turns, no camera, light, shadow, or IK tracks. */
function motionBlob(bone: keyof typeof vmdBones = 'root') {
  const bytes = new Uint8Array(30 + 20 + 4 + 111 * 2 + 4 * 5)
  const view = new DataView(bytes.buffer)
  bytes.set(new TextEncoder().encode('Vocaloid Motion Data 0002'))
  view.setUint32(50, 2, true)
  for (let frame = 0; frame < 2; frame++) {
    const offset = 54 + 111 * frame
    bytes.set(vmdBones[bone], offset)
    view.setUint32(offset + 15, frame * 30, true)
    view.setFloat32(offset + 23, frame * 0.1, true)
    view.setFloat32(offset + 39, frame * 0.6, true)
    view.setFloat32(offset + 43, 1 - frame * 0.2, true)
  }
  return new Blob([bytes], { type: 'application/octet-stream' })
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  resetModelScopedSettingsForTesting()
  localStorage.clear()
})

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function renderLifecycleScene(pinia: ReturnType<typeof createPinia>, props: { modelId?: string, performance?: PerformanceState } = {}) {
  let host: ComponentInternalInstance | null = null
  const rendered = render(defineComponent({
    setup() {
      host = getCurrentInstance()
      return () => h(MMDScene, { style: 'width:640px;height:480px', ...props })
    },
  }), { global: { plugins: [pinia] } })
  // Observe the real scene and lifecycle, without adding a production debug expose.
  const state = () => (host!.subTree.component as ComponentInternalInstance & {
    setupState: {
      loadModel: (src: string) => Promise<void>
      mesh: ResolvedMMDModel['mesh']
      scene: { children: { type: string, children: object[] }[] }
      animation: import('@proj-airi/stage-ui-mmd/composables/mmd').MMDAnimationManager
      morphRuntime: ReturnType<typeof import('../../../../stage-ui-mmd/src/composables/mmd/morph-runtime').createMMDMorphRuntime>
      stance: MMDStanceDirector
      libraryActsReady: boolean
      libraryActs: { acts: import('../../../../stage-ui-mmd/src/composables/mmd/library').MMDLibraryBody }
    }
  }).setupState
  const exposed = () => host!.subTree.component!.exposed as Pick<InstanceType<typeof MMDScene>, 'setClassicEmotion' | 'setEmotion' | 'action' | 'actionPort'>
  return { rendered, state, exposed }
}

it('plays classic mapped actions through upstream playback and never advances the director', async () => {
  const pinia = createPinia()
  setActivePinia(pinia)
  const store = useMMD()
  store.physicsEnabled = false
  setActiveDisplayModelForSettings('mmd', 'classic-playback-test')
  const settings = useMMDPerformanceSettings()
  await settings.setMotionDriver('classic-playback-test', 'classic')
  store.emotionActionMap = { ...store.emotionActionMap, happy: 'mapped' }
  const frames = new Map<number, FrameRequestCallback>()
  let frameId = 0
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.set(++frameId, callback)
    return frameId
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => frames.delete(id))
  const director = vi.spyOn(MMDStanceDirector.prototype, 'update')
  const url = URL.createObjectURL(modelBlob('classic-face'))
  const motionUrl = URL.createObjectURL(motionBlob())
  const { rendered, state, exposed } = renderLifecycleScene(pinia)
  try {
    await state().loadModel(url)
    const animation = state().animation
    animation.registerClip('mapped', await loadMMDAnimationClip(motionUrl, state().mesh))
    const playAction = vi.spyOn(animation, 'playAction')
    const playLayer = vi.spyOn(animation, 'playLayer')
    exposed().setClassicEmotion('happy', 0.7)
    expect(playAction).toHaveBeenCalledWith('mapped', { loop: false })
    let frameAtMs = performance.now()
    function stepFrame() {
      const pending = [...frames.values()]
      frames.clear()
      expect(pending.length).toBeGreaterThan(0)
      frameAtMs += 16
      for (const frame of pending)
        frame(frameAtMs)
    }
    stepFrame()
    expect(animation.snapshot().currentAction).toBe('mapped')
    expect(director).not.toHaveBeenCalled()
    expect(playLayer).not.toHaveBeenCalled()
    expect(exposed().action('mapped')).toBe(false)

    const base = vi.spyOn(animation, 'setBaseMotion')
    await settings.setMotionDriver('classic-playback-test', 'natural')
    await nextTick()
    stepFrame()
    expect(director).toHaveBeenCalledOnce()
    expect(base).toHaveBeenCalledWith(null)
    await settings.setMotionDriver('classic-playback-test', 'classic')
    await nextTick()
    base.mockClear()
    await settings.setMotionDriver('classic-playback-test', 'natural')
    await nextTick()
    // The director's decision is unchanged, but classic replaced its base.
    stepFrame()
    expect(director).toHaveBeenCalledTimes(2)
    expect(base).toHaveBeenCalledWith(null)
    exposed().setClassicEmotion('happy', 0.7)
    expect(playAction).toHaveBeenCalledTimes(1)
  }
  finally {
    rendered.unmount()
    disposePinia(pinia)
    URL.revokeObjectURL(url)
    URL.revokeObjectURL(motionUrl)
  }
})

/**
 * A mounted Natural scene with a full-body clip (`lift`), an upper gesture (`point`) and a standing base (`stand`), all
 * imported through the store. `step` runs one frame and returns the director's phase in it and, since the previous frame,
 * the playback calls and the mixer's `layer` events. A started layer reports `playing` one frame after its call. While
 * `performance.mode` is `talking`, the director holds an accepted full-body clip in `settling`.
 */
async function mountNaturalClips() {
  const modelKey = 'natural-clips-test'
  const pinia = createPinia()
  setActivePinia(pinia)
  const store = useMMD()
  store.physicsEnabled = false
  setActiveDisplayModelForSettings('mmd', modelKey)
  const settings = useMMDPerformanceSettings()
  await settings.setMotionDriver(modelKey, 'natural')
  for (const [name, bone] of [['lift', 'センター'], ['point', '左腕'], ['stand', 'センター']] as const)
    await store.addMotion(new File([motionBlob(bone)], `${name}.vmd`))
  const frames = new Map<number, FrameRequestCallback>()
  let frameId = 0
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.set(++frameId, callback)
    return frameId
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => frames.delete(id))
  const url = URL.createObjectURL(modelBlob('natural-clips', ['センター', '下半身', '上半身', '左腕']))
  const performance = ref<PerformanceState>({ mode: 'talking', attention: 'camera', away: false })
  const { rendered, state, exposed } = renderLifecycleScene(pinia, reactive({ modelId: modelKey, performance }))
  await state().loadModel(url)
  await settings.setCuration(modelKey, 'lift', { label: 'lift', aiMayUse: true })
  await settings.setCuration(modelKey, 'point', { label: 'point', aiMayUse: true })

  const animation = state().animation
  let calls: unknown[][] = []
  for (const method of ['playAction', 'playLayer', 'stopLayer'] as const) {
    const original = animation[method] as (...args: unknown[]) => unknown
    vi.spyOn(animation, method).mockImplementation((...args: unknown[]) => {
      calls.push([method, ...args])
      return original(...args) as never
    })
  }
  animation.onLayerEvent(({ seq, state }) => calls.push(['layer', seq, state]))
  let frameAtMs = window.performance.now()
  function step() {
    const pending = [...frames.values()]
    frames.clear()
    expect(pending.length).toBeGreaterThan(0)
    frameAtMs += 16
    for (const frame of pending)
      frame(frameAtMs)
    const made = calls
    calls = []
    return { phase: state().stance.intent?.action?.phase ?? null, calls: made }
  }
  /** Steps until the director has no performance, for at most ten seconds of frames. */
  function finish() {
    const steps = [step()]
    while (steps.at(-1)!.phase !== null && steps.length < 625)
      steps.push(step())
    return steps
  }
  async function setMode(mode: PerformanceState['mode']) {
    performance.value = { ...performance.value, mode }
    await nextTick()
  }
  async function unmount() {
    rendered.unmount()
    await store.clearMotions()
    disposePinia(pinia)
    URL.revokeObjectURL(url)
  }
  step()
  return { store, settings, state, exposed, animation, modelKey, step, finish, setMode, unmount }
}

type NaturalClips = Awaited<ReturnType<typeof mountNaturalClips>>

it.each<[string, (scene: NaturalClips) => void]>([
  ['the action tool', ({ exposed }) => void exposed().actionPort.perform('lift')],
  ['the settings window', ({ store }) => store.requestPerform('lift', { source: 'debug' })],
  ['an emotion mapping', ({ store, exposed }) => {
    store.emotionActionMap = { ...store.emotionActionMap, happy: 'lift' }
    exposed().setEmotion({ id: 'episode', emotion: 'happy', nominal: 0.7, intensity: 0.7, band: 'clear', escalation: false })
  }],
])('starts a full-body clip from %s once, when the director lets it play', async (_, request) => {
  const scene = await mountNaturalClips()
  try {
    request(scene)
    await nextTick()
    const settling = Array.from({ length: 10 }, () => scene.step())
    expect(settling).toEqual(Array.from({ length: 10 }, () => ({ phase: 'settling', calls: [] })))
    const seq = scene.state().stance.intent!.action!.seq

    await scene.setMode('idle')
    const played = scene.finish()
    const start = played.findIndex(({ phase }) => phase === 'playing')
    expect(played.slice(0, start).every(({ phase, calls }) => phase === 'settling' && calls.length === 0)).toBe(true)
    expect(played[start].calls).toEqual([['playLayer', 'lift', expect.objectContaining({ seq, layer: 'full', loop: false })]])
    expect(played[start + 1]).toEqual({ phase: 'playing', calls: [['layer', seq, 'playing']] })
    expect(played.slice(start + 2).flatMap(({ calls }) => calls)).toEqual([['layer', seq, 'finished'], ['stopLayer', seq]])
    expect(played.at(-1)).toEqual({ phase: null, calls: [['stopLayer', seq]] })
  }
  finally {
    await scene.unmount()
  }
})

it('plays an upper gesture at once, a library act through the library, and a stance as the base', async () => {
  const scene = await mountNaturalClips()
  const { exposed, animation, state } = scene
  try {
    const base = vi.spyOn(animation, 'setBaseMotion')
    await scene.settings.setStanceSlot(scene.modelKey, 'idle', 'stand')
    expect(scene.step()).toEqual({ phase: null, calls: [] })
    expect(base.mock.calls).toEqual([['stand']])
    expect(animation.snapshot().idle).toBe('stand')

    // She still talks, which holds a full-body clip but not a gesture.
    expect(exposed().action('point')).toBe(true)
    const gesture = scene.step()
    const seq = state().stance.intent!.action!.seq
    expect(gesture).toEqual({ phase: 'playing', calls: [['playLayer', 'point', expect.objectContaining({ seq, layer: 'upper', loop: false })]] })
    expect(scene.step()).toEqual({ phase: 'playing', calls: [['layer', seq, 'playing']] })
    expect(scene.finish().flatMap(({ calls }) => calls)).toEqual([['layer', seq, 'finished'], ['stopLayer', seq]])

    await new Promise<void>((resolve) => {
      watch(() => state().libraryActsReady, ready => ready && resolve(), { immediate: true })
    })
    const play = vi.spyOn(state().libraryActs.acts, 'play')
    void exposed().actionPort.perform('bow')
    expect(scene.step()).toEqual({ phase: 'settling', calls: [] })
    expect(play).not.toHaveBeenCalled()
    await scene.setMode('idle')
    expect(scene.finish().flatMap(({ calls }) => calls)).toEqual([])
    expect(play.mock.calls).toEqual([[seq + 1, { kind: 'bow' }]])
    expect(base).toHaveBeenCalledTimes(1)
    expect(animation.snapshot().idle).toBe('stand')
  }
  finally {
    await scene.unmount()
  }
})

it.each([2, 3])('keeps one scene group and runtime after %i overlapping loads finish out of order', async (count) => {
  const pinia = createPinia()
  setActivePinia(pinia)
  useMMD().physicsEnabled = false
  const expressions = useMMDExpressionStore()
  const register = vi.spyOn(expressions, 'registerMorphs')
  const urls = Array.from({ length: count }, (_, i) => URL.createObjectURL(modelBlob(`overlap-${i}`)))
  const exemplar = await loadMMDModelFromSource(urls[0])
  const runtimePrototype: ResolvedMMDModel['mmd'] = Object.getPrototypeOf(exemplar.mmd)
  const runtimeDispose = vi.spyOn(runtimePrototype, 'dispose')
  const geometryPrototype: ResolvedMMDModel['mesh']['geometry'] = Object.getPrototypeOf(exemplar.mesh.geometry)
  const geometryDispose = vi.spyOn(geometryPrototype, 'dispose')
  const skeletonPrototype: ResolvedMMDModel['mesh']['skeleton'] = Object.getPrototypeOf(exemplar.mesh.skeleton)
  const skeletonDispose = vi.spyOn(skeletonPrototype, 'dispose')
  const gates = urls.map(() => deferred<Response>())
  const responses = await Promise.all(urls.map(url => fetch(url)))
  const originalFetch = window.fetch.bind(window)
  vi.spyOn(window, 'fetch').mockImplementation((input, init) => {
    const index = urls.indexOf(String(input))
    return index < 0 ? originalFetch(input, init) : gates[index].promise
  })

  const { rendered, state } = renderLifecycleScene(pinia)
  try {
    // All loads start before any loader promise resolves.
    const loads = urls.map(url => state().loadModel(url))
    const latest = count - 1
    gates[latest].resolve(responses[latest])
    await loads[latest]
    const animation = state().animation
    const morphRuntime = state().morphRuntime
    const pipelineDispose = vi.spyOn(animation.pipeline, 'dispose')
    const reset = vi.spyOn(morphRuntime!, 'resetToBase')
    for (let i = 0; i < latest; i++) {
      gates[i].resolve(responses[i])
      await loads[i]
    }

    const groups = state().scene.children.filter(child => child.type === 'Group')
    expect(groups).toHaveLength(1)
    expect(state().animation).toBe(animation)
    expect(state().morphRuntime).toBe(morphRuntime)
    expect(register).toHaveBeenCalledTimes(1)
    expect(register.mock.calls[0][2]).toBe(morphRuntime)
    expect(expressions.modelId).toBe(urls[latest])
    expect(runtimeDispose).toHaveBeenCalledTimes(latest)
    expect(geometryDispose).toHaveBeenCalledTimes(latest)
    expect(skeletonDispose).toHaveBeenCalledTimes(latest)
    expect(runtimeDispose.mock.contexts).toEqual(
      Array.from({ length: latest }, (_, i) => expect.objectContaining({
        mesh: expect.objectContaining({ morphTargetDictionary: { [`overlap-${i}`]: 0 } }),
      })),
    )
    expect(pipelineDispose).not.toHaveBeenCalled()
    expect(reset).not.toHaveBeenCalled()
    rendered.unmount()
    expect(pipelineDispose).toHaveBeenCalledTimes(1)
    expect(reset).toHaveBeenCalledTimes(1)
    expect(expressions.modelId).toBe('')
    expect(runtimeDispose).toHaveBeenCalledTimes(count)
    expect(geometryDispose).toHaveBeenCalledTimes(count)
    expect(skeletonDispose).toHaveBeenCalledTimes(count)
  }
  finally {
    rendered.unmount()
    exemplar.mmd.dispose()
    exemplar.mesh.geometry.dispose()
    disposePinia(pinia)
    for (const url of urls)
      URL.revokeObjectURL(url)
  }
})

it('detaches the superseded pipeline and morph runtime while physics initializes', async () => {
  const pinia = createPinia()
  setActivePinia(pinia)
  useMMD().physicsEnabled = false
  const expressions = useMMDExpressionStore()
  const registered = deferred<void>()
  const registerMorphs = expressions.registerMorphs
  vi.spyOn(expressions, 'registerMorphs').mockImplementationOnce((...args) => {
    registerMorphs(...args)
    registered.resolve()
  })
  const urls = ['initializing', 'latest'].map(name => URL.createObjectURL(modelBlob(name)))
  const { rendered, state } = renderLifecycleScene(pinia)
  try {
    const first = state().loadModel(urls[0])
    await registered.promise
    const oldAnimation = state().animation
    const oldRuntime = state().morphRuntime
    const pipelineDispose = vi.spyOn(oldAnimation.pipeline, 'dispose')
    const reset = vi.spyOn(oldRuntime, 'resetToBase')
    const clear = vi.spyOn(oldRuntime, 'clearChannel')
    expressions.applySlots([{ slot: 'face', expressionId: 'mmd:0:initializing', holdSeconds: 10, until: 'hold' }], 0)
    expressions.update(1)

    const second = state().loadModel(urls[1])
    await Promise.all([first, second])

    expect(state().scene.children.filter(child => child.type === 'Group')).toHaveLength(1)
    expect(pipelineDispose).toHaveBeenCalledTimes(1)
    expect(reset).toHaveBeenCalledTimes(1)
    expect(clear).toHaveBeenCalledWith('expression', 'initializing')
    expect(oldAnimation.pipeline.poseStages).toEqual([])
    expect(oldAnimation.pipeline.surfaceStages).toEqual([])
    expect(state().animation).not.toBe(oldAnimation)
    expect(state().morphRuntime).not.toBe(oldRuntime)
    expect(expressions.modelId).toBe(urls[1])
    expect(expressions.leases.face).toBeNull()
  }
  finally {
    rendered.unmount()
    disposePinia(pinia)
    urls.forEach(url => URL.revokeObjectURL(url))
  }
})

it.each(['unmount', 'reject'] as const)('ignores a pending load after %s without reviving or clearing the scene', async (ending) => {
  const pinia = createPinia()
  setActivePinia(pinia)
  useMMD().physicsEnabled = false
  const expressions = useMMDExpressionStore()
  const register = vi.spyOn(expressions, 'registerMorphs')
  const urls = ['pending', 'current'].map(name => URL.createObjectURL(modelBlob(name)))
  const response = await fetch(urls[0])
  const pending = deferred<Response>()
  const fetchOriginal = window.fetch.bind(window)
  vi.spyOn(window, 'fetch').mockImplementation((input, init) => String(input) === urls[0] ? pending.promise : fetchOriginal(input, init))
  const { rendered, state } = renderLifecycleScene(pinia)
  const scene = state().scene
  try {
    const first = state().loadModel(urls[0])
    if (ending === 'unmount') {
      rendered.unmount()
      pending.resolve(response)
    }
    else {
      await state().loadModel(urls[1])
      pending.reject(new Error('superseded network failure'))
    }
    await first

    expect(scene.children.filter(child => child.type === 'Group')).toHaveLength(ending === 'unmount' ? 0 : 1)
    expect(register).toHaveBeenCalledTimes(ending === 'unmount' ? 0 : 1)
    expect(expressions.modelId).toBe(ending === 'unmount' ? '' : urls[1])
  }
  finally {
    rendered.unmount()
    disposePinia(pinia)
    urls.forEach(url => URL.revokeObjectURL(url))
  }
})

it('loads, advances and detaches expression channels through the MMD scene frame loop', async () => {
  const pinia = createPinia()
  setActivePinia(pinia)
  const expressions = useMMDExpressionStore()
  const register = vi.spyOn(expressions, 'registerMorphs')
  const firstUrl = URL.createObjectURL(modelBlob('qa-face'))
  const secondUrl = URL.createObjectURL(modelBlob('qa-next'))
  useMMD().physicsEnabled = false

  // RAF is the only controlled boundary. Loader, store, renderer, pipeline and morph runtime stay real.
  let nextFrame = 0
  const frames = new Map<number, FrameRequestCallback>()
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    frames.set(++nextFrame, callback)
    return nextFrame
  })
  vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => frames.delete(id))
  function step(now: number) {
    const callbacks = [...frames.values()]
    frames.clear()
    expect(callbacks).not.toHaveLength(0)
    for (const callback of callbacks)
      callback(now)
  }

  const modelId = ref('qa-first')
  const modelSrc = ref(firstUrl)
  const phase = ref<'pending' | 'loading' | 'mounted'>('pending')
  function nextMount() {
    return new Promise<void>((resolve, reject) => {
      let timeout: ReturnType<typeof setTimeout>
      const stop = watch(phase, (value) => {
        if (value === 'mounted') {
          clearTimeout(timeout)
          stop()
          resolve()
        }
      }, { flush: 'sync' })
      timeout = setTimeout(() => {
        stop()
        reject(new Error('MMD scene did not mount the fixture'))
      }, 5000)
    })
  }
  let host = null as ComponentInternalInstance | null
  const mounted = nextMount()
  const rendered = render(defineComponent({
    setup() {
      host = getCurrentInstance()
      return () => h(MMDScene, {
        'style': 'width:640px;height:480px',
        'modelId': modelId.value,
        'modelSrc': modelSrc.value,
        'state': phase.value,
        'onUpdate:state': (value: typeof phase.value) => phase.value = value,
        'performanceSettings': {
          ...defaultExpressionPerformanceSettings,
          slots: { ...defaultExpressionPerformanceSettings.slots, fadeInSeconds: 0.1, fadeOutSeconds: 0.1 },
        },
      })
    },
  }), { global: { plugins: [pinia] } })
  // Read the real loader-owned mesh without adding a test-only production expose.
  const mesh = () => (host!.subTree.component as ComponentInternalInstance & { setupState: { mesh: ResolvedMMDModel['mesh'] } }).setupState.mesh

  try {
    await mounted
    expect(register).toHaveBeenCalledTimes(1)
    expect(expressions.modelId).toBe('qa-first')
    expect(expressions.catalog.map(entry => entry.id)).toEqual(['mmd:0:qa-face'])
    const firstMesh = mesh()
    const firstSink = register.mock.calls[0][2]!
    const firstChannel = vi.spyOn(firstSink, 'setChannel')
    const firstClear = vi.spyOn(firstSink, 'clearChannel')
    const start = performance.now()
    expressions.applySlots([{ slot: 'face', expressionId: 'mmd:0:qa-face', holdSeconds: 10, until: 'hold' }], start / 1000)
    step(start + 50)
    expect(firstChannel).toHaveBeenLastCalledWith('expression', 'qa-face', expect.closeTo(0.5, 5))
    expect(firstMesh.morphTargetInfluences![0]).toBeCloseTo(0.5, 5)
    step(start + 150)
    expect(firstChannel).toHaveBeenLastCalledWith('expression', 'qa-face', 1)
    expect(firstMesh.morphTargetInfluences![0]).toBe(1)

    const firstBoneTexture = firstMesh.skeleton.boneTexture
    if (!firstBoneTexture)
      throw new Error('Rendered MMD fixture must allocate a bone texture')
    const firstBoneTextureDispose = vi.spyOn(firstBoneTexture, 'dispose')
    const switched = nextMount()
    modelId.value = 'qa-second'
    modelSrc.value = secondUrl
    await switched
    expect(firstBoneTextureDispose).toHaveBeenCalledTimes(1)
    expect(firstMesh.skeleton.boneTexture).toBeNull()
    expect(register).toHaveBeenCalledTimes(2)
    expect(firstClear).toHaveBeenCalledWith('expression', 'qa-face')
    expect(firstMesh.morphTargetInfluences![0]).toBe(0)
    expect(expressions.modelId).toBe('qa-second')
    expect(expressions.catalog.map(entry => entry.id)).toEqual(['mmd:0:qa-next'])
    expect(expressions.leases.face).toBeNull()
    firstChannel.mockClear()
    const secondMesh = mesh()
    const secondSink = register.mock.calls[1][2]!
    const secondChannel = vi.spyOn(secondSink, 'setChannel')
    const secondClear = vi.spyOn(secondSink, 'clearChannel')
    const switchedAt = performance.now()
    expressions.applySlots([{ slot: 'face', expressionId: 'mmd:0:qa-next', holdSeconds: 10, until: 'hold' }], switchedAt / 1000)
    step(switchedAt + 150)
    expect(secondChannel).toHaveBeenLastCalledWith('expression', 'qa-next', 1)
    expect(secondMesh.morphTargetInfluences![0]).toBe(1)
    expect(firstChannel).not.toHaveBeenCalled()
    expect(firstMesh.morphTargetInfluences![0]).toBe(0)

    const secondBoneTexture = secondMesh.skeleton.boneTexture
    if (!secondBoneTexture)
      throw new Error('Rendered replacement must allocate a bone texture')
    const secondBoneTextureDispose = vi.spyOn(secondBoneTexture, 'dispose')
    rendered.unmount()
    expect(secondBoneTextureDispose).toHaveBeenCalledTimes(1)
    expect(secondMesh.skeleton.boneTexture).toBeNull()
    expect(secondClear).toHaveBeenCalledWith('expression', 'qa-next')
    expect(secondMesh.morphTargetInfluences![0]).toBe(0)
    expect(expressions.modelId).toBe('')
    expect(expressions.catalog).toEqual([])
    expect(expressions.leases).toEqual({ face: null, effect: null, prop: null })
    expect(frames.size).toBe(0)
  }
  finally {
    rendered.unmount()
    disposePinia(pinia)
    URL.revokeObjectURL(firstUrl)
    URL.revokeObjectURL(secondUrl)
  }
})
