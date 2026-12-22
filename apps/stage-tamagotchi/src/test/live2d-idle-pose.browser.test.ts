import type { Cubism4InternalModel } from 'pixi-live2d-display/cubism4'

import type { Live2DModelFixture } from './live2d-model-fixture'

import JSZip from 'jszip'

import { seedProfileSetting } from '@proj-airi/stage-shared/storage'
import { Live2DModel as Live2DModelComponent } from '@proj-airi/stage-ui-live2d/components/scenes/live2d'
import { useSettingsLive2d } from '@proj-airi/stage-ui-live2d/composables/live2d'
import { createLive2D, provideLive2D } from '@proj-airi/stage-ui-live2d/contexts/live2d'
import { useLive2dParams } from '@proj-airi/stage-ui-live2d/stores'
import { useExpressionStore } from '@proj-airi/stage-ui-live2d/stores/expression-store'
import { createPinia } from 'pinia'
import { Live2DModel } from 'pixi-live2d-display/cubism4'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref } from 'vue'

import { createLive2DModelFixture } from './live2d-model-fixture'

// As `Live2D.vue` does: the OPFS middleware unwraps the `{ url, id }` source the model component passes to the loader.
import '@proj-airi/stage-ui-live2d/utils/live2d-opfs-registration'

const frameMs = 1000 / 60
const waitMs = 20_000

/** The idle animates `shared` and `idleOnly`, the rig animation `shared` and `rigOnly`, the second idle `rigOnly`. */
const parameters = { shared: 'ParamBodyAngleZ', idleOnly: 'ParamBodyAngleY', rigOnly: 'ParamArmLA' }
const idle = { shared: 4, idleOnly: 6 }
const rig = { shared: -8, rigOnly: 0.8 }
const secondIdle = { rigOnly: 0.4 }
const rigFile = 'rig.motion3.json'
const rigSeconds = 0.3
/** An expression over a parameter of the first idle, without fades. */
const bend = { file: 'bend.exp3.json', shared: 3 }

/** A motion that holds each parameter at one value for its whole length. */
function motionJson(values: Partial<Record<keyof typeof parameters, number>>, seconds: number, fadeOutSeconds: number) {
  const curves = Object.entries(values).map(([name, value]) => ({
    Target: 'Parameter',
    Id: parameters[name as keyof typeof parameters],
    Segments: [0, value, 0, seconds, value],
  }))
  return JSON.stringify({
    Version: 3,
    Meta: {
      Duration: seconds,
      Fps: 30,
      Loop: true,
      AreBeziersRestricted: true,
      FadeInTime: 0,
      FadeOutTime: fadeOutSeconds,
      CurveCount: curves.length,
      TotalSegmentCount: curves.length,
      TotalPointCount: curves.length * 2,
      UserDataCount: 0,
      TotalUserDataSize: 0,
    },
    Curves: curves,
  })
}

