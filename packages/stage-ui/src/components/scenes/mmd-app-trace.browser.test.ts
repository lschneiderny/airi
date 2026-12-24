import type { TouchReport } from '@proj-airi/character-mind'
import type { MotionTraceV1 } from '@proj-airi/motion-driver-humanoid/motion-trace'
import type { ExpressionPerformanceSettings } from '@proj-airi/stage-shared/expression-performance'
import type { PerformanceState } from '@proj-airi/stage-shared/performance-state'
import type { PlacementRect } from '@proj-airi/stage-shared/stage-placement'
import type { StageWorld } from '@proj-airi/stage-shared/stage-world'
import type { MMDMotionDriver } from '@proj-airi/stage-ui-mmd/stores'

import { libraryActClipId } from '@proj-airi/motion-driver-humanoid/library'
import { parseExpressionPerformanceSettings } from '@proj-airi/stage-shared/expression-performance'
import { calibrateCamera, groundLineOf, homeDipToWorldX } from '@proj-airi/stage-shared/stage-world'
import { resetModelScopedSettingsForTesting, setActiveDisplayModelForSettings } from '@proj-airi/stage-shared/storage'
import { MMDScene } from '@proj-airi/stage-ui-mmd'
import { useMMD, useMMDMotionDiagnostics, useMMDPerformanceSettings } from '@proj-airi/stage-ui-mmd/stores'
import { createPinia, disposePinia, setActivePinia } from 'pinia'
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render } from 'vitest-browser-vue'
import { commands } from 'vitest/browser'
import { defineComponent, h, nextTick, shallowRef, watch } from 'vue'

import '@unocss/reset/tailwind.css'
import 'virtual:uno.css'

// Traces the app's MMD scene on the QA model under a fixed frame clock, for `pnpm qa:motion3d diff` between two commits.
// Run one script per process (`-t <script id>`). Each trace segment writes `.temp/app-trace/<segment id>/trace.json` at
// the repository root, and the script writes `run.json` beside its first segment's trace.

/** The QA model's served file name, such as `model.pmx`; the Vitest config hands the browser nothing else. */
const modelFile = process.env.AIRI_QA_MMD_MODEL
/** Opts in to these 30 s runs, so `pnpm qa:test:model` skips them unless asked. */
const appTrace = process.env.AIRI_QA_APP_TRACE
/** Also saves the frame drawn after frames 600, 1200 and 1800, and its SHA-256, beside the trace. */
const saveFrames = process.env.AIRI_QA_APP_TRACE_FRAMES
const MODEL_ID = 'qa-app-trace'
const FRAME_MS = 1000 / 60
/** The frame clock's origin, in performance milliseconds; `Date.now()` reads `EPOCH_MS` plus the frame clock. */
const ORIGIN_MS = 100_000
const EPOCH_MS = Date.UTC(2026, 0, 1)
const SEED = 1
const WORK_AREA = { width: 414, height: 896 }
/** Frames between saved frames, when `saveFrames` is set. */
const FRAME_SAMPLE = 600
const OUT = '../../.temp/app-trace'

const DIAGNOSTICS_CHANNEL = 'airi-stores-stage-ui-mmd-motion-diagnostics'
/** How long a drained trace chunk may take to answer. */
const DRAIN_REPLY_MS = 5_000
/** The resource timeline's size during a run, far above the entries a run makes. */
const RESOURCE_TIMING_BUFFER = 5_000

interface SceneInputs {
  cursorPosition?: { x: number, y: number, sampledAt?: number }
  performance?: PerformanceState
  nowSpeaking?: boolean
  mouthOpenSize?: number
  chatTarget?: { visible: boolean, bounds: PlacementRect | null, coversHome?: boolean }
  chatActivity?: { typing: boolean, sentSeq: number }
}

