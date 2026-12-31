import type { GenericSchema, InferOutput } from 'valibot'

import { array, boolean, check, finite, integer, literal, maxLength, maxValue, minLength, minValue, nullable, number, object, picklist, pipe, regex, safeParse, strictObject, string, union, variant } from 'valibot'

import { parseClosed } from '../utils/closed-schema'
import { displaySchema, externalStageSchema, runningAppEntries, timestampSchema, windowStateSchema } from '../window-history/recording'

/**
 * Live inspection, protocol 1. `docs/ai/context/window-inspection-protocol.md` documents it.
 *
 * AIRI and `airi-diagnostics` can come from different releases, so every list, shape and limit here is frozen. A change
 * needs a new protocol number and a decision about which numbers each side supports. The number is independent of the
 * recording format, whose fact schemas this protocol reuses.
 *
 * The schemas are closed, and both sides check with them: no reply can carry text that AIRI did not predefine.
 */
export const INSPECTION_PROTOCOL = 1

/**
 * One Eventa frame in either direction. Eventa writes the content of an event twice in its frame, so
 * {@link MAX_REPLY_CONTENT_BYTES} is less than half of it.
 */
export const MAX_FRAME_BYTES = 32 * 1024
/** The JSON of one reply. Two of them and about 600 bytes of Eventa's own fields fit in a frame. */
export const MAX_REPLY_CONTENT_BYTES = 15 * 1024
/** As base64, 8 KiB fit into one reply. */
export const MAX_CHUNK_BYTES = 8 * 1024
export const MAX_IMAGE_BYTES = 16 * 1024 * 1024
/** With more displays, `displays` is `unavailable`, so that a page always has room for a window. */
export const MAX_DISPLAYS = 16

/** From the connection to the end of its authentication. */
export const AUTHENTICATION_TIMEOUT_MS = 3_000

const positiveInteger = pipe(number(), integer(), minValue(1), maxValue(Number.MAX_SAFE_INTEGER))
const length = pipe(number(), finite(), minValue(0), maxValue(1_000_000))
const coordinate = pipe(number(), finite(), minValue(-1_000_000), maxValue(1_000_000))

/** Names one authorized session. It is random and no secret. */
const sessionSchema = pipe(string(), regex(/^[0-9a-f]{32}$/))
/** 32 random bytes as base64url. */
const secretSchema = pipe(string(), regex(/^[\w-]{43}$/))

/** The discovery file in the profile. Only the user can read it. */
export const DISCOVERY_FILE = 'window-inspection.json'

