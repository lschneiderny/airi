import type { Display } from 'electron'

import type { StageHostState } from '../../../../shared/eventa'
import type { createWindowContext } from '../../../libs/electron/window-context'
import type { StageConfig } from '../config'

import { EventEmitter } from 'node:events'
import { env, platform, versions } from 'node:process'

import { createContext, defineInvoke, defineInvokeEventa } from '@moeru/eventa'
import { describe, expect, it, vi } from 'vitest'

import { electronStageMoveToDisplay, electronStageRehome, electronStageSetActiveRenderer, electronStageSetExperimental, electronStageSetFollowMe, electronStageSetHomeDisplay, electronStageStateChanged } from '../../../../shared/eventa'
import { defaultStageConfig } from '../config'
import { isLinuxStageEligible, selectHostMode } from '../mode'
import { createStageStateBroadcast } from '../state-broadcast'
import { setupStageWindowInvokes } from './index.electron'

const createMemoryContext = () => createContext()
const contexts = new Map<object, ReturnType<typeof createMemoryContext>>()

vi.mock('electron', async () => (await import('../../../libs/electron/testing/electron-host')).createElectronHost())
// Each window gets its own in-memory eventa context, as the Electron adapter gives each window its own IPC context.
vi.mock('../../../libs/electron/window-context', () => ({
  createWindowContext: (window: object) => {
    const context = createMemoryContext()
    contexts.set(window, context)
    return { context: context as unknown as ReturnType<typeof createWindowContext>['context'] }
  },
}))

class FakeWindow extends EventEmitter {
  isDestroyed = () => false
}

const builtIn = { id: 1, bounds: { x: 0, y: 0, width: 1440, height: 900 }, workArea: { x: 0, y: 25, width: 1440, height: 801 }, scaleFactor: 2 } as Display
const screen = { getAllDisplays: () => [builtIn], getPrimaryDisplay: () => builtIn }

const external = { id: 7, bounds: { x: 1440, y: 0, width: 2560, height: 1440 }, workArea: { x: 1440, y: 0, width: 2560, height: 1415 }, scaleFactor: 1 } as Display

function setup(options: { running?: 'window' | 'desktop', onUnsupportedRenderer?: () => void } = {}) {
  let config: StageConfig = { ...defaultStageConfig, activeRenderer: 'mmd' }
  const store = {
    get: () => config,
    update: (next: StageConfig) => {
      config = next
    },
  }
  const broadcast = createStageStateBroadcast()
  const stageWindow = new FakeWindow()
  const settingsWindow = new FakeWindow()
  const shared = { config: store, defaultConfig: defaultStageConfig, screen, running: options.running ?? 'desktop', relaunch: () => {}, broadcast }
  setupStageWindowInvokes({ ...shared, window: stageWindow as never, onUnsupportedRenderer: options.onUnsupportedRenderer })
  setupStageWindowInvokes({ ...shared, window: settingsWindow as never })
  const settingsContext = contexts.get(settingsWindow)!
  const received: StageHostState[] = []
  settingsContext.on(electronStageStateChanged, (event: { body?: StageHostState }) => {
    if (event.body)
      received.push(event.body)
  })
  return { stageContext: contexts.get(stageWindow)!, settingsContext, settingsWindow, received, getConfig: () => config }
}

describe('setupStageWindowInvokes state fan-out', () => {
  it('emits the state on the settings window when the stage window reports a renderer change', async () => {
    const { stageContext, received } = setup()

    const state = await defineInvoke(stageContext, electronStageSetActiveRenderer)('other')

    expect(state.activeRenderer).toBe('other')
    expect(received).toHaveLength(1)
    expect(received[0]).toMatchObject({ activeRenderer: 'other', running: 'desktop', next: 'window' })
  })

  it('emits the state on the stage window when the settings window saves a setting, and stops after the settings window closes', async () => {
    const { stageContext, settingsContext, settingsWindow, received } = setup()
    const stageReceived: StageHostState[] = []
    stageContext.on(electronStageStateChanged, (event: { body?: StageHostState }) => {
      if (event.body)
        stageReceived.push(event.body)
    })

    await defineInvoke(settingsContext, electronStageSetFollowMe)(true)
    expect(stageReceived.map(state => state.followMe)).toEqual([true])
    expect(received.map(state => state.followMe)).toEqual([true])

    settingsWindow.emit('closed')
    await defineInvoke(stageContext, electronStageSetFollowMe)(false)
    expect(stageReceived.map(state => state.followMe)).toEqual([true, false])
    expect(received.map(state => state.followMe)).toEqual([true])
  })
})

describe('electronStageSetExperimental', () => {
  it('persists the Desktop stage setting and sends the new state to every window', async () => {
    const { settingsContext, received, getConfig } = setup()

    const state = await defineInvoke(settingsContext, electronStageSetExperimental)(true)

    expect(state.experimental).toBe(true)
    expect(getConfig().experimental).toBe(true)
    expect(received.map(next => next.experimental)).toEqual([true])
    expect(state.next).toBe(selectHostMode(getConfig(), platform, env, { development: import.meta.env.DEV }, isLinuxStageEligible(env, versions.electron)))
  })

  it('rejects a payload that is not a boolean and leaves the config unchanged', async () => {
    const { settingsContext, getConfig } = setup()

    // The same contract id with an untyped payload, as a misbehaving renderer could send it.
    const looseSetExperimental = defineInvokeEventa<StageHostState, unknown>('eventa:invoke:electron:windows:stage:set-experimental')
    await expect(defineInvoke(settingsContext, looseSetExperimental)('yes')).rejects.toThrow()
    expect(getConfig().experimental).toBe(false)
  })
})

