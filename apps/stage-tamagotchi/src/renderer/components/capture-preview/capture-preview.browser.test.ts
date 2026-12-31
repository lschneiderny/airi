import type { CaptureReview } from '../../../shared/eventa'

import en from '@proj-airi/i18n/locales/en'

import { createContext, defineInvoke, defineInvokeHandler } from '@moeru/eventa'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { createApp, shallowRef } from 'vue'
import { createI18n } from 'vue-i18n'

import CapturePreview from './capture-preview.vue'

import { capturePreviewApprove, capturePreviewGet, capturePreviewReject, electronGetWindowControlsState } from '../../../shared/eventa'

import '@unocss/reset/tailwind.css'
import 'virtual:uno.css'

/** Keeps the type that Eventa infers for an empty context. */
const openContext = () => createContext()
const main = vi.hoisted(() => ({}) as { context: ReturnType<typeof openContext> })

// The page runs without Electron here, and the same Eventa calls reach a main process of the test.
vi.mock('@proj-airi/electron-vueuse', async importOriginal => ({
  ...await importOriginal<typeof import('@proj-airi/electron-vueuse')>(),
  useElectronEventaContext: () => shallowRef(main.context),
  useElectronEventaInvoke: (event: Parameters<typeof defineInvoke>[1]) => defineInvoke(main.context, event),
}))

const i18n = createI18n({ legacy: false, locale: 'en', messages: { en } })
const text = (key: string) => i18n.global.t(`tamagotchi.settings.devtools.pages.window-inspection.capture.review.${key}`)

/** Main with one review, whose image comes when the test sends it. */
function openReview() {
  const image = Promise.withResolvers<Uint8Array>()
  const decisions: string[] = []
  defineInvokeHandler(main.context, electronGetWindowControlsState, () => ({ systemControls: false, fullscreen: false, maximized: false, minimizable: false, maximizable: false, closable: true }))
  defineInvokeHandler(main.context, capturePreviewGet, async (): Promise<CaptureReview> => ({ image: await image.promise, width: 40, height: 30, window: 3, role: 'chat', expiresAtMs: Date.now() + 60_000 }))
  defineInvokeHandler(main.context, capturePreviewApprove, () => void decisions.push('approve'))
  defineInvokeHandler(main.context, capturePreviewReject, () => void decisions.push('reject'))
  // As `capture-preview.main.ts` mounts it. `render` moves the page after its mount, which takes the focus away.
  const app = createApp(CapturePreview).use(i18n)
  const host = document.body.appendChild(document.createElement('div'))
  app.mount(host)
  onTestFinished(() => {
    app.unmount()
    host.remove()
  })
  return {
    decisions,
    send: image.resolve,
    approve: page.getByRole('button', { name: text('approve') }),
    reject: page.getByRole('button', { name: text('reject') }),
  }
}

async function drawPng(): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(40, 30)
  canvas.getContext('2d')!.fillRect(0, 0, 20, 30)
  return new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
}

beforeEach(() => {
  main.context = openContext()
})

it('approves the image that shows, and only for a press on the button itself', async () => {
  const { decisions, send, approve, reject } = openReview()
  await expect.element(approve).toBeDisabled()
  send(await drawPng())
  await expect.element(approve).toBeEnabled()

  // A key press that was meant for another window lands on the image, and decides nothing.
  await expect.element(page.getByRole('group', { name: text('image') })).toHaveFocus()
  await userEvent.keyboard('{Enter} ')
  await userEvent.tab()
  await userEvent.tab()
  await expect.element(reject).toHaveFocus()
  expect(decisions).toEqual([])

  await approve.click()
  await expect.poll(() => decisions).toEqual(['approve'])
})

it('lets the user only reject an image that cannot show', async () => {
  const { decisions, send, approve, reject } = openReview()
  send(new TextEncoder().encode('no image'))
  await expect.element(page.getByText(text('broken'))).toBeVisible()
  await expect.element(approve).toBeDisabled()
  await reject.click()
  await expect.poll(() => decisions).toEqual(['reject'])
})
