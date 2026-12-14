import type { ReplaySideKey } from '../replay-view'
import type { PackageCase } from './worst-package'

import process from 'node:process'

import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, join, relative, resolve } from 'node:path'

import { errorMessageFrom } from '@moeru/std'
import { findOnPath, isExecutableFile } from '@proj-airi/lab-tools/t2-3d/frames/clip'
import { FolderReviewStore } from '@proj-airi/lab-tools/t2-3d/review/folder-store'
import { loadQaEnv } from '@proj-airi/qa-tools/env/load'
import { recordedKnobs, runRecipeArguments } from '@proj-airi/qa-tools/t2-3d/runner/recipe'
import { motion3dScenarios } from '@proj-airi/qa-tools/t2-3d/scenarios'
import { parseSimulatedCapture } from '@proj-airi/qa-tools/t2-3d/simulated-capture'

import { REPLAY_REPORT_FILE } from '../measured-contact'
import { REPLAY_SIDES } from '../replay-view'
import { WORST_KINDS, worstMoments } from '../worst-moments'
import { readConfig } from './config'
import { ModelIndex } from './model-index'
import { ReplayFolder } from './replays'
import { BUILT_PAGE, ReviewSite } from './site'
import { renderClips } from './worst-clips'
import { buildCase, faultArguments, summaryMarkdown, WORST_PACKAGE_KIND, WORST_PACKAGE_VERSION } from './worst-package'

const USAGE = 'Usage: pnpm -F @proj-airi/motion-review worst <replay id>... --out <package directory> [--baseline a|b] [--perf <file>]... [--clips <moments per kind and side>] [--video-hz <n>]'

interface Options {
  replays: string[]
  out: string
  baseline: ReplaySideKey
  perf: string[]
  clips: number
  videoHz: number
}