type SceneApi = Pick<InstanceType<typeof MMDScene>, 'setEmotion' | 'onSpeech' | 'listActions' | 'walksWithLibrary' | 'canvasElement'
  | 'captureFrame' | 'applyHolds' | 'reactToTouch' | 'action' | 'setIdleDrive' | 'setDragging' | 'setRootX'>

interface FrameContext {
  frame: number
  /** Seconds since the first recorded frame. */
  t: number
  /** The frame clock in performance seconds, as the scene's `now / 1000`. */
  nowSeconds: number
  /** The frame clock in performance milliseconds, as the scene's `now`. */
  nowMs: number
  inputs: SceneInputs
  scene: SceneApi
  diagnostics: ReturnType<typeof useMMDMotionDiagnostics>
  /** Touch reports the scene emitted since the previous frame, oldest first; the drive may consume them. */
  touches: TouchReport[]
  /** The live root x in model units, from the scene's `root` emit; null before the first. */
  rootX: number | null
}

interface TraceScript {
  id: string
  class: 'idle' | 'walk'
  frames: number
  stageWorld?: StageWorld
  screenPlacement?: { displays: PlacementRect[], windowBounds: PlacementRect }
  performanceSettings?: ExpressionPerformanceSettings
  /** Before the mount, with the Pinia of the run active: saved settings the scene reads at load. */
  prepare?: () => Promise<void>
  /** Called before each frame; changes `inputs` in place and calls the exposed API or the diagnostics store. */
  drive?: (context: FrameContext) => void
  /** Called after the last frame; fails the run unless the drive saw the scene answer what it asked for. */
  verify?: () => void
  /** Fails the run unless every locomotion snapshot from the first on reports the motion library as her walker. */
  libraryWalks?: boolean
  /** Driver switches before the frame they name. Each ends a trace segment: the switch itself must stop the scene's recorder. */
  switches?: { frame: number, driver: MMDMotionDriver }[]
}

function stageWorld(): StageWorld {
  const floorRowDip = 860
  const calibration = calibrateCamera({ workArea: WORK_AREA, modelHeight: 20, characterHeightDip: 500, floorRowDip })
  return {
    workArea: WORK_AREA,
    calibration,
    ground: groundLineOf(WORK_AREA, calibration, 2.5),
    homeX: homeDipToWorldX(calibration, 120, floorRowDip),
  }
}

const window414 = { x: 0, y: 0, width: WORK_AREA.width, height: WORK_AREA.height }
const at = (t: number, seconds: number) => Math.abs(t - seconds) < FRAME_MS / 2000

/**
 * S2's input timeline, in seconds since the first recorded frame:
 * - 3 to 7 and 16 to 20: speech (`onSpeech` clip-start and clip-end, `nowSpeaking`, a 4 Hz `mouthOpenSize`, `performance.mode` talking)
 * - 2 to 26: the cursor circles the window, 6 s a turn, sampled every third frame (20 Hz) and stamped with the frame it was
 *   read on, so the scene sees samples zero, one and two frames old
 * - 5: the emotion `happy`, clear
 * - 8 to 22: the chat is open beside her; typing 9 to 11, one send at 11
 * - 14: a walk goal 180 DIP to her right, urgency 0.6, through the diagnostics `requestGoal` command
 */
