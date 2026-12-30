import type { GenericSchema } from 'valibot'

import { isEqual } from 'es-toolkit'
import { safeParse } from 'valibot'

/**
 * Returns `value` when `schema`, built from strict objects, accepts all of it, and `null` otherwise.
 *
 * Valibot looks a key up with `in`, so it takes `constructor` or `__proto__` for a known key and drops it. A closed
 * format rejects the value instead.
 */
export function parseClosed<Output>(schema: GenericSchema<unknown, Output>, value: unknown): Output | null {
  const parsed = safeParse(schema, value)
  return parsed.success && isEqual(parsed.output, value) ? parsed.output : null
}