function parse(args: readonly string[], cwd: string): Options {
  const options: Options = { replays: [], out: '', baseline: 'a', perf: [], clips: 0, videoHz: 30 }
  for (let i = 0; i < args.length; i++) {
    const value = args[i + 1]
    const take = () => {
      if (value === undefined || value.startsWith('--'))
        throw new Error(`${args[i]} needs a value`)
      i++
      return value
    }
    if (args[i] === '--out') {
      options.out = resolve(cwd, take())
    }
    else if (args[i] === '--baseline') {
      const side = take()
      if (side !== 'a' && side !== 'b')
        throw new Error('--baseline takes a or b')
      options.baseline = side
    }
    else if (args[i] === '--perf') {
      options.perf.push(resolve(cwd, take()))
    }
    else if (args[i] === '--clips') {
      options.clips = Number(take())
    }
    else if (args[i] === '--video-hz') {
      options.videoHz = Number(take())
    }
    else if (args[i].startsWith('--')) {
      throw new Error(`unknown option ${args[i]}`)
    }
    else {
      options.replays.push(args[i])
    }
  }
  if (!options.replays.length || !options.out)
    throw new Error('give at least one replay id and --out')
  if (!Number.isInteger(options.clips) || options.clips < 0)
    throw new Error('--clips takes a whole number of moments per kind and side')
  if (!(options.videoHz > 0) || !(options.videoHz <= 60))
    throw new Error('--video-hz must be above 0 and at most 60')
  return options
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

/** Every file under `dir`, relative to it. */
async function filesUnder(dir: string, prefix = ''): Promise<string[]> {
  const entries = await readdir(join(dir, prefix), { withFileTypes: true })
  return (await Promise.all(entries.map(entry => entry.isDirectory() ? filesUnder(dir, join(prefix, entry.name)) : [join(prefix, entry.name)]))).flat()
}

/**
 * `pnpm -F @proj-airi/motion-review worst`: writes a local evidence package of the worst moments of replays that pair a
 * baseline run with a candidate run, each side with its secondary report. With `--clips`, it renders the top moments of
 * each kind and side, and the ordinary window, on the textured model through the built review site.
 */
async function main(): Promise<number> {
  const root = join(import.meta.dirname, '../../../..')
  loadQaEnv(root)
  const cwd = process.env.INIT_CWD ?? process.cwd()
  let options: Options
  try {
    options = parse(process.argv.slice(2), cwd)
  }
  catch (error) {
    console.error(`motion review worst: ${errorMessageFrom(error)}\n${USAGE}`)
    return 2
  }
  if (existsSync(options.out) && (await readdir(options.out)).length)
    throw new Error(`${options.out} is not empty: give a new package directory`)
  const config = readConfig(process.env)
  const folder = new ReplayFolder(config.replays)
  const listed = await folder.list()
  const cases: PackageCase[] = []
  for (const id of options.replays) {
    const view = listed.find(entry => entry.id === id)
    if (!view)
      throw new Error(`${config.replays} holds no replay ${id}`)
    if (view.problem !== null)
      throw new Error(`the replay ${id} cannot be played: ${view.problem}`)
    const reports = Object.fromEntries(await Promise.all(REPLAY_SIDES.map(async (side) => {
      const bytes = await folder.file(id, side, REPLAY_REPORT_FILE)
      return [side, bytes ? JSON.parse(Buffer.from(bytes).toString('utf8')) as unknown : null] as const
    }))) as Record<ReplaySideKey, unknown | null>
    const faults = { a: faultArguments(reports.a), b: faultArguments(reports.b) }
    const recipes = Object.fromEntries(await Promise.all(REPLAY_SIDES.map(async (side) => {
      const [header, data] = await Promise.all([folder.file(id, side, 'simulated.json'), folder.file(id, side, 'simulated.bin')])
      if (!header || !data)
        throw new Error(`the replay ${id} lost side ${side.toUpperCase()}'s capture while it was read`)
      const { source } = parseSimulatedCapture(JSON.parse(Buffer.from(header).toString('utf8')), data).header
      const scenario = motion3dScenarios.find(entry => entry.id === source.scenario.id)
      // The commands run at the recorded commit, so a scenario this checkout lacks leaves only the command out.
      if (!scenario)
        return [side, `this checkout's runner does not know scenario ${source.scenario.id}`] as const
      if (source.scenario.seed === null)
        return [side, `the run of scenario ${source.scenario.id} has no seed`] as const
      return [side, runRecipeArguments({ scenario, seed: source.scenario.seed, seconds: source.seconds, warmupSeconds: source.warmupSeconds, ...recordedKnobs(source.recipe) })] as const
    }))) as Record<ReplaySideKey, string[] | string>
    cases.push(buildCase({ view, reports, faults, recipes }, options.baseline, worstMoments))
  }
  await mkdir(options.out, { recursive: true })

  const perf = []
  for (const [index, file] of options.perf.entries()) {
    const bytes = await readFile(file)
    const folder = join('perf', String(index + 1))
    const name = join(folder, basename(file))
    await mkdir(join(options.out, folder), { recursive: true })
    await writeFile(join(options.out, name), bytes)
    perf.push({ file: name, sha256: sha256(bytes) })
  }

  /** Per replay: the WebGL renderer its clips were drawn with, and the clip of its ordinary window. */
  const renderers = new Map<string, string>()
  const ordinaryClips = new Map<string, string>()
  if (options.clips > 0) {
    const ffmpeg = findOnPath('ffmpeg', process.env.PATH, isExecutableFile)
    if (!ffmpeg)
      throw new Error('--clips encodes through a system ffmpeg and none is on PATH')
    if (!existsSync(join(BUILT_PAGE, 'index.html')))
      throw new Error('--clips renders through the built page: run `pnpm -F @proj-airi/motion-review build` first')
    const site = new ReviewSite({ store: new FolderReviewStore([config.store]), models: new ModelIndex(config.modelFolders), judge: config.judge, page: BUILT_PAGE, replays: folder })
    const url = await site.listen(0, '127.0.0.1')
    try {
      for (const entry of cases) {
        // The top moments of each kind from each reading: the surface and the arm centreline rank their crossings apart.
        const sources = [...new Set(entry.moments.map(moment => moment.source.split('.')[0]))]
        const chosen = (['baseline', 'candidate'] as const).flatMap(side => WORST_KINDS.flatMap(kind => sources.flatMap(source =>
          entry.moments.filter(moment => moment.side === side && moment.kind === kind && moment.source.startsWith(`${source}.`) && !moment.injected).slice(0, options.clips))))
        // A moment both sides share in one window is rendered once: the clip shows both sides.
        const requests = chosen.map((moment, index) => ({ moment, request: { replay: entry.replay, ...moment.window, out: join(options.out, 'clips', entry.replay, `${String(index).padStart(2, '0')}-${moment.side}-${moment.kind}`) } }))
        const ordinary = entry.ordinary && { replay: entry.replay, from: entry.ordinary.from, to: entry.ordinary.to, peak: entry.ordinary.from, out: join(options.out, 'clips', entry.replay, 'ordinary') }
        console.info(`motion review worst: rendering ${requests.length + (ordinary ? 1 : 0)} clips of ${entry.replay}`)
        const rendered = await renderClips(url, [...requests.map(({ request }) => request), ...ordinary ? [ordinary] : []], { hz: entry.hz, videoHz: options.videoHz, ffmpeg, log: line => console.info(line) })
        renderers.set(entry.replay, rendered.renderer)
        if (ordinary)
          ordinaryClips.set(entry.replay, relative(options.out, rendered.clips.at(-1)!.realTime))
        requests.forEach(({ moment }, index) => {
          const clip = rendered.clips[index]
          moment.clips = { realTime: relative(options.out, clip.realTime), frames: relative(options.out, clip.frames), peak: relative(options.out, clip.peak), shownFrames: clip.shownFrames }
        })
      }
    }
    finally {
      await site.close()
    }
  }

  const clips = new Map([...renderers].map(([replay, renderer]) => [replay, { renderer, ordinary: ordinaryClips.get(replay) ?? null }]))
  const summary = summaryMarkdown(cases, { perf: perf.map((entry, index) => `file ${index + 1} (SHA-256 ${entry.sha256.slice(0, 12)})`), site: 'pnpm -F @proj-airi/motion-review serve', clips })
  await writeFile(join(options.out, 'summary.md'), summary)
  const files = await Promise.all((await filesUnder(options.out)).sort().map(async (file) => {
    const bytes = await readFile(join(options.out, file))
    // The summary names no local path and the clips show only the model; the rest point into this machine's store.
    const share = file === 'summary.md' || file.startsWith('clips/') ? 'attachable after review' : 'local'
    return { file, bytes: (await stat(join(options.out, file))).size, sha256: sha256(bytes), share }
  }))
  await writeFile(join(options.out, 'manifest.json'), `${JSON.stringify({
    kind: WORST_PACKAGE_KIND,
    version: WORST_PACKAGE_VERSION,
    replays: { root: config.replays, ids: options.replays },
    baselineSide: options.baseline,
    perf,
    clips: Object.fromEntries(clips),
    cases,
    files,
    share: 'manifest.json and perf are local: they name paths of this machine. Attach summary.md and clips only after checking them for private data. Never commit a model, a capture or a clip.',
  }, null, 2)}\n`)
  console.info(JSON.stringify({ ok: true, out: options.out, cases: cases.map(entry => ({ replay: entry.replay, status: entry.status, moments: entry.moments.length })) }))
  return cases.every(entry => entry.status === 'complete') ? 0 : 1
}

main().then((code) => {
  process.exitCode = code
}, (error: unknown) => {
  console.error(`motion review worst: ${errorMessageFrom(error) ?? 'failed'}`)
  process.exitCode = 2
})