function driveS2(world: StageWorld): TraceScript['drive'] {
  const goalX = homeDipToWorldX(world.calibration, 300, world.calibration.floorRowDip)
  let cursor: SceneInputs['cursorPosition']
  return ({ frame, t, nowSeconds, inputs, scene, diagnostics }) => {
    const speaking = (t >= 3 && t < 7) || (t >= 16 && t < 20)
    if (at(t, 3) || at(t, 16))
      scene.onSpeech('clip-start', `turn-${t < 10 ? 1 : 2}`, nowSeconds)
    if (at(t, 7) || at(t, 20))
      scene.onSpeech('clip-end', `turn-${t < 10 ? 1 : 2}`, nowSeconds)
    inputs.nowSpeaking = speaking
    inputs.mouthOpenSize = speaking ? 0.5 + 0.4 * Math.sin(2 * Math.PI * 4 * t) : 0
    inputs.performance = { mode: speaking ? 'talking' : 'idle', attention: 'camera', away: false }
    if (t < 2 || t >= 26)
      cursor = undefined
    else if (!cursor || frame % 3 === 0)
      cursor = { x: 207 + 150 * Math.sin(2 * Math.PI * t / 6), y: 420 + 200 * Math.cos(2 * Math.PI * t / 6), sampledAt: EPOCH_MS + nowSeconds * 1000 }
    inputs.cursorPosition = cursor
    if (at(t, 5))
      scene.setEmotion({ id: 'qa-happy', emotion: 'happy', nominal: 0.7, intensity: 0.7, band: 'clear', escalation: false })
    const chatOpen = t >= 8 && t < 22
    inputs.chatTarget = chatOpen ? { visible: true, bounds: { x: 250, y: 400, width: 150, height: 350 }, coversHome: false } : undefined
    inputs.chatActivity = chatOpen ? { typing: t >= 9 && t < 11, sentSeq: t >= 11 ? 1 : 0 } : undefined
    if (at(t, 14))
      diagnostics.command({ type: 'command', name: 'requestGoal', value: { x: goalX, urgency: 0.6 } })
  }
}

/** A pointer event on the canvas, stamped with the frame clock as the scene's touch classifier reads it. */
function pointer(canvas: HTMLCanvasElement, type: 'pointerdown' | 'pointerup', point: { x: number, y: number }, nowMs: number) {
  const event = new PointerEvent(type, { clientX: point.x, clientY: point.y, button: 0, pointerId: 1, isPrimary: true, pointerType: 'mouse', bubbles: true })
  // The classifier times a press by `event.timeStamp`, which the browser stamps from its own clock, not the stubbed one.
  Object.defineProperty(event, 'timeStamp', { value: nowMs })
  canvas.dispatchEvent(event)
}

/**
 * S3's input timeline, in seconds since the first recorded frame, on the stage world with the library walking her. Before
 * the mount the run saves a library style, and the scene's `performanceSettings` prop slows the held emotion's onset,
 * posture and release, so the scene must hand both on for the trace to stay the same.
 * - 0: an idle drive at four times the default pace, as the stage sends it every second
 * - 2: the held emotion `happy`, 6 s
 * - 9: a press on her head, released at 9.1; the run answers the classified poke as the mind does, on the next frame,
 *   and fails unless at least one poke was answered
 * - 13: the library act `wave`; the run fails unless a diagnostics snapshot reports it playing
 * - 19 to 21: a drag 100 DIP to her right, then its release
 * - 23: a walk goal 60 DIP from the left edge, urgency 0.6, through the diagnostics `requestGoal` command
 * - 24.5: the emotion `surprised`, clear, while the library walks her; its glance ranks below her travel
 */
