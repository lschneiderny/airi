import type { InferOutput } from 'valibot'

import type { globalAppConfigSchema } from '../configs/global'
import type { Config } from '../libs/electron/persistence'

import { DESKTOP_ERROR_SAMPLE_RATE } from '@proj-airi/stage-shared/analytics/sentry'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const sentryMock = vi.hoisted(() => ({
  init: vi.fn(),
}))

vi.mock('@sentry/electron/main', () => sentryMock)

describe('errorReporting', async () => {
  const { ErrorReporting } = await import('./error-reporting')
  // A fork build carries no DSN of its own, so each test passes the one that the build would set.
  const dsn = 'https://public@example.com/1'

  beforeEach(() => {
    vi.clearAllMocks()
  })

  function createMockConfig(initial?: Partial<InferOutput<typeof globalAppConfigSchema>>): Config<typeof globalAppConfigSchema> {
    let data = initial as InferOutput<typeof globalAppConfigSchema> | undefined
    return {
      get: () => data,
      update: (newData) => {
        data = newData
      },
      store: async (newData) => {
        data = newData
      },
      setup: () => ({ status: 'ok', path: '' }),
      getDiagnostics: () => undefined,
    }
  }

  it('initializes Sentry with the DSN of the build', () => {
    const config = createMockConfig({ errorReportingEnabled: true })
    const errorReporting = new ErrorReporting(config)

    errorReporting.start(dsn)

    expect(sentryMock.init).toHaveBeenCalledTimes(1)
    expect(sentryMock.init).toHaveBeenCalledWith(
      expect.objectContaining({
        dsn,
        sampleRate: DESKTOP_ERROR_SAMPLE_RATE,
      }),
    )
  })

  it('sends a repeated error of one place once and drops a cancellation', () => {
    const errorReporting = new ErrorReporting(createMockConfig({ errorReportingEnabled: true }))

    errorReporting.start(dsn)

    const options = sentryMock.init.mock.calls[0][0]
    const event = { exception: { values: [{ type: 'TypeError', stacktrace: { frames: [{ filename: 'main.js', lineno: 1, colno: 1, function: 'tick' }] } }] } }
    expect(options.beforeSend(event, {})).toBe(event)
    expect(options.beforeSend(event, {})).toBeNull()
    expect(options.beforeSend({}, { originalException: new DOMException('cancelled', 'AbortError') })).toBeNull()
  })

  it('drops reports when error reporting is disabled', () => {
    const config = createMockConfig({ errorReportingEnabled: false })
    const errorReporting = new ErrorReporting(config)

    errorReporting.start(dsn)

    const options = sentryMock.init.mock.calls[0][0]
    const dummyEvent = { event_id: 'test-event-1' } as const
    expect(options.beforeSend(dummyEvent)).toBeNull()
  })

  it('preserves reports when error reporting is enabled', () => {
    const config = createMockConfig({ errorReportingEnabled: true })
    const errorReporting = new ErrorReporting(config)

    errorReporting.start(dsn)

    const options = sentryMock.init.mock.calls[0][0]
    const dummyEvent = { event_id: 'test-event-2' } as const
    expect(options.beforeSend(dummyEvent)).toBe(dummyEvent)
  })

  it('updates config and toggles beforeSend behavior when setEnabled is called', () => {
    const config = createMockConfig({ errorReportingEnabled: true })
    const errorReporting = new ErrorReporting(config)

    errorReporting.start(dsn)
    const options = sentryMock.init.mock.calls[0][0]
    const dummyEvent = { event_id: 'test-event-3' } as const

    expect(options.beforeSend(dummyEvent)).toBe(dummyEvent)

    errorReporting.setEnabled(false)
    expect(config.get()?.errorReportingEnabled).toBe(false)
    expect(options.beforeSend(dummyEvent)).toBeNull()
  })
})
