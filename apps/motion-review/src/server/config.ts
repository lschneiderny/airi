import { delimiter, join, resolve } from 'node:path'

import * as v from 'valibot'

/** The repository's own `motion-review` directory, where `lab:motion3d review scene` writes by default. */
const LOCAL_STORE = join(import.meta.dirname, '../../../../.temp/qa/motion-review')
/** The repository's own replay directory, where `pnpm -F @proj-airi/motion-review replay` writes by default. */
export const LOCAL_REPLAYS = join(import.meta.dirname, '../../../../.temp/qa/motion-replays')

const environment = v.object({
  /** A QA store root or one `motion-review` directory. */
  AIRI_QA_STORE: v.optional(v.pipe(v.string(), v.nonEmpty())),
  /** The folders that hold the models, separated like `PATH`. */
  AIRI_MOTION_REVIEW_MODELS: v.optional(v.string(), ''),
  AIRI_MOTION_REVIEW_PORT: v.optional(v.pipe(v.string(), v.regex(/^\d+$/, 'must be a port number'), v.transform(Number), v.maxValue(65535)), '5183'),
  /** The address to listen on. The default serves this machine only; the owner's deployment sets the network's. */
  AIRI_MOTION_REVIEW_HOST: v.optional(v.pipe(v.string(), v.nonEmpty()), '127.0.0.1'),
  AIRI_MOTION_REVIEW_JUDGE: v.optional(v.pipe(v.string(), v.trim(), v.nonEmpty()), 'owner'),
  /** The directory of the replays of captured runs. */
  AIRI_MOTION_REVIEW_REPLAYS: v.optional(v.pipe(v.string(), v.nonEmpty())),
})

export interface ReviewSiteConfig {
  store: string
  modelFolders: string[]
  port: number
  host: string
  judge: string
  replays: string
}

/** The site's configuration from environment variables. Throws a `ValiError` that names the variable at fault. */
export function readConfig(env: Record<string, string | undefined>): ReviewSiteConfig {
  const parsed = v.parse(environment, env)
  return {
    store: resolve(parsed.AIRI_QA_STORE ?? LOCAL_STORE),
    modelFolders: parsed.AIRI_MOTION_REVIEW_MODELS.split(delimiter).filter(folder => folder.trim()).map(folder => resolve(folder)),
    port: parsed.AIRI_MOTION_REVIEW_PORT,
    host: parsed.AIRI_MOTION_REVIEW_HOST,
    judge: parsed.AIRI_MOTION_REVIEW_JUDGE,
    replays: resolve(parsed.AIRI_MOTION_REVIEW_REPLAYS ?? LOCAL_REPLAYS),
  }
}