function driveS3(world: StageWorld): Pick<TraceScript, 'drive' | 'verify'> {
  let pokes = 0
  let wavePlayed = false
  let press: { x: number, y: number } | null = null
  let dragFrom: number | null = null
  const dragTo = (from: number) => from + homeDipToWorldX(world.calibration, 220, world.calibration.floorRowDip) - world.homeX
  const goalX = homeDipToWorldX(world.calibration, 60, world.calibration.floorRowDip)
  const drive: TraceScript['drive'] = ({ t, nowSeconds, nowMs, scene, diagnostics, touches, rootX }) => {
    if (at(t, 0))
      scene.setIdleDrive({ energy: 0.4, valence: 0.3, tension: 0, sleepiness: 0, solitude: 1, rate: 4 })
    if (at(t, 2))
      scene.applyHolds([{ emotion: 'happy', strength: 0.8, holdSeconds: 6, until: 'hold' }], nowSeconds)
    if (at(t, 9)) {
      press = diagnostics.snapshot.touch?.headScreenPoint ?? null
      if (!press)
        throw new Error('The scene published no head point to press')
      pointer(scene.canvasElement()!, 'pointerdown', press, nowMs)
    }
    if (at(t, 9.1) && press)
      pointer(scene.canvasElement()!, 'pointerup', press, nowMs)
    for (const report of touches.splice(0)) {
      if (report.gesture !== 'poke')
        continue
      scene.reactToTouch({ id: `qa-poke-${nowMs}`, cause: 1, channel: 'posture', kind: 'touch-reaction', gesture: 'poke', region: report.region, point: report.point, surprise: true })
      pokes++
    }
    if (at(t, 13) && !scene.action('wave'))
      throw new Error('The scene refused the library act wave')
    const performing = diagnostics.snapshot.action?.performing
    if (performing?.name === libraryActClipId('wave') && performing.phase === 'playing')
      wavePlayed = true
    if (at(t, 19)) {
      dragFrom = rootX ?? world.homeX
      scene.setDragging(true)
    }
    if (dragFrom !== null && t >= 19 && t < 21)
      scene.setRootX(dragFrom + (dragTo(dragFrom) - dragFrom) * (t - 19) / 2, { teleport: false })
    if (at(t, 21) && dragFrom !== null) {
      scene.setRootX(dragTo(dragFrom), { teleport: false })
      scene.setDragging(false, dragTo(dragFrom))
      dragFrom = null
    }
    if (at(t, 23))
      diagnostics.command({ type: 'command', name: 'requestGoal', value: { x: goalX, urgency: 0.6 } })
    if (at(t, 24.5))
      scene.setEmotion({ id: 'qa-surprised', emotion: 'surprised', nominal: 0.7, intensity: 0.7, band: 'clear', escalation: false })
  }
  return {
    drive,
    verify: () => {
      expect(pokes, 'answered pokes').toBeGreaterThan(0)
      expect(wavePlayed, 'the wave reached playing').toBe(true)
    },
  }
}

const world = stageWorld()
const SCRIPTS: TraceScript[] = [
  { id: 's1-idle', class: 'idle', frames: 1800 },
  {
    id: 's2-scripted',
    class: 'walk',
    frames: 1800,
    stageWorld: world,
    screenPlacement: { displays: [window414], windowBounds: window414 },
    drive: driveS2(world),
    libraryWalks: true,
  },
  {
    id: 's3-coverage',
    class: 'walk',
    frames: 1800,
    stageWorld: world,
    screenPlacement: { displays: [window414], windowBounds: window414 },
    performanceSettings: parseExpressionPerformanceSettings({ held: { onsetTau: 1, postureTau: 1.5, releaseTau: 1.5 } }).value,
    prepare: async () => {
      expect(await useMMDPerformanceSettings().setLibraryStyle(MODEL_ID, { energy: 0.8, armCarry: 3 })).toBe(true)
    },
    ...driveS3(world),
  },
  {
    id: 's4-driver-switch',
    class: 'idle',
    frames: 1800,
    switches: [{ frame: 600, driver: 'classic' }, { frame: 1200, driver: 'natural' }],
  },
]

/** The trace segments of a script: one per driver, split at its switches. */
function segmentsOf(script: TraceScript) {
  const starts = [{ frame: 0, driver: 'natural' as MMDMotionDriver }, ...script.switches ?? []]
  return starts.map((start, index) => ({
    id: starts.length > 1 ? `${script.id}-${index + 1}-${start.driver}` : script.id,
    from: start.frame,
    frames: (starts[index + 1]?.frame ?? script.frames) - start.frame,
  }))
}

