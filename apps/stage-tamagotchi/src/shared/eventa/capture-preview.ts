import type { CapturableRole } from '../window-inspection/capturable-roles'

import { defineInvokeEventa } from '@moeru/eventa'

/** One screenshot that waits for the decision of the user. */
export interface CaptureReview {
  /** The exact PNG that a program would get. */
  image: Uint8Array
  /** The size of the PNG in image pixels. */
  width: number
  height: number
  /** The window that the image shows. */
  window: number
  role: CapturableRole
  /** Main rejects the image then. */
  expiresAtMs: number
}

/** Main answers these only for the main frame of the review window, and only while its review waits. */
export const capturePreviewGet = defineInvokeEventa<CaptureReview>('eventa:invoke:electron:capture-preview:get')
export const capturePreviewReject = defineInvokeEventa<void>('eventa:invoke:electron:capture-preview:reject')
/** Sends this one image to the program that asked. Main refuses it from a review that does not show, or that did not get its image. */
export const capturePreviewApprove = defineInvokeEventa<void>('eventa:invoke:electron:capture-preview:approve')
