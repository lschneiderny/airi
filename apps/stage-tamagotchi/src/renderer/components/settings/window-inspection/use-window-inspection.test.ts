import type { InspectionView } from '../../../../shared/eventa'

import { createContext, defineInvoke, defineInvokeHandler } from '@moeru/eventa'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { effectScope, shallowRef } from 'vue'

import { windowInspectionChanged, windowInspectionGet, windowInspectionRenew, windowInspectionStart, windowInspectionStop } from '../../../../shared/eventa'
import { windowInspectionNotice } from './notice'
import { useWindowInspection } from './use-window-inspection'

const openContext = () => createContext()
const main = vi.hoisted(() => ({}) as { context: ReturnType<typeof openContext> })

vi.mock('@proj-airi/electron-vueuse', async importOriginal => ({
  ...await importOriginal<typeof import('@proj-airi/electron-vueuse')>(),
  useElectronEventaContext: () => shallowRef(main.context),
  useElectronEventaInvoke: (event: Parameters<typeof defineInvoke>[1]) => defineInvoke(main.context, event),
}))

const KEYS = 'tamagotchi.settings.devtools.pages.window-inspection.'
const off: InspectionView = { expiresAtMs: null, ended: null, lockDetection: 'available', captureWindows: [], captureRequest: null, thisWindow: null }
const on: InspectionView = { ...off, expiresAtMs: Date.parse('2026-12-30T10:15:00.000Z') }

beforeEach(() => {
  main.context = openContext()
})

/** The controls in one window, with the notice that the user reads there. */
async function openControls() {
  const scope = effectScope()
  onTestFinished(() => scope.stop())
  const controls = scope.run(() => useWindowInspection())!
  await vi.waitFor(() => expect(controls.state.value ?? controls.unreachable.value).toBeTruthy())
  return {
    ...controls,
    close: () => scope.stop(),
    read: () => {
      const notice = windowInspectionNotice({ state: controls.state.value, refusal: controls.refusal.value, unreachable: controls.unreachable.value })
      return notice && [notice.titleKey, notice.textKey].map(key => key.replace(KEYS, ''))
    },
  }
}

it('shows in every window what main reports, and why a session ended', async () => {
  defineInvokeHandler(main.context, windowInspectionGet, () => off)
  defineInvokeHandler(main.context, windowInspectionStart, () => {
    main.context.emit(windowInspectionChanged, on)
    return null
  })
  const developers = await openControls()
  const fullscreen = await openControls()
  await developers.run('start')
  expect([developers.state.value, fullscreen.state.value]).toEqual([on, on])
  expect(fullscreen.read()).toBeNull()

  main.context.emit(windowInspectionChanged, { ...off, ended: 'screen-locked' })
  expect(fullscreen.read()).toEqual(['ended.title', 'ended.screen-locked'])
  // The user did this, so there is nothing to explain.
  main.context.emit(windowInspectionChanged, { ...off, ended: 'stopped' })
  expect(fullscreen.read()).toBeNull()
})

it('says why main refused, until the next action or until a session starts or ends', async () => {
  defineInvokeHandler(main.context, windowInspectionGet, () => on)
  defineInvokeHandler(main.context, windowInspectionRenew, () => 'profile-not-private' as const)
  defineInvokeHandler(main.context, windowInspectionStart, () => 'screen-locked' as const)
  const controls = await openControls()

  await controls.run('renew')
  expect(controls.read()).toEqual(['not-renewed', 'refusal.profile-not-private'])
  expect(controls.state.value).toEqual(on)
  main.context.emit(windowInspectionChanged, { ...on, lockDetection: 'unavailable' })
  expect(controls.read()).toEqual(['not-renewed', 'refusal.profile-not-private'])

  main.context.emit(windowInspectionChanged, { ...off, ended: 'expired' })
  expect(controls.read()).toEqual(['ended.title', 'ended.expired'])
  await controls.run('start')
  expect(controls.read()).toEqual(['not-started', 'refusal.screen-locked'])
  // The tray started one.
  main.context.emit(windowInspectionChanged, on)
  expect(controls.read()).toBeNull()
})

it('says that a session can still be on when main does not take a request, and recovers', async () => {
  let fails = true
  defineInvokeHandler(main.context, windowInspectionGet, () => {
    if (fails)
      throw new Error('not ready')
    return on
  })
  defineInvokeHandler(main.context, windowInspectionStop, () => {
    throw new Error('Only Settings > Developers can control the live inspection.')
  })
  const controls = await openControls()
  expect(controls.read()).toEqual(['unreachable.title', 'unreachable.description'])
  fails = false
  await controls.run('reload')
  expect(controls.read()).toBeNull()
  await controls.run('stop')
  expect(controls.read()).toEqual(['unreachable.title', 'unreachable.description'])
})

it('offers a start again after a stop when main never told the state, unless the page closed meanwhile', async () => {
  let fails = true
  defineInvokeHandler(main.context, windowInspectionGet, () => {
    if (fails)
      throw new Error('not ready')
    return off
  })
  // Nothing was on, so main announces no change.
  const stop = vi.fn(async () => {})
  defineInvokeHandler(main.context, windowInspectionStop, stop)
  const [controls, closed] = [await openControls(), await openControls()]
  await controls.run('stop')
  expect(controls.read()).toEqual(['unreachable.title', 'unreachable.description'])

  fails = false
  await controls.run('stop')
  expect(controls.state.value).toEqual(off)
  expect(controls.read()).toBeNull()

  const stopping = closed.run('stop')
  closed.close()
  await stopping
  main.context.emit(windowInspectionChanged, on)
  expect(controls.state.value).toEqual(on)
  expect(closed.state.value).toBeUndefined()
})

it('keeps a change that main announces while a stop asks for the state', async () => {
  const answer = Promise.withResolvers<InspectionView>()
  const get = vi.fn<() => Promise<InspectionView>>().mockRejectedValueOnce(new Error('not ready')).mockReturnValue(answer.promise)
  defineInvokeHandler(main.context, windowInspectionGet, get)
  defineInvokeHandler(main.context, windowInspectionStop, () => {})
  const controls = await openControls()
  const stopping = controls.run('stop')
  await vi.waitFor(() => expect(get).toHaveBeenCalledTimes(2))
  main.context.emit(windowInspectionChanged, on)
  answer.resolve(off)
  await stopping
  expect(controls.state.value).toEqual(on)
  expect(controls.read()).toBeNull()
})