/** mulberry32: the seeded stand-in for `Math.random`, which the scene must not need. */
function seededRandom(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * Resolves when the reactive `ready` turns true, or rejects after `timeoutMs` of real time. `flush: 'post'` resolves
 * after the scene's own watchers of the same change have run.
 */
function whenReady(ready: () => boolean, what: string, options: { timeoutMs?: number, flush?: 'pre' | 'post' } = {}) {
  const { timeoutMs = 120_000, flush = 'pre' } = options
  return new Promise<void>((resolve, reject) => {
    if (ready())
      return resolve()
    const timeout = AbortSignal.timeout(timeoutMs)
    const stop = watch(ready, (value) => {
      if (!value)
        return
      stop()
      timeout.removeEventListener('abort', onTimeout)
      resolve()
    }, { flush })
    function onTimeout() {
      stop()
      reject(new Error(`Timed out after ${timeoutMs} ms waiting for ${what}`))
    }
    timeout.addEventListener('abort', onTimeout, { once: true })
  })
}

async function sha256(bytes: ArrayBuffer) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), byte => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * Drains the stopped trace over the diagnostics channel, 600 frames a request, as `qa:stage capture` does. Each reply
 * must arrive within `DRAIN_REPLY_MS`.
 */
async function drainTrace(diagnostics: ReturnType<typeof useMMDMotionDiagnostics>, frames: number): Promise<MotionTraceV1> {
  const channel = new BroadcastChannel(DIAGNOSTICS_CHANNEL)
  try {
    const request = (from: number, count: number) => new Promise<{ header?: Omit<MotionTraceV1, 'rot' | 'root' | 'channels' | 'events'>, events?: MotionTraceV1['events'], rot: string, root: string, channels: string, refused?: string }>((resolve, reject) => {
      const requestId = `drain-${from}`
      let timer: ReturnType<typeof setTimeout> | undefined
      const onMessage = (event: MessageEvent) => {
        const data = event.data as { type?: string, requestId?: string, refused?: string }
        if (data?.type !== 'trace' || data.requestId !== requestId)
          return
        clearTimeout(timer)
        channel.removeEventListener('message', onMessage)
        if (data.refused)
          reject(new Error(`drainTrace refused: ${data.refused}`))
        else
          resolve(event.data)
      }
      timer = setTimeout(() => {
        channel.removeEventListener('message', onMessage)
        reject(new Error(`drainTrace got no reply for offset ${from} within ${DRAIN_REPLY_MS} ms`))
      }, DRAIN_REPLY_MS)
      channel.addEventListener('message', onMessage)
      diagnostics.command({ type: 'command', name: 'drainTrace', value: { requestId, from, count } })
    })
    const first = await request(0, Math.min(600, frames))
    if (!first.header || !first.events)
      throw new Error('The first drained chunk has no header')
    let { rot, root, channels } = first
    for (let from = 600; from < frames; from += 600) {
      const chunk = await request(from, Math.min(600, frames - from))
      rot += chunk.rot
      root += chunk.root
      channels += chunk.channels
    }
    return { ...first.header, rot, root, channels, events: first.events }
  }
  finally {
    channel.close()
  }
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  resetModelScopedSettingsForTesting()
  localStorage.clear()
})

