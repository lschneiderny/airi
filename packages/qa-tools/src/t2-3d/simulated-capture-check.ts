import type { PoseRecording, PoseRecordingV1 } from './pose-recording'
import type { SimulatedCapture, SimulatedCaptureV1 } from './simulated-capture'

import { createHash } from 'node:crypto'

import { performerSha256 } from './performer-digest'
import { parsePoseRecording } from './pose-recording'
import { canonicalJson, checkCaptureBelongs, parseSimulatedCapture, SimulatedCaptureRefusal } from './simulated-capture'

const sha256Of = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')

const headerSha256 = (header: unknown) => sha256Of(new TextEncoder().encode(canonicalJson(header)))

/** The seal of a capture: its header without the seal, then its float block. */
function sealOf(header: object, data: Uint8Array): string {
  const { sha256: _seal, ...rest } = header as { sha256?: unknown }
  return createHash('sha256').update(canonicalJson(rest)).update(data).digest('hex')
}

/** What a capture records of the pose recording it belongs to: the hashes of its float block and header, and its performer digest. */
export function poseBinding(pose: { readonly header: PoseRecordingV1, readonly data: Uint8Array }): SimulatedCaptureV1['pose'] {
  return { sha256: sha256Of(pose.data), headerSha256: headerSha256(pose.header), performerSha256: performerSha256(parsePoseRecording(pose.header, pose.data)) }
}

/** A finished capture's header with the seal of its header and float block. */
export function sealCapture(capture: { readonly header: Omit<SimulatedCaptureV1, 'sha256'>, readonly data: Uint8Array }): { header: SimulatedCaptureV1, data: Uint8Array } {
  return { header: { ...capture.header, sha256: sealOf(capture.header, capture.data) }, data: capture.data }
}

/** The four files of one replayed run, as read from disk: its pose recording and its simulated capture. */
export interface ReplaySideFiles {
  readonly poseHeader: unknown
  readonly poseData: Uint8Array
  readonly captureHeader: unknown
  readonly captureData: Uint8Array
}

/** One run's pose recording with its capture, checked to belong together. */
export interface ReplaySide {
  readonly pose: PoseRecording
  readonly capture: SimulatedCapture
}

/**
 * Reads one run's pose recording and simulated capture, and refuses a pair that does not belong together: a capture
 * changed since it was sealed, a capture of another recording, model, rig, checkout or clock.
 */
export function checkReplaySide(files: ReplaySideFiles): ReplaySide {
  const pose = parsePoseRecording(files.poseHeader, files.poseData)
  const capture = parseSimulatedCapture(files.captureHeader, files.captureData)
  if (sealOf(files.captureHeader as object, files.captureData) !== capture.header.sha256)
    throw new SimulatedCaptureRefusal('the capture\'s header or float block is not the one it was sealed with')
  if (sha256Of(files.poseData) !== capture.header.pose.sha256)
    throw new SimulatedCaptureRefusal('the capture does not belong to the pose recording beside it: it names another recording\'s float block')
  if (headerSha256(files.poseHeader) !== capture.header.pose.headerSha256)
    throw new SimulatedCaptureRefusal('the capture does not belong to the pose recording beside it: it names another recording\'s header')
  if (performerSha256(pose) !== capture.header.pose.performerSha256)
    throw new SimulatedCaptureRefusal('the capture does not belong to the pose recording beside it: it names another performer digest')
  checkCaptureBelongs(pose, capture)
  return { pose, capture }
}
