import type { CoreReading } from '../core-meter'
import type { FrameReading } from '../frame-meter'

import * as v from 'valibot'

/** Custom events on Vite's dev connection between the bench plugin and a bench page. */
export const benchEvents = {
  /** Page to server: a page connected and describes its device. */
  hello: 'airi-bench:hello',
  /** Page to server: one reading window ended. */
  reading: 'airi-bench:reading',
  /** Page to server: the page caught an error. */
  log: 'airi-bench:log',
  /** Server to page: run a measurement. */
  command: 'airi-bench:command',
  /** Page to server: a run ended. */
  result: 'airi-bench:result',
} as const

/** Query parameter of the page address that carries the bench token. */
export const BENCH_TOKEN_PARAM = 'bench'
/** Query parameter that names the page in the client list. */
export const BENCH_NAME_PARAM = 'name'
/** Model name that selects the stock model. */
export const STOCK_MODEL = 'stock'

/** How long a run waits for a model to download and start updating. */
export const LOAD_TIMEOUT_MS = 60_000
/** Time left out after a model loads: its physics settles from the rest pose. */
export const SETTLE_MS = 3000

export const BenchHelloSchema = v.object({
  /** The bench token of the page address. The server lists only a page that holds it. */
  token: v.string(),
  name: v.string(),
  userAgent: v.string(),
  /** Viewport, pixel ratio, and largest texture. */
  device: v.string(),
  /** Whether the page is a secure context. The model cache, the microphone, and the wake lock need one. */
  secure: v.boolean(),
})
export type BenchHello = v.InferOutput<typeof BenchHelloSchema>

export const BenchSettingsSchema = v.object({
  driver: v.optional(v.picklist(['natural', 'universal'])),
  scale: v.optional(v.pipe(v.number(), v.minValue(0.5), v.maxValue(3))),
  shadow: v.optional(v.boolean()),
})
export type BenchSettings = v.InferOutput<typeof BenchSettingsSchema>

export const BenchRunSchema = v.object({
  /** A ZIP file name in the models folder, or `stock`. Without it, the run measures what the page shows. */
  model: v.optional(v.string()),
  settings: v.optional(BenchSettingsSchema),
  /** Measured time after the model settles. */
  seconds: v.pipe(v.number(), v.minValue(2), v.maxValue(600)),
  /** Returns the drawn frame as a PNG. */
  screenshot: v.optional(v.boolean()),
})
export type BenchRun = v.InferOutput<typeof BenchRunSchema>

export interface BenchCommand extends BenchRun {
  runId: string
}

const FrameReadingSchema = v.object({
  windowMs: v.number(),
  fps: v.number(),
  worstFrameMs: v.number(),
  longFrames: v.number(),
}) satisfies v.GenericSchema<FrameReading>

const CoreReadingSchema = v.object({
  updates: v.number(),
  updateMs: v.number(),
  drawables: v.number(),
  vertices: v.number(),
  parameters: v.number(),
}) satisfies v.GenericSchema<CoreReading>

export const BenchReadingSchema = v.object({
  /** Milliseconds since the page loaded. */
  atMs: v.number(),
  frame: FrameReadingSchema,
  core: v.optional(CoreReadingSchema),
})
export type BenchReading = v.InferOutput<typeof BenchReadingSchema>

export const BenchLogSchema = v.object({
  atMs: v.number(),
  message: v.string(),
})
export type BenchLog = v.InferOutput<typeof BenchLogSchema>

export const BenchResultSchema = v.object({
  runId: v.string(),
  /** `null` when the run measured; otherwise why it did not. */
  error: v.nullable(v.string()),
  /** The settings the run measured with. */
  settings: v.object({
    driver: v.picklist(['natural', 'universal']),
    scale: v.number(),
    shadow: v.boolean(),
  }),
  readings: v.array(BenchReadingSchema),
  /** Errors the page caught during the run. */
  errors: v.array(v.string()),
  /** The drawn frame as a PNG data URL, when the command asked for one. */
  screenshot: v.optional(v.string()),
})
export type BenchResult = v.InferOutput<typeof BenchResultSchema>