describe('idle pose restore beside a rig animation', () => {
  let fixture: Live2DModelFixture
  let modelZip: Blob
  const cleanups: (() => void)[] = []

  beforeAll(async () => {
    fixture = createLive2DModelFixture({ width: 200, height: 300 })
    const zip = await JSZip.loadAsync(await fixture.presetModel())
    const settingsPath = Object.keys(zip.files).find(path => path.endsWith('.model3.json'))
    if (!settingsPath)
      throw new Error('The preset zip holds no model3.json.')
    const directory = settingsPath.slice(0, settingsPath.lastIndexOf('/') + 1)
    const settings = JSON.parse(await zip.file(settingsPath)!.async('string')) as { FileReferences: { Expressions: unknown, Motions: unknown } }
    // The rig animation's file is in the idle group, which must not make it idle playback.
    settings.FileReferences.Motions = { Idle: [{ File: 'idle.motion3.json' }, { File: rigFile }, { File: 'second-idle.motion3.json' }] }
    settings.FileReferences.Expressions = [{ Name: 'bend', File: bend.file }]
    zip.file(settingsPath, JSON.stringify(settings))
    zip.file(`${directory}${bend.file}`, JSON.stringify({
      Type: 'Live2D Expression',
      FadeInTime: 0,
      FadeOutTime: 0,
      Parameters: [{ Id: parameters.shared, Value: bend.shared, Blend: 'Add' }],
    }))
    zip.file(`${directory}idle.motion3.json`, motionJson(idle, 60, 0))
    zip.file(`${directory}${rigFile}`, motionJson(rig, rigSeconds, 0.2))
    zip.file(`${directory}second-idle.motion3.json`, motionJson(secondIdle, 60, 0))
    zip.file(`${directory}rig.vtube.json`, JSON.stringify({ Hotkeys: [{ Action: 'TriggerAnimation', File: rigFile, Name: 'rig' }] }))
    modelZip = await zip.generateAsync({ type: 'blob' })
  })

  beforeEach(() => {
    // The SDK draws its default idle at random; the first draw is the first idle.
    vi.spyOn(Math, 'random').mockReturnValue(0)
    selectIdle(0)
  })

  afterEach(() => {
    for (const cleanup of cleanups.splice(0).reverse())
      cleanup()
    vi.restoreAllMocks()
    localStorage.clear()
  })

  afterAll(() => fixture.destroy())

  function selectIdle(index: number) {
    seedProfileSetting('avatar.selected-runtime-motion-group', 'Idle')
    seedProfileSetting('avatar.selected-runtime-motion-index', String(index))
  }

  /** Loads her through the scene component under Universal, with the idle motion playing at full weight. */
  async function mountIdling() {
    const pinia = createPinia()
    // Destroying a model revokes its source URL, so each load gets its own.
    const modelSrc = `zip://${URL.createObjectURL(modelZip)}`
    const idleEnabled = ref(true)
    const expressionsEnabled = ref(true)
    const live2d = createLive2D()
    const root = document.createElement('div')
    document.body.append(root)
    const host = createApp(defineComponent({
      setup() {
        useSettingsLive2d().live2dMotionDriver = 'universal'
        provideLive2D(live2d)
        return () => h(Live2DModelComponent, { app: fixture.app, modelSrc, width: 200, height: 300, live2dIdleAnimationEnabled: idleEnabled.value, live2dExpressionEnabled: expressionsEnabled.value })
      },
    }))
    host.use(pinia)
    host.mount(root)
    cleanups.push(() => {
      host.unmount()
      root.remove()
    })

    const store = useExpressionStore(pinia)
    const entry = `animation:${rigFile}`
    await expect.poll(() => store.catalog.some(({ id }) => id === entry), { timeout: waitMs }).toBe(true)
    const model = fixture.app.stage.children.find(child => child instanceof Live2DModel) as Live2DModel<Cubism4InternalModel>
    const { coreModel, motionManager } = model.internalModel
    const values = () => Object.fromEntries(Object.entries(parameters).map(([name, id]) => [name, coreModel.getParameterValueById(id)])) as Record<keyof typeof parameters, number>
    const rest = values()
    let now = 1000

    const scene = {
      rest,
      values,
      idleEnabled,
      expressionsEnabled,
      contextExpressions: live2d.expressions,
      motionManager,
      params: useLive2dParams(pinia),
      toggleRig: () => store.toggle(entry),
      toggleBend: () => store.toggle(store.catalog.find(({ id }) => id.endsWith(bend.file))!.id),
      /** Picks an idle motion as the settings do. */
      pickIdle(index: number) {
        selectIdle(index)
        scene.params.currentMotion = { group: 'Idle', index }
      },
      /** Picks an idle that must not start, and waits until the SDK would have started it. */
      async pickIdleAndSettle(index: number) {
        scene.pickIdle(index)
        await nextTick()
        // The motion file is cached, so a start needs only microtasks, which end before the next task.
        await motionManager.loadMotion('Idle', index)
        await new Promise(resolve => setTimeout(resolve))
      },
      /** Draws frames of the model's own clock; the values are what the frame left for the next one. */
      frames(seconds: number) {
        const seen: ReturnType<typeof values>[] = []
        for (let elapsed = 0; elapsed < seconds * 1000; elapsed += frameMs) {
          now += frameMs
          model.internalModel.update(frameMs, now)
          seen.push(values())
        }
        return seen
      },
      /** Draws frames until `index` of the idle group plays. Motion files load between the frames. */
      async untilPlaying(index: number) {
        await expect.poll(() => {
          scene.frames(frameMs / 1000)
          return motionManager.state.currentIndex
        }, { timeout: waitMs, interval: 10 }).toBe(index)
        scene.frames(0.05)
      },
    }
    await scene.untilPlaying(0)
    expect(values()).toEqual({ ...rest, ...near(idle) })
    return scene
  }

  function near(expected: Partial<Record<keyof typeof parameters, number>>) {
    return Object.fromEntries(Object.entries(expected).map(([name, value]) => [name, expect.closeTo(value, 4)]))
  }

  it('keeps the values under the idle through a looped rig animation and its fade-out', async () => {
    const scene = await mountIdling()

    scene.toggleRig()
    await scene.untilPlaying(1)
    // More than three loops: neither the seam nor the pose bookkeeping moves a value, and the idle's own stays.
    for (const values of scene.frames(rigSeconds * 3.5))
      expect(values).toEqual(near({ ...idle, ...rig }))

    scene.toggleRig()
    await nextTick()
    const ending = scene.frames(0.15)
    expect(ending.at(-1)!.shared).toBeGreaterThan(rig.shared)
    expect(ending.at(-1)!.shared).toBeLessThan(idle.shared)
    await scene.untilPlaying(0)
    expect(scene.values()).toEqual({ ...scene.rest, ...near(idle) })

    scene.idleEnabled.value = false
    await nextTick()
    scene.frames(0.1)
    expect(scene.values()).toEqual(near(scene.rest))
  })

  it('leaves the rig animation playing when idle motions go off, and ends it on the values under the idle', async () => {
    const scene = await mountIdling()
    scene.toggleRig()
    await scene.untilPlaying(1)

    scene.idleEnabled.value = false
    await nextTick()
    for (const values of scene.frames(rigSeconds * 2))
      expect(values).toEqual(near({ ...rig, idleOnly: scene.rest.idleOnly }))

    scene.toggleRig()
    await nextTick()
    scene.frames(0.5)
    expect(scene.values()).toEqual(near(scene.rest))
  })

  it('takes the values under a rig animation as the base of an idle-group motion that an act plays over it', async () => {
    const scene = await mountIdling()
    scene.toggleRig()
    await scene.untilPlaying(1)
    scene.frames(rigSeconds)

    // An act names only the group, so the SDK draws the motion; the last draw is the second idle.
    vi.mocked(Math.random).mockReturnValue(0.99)
    scene.params.currentMotion = { group: 'Idle' }
    await scene.untilPlaying(2)
    expect(scene.values()).toEqual(near({ ...scene.rest, ...secondIdle }))
    scene.toggleRig()
    scene.idleEnabled.value = false
    await nextTick()
    scene.frames(0.1)
    expect(scene.values()).toEqual(near(scene.rest))
  })

  it('starts an idle picked during a rig animation when the animation ends', async () => {
    const scene = await mountIdling()
    scene.toggleRig()
    await scene.untilPlaying(1)

    await scene.pickIdleAndSettle(2)
    for (const values of scene.frames(rigSeconds * 2))
      expect(values).toEqual(near({ ...idle, ...rig }))
    expect(scene.motionManager.state.currentIndex).toBe(1)

    scene.toggleRig()
    await scene.untilPlaying(2)
    expect(scene.values()).toEqual(near({ ...scene.rest, ...secondIdle }))
  })

  it('keeps a rig animation playing when an idle is picked and idle motions then go off', async () => {
    const scene = await mountIdling()
    scene.toggleRig()
    await scene.untilPlaying(1)

    await scene.pickIdleAndSettle(2)
    scene.idleEnabled.value = false
    await nextTick()
    for (const values of scene.frames(rigSeconds * 2))
      expect(values).toEqual(near({ ...rig, idleOnly: scene.rest.idleOnly }))

    scene.toggleRig()
    await nextTick()
    scene.frames(0.5)
    expect(scene.values()).toEqual(near(scene.rest))
  })

  describe('under an expression', () => {
    /** The value the user gave the shared parameter, which the idle and the expression cover. */
    const manual = 1

    async function mountIdlingOverManual() {
      const scene = await mountIdling()
      scene.params.modelParameters.bodyAngleZ = manual
      await nextTick()
      scene.frames(0.05)
      return scene
    }

    it('returns to the value under both when idle motions go off before the expression ends', async () => {
      const scene = await mountIdlingOverManual()
      scene.toggleBend()
      scene.frames(0.05)
      expect(scene.values().shared).toBeCloseTo(idle.shared + bend.shared, 4)

      scene.idleEnabled.value = false
      await nextTick()
      scene.frames(0.1)
      expect(scene.values().shared).toBeCloseTo(manual + bend.shared, 4)
      scene.toggleBend()
      scene.frames(0.1)
      expect(scene.values().shared).toBeCloseTo(manual, 4)
    })

    it('returns to the value under both when another idle takes over', async () => {
      const scene = await mountIdlingOverManual()
      scene.toggleBend()
      scene.frames(0.05)

      scene.pickIdle(2)
      await scene.untilPlaying(2)
      expect(scene.values().shared).toBeCloseTo(manual + bend.shared, 4)

      // The first idle takes the parameter back while the expression covers it.
      scene.pickIdle(0)
      await scene.untilPlaying(0)
      scene.toggleBend()
      scene.frames(0.05)
      expect(scene.values().shared).toBeCloseTo(idle.shared, 4)
      scene.idleEnabled.value = false
      await nextTick()
      scene.frames(0.1)
      expect(scene.values().shared).toBeCloseTo(manual, 4)
    })

    it('does not take the end of the expression system for a manual change', async () => {
      const scene = await mountIdlingOverManual()
      scene.toggleBend()
      scene.frames(0.05)

      scene.expressionsEnabled.value = false
      await nextTick()
      scene.frames(0.05)
      scene.idleEnabled.value = false
      await nextTick()
      scene.frames(0.1)
      expect(scene.values().shared).toBeCloseTo(manual, 4)
    })

    it('does not take a Live2D context expression for the value under a new idle', async () => {
      const scene = await mountIdling()
      scene.pickIdle(2)
      await scene.untilPlaying(2)
      cleanups.push(scene.contextExpressions.register({
        name: 'lean',
        fileName: 'lean.exp3.json',
        parameters: [{ parameterId: parameters.shared, value: 5, blend: 'Overwrite' }],
      }))
      scene.contextExpressions.activate('lean')
      scene.frames(0.05)
      expect(scene.values().shared).toBeCloseTo(5, 4)

      scene.pickIdle(0)
      await scene.untilPlaying(0)
      scene.contextExpressions.reset()
      scene.frames(0.05)
      scene.idleEnabled.value = false
      await nextTick()
      scene.frames(0.1)
      expect(scene.values().shared).toBeCloseTo(scene.rest.shared, 4)
    })
  })
})
