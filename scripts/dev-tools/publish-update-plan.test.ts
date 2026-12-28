import { describe, expect, it } from 'vitest'

import { changedInstallerModules, lockedInstallerModules, updateAction, updateVersion } from './publish-update-plan'

const head = '03b70720d4f5a6b7c8d9e0f1a2b3c4d5e6f70819'

describe('updateVersion', () => {
  it('names the day and the commit', () => {
    expect(updateVersion(new Date(2026, 11, 28), head)).toBe('2026.12.0-nightly.20261228.03b70720d')
  })

  it('keeps the commit from reading as a number', () => {
    expect(updateVersion(new Date(2026, 11, 28), '0123456789012f45')).toBe('2026.12.0-nightly.20261228.0123456789012f')
  })
})

describe('updateAction', () => {
  const older = { releaseId: 1, version: '2026.12.0-nightly.20261227.a3f9e9a' }
  const current = { releaseId: 2, version: '2026.12.0-nightly.20261228.03b70720d' }

  it('publishes to an empty store and after new commits', () => {
    expect(updateAction(head, undefined, [])).toBe('publish')
    expect(updateAction(head, { bundle: { releaseId: 1 } }, [older])).toBe('publish')
  })

  it('renews the channel that already serves the commit', () => {
    expect(updateAction(head, { bundle: { releaseId: 2 } }, [older, current])).toBe('renew')
  })

  it('does not bring a withdrawn commit back', () => {
    expect(updateAction(head, { withdrawn: [2] }, [older, current])).toBe('skip-withdrawn')
  })

  it('publishes again when the bundle never reached the channel', () => {
    expect(updateAction(head, { bundle: { releaseId: 1 } }, [older, current])).toBe('publish')
  })
})

describe('installer modules', () => {
  const lockfile = (electron: string) => ({
    importers: {
      app: {
        dependencies: { 'koffi': { version: '3.3.8' }, 'uiohook-napi': { version: '1.5.5(patch_hash=abc)(electron@43.8.13)' }, 'backdrop': { version: 'link:../../packages/backdrop' } },
        devDependencies: { electron: { version: electron }, vite: { version: '8.4.0' } },
      },
    },
  })
  const recorded = { 'electron': '43.8.13', 'koffi': '3.3.8', 'uiohook-napi': '1.5.5(patch_hash=abc)' }

  it('match a lockfile that differs only in peers, build tools and workspace links', () => {
    expect(changedInstallerModules(recorded, lockedInstallerModules(lockfile('43.8.13(supports-color@10.2.2)'), 'app'))).toEqual([])
  })

  it('name each module that a bundle cannot bring', () => {
    expect(changedInstallerModules(recorded, lockedInstallerModules(lockfile('44.0.0'), 'app'))).toEqual(['electron: 43.8.13 in installers, 44.0.0 locked'])
  })
})
