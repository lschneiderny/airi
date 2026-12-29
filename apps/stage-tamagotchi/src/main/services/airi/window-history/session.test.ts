import type { WindowHistoryContext } from './session'

import { capabilitiesForHost } from '@proj-airi/stage-shared/host-capabilities'
import { beforeEach, expect, it, vi } from 'vitest'

import { encodeWindowHistoryRecord, parseWindowHistoryRecord } from '../../../../shared/window-history/recording'
import { WindowHistorySession } from './session'

const COMMIT = '03b70720d603b70720d603b70720d603b70720d6'

const mocks = vi.hoisted(() => ({
  bundle: { version: '', releaseId: 0 },
  build: { sha: '' },
}))

vi.mock('@ergosphere-it/electron/main', () => ({ activeBundle: mocks.bundle }))
vi.mock('~build/git', () => ({
  get sha() {
    return mocks.build.sha
  },
}))
vi.mock('../../electron/host-capabilities', () => ({ getCurrentHostCapabilities: () => capabilitiesForHost('linux-wayland') }))

/** The header as a reader of the file gets it. */
function decodedHeader(session: WindowHistorySession) {
  const context: WindowHistoryContext = session.context()
  return parseWindowHistoryRecord(JSON.parse(encodeWindowHistoryRecord({
    format: 'airi-window-history',
    version: 1,
    type: 'header',
    seq: 1,
    segment: 1,
    startedBy: 'recording-enabled',
    ...session.now(),
    ...context,
  })))
}

beforeEach(() => {
  mocks.bundle = Object.assign(mocks.bundle, { version: '2026.12.0', releaseId: 7 })
  mocks.build.sha = COMMIT
})

it('describes the running release, and drops the commit of the main process once an update replaced the pages', () => {
  const session = new WindowHistorySession({ stageMode: 'desktop' })
  const first = decodedHeader(session)
  expect(first).toMatchObject({
    session: expect.stringMatching(/^[0-9a-f]{16}$/),
    build: { version: '2026.12.0', releaseId: 7, commit: COMMIT },
    os: 'linux',
    displayBackend: 'linux-wayland',
    stageMode: 'desktop',
  })

  Object.assign(mocks.bundle, { version: '2026.12.1', releaseId: 8 })
  expect(decodedHeader(session)).toMatchObject({
    session: session.context().session,
    build: { version: '2026.12.1', releaseId: 8, commit: 'unavailable' },
  })
  expect(new WindowHistorySession({ stageMode: 'desktop' }).context().session).not.toBe(session.context().session)
})

it('reports build values that could hold a branch name as unavailable', () => {
  Object.assign(mocks.bundle, { version: '2026.12.0-violet-heron-ledger', releaseId: 0 })
  mocks.build.sha = 'violet-heron-ledger'

  expect(decodedHeader(new WindowHistorySession({ stageMode: 'window' }))).toMatchObject({
    build: { version: 'unavailable', releaseId: 'unavailable', commit: 'unavailable' },
  })
})

it('names a nightly only while its version matches the commit of the running release', () => {
  const nightly = '2026.12.0-nightly.20261228.03b70720d'
  Object.assign(mocks.bundle, { version: nightly })
  const session = new WindowHistorySession({ stageMode: 'window' })
  expect(decodedHeader(session)).toMatchObject({ build: { version: nightly, releaseId: 7, commit: COMMIT } })

  // The pages were replaced, so the commit of the main process no longer vouches for the version.
  Object.assign(mocks.bundle, { releaseId: 8 })
  expect(decodedHeader(session)).toMatchObject({ build: { version: 'unavailable', releaseId: 8, commit: 'unavailable' } })

  Object.assign(mocks.bundle, { version: '2026.12.0-nightly.20261228.deadbeefa', releaseId: 7 })
  expect(decodedHeader(session)).toMatchObject({ build: { version: 'unavailable', releaseId: 7, commit: COMMIT } })
})
