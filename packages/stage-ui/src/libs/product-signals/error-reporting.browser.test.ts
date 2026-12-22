import type { ErrorReportingAdapter, ErrorReportingAdapterOptions } from './error-reporting'

import { ChatSetupError } from '@proj-airi/core-agent'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from 'vue'

import { setErrorReportingEnabled, setErrorReportingUser, startErrorReporting } from './error-reporting'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('error reporting', () => {
  it('queues Vue errors and lifecycle values until the adapter loads, then applies them and drops expected errors', async () => {
    vi.stubEnv('VITE_ENABLE_ANALYTICS', 'true')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    let consent = true
    let resolveAdapter!: (adapter: ErrorReportingAdapter) => void
    let options!: ErrorReportingAdapterOptions
    const adapter = { captureException: vi.fn(), setUser: vi.fn(), setEnabled: vi.fn() }
    const app = createApp({})

    startErrorReporting(app, () => consent, (loaderOptions) => {
      options = loaderOptions
      return new Promise(resolve => resolveAdapter = resolve)
    })
    const boom = new Error('boom')
    const setupError = new ChatSetupError('Configure a transcription provider')
    const abortError = new DOMException('aborted', 'AbortError')

    app.config.errorHandler?.(boom, null, 'setup function')
    app.config.errorHandler?.(setupError, null, 'native event handler')
    app.config.errorHandler?.(abortError, null, 'native event handler')
    setErrorReportingUser('user-1')
    setErrorReportingEnabled(true)

    resolveAdapter(adapter)
    await vi.waitFor(() => expect(adapter.captureException).toHaveBeenCalled())
    expect(adapter.captureException).toHaveBeenCalledExactlyOnceWith(boom, { contexts: { vue: { componentName: undefined, lifecycleHook: 'setup function' } } })
    expect(adapter.setUser).toHaveBeenCalledWith({ id: 'user-1' })
    expect(adapter.setEnabled).toHaveBeenCalledWith(true)
    expect(console.error).toHaveBeenCalledWith(boom)

    const event = { message: 'report' }
    expect(options.beforeSend(event)).toBe(event)
    expect(options.beforeSend(event, { originalException: setupError })).toBeNull()
    expect(options.beforeSend(event, { originalException: abortError })).toBeNull()
    consent = false
    expect(options.beforeSend(event)).toBeNull()

    setErrorReportingUser(null)
    expect(adapter.setUser).toHaveBeenLastCalledWith(null)
  })
})
