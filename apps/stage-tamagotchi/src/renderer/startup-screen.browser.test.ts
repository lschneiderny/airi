import { errorMessageFrom } from '@moeru/std'
import { afterEach, expect, it, vi } from 'vitest'
import { page } from 'vitest/browser'

import { showStartupScreen } from './startup-screen'

import '@unocss/reset/tailwind.css'
import '@proj-airi/ui/main.css'
import 'virtual:uno.css'

afterEach(() => {
  document.body.replaceChildren()
})

function target() {
  const element = document.createElement('div')
  document.body.append(element)
  return element
}

it('says that the data is prepared until it is open, then leaves the target empty for the app', async () => {
  const element = target()
  const opening = Promise.withResolvers<string>()
  let settled = false
  const shown = showStartupScreen(() => opening.promise, element, { reload: vi.fn() }).finally(() => {
    settled = true
  })

  await expect.element(page.getByRole('status')).toHaveTextContent('Preparing your data')
  expect(settled).toBe(false)
  opening.resolve('profile')

  expect(await shown).toBe('profile')
  expect(element.innerHTML).toBe('')
})

it('shows the failure without its details, and starts the window again on retry', async () => {
  const reload = vi.fn()
  const failure = await showStartupScreen(() => Promise.reject(new Error('fixture-go-key')), target(), { reload }).catch((error: unknown) => error)

  expect(errorMessageFrom(failure)).toBe('fixture-go-key')
  await expect.element(page.getByRole('alert')).toHaveTextContent('AIRI could not open your data')
  await expect.element(page.getByRole('alert')).not.toHaveTextContent('fixture-go-key')
  expect(reload).not.toHaveBeenCalled()

  await page.getByRole('button', { name: 'Try again' }).click()
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce())
})

it('retries in every failed window, and gives a click-through window back its start state first', async () => {
  const calls: string[] = []
  const overlay = target()
  const overlayStart = showStartupScreen(() => Promise.reject(new Error('blocked')), overlay, {
    reload: () => calls.push('overlay reload'),
    setClickThrough: async ignore => calls.push(`overlay click-through ${ignore}`),
  })
  await expect(overlayStart).rejects.toThrow('blocked')
  overlay.remove()
  const opened = vi.fn()
  await showStartupScreen(async () => {}, target(), { reload: opened })
  await expect(showStartupScreen(() => Promise.reject(new Error('blocked')), target(), { reload: () => calls.push('main reload') })).rejects.toThrow('blocked')

  await page.getByRole('button', { name: 'Try again' }).click()

  await vi.waitFor(() => expect(calls).toHaveLength(3))
  expect(calls.filter(call => call.startsWith('overlay'))).toEqual(['overlay click-through true', 'overlay reload'])
  expect(calls).toContain('main reload')
  expect(opened).not.toHaveBeenCalled()
})
