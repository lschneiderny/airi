import { EventEmitter } from 'node:events'

import { createContext } from '@moeru/eventa'
import { electronEvents } from '@proj-airi/electron-eventa'
import { powerMonitor } from 'electron'
import { expect, it, vi } from 'vitest'

import { createPowerMonitorService } from './powerMonitor'
import { watchScreenLock } from './screen-lock'

vi.mock('std-env', () => ({ isLinux: false }))
vi.mock('electron', async () => (await import('../../libs/electron/testing/electron-host')).createElectronHost())

it('retains native Electron lock forwarding on Windows and macOS', () => {
  const context = createContext()
  const window = new EventEmitter()
  const transitions: string[] = []
  context.on(electronEvents.powerMonitor.lockScreen, () => transitions.push('locked'))
  context.on(electronEvents.powerMonitor.unlockScreen, () => transitions.push('unlocked'))
  createPowerMonitorService({ context: context as never, window: window as never })
  powerMonitor.emit('lock-screen')
  powerMonitor.emit('unlock-screen')
  window.emit('closed')
  powerMonitor.emit('lock-screen')
  expect(transitions).toEqual(['locked', 'unlocked'])
})

it('follows the native lock events for main', () => {
  const lock = watchScreenLock()
  const heard: (boolean | null)[] = []
  const stop = lock.onChange((locked) => {
    heard.push(locked)
    expect(lock.locked()).toBe(locked)
  })
  expect(lock.locked()).toBe(false)
  powerMonitor.emit('lock-screen')
  powerMonitor.emit('unlock-screen')
  stop()
  powerMonitor.emit('lock-screen')
  expect(heard).toEqual([true, false])
  expect(lock.locked()).toBe(true)
})