const discoverySchema = strictObject({
  protocol: literal(INSPECTION_PROTOCOL),
  session: sessionSchema,
  secret: secretSchema,
  /** Absolute, because a command that runs over SSH can have another `XDG_RUNTIME_DIR` than AIRI. */
  socket: pipe(string(), maxLength(256), regex(/^\//)),
  expiresAt: timestampSchema,
})
export type InspectionDiscovery = InferOutput<typeof discoverySchema>

const authenticateRequest = strictObject({ protocol: literal(INSPECTION_PROTOCOL), session: sessionSchema, secret: secretSchema })

/** Every protocol keeps this member in the discovery file and in the authentication request. */
const versioned = object({ protocol: positiveInteger })

/** The protocol that a discovery file or an authentication request declares. Read it before anything else in them. */
export function inspectionProtocolOf(value: unknown): number | null {
  const parsed = safeParse(versioned, value)
  return parsed.success ? parsed.output.protocol : null
}

const failure = <const Codes extends readonly string[]>(codes: Codes) => strictObject({ ok: literal(false), code: picklist(codes) })

/** What any call can answer. A connection ends after `invalid-request`, and stays open after the others. */
const CALL_FAILURES = ['invalid-request', 'busy', 'internal-error'] as const
/** Why a named window has no answer. `window-changed` means that its page was replaced or crashed during the call. */
const WINDOW_FAILURES = ['window-not-found', 'window-closed', 'window-changed'] as const

/** A failure that every call can have. */
export interface InspectionCallFailure { ok: false, code: typeof CALL_FAILURES[number] }

const authenticateReply = union([
  strictObject({ ok: literal(true), protocol: literal(INSPECTION_PROTOCOL), session: sessionSchema }),
  /** Every protocol keeps this shape. */
  strictObject({ ok: literal(false), code: literal('unsupported-protocol'), encountered: positiveInteger, supported: pipe(array(positiveInteger), maxLength(16)) }),
  failure(['invalid-request', 'unauthorized']),
])

const statusReply = union([
  strictObject({
    ok: literal(true),
    session: sessionSchema,
    expiresAt: timestampSchema,
    /** Whether this release can answer `requestCapture`. It grants nothing. */
    capture: boolean(),
    ...runningAppEntries,
  }),
  failure(CALL_FAILURES),
])

/** The review of a screenshot is no subject of an inspection. */
const inspectedWindow = pipe(windowStateSchema, check(({ role }) => role !== 'capture-preview'))

const windowsReply = union([
  strictObject({
    ok: literal(true),
    /** In the order of their IDs, which AIRI counts up as windows open. */
    windows: pipe(array(inspectedWindow), maxLength(1024)),
    displays: union([pipe(array(displaySchema), maxLength(MAX_DISPLAYS)), literal('unavailable')]),
    externalStage: externalStageSchema,
    /** The `after` of the next page, or `null` on the last one. */
    next: nullable(positiveInteger),
  }),
  failure(CALL_FAILURES),
])

/** The parts of a page that AIRI measures. */
export const LAYOUT_REGIONS = ['panel', 'toolbar', 'composer', 'send', 'recording'] as const

const axes = strictObject({ x: boolean(), y: boolean() })

export const layoutRegionSchema = variant('state', [
  /** The page does not have it now. */
  strictObject({ region: picklist(LAYOUT_REGIONS), state: literal('absent') }),
  /** The page has it and could not measure it. */
  strictObject({ region: picklist(LAYOUT_REGIONS), state: literal('unmeasured') }),
  strictObject({
    region: picklist(LAYOUT_REGIONS),
    state: literal('measured'),
    /** CSS pixels from the top left corner of the page's viewport. */
    bounds: strictObject({ x: coordinate, y: coordinate, width: length, height: length }),
    /** `clipped` shows in part. `outside` lies wholly beyond what the page shows. `hidden` is not drawn at all. */
    visibility: picklist(['visible', 'clipped', 'outside', 'hidden']),
    /** Whether the content is larger than the box. */
    overflow: axes,
    /** Whether the user can scroll it. */
    scrollable: axes,
    /** Whether something else of the page takes the pointer over it. */
    stacking: picklist(['on-top', 'partly-covered', 'covered', 'unmeasured']),
    /** Whether the user can use the control. `blocked` is one that is enabled and out of reach. */
    interaction: picklist(['available', 'disabled', 'blocked', 'not-interactive', 'unmeasured']),
  }),
])

export const viewportSchema = strictObject({ width: length, height: length })

const layoutReply = union([
  strictObject({
    ok: literal(true),
    window: positiveInteger,
    viewport: viewportSchema,
    regions: pipe(array(layoutRegionSchema), maxLength(LAYOUT_REGIONS.length)),
  }),
  /**
   * - `layout-unavailable`: AIRI measures no part of this page.
   * - `layout-busy`: another client has the page measured.
   * - `layout-timeout`: the page did not answer in time.
   */
  failure([...CALL_FAILURES, ...WINDOW_FAILURES, 'layout-unavailable', 'layout-busy', 'layout-timeout']),
])

/** Names one approved image. */
const captureSchema = pipe(string(), regex(/^[0-9a-f]{32}$/))

const captureReply = union([
  strictObject({
    ok: literal(true),
    capture: captureSchema,
    window: positiveInteger,
    /** The size of the PNG in image pixels. */
    width: pipe(positiveInteger, maxValue(65_535)),
    height: pipe(positiveInteger, maxValue(65_535)),
    bytes: pipe(positiveInteger, maxValue(MAX_IMAGE_BYTES)),
  }),
  /**
   * - `capture-unsupported`: this release cannot capture.
   * - `capture-not-selected`: the user did not select this window in this session.
   * - `capture-unavailable`: the window is hidden, minimized, or of a kind that AIRI never captures.
   * - `capture-busy`: the session has a capture, a review or a transfer under way.
   * - `capture-rejected`: the user refused the image or closed its preview.
   * - `capture-timeout`: the user did not decide in time.
   */
  failure([...CALL_FAILURES, ...WINDOW_FAILURES, 'capture-unsupported', 'capture-not-selected', 'capture-unavailable', 'capture-busy', 'capture-rejected', 'capture-timeout', 'capture-too-large', 'capture-failed']),
])

/** The bytes that padded base64 encodes. Its length alone is the same for up to three sizes. */
const decodedBytes = (data: string): number => data.length / 4 * 3 - (data.split('=').length - 1)

const chunkReply = union([
  strictObject({
    ok: literal(true),
    offset: pipe(number(), integer(), minValue(0), maxValue(MAX_IMAGE_BYTES)),
    data: pipe(string(), minLength(4), regex(/^(?:[A-Z\d+/]{4})*(?:[A-Z\d+/]{2}==|[A-Z\d+/]{3}=)?$/i), check(data => decodedBytes(data) <= MAX_CHUNK_BYTES)),
    /** The `offset` of the next chunk, or `null` after the last byte. */
    next: nullable(pipe(positiveInteger, maxValue(MAX_IMAGE_BYTES))),
  }),
  /**
   * - `capture-ended`: AIRI holds no such image for this connection, or not any more.
   * - `capture-out-of-order`: `offset` is not where the last chunk ended.
   */
  failure([...CALL_FAILURES, 'capture-unsupported', 'capture-ended', 'capture-out-of-order']),
])

/**
 * The calls of an authenticated connection. All of them read. AIRI has no call that changes a setting or a window, sends
 * input, or takes a selector or a script.
 */
const INSPECTION_CALLS = {
  status: { request: strictObject({}), reply: statusReply },
  /** `after` is `null` for the first page. */
  windows: { request: strictObject({ after: nullable(positiveInteger) }), reply: windowsReply },
  layout: { request: strictObject({ window: positiveInteger }), reply: layoutReply },
  requestCapture: { request: strictObject({ window: positiveInteger }), reply: captureReply },
  readCaptureChunk: { request: strictObject({ capture: captureSchema, offset: pipe(number(), integer(), minValue(0), maxValue(MAX_IMAGE_BYTES)) }), reply: chunkReply },
}
export type InspectionCall = keyof typeof INSPECTION_CALLS
export type InspectionRequest<Call extends InspectionCall> = InferOutput<typeof INSPECTION_CALLS[Call]['request']>
export type InspectionReply<Call extends InspectionCall> = InferOutput<typeof INSPECTION_CALLS[Call]['reply']> | InspectionCallFailure
export type AuthenticateRequest = InferOutput<typeof authenticateRequest>
export type AuthenticateReply = InferOutput<typeof authenticateReply>

/** TypeScript cannot follow the type of a schema through a generic call name, so this names it. */
const CALL_SCHEMAS: { [Call in InspectionCall]: { request: GenericSchema<unknown, InspectionRequest<Call>>, reply: GenericSchema<unknown, InspectionReply<Call>> } } = INSPECTION_CALLS

// Each parser returns `null` when anything in the value is outside protocol 1.
export const parseInspectionDiscovery = (value: unknown): InspectionDiscovery | null => parseClosed(discoverySchema, value)
export const parseAuthenticateRequest = (value: unknown): AuthenticateRequest | null => parseClosed(authenticateRequest, value)
export const parseAuthenticateReply = (value: unknown): AuthenticateReply | null => parseClosed(authenticateReply, value)
export const parseInspectedWindow = (value: unknown) => parseClosed(inspectedWindow, value)
export const parseInspectionRequest = <Call extends InspectionCall>(call: Call, value: unknown): InspectionRequest<Call> | null => parseClosed(CALL_SCHEMAS[call].request, value)
export const parseInspectionReply = <Call extends InspectionCall>(call: Call, value: unknown): InspectionReply<Call> | null => parseClosed(CALL_SCHEMAS[call].reply, value)
