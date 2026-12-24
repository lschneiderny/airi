import type { ServerResponse } from 'node:http'

import type { Plugin } from 'vite'

import { accessSync, constants, existsSync, realpathSync, statSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path'
import { env } from 'node:process'
import { pipeline } from 'node:stream/promises'

/** Whether `AIRI_QA_APP_TRACE` switches the app trace on; the QA model is resolved and served only then. */
const appTrace = !!env.AIRI_QA_APP_TRACE
/**
 * The local QA model that `AIRI_QA_MMD_MODEL` names, when the app trace is switched on; undefined when the switch or the
 * variable is unset or empty, so a stale model path stops only a run that asked for the trace.
 */
const model = appTrace && env.AIRI_QA_MMD_MODEL ? readableModel(env.AIRI_QA_MMD_MODEL) : undefined
/** The name the QA model is served under, such as `model.pmx`; empty without a QA model. */
const modelFile = model ? `model${extname(model)}` : ''
/** The prefix of the keys `.env.qa` sets; their values are local paths, which the browser never receives. */
const QA_PREFIX = 'AIRI_QA_'

/**
 * The files the MMD loader requests beside the model: `@moeru/three-mmd` loads each texture, sphere map and toon ramp
 * path of the PMX or PMD texture table, `.tga` through `TGALoader` and every other one through `TextureLoader`, which
 * loads through an image element. So the list is `.tga` and the image formats a PMX texture table is known to name,
 * `.spa` and `.sph` sphere maps among them. The default toon ramps are embedded data URLs and are never requested.
 */
const ASSET_EXTENSIONS = new Set(['.bmp', '.gif', '.jpeg', '.jpg', '.png', '.spa', '.sph', '.tga', '.webp'])

/** The real path of `path`, or a config error naming the variable, never its value, when it is no readable PMX or PMD. */
function readableModel(path: string): string {
  try {
    if (['.pmd', '.pmx'].includes(extname(path).toLowerCase()) && statSync(path).isFile()) {
      accessSync(path, constants.R_OK)
      return realpathSync(path)
    }
  }
  catch {}
  throw new Error('AIRI_QA_MMD_MODEL must name a readable .pmx or .pmd file; unset AIRI_QA_APP_TRACE to skip the app trace')
}

/** Whether `path` ends in one of the {@link ASSET_EXTENSIONS}. */
function isAsset(path: string): boolean {
  return ASSET_EXTENSIONS.has(extname(path).toLowerCase())
}

/** Whether a request comes from this machine. */
function isLoopback(address: string | undefined): boolean {
  return address === '::1' || !!address?.startsWith('127.') || !!address?.startsWith('::ffff:127.')
}

/** The file `path` names inside `folder`, after links are resolved, or undefined when it lies outside or is no file. */
function fileInside(folder: string, path: string): string | undefined {
  const candidate = resolve(folder, path)
  if (!existsSync(candidate))
    return undefined
  const real = realpathSync(candidate)
  const inside = relative(folder, real)
  if (inside === '' || isAbsolute(inside) || inside.split(sep)[0] === '..' || !statSync(real).isFile())
    return undefined
  return real
}

/** Sends `path`, or a 500 without the path when it cannot be opened. */
async function sendFile(path: string, res: ServerResponse): Promise<void> {
  let file
  try {
    file = await open(path)
  }
  catch {
    res.statusCode = 500
    res.end('qa model file unreadable')
    return
  }
  res.setHeader('content-type', 'application/octet-stream')
  // pipeline closes the file when the client goes away and the response when a read fails mid-stream.
  await pipeline(file.createReadStream(), res).catch(() => {})
}

/**
 * Serves the local QA model to browser tests at `/@qa-model/` while the app trace is switched on, so the app trace test
 * loads the model and its textures from where they lie: `/@qa-model/<modelFile>` is the model, and another path a file
 * inside its folder with one of the {@link ASSET_EXTENSIONS}. It answers loopback clients only; every other request
 * falls through. Without the switch or a QA model it serves nothing. Nothing is copied into the repository.
 *
 * It also drops the `AIRI_QA_*` keys from the test environment, which Vitest otherwise hands the browser in its runner
 * config, so the page never holds a model's path. Browser tests read the values `qaModelDefine` gives them.
 */
export function qaModelFolder(): Plugin {
  return {
    name: 'airi:qa-model-folder',
    config(config) {
      const testEnv = config.test?.env
      for (const key of Object.keys(testEnv ?? {})) {
        if (key.startsWith(QA_PREFIX))
          delete testEnv![key]
      }
    },
    configureServer(server) {
      if (!model)
        return
      const folder = dirname(model)
      server.middlewares.use('/@qa-model/', (req, res, next) => {
        if (!isLoopback(req.socket.remoteAddress))
          return next()
        let path: string
        try {
          path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname).replace(/^\/+/, '')
        }
        catch {
          return next()
        }
        // Checked at each request on the resolved file: the model must still resolve to the startup model, and an asset
        // to a file with an asset extension, so a link put in either place does not widen what is served.
        const asset = path !== modelFile && isAsset(path) ? fileInside(folder, path) : undefined
        const served = path === modelFile
          ? fileInside(folder, basename(model)) === model ? model : undefined
          : asset && isAsset(asset) ? asset : undefined
        if (!served)
          return next()
        void sendFile(served, res)
      })
    },
  }
}

/** A single-quoted JavaScript string literal of a value without quotes or backslashes. */
function quoted(value: string) {
  return `'${value}'`
}

/**
 * The browser has no `process`. Gated tests read `process.env.AIRI_QA_*`, the form `pnpm qa:test:model` finds, and the
 * browser gets only these values: the served file name of the QA model, never its location, and empty unless the app
 * trace is switched on; and whether the app trace and its frame capture are switched on (`'1'` or `''`).
 */
export function qaModelDefine() {
  // NOTICE:
  // Single-quoted literals, not JSON: Vitest copies JSON `process.env.*` defines into Node's `process.env`, which would
  // replace the model's path with its file name before the server reads it.
  // Source: define handling in `resolveConfig`, vitest 4.1.12 `dist/chunks/cli-api.*.js`.
  // Removal condition: Vitest stops copying `process.env.*` defines.
  return {
    'process.env.AIRI_QA_MMD_MODEL': quoted(modelFile),
    'process.env.AIRI_QA_APP_TRACE': quoted(appTrace ? '1' : ''),
    'process.env.AIRI_QA_APP_TRACE_FRAMES': quoted(env.AIRI_QA_APP_TRACE_FRAMES ? '1' : ''),
  }
}