describe('electronStageSetFollowMe', () => {
  it('persists Follow me, off by default, and sends the new state to every window', async () => {
    const { settingsContext, received, getConfig } = setup()
    expect(getConfig().followMe).toBe(false)

    const state = await defineInvoke(settingsContext, electronStageSetFollowMe)(true)

    expect(state.followMe).toBe(true)
    expect(getConfig().followMe).toBe(true)
    expect(received.map(next => next.followMe)).toEqual([true])
  })
})

describe('leaving the desktop stage renderers while the desktop stage runs', () => {
  it('asks once to relaunch when the stage page reports a renderer the desktop stage cannot show, and keeps the host', async () => {
    const onUnsupportedRenderer = vi.fn()
    const { stageContext, getConfig } = setup({ onUnsupportedRenderer })
    const setActiveRenderer = defineInvoke(stageContext, electronStageSetActiveRenderer)

    await setActiveRenderer('other')
    await setActiveRenderer('other')

    expect(onUnsupportedRenderer).toHaveBeenCalledOnce()
    // The setting is untouched: the next launch picks the classic window because of the renderer.
    expect(getConfig()).toMatchObject({ experimental: false, activeRenderer: 'other' })
  })

  it('does not ask while the classic window runs, or for MMD and Live2D', async () => {
    const classicLeave = vi.fn()
    const classic = setup({ running: 'window', onUnsupportedRenderer: classicLeave })
    await defineInvoke(classic.stageContext, electronStageSetActiveRenderer)('other')
    expect(classicLeave).not.toHaveBeenCalled()

    const desktopLeave = vi.fn()
    const desktop = setup({ onUnsupportedRenderer: desktopLeave })
    await defineInvoke(desktop.stageContext, electronStageSetActiveRenderer)('live2d')
    await defineInvoke(desktop.stageContext, electronStageSetActiveRenderer)('mmd')
    expect(desktopLeave).not.toHaveBeenCalled()
  })
})

describe('electronStageMoveToDisplay', () => {
  function setupStage(arrives: boolean) {
    const broadcast = createStageStateBroadcast()
    const stageWindow = new FakeWindow()
    const settingsWindow = new FakeWindow()
    let stageDisplayId = '1'
    let config = defaultStageConfig
    const applyHomeDisplay = vi.fn()
    const shared = {
      config: {
        get: () => config,
        update: (next: StageConfig) => {
          config = next
        },
      },
      applyHomeDisplay,
      defaultConfig: defaultStageConfig,
      screen: { getAllDisplays: () => [builtIn, external], getPrimaryDisplay: () => builtIn },
      running: 'desktop' as const,
      relaunch: () => {},
      broadcast,
      stageDisplayId: () => stageDisplayId,
    }
    setupStageWindowInvokes({
      ...shared,
      window: stageWindow as never,
      moveToDisplay: async (displayId) => {
        if (arrives)
          stageDisplayId = displayId
        return arrives
      },
    })
    setupStageWindowInvokes({ ...shared, window: settingsWindow as never })
    const settingsContext = contexts.get(settingsWindow)!
    const received: StageHostState[] = []
    settingsContext.on(electronStageStateChanged, (event: { body?: StageHostState }) => {
      if (event.body)
        received.push(event.body)
    })
    return { stageContext: contexts.get(stageWindow)!, settingsContext, received, applyHomeDisplay }
  }

  it('returns the new stage display after a confirmed move, keeps the home display, and tells the other windows', async () => {
    const { stageContext, received } = setupStage(true)

    const state = await defineInvoke(stageContext, electronStageMoveToDisplay)('7')

    expect(state).toMatchObject({ stageDisplayId: '7', homeDisplayId: '1' })
    expect(received.map(next => next.stageDisplayId)).toEqual(['7'])
  })

  it('returns the unchanged stage display when the move was not confirmed', async () => {
    const { stageContext } = setupStage(false)

    const state = await defineInvoke(stageContext, electronStageMoveToDisplay)('7')

    expect(state.stageDisplayId).toBe('1')
  })

  it('rehomes without moving the window, while the settings control moves it', async () => {
    const { stageContext, settingsContext, applyHomeDisplay } = setupStage(true)

    const rehomed = await defineInvoke(stageContext, electronStageRehome)('7')
    expect(rehomed).toMatchObject({ homeDisplayId: '7', stageDisplayId: '1' })
    expect(applyHomeDisplay).not.toHaveBeenCalled()
    await expect(defineInvoke(stageContext, electronStageRehome)('99')).rejects.toThrow('not connected')

    await defineInvoke(settingsContext, electronStageSetHomeDisplay)('1')
    expect(applyHomeDisplay).toHaveBeenCalledOnce()
  })

  it('rejects on a window that is not the desktop stage, and a payload that is not a display id', async () => {
    const { stageContext, settingsContext } = setupStage(true)

    await expect(defineInvoke(settingsContext, electronStageMoveToDisplay)('7')).rejects.toThrow('not the desktop stage')
    const looseMove = defineInvokeEventa<StageHostState, unknown>('eventa:invoke:electron:windows:stage:move-to-display')
    await expect(defineInvoke(stageContext, looseMove)(7)).rejects.toThrow('expected a display id')
  })
})