for (const script of SCRIPTS) {
  it.runIf(modelFile && appTrace)(`records the app scene trace for ${script.id}`, async () => {
    // Only this test's requests are in the resource timeline, which the asset check reads before `run.json`. The buffer is
    // raised far above a run's count, and the check fails when it is full, so a dropped entry cannot hide a request.
    performance.clearResourceTimings()
    performance.setResourceTimingBufferSize(RESOURCE_TIMING_BUFFER)
    // The model's bytes as the page receives them; the trace carries their hash, so `diff` refuses another model.
    const modelSha256 = await sha256(await (await fetch(`/@qa-model/${modelFile}`)).arrayBuffer())
    const wall = performance.now.bind(performance)
    const started = wall()
    // Fixed clocks: every wall clock the scene reads follows the frame clock.
    let clock = ORIGIN_MS
    vi.spyOn(performance, 'now').mockImplementation(() => clock)
    vi.spyOn(Date, 'now').mockImplementation(() => EPOCH_MS + clock)
    const random = seededRandom(SEED)
    let randomCalls = 0
    vi.spyOn(Math, 'random').mockImplementation(() => {
      randomCalls++
      return random()
    })
    const frames = new Map<number, FrameRequestCallback>()
    let frameId = 0
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      frames.set(++frameId, callback)
      return frameId
    })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(id => frames.delete(id))
    function step() {
      const pending = [...frames.values()]
      frames.clear()
      expect(pending).toHaveLength(1)
      clock += FRAME_MS
      for (const callback of pending)
        callback(clock)
    }

    const pinia = createPinia()
    setActivePinia(pinia)
    setActiveDisplayModelForSettings('mmd', MODEL_ID)
    const diagnostics = useMMDMotionDiagnostics()
    const performanceSettings = useMMDPerformanceSettings()
    await script.prepare?.()
    const inputs = shallowRef<SceneInputs>({})
    const phase = shallowRef<'pending' | 'loading' | 'mounted'>('pending')
    const sceneRef = shallowRef<SceneApi | null>(null)
    const touches: TouchReport[] = []
    let rootX: number | null = null
    const rendered = render(defineComponent({
      setup() {
        return () => h(MMDScene, {
          'ref': sceneRef,
          'style': `width:${WORK_AREA.width}px;height:${WORK_AREA.height}px`,
          'modelId': MODEL_ID,
          'modelSrc': `/@qa-model/${modelFile}`,
          'state': phase.value,
          'onUpdate:state': (value: typeof phase.value) => phase.value = value,
          'onTouch': (report: TouchReport) => touches.push(report),
          'onRoot': (x: number) => rootX = x,
          'stageWorld': script.stageWorld,
          'screenPlacement': script.screenPlacement,
          'performanceSettings': script.performanceSettings,
          ...inputs.value,
        })
      },
    }), { global: { plugins: [pinia] } })
    const scene = () => sceneRef.value!

    try {
      await whenReady(() => phase.value === 'mounted', 'the model to mount')
      // The library acts attach asynchronously after the load; `listActions` lists them once they have.
      await whenReady(() => scene().listActions().length > 0, 'the motion library acts')
      // On a stage world, library travel attaches in a second async load; `walksWithLibrary` turns true once it has.
      if (script.stageWorld)
        await whenReady(() => scene().walksWithLibrary, 'library travel')
      const loadedMs = wall()
      // The canvas fills the work area at the window origin, as the stage window shows it.
      const bounds = scene().canvasElement()!.getBoundingClientRect()
      expect({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }).toEqual({ x: 0, y: 0, ...WORK_AREA })
      expect(document.documentElement.clientWidth).toBe(WORK_AREA.width)
      // Physics stays on, as the app ships it.
      expect(useMMD().physicsEnabled).toBe(true)

      // Who walks her, as each published snapshot reports it, and the frame it was first reported on.
      let frame = 0
      const walker: { frame: number, source: string | null }[] = []
      const stopWalker = watch(() => diagnostics.snapshot.locomotion?.source ?? null, source => walker.push({ frame, source }), { flush: 'sync' })
      const randomCallsAtLoad = randomCalls
      const frameHashes: Record<number, string> = {}
      const segments = segmentsOf(script)
      const traced: { id: string, frames: number, events: Record<string, number> }[] = []
      const current: SceneInputs = {}

      for (const [index, segment] of segments.entries()) {
        diagnostics.command({ type: 'command', name: 'startTrace', value: { scenario: { id: `app-${segment.id}`, class: script.class, seed: SEED }, maxSeconds: 130 } })
        for (frame = segment.from; frame < segment.from + segment.frames; frame++) {
          if (script.drive) {
            const before = JSON.stringify(current)
            script.drive({ frame, t: frame / 60, nowSeconds: (clock + FRAME_MS) / 1000, nowMs: clock + FRAME_MS, inputs: current, scene: scene(), diagnostics, touches, rootX })
            if (JSON.stringify(current) !== before) {
              inputs.value = { ...current }
              await nextTick()
            }
          }
          step()
          if (saveFrames && (frame + 1) % FRAME_SAMPLE === 0) {
            const png = await scene().captureFrame()
            if (!png)
              throw new Error(`The scene captured no frame after frame ${frame + 1}`)
            const bytes = await png.arrayBuffer()
            frameHashes[frame + 1] = await sha256(bytes)
            let binary = ''
            const view = new Uint8Array(bytes)
            for (let i = 0; i < view.length; i += 8192)
              binary += String.fromCharCode(...view.subarray(i, i + 8192))
            await commands.writeFile(`${OUT}/${script.id}/frame-${frame + 1}.png`, btoa(binary), { encoding: 'base64' })
          }
        }
        const driver = script.switches?.[index]?.driver
        if (driver) {
          // No `stopTrace`: the scene's driver watcher must stop its recorder, or the drain is refused as still recording.
          // A post-flush watcher resolves after the scene's watcher has run.
          const switched = whenReady(() => performanceSettings.motionDriver === driver, `the ${driver} driver`, { flush: 'post' })
          expect(await performanceSettings.setMotionDriver(MODEL_ID, driver)).toBe(true)
          await switched
        }
        else {
          diagnostics.command({ type: 'command', name: 'stopTrace' })
        }
        const trace = await drainTrace(diagnostics, segment.frames)
        // A trace the scene stopped early fails the run.
        expect(trace.frames).toBe(segment.frames)
        expect(trace.rig.assetSha256).toBeNull()
        trace.rig.assetSha256 = modelSha256
        await commands.writeFile(`${OUT}/${segment.id}/trace.json`, `${JSON.stringify(trace)}\n`)
        traced.push({
          id: segment.id,
          frames: trace.frames,
          events: trace.events.reduce<Record<string, number>>((counts, event) => {
            const key = event.kind === 'gait' ? `gait:${event.gait}` : event.kind
            counts[key] = (counts[key] ?? 0) + 1
            return counts
          }, {}),
        })
      }
      stopWalker()
      script.verify?.()
      expect(traced.reduce((sum, segment) => sum + segment.frames, 0)).toBe(script.frames)
      if (script.libraryWalks) {
        expect(walker.length).toBeGreaterThan(0)
        expect(walker.filter(entry => entry.source !== 'library')).toEqual([])
      }
      // The scene mounts and records without a texture the plugin refuses, so a run counts only when the page requested a
      // model asset besides the model and every request under `/@qa-model/` was answered. Image decoding is not checked.
      const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[]
      expect(resources.length).toBeLessThan(RESOURCE_TIMING_BUFFER)
      const modelRequests = resources
        .map(entry => ({ path: new URL(entry.name).pathname, status: entry.responseStatus }))
        .filter(request => request.path.startsWith('/@qa-model/'))
      expect(modelRequests.filter(request => request.status !== 200)).toEqual([])
      const modelAssets = modelRequests.filter(request => request.path !== `/@qa-model/${modelFile}`).length
      expect(modelAssets).toBeGreaterThan(0)
      if (saveFrames)
        await commands.writeFile(`${OUT}/${script.id}/frames.json`, `${JSON.stringify({ physicsEnabled: useMMD().physicsEnabled, frameHashes }, null, 2)}\n`)
      await commands.writeFile(`${OUT}/${script.id}/run.json`, `${JSON.stringify({
        script: script.id,
        segments: traced,
        loadSeconds: (loadedMs - started) / 1000,
        frameSeconds: (wall() - loadedMs) / 1000,
        walker,
        canvas: { width: bounds.width, height: bounds.height, x: bounds.x, y: bounds.y },
        modelAssets,
        resourceEntries: resources.length,
        randomCalls: { load: randomCallsAtLoad, frames: randomCalls - randomCallsAtLoad },
        userAgent: navigator.userAgent,
      }, null, 2)}\n`)
    }
    finally {
      rendered.unmount()
      disposePinia(pinia)
    }
  }, 900_000)
}
