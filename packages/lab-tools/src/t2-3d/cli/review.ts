import type { Buffer } from 'node:buffer'

import type { DecodedMotionTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { RealismReading } from '../realism/model'
import type { ReviewPair, ReviewSide, StoredPair } from '../review/pair'

import process from 'node:process'

import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomInt } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { errorMessageFrom } from '@moeru/std'
import { readTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import * as v from 'valibot'

import { PairwiseServer } from '../../judging/server'
import { chooseClipCodec, findOnPath, isExecutableFile } from '../frames/clip'
import { VMD_FPS } from '../frames/vmd'
import { findPairs, JUDGMENTS_FILE, outcomeOf, PAIR_FILE, REVIEW_DIRECTORY, REVIEW_TAG_IDS, REVIEW_TAGS, REVIEW_VERDICTS, ReviewJudgmentSchema, ReviewPairSchema } from '../review/pair'
import { readRealismModel, readRunRealism } from './realism'
import { REVIEW_EXAMPLES_USAGE, reviewExamplesMotion3d } from './review-examples'
import { REVIEW_FINDINGS_USAGE, reviewFindingsMotion3d } from './review-findings'
import { REVIEW_ANSWERS_USAGE, REVIEW_FIX_USAGE, reviewAnswersMotion3d, reviewFixMotion3d } from './review-fix'
import { REVIEW_SCENE_USAGE, reviewSceneMotion3d } from './review-scene'
import { VmdUsageError, writeRunVmd } from './vmd'

const USAGE = [
  'Usage: lab:motion3d review render --base <run> --tip <run> --model <pmx> --subject <what changed> [--window <from>:<to>] [--out <directory>]',
  '       lab:motion3d review serve [<pair, motion-review or QA store directory>...] [--judge <label>] [--port <n>]',
  `       ${REVIEW_SCENE_USAGE}`,
  `       ${REVIEW_FINDINGS_USAGE}`,
  `       ${REVIEW_FIX_USAGE}`,
  `       ${REVIEW_ANSWERS_USAGE}`,
  `       ${REVIEW_EXAMPLES_USAGE}`,
].join('\n')

/** Motion seconds a pair shows when `--window` is not given, from the later of the two runs' scored starts. */
const DEFAULT_WINDOW_SECONDS = 20
const RENDER_SCRIPT = new URL('../../../scripts/render-review-clip.py', import.meta.url)
const RENDER_NOTES = 'Blender EEVEE with MMD Tools: the model\'s materials and rigid-body hair and cloth. No face morphs or lip sync. The camera follows the hips\' path smoothed over 2 s.'

class ReviewUsageError extends Error {}

function options(args: readonly string[], names: readonly string[]): { values: Record<string, string>, rest: string[] } {
  const values: Record<string, string> = {}
  const rest: string[] = []
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith('--')) {
      rest.push(args[i])
      continue
    }
    const name = args[i].slice(2)
    if (!names.includes(name))
      throw new ReviewUsageError(`unknown option --${name}`)
    if (args[i + 1] === undefined || args[i + 1].startsWith('--'))
      throw new ReviewUsageError(`--${name} needs a value`)
    values[name] = args[++i]
  }
  return { values, rest }
}

/**
 * Runs a child process. Resolves with the render script's `REVIEW_RENDER` lines on exit 0; every one is kept, because
 * a long render prints far more progress lines than the tail kept for an error report.
 */
function run(command: string, args: readonly string[], signal: AbortSignal): Promise<string[]> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], signal })
    const marks: string[] = []
    const tail: string[] = []
    const keep = (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split('\n').filter(Boolean))
        (line.startsWith('REVIEW_RENDER') ? marks : tail).push(line)
      tail.splice(0, Math.max(0, tail.length - 12))
    }
    child.stdout.on('data', keep)
    child.stderr.on('data', keep)
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0)
        resolvePromise(marks)
      else
        reject(new Error(`${command} exited with ${code}:\n${(marks.filter(line => line.startsWith('REVIEW_RENDER_ERROR')).at(-1) ?? tail.join('\n'))}`))
    })
  })
}

function realismSummary(realism: { class: string, reading: RealismReading } | null): ReviewSide['realism'] {
  if (!realism)
    return null
  const group = ({ frechet, beyond, ratio }: RealismReading['groups']['amount']) => ({ frechet, beyond, ratio })
  return { class: realism.class, amount: group(realism.reading.groups.amount), manner: group(realism.reading.groups.manner) }
}

/**
 * `review render`: renders a base run and a tip run of one scenario on the run's model in Blender, side by side in
 * time, and writes them with their realism readings as a pair for `review serve`.
 */
async function render(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  const { values, rest } = options(args, ['base', 'tip', 'model', 'subject', 'window', 'out'])
  if (rest.length || !values.base || !values.tip || !values.model || !values.subject?.trim())
    throw new ReviewUsageError('--base, --tip, --model and --subject are required')
  const blender = findOnPath('blender', process.env.PATH, isExecutableFile)
  const ffmpeg = findOnPath('ffmpeg', process.env.PATH, isExecutableFile)
  if (!blender || !ffmpeg)
    throw new ReviewUsageError(`${!blender ? 'blender' : 'ffmpeg'} is not on PATH; pnpm qa:doctor's review-render row says what to install`)
  const codec = chooseClipCodec('clip.mp4', execFileSync(ffmpeg, ['-hide_banner', '-encoders'], { encoding: 'utf8' }))
  if (!codec)
    throw new ReviewUsageError(`${ffmpeg} has no H.264 encoder; pnpm qa:doctor's review-render row says what to install`)
  const runs = { base: resolve(context.cwd, values.base), tip: resolve(context.cwd, values.tip) }
  const model = resolve(context.cwd, values.model)
  const traces: Record<'base' | 'tip', DecodedMotionTrace> = { base: await readTrace(join(runs.base, 'trace.json')), tip: await readTrace(join(runs.tip, 'trace.json')) }
  const [base, tip] = [traces.base.trace, traces.tip.trace]
  if (base.source.scenario.id !== tip.source.scenario.id || base.source.scenario.seed !== tip.source.scenario.seed || base.rig.assetSha256 !== tip.rig.assetSha256)
    throw new ReviewUsageError('the base and the tip must be runs of one scenario and seed on one model')

  const end = Math.min(base.frames / base.hz, tip.frames / tip.hz)
  const from = Math.max(base.scoredFrom, tip.scoredFrom)
  const [windowFrom, windowTo] = values.window ? values.window.split(':').map(Number) : [from, Math.min(end, from + DEFAULT_WINDOW_SECONDS)]
  if (!(windowFrom >= 0) || !(windowTo > windowFrom) || !(windowTo <= end))
    throw new ReviewUsageError(`--window must be <from>:<to> seconds inside both runs (0 to ${end.toFixed(1)})`)
  const id = [
    base.source.scenario.id,
    `s${base.source.scenario.seed}`,
    (base.source.gitSha ?? 'no-git').slice(0, 8),
    (tip.source.gitSha ?? 'no-git').slice(0, 8),
    createHash('sha256').update(JSON.stringify([runs, windowFrom, windowTo, base.rig.assetSha256])).digest('hex').slice(0, 6),
  ].join('-')
  const out = resolve(context.cwd, values.out ?? join(context.repoRoot, '.temp/qa', REVIEW_DIRECTORY, id))
  if (existsSync(join(out, PAIR_FILE)))
    throw new ReviewUsageError(`${out} already holds a pair`)
  await mkdir(out, { recursive: true })

  const first = Math.round(windowFrom * VMD_FPS)
  const last = Math.round(windowTo * VMD_FPS) - 1
  console.info(`review render ${id}: ${(windowTo - windowFrom).toFixed(1)} s from ${windowFrom.toFixed(1)} s, base and tip in parallel; physics makes this take minutes`)
  // The headless loader's physics module is not safe to start twice at once, so the exports run in turn.
  for (const role of ['base', 'tip'] as const)
    await writeRunVmd(runs[role], model, join(out, `${role}.vmd`))
  const rendered = await Promise.all((['base', 'tip'] as const).map(async (role) => {
    const vmd = join(out, `${role}.vmd`)
    const frames = join(out, `frames-${role}`)
    // A failed earlier render into this --out leaves frames that ffmpeg would append to the clip.
    await rm(frames, { recursive: true, force: true })
    await mkdir(frames, { recursive: true })
    const lines = await run(blender, ['-b', '-noaudio', '--gpu-backend', 'opengl', '--python-exit-code', '1', '--python', RENDER_SCRIPT.pathname, '--', model, vmd, frames, String(first), String(last)], context.signal)
    await run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', String(VMD_FPS), '-start_number', String(first), '-i', join(frames, 'f%06d.png'), ...codec.args, join(out, `${role}.mp4`)], context.signal)
    await rm(frames, { recursive: true })
    const done = lines.find(line => line.startsWith('REVIEW_RENDER done'))
    const physics = lines.some(line => line.includes('physics=yes'))
    console.info(`  ${role}: rendered ${last - first + 1} frames${physics ? ' with physics' : ''}`)
    return { role, blender: done?.split('blender=')[1] ?? 'unknown', physics }
  }))

  const realismModel = await readRealismModel(join(context.repoRoot, 'packages/lab-tools/fixtures/motion3d/realism-v1.json'))
  const side = (role: 'base' | 'tip'): ReviewSide => {
    let realism: ReviewSide['realism'] = null
    try {
      realism = realismSummary(readRunRealism(realismModel, traces[role]))
    }
    catch (error) {
      console.info(`  ${role}: no realism reading: ${errorMessageFrom(error) ?? 'refused'}`)
    }
    return { commit: traces[role].trace.source.gitSha, dirty: traces[role].trace.source.dirty, run: runs[role], clip: `${role}.mp4`, vmd: `${role}.vmd`, realism }
  }
  const pair: ReviewPair = v.parse(ReviewPairSchema, {
    schema: 'airi.motion-review-pair/v1',
    id,
    createdAt: new Date().toISOString(),
    subject: values.subject.trim(),
    scenario: base.source.scenario.id,
    seed: base.source.scenario.seed,
    rig: { id: base.rig.id, sha256: base.rig.assetSha256 ?? '' },
    window: { from: windowFrom, to: windowTo },
    render: { blender: rendered[0].blender, fps: VMD_FPS, physics: rendered.every(r => r.physics), notes: RENDER_NOTES },
    base: side('base'),
    tip: side('tip'),
  })
  await writeFile(join(out, PAIR_FILE), `${JSON.stringify(pair, null, 2)}\n`)
  console.info(`PAIR ${out}\nReview it with: pnpm lab:motion3d review serve${values.out ? ` '${out.replaceAll('\'', '\'\\\'\'')}'` : ''}`)
  return 0
}

interface ServedPair extends StoredPair {
  id: string
  /** Which run the judge sees on the left, drawn when the session starts. */
  left: 'base' | 'tip'
}

const judgmentBody = v.strictObject({
  pairId: v.string(),
  verdict: v.picklist(REVIEW_VERDICTS),
  tags: v.array(v.picklist(REVIEW_TAG_IDS)),
  note: v.pipe(v.string(), v.maxLength(2000)),
  elapsedMs: v.nullable(v.pipe(v.number(), v.minValue(0))),
})

/** `review serve`: the blind review page for every unjudged pair it finds, until interrupted. */
async function serve(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  const { values, rest } = options(args, ['judge', 'port'])
  const judge = (values.judge ?? 'owner').trim()
  const port = Number(values.port ?? 0)
  if (!judge || !Number.isInteger(port) || port < 0)
    throw new ReviewUsageError('--judge must not be empty and --port must be a port number')
  const roots = rest.length ? rest.map(dir => resolve(context.cwd, dir)) : [process.env.AIRI_QA_STORE ?? join(context.repoRoot, '.temp/qa', REVIEW_DIRECTORY)]
  const stored = await findPairs(roots)
  const pairs: ServedPair[] = stored.filter(p => !p.judged).map(p => ({ ...p, id: p.pair.id, left: randomInt(2) ? 'tip' : 'base' }))
  console.info(`lab:motion3d review: ${pairs.length} pairs to judge, ${stored.length - pairs.length} judged before, from ${roots.join(', ')}`)
  if (!pairs.length) {
    console.info('lab:motion3d review: nothing to judge; render a pair with `review render`')
    return 0
  }
  const other = (left: 'base' | 'tip') => left === 'base' ? 'tip' : 'base'
  const server = new PairwiseServer<ServedPair, v.InferOutput<typeof judgmentBody>>({
    pairs,
    page: await readFile(new URL('../review/page.html', import.meta.url), 'utf8'),
    judgedBefore: stored.length - pairs.length,
    state: { judge, tags: REVIEW_TAGS, verdicts: REVIEW_VERDICTS },
    view: ({ pair }) => ({
      id: pair.id,
      subject: pair.subject,
      scenario: pair.scenario,
      seed: pair.seed,
      rig: pair.rig.id,
      window: pair.window,
      fps: pair.render.fps,
      notes: pair.render.notes + (pair.render.physics ? '' : ' This model has no physics.'),
    }),
    media: (served, name) => name === 'left' || name === 'right'
      ? join(served.dir, served.pair[name === 'left' ? served.left : other(served.left)].clip)
      : undefined,
    input: judgmentBody,
    out: served => join(served.dir, JUDGMENTS_FILE),
    record: (served, input, session) => v.parse(ReviewJudgmentSchema, {
      schema: 'airi.motion-review-judgment/v1',
      ...session,
      judge,
      elapsedMs: input.elapsedMs,
      pairId: served.id,
      left: served.left,
      verdict: input.verdict,
      outcome: outcomeOf(input.verdict, served.left),
      tags: input.tags,
      note: input.note,
    }),
    reveal: (served) => {
      const describe = (role: 'base' | 'tip') => ({ role, commit: served.pair[role].commit?.slice(0, 9) ?? null, dirty: served.pair[role].dirty, realism: served.pair[role].realism })
      return { left: describe(served.left), right: describe(other(served.left)) }
    },
  })
  const url = await server.listen(port)
  console.info(`${url}\nVerdicts are written beside each pair (${JUDGMENTS_FILE}). Stop with Ctrl-C.`)
  await new Promise(resolvePromise => context.signal.aborted ? resolvePromise(undefined) : context.signal.addEventListener('abort', resolvePromise, { once: true }))
  await server.close()
  return 0
}

/**
 * `lab:motion3d review`: `render` and `serve` are the blind side-by-side review of a motion change, rendered with the
 * model's materials and physics; `scene` makes a scene for the motion review site, `findings` prints a scene's marks
 * as findings, `fix` makes a fix review from the runs before and after a fix, `answers` prints the fix reviews
 * with the owner's answers, and `examples` builds the word examples.
 */
export async function reviewMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  const [command, ...rest] = args
  if (command === 'scene')
    return reviewSceneMotion3d(rest, context)
  if (command === 'findings')
    return reviewFindingsMotion3d(rest, context)
  if (command === 'fix')
    return reviewFixMotion3d(rest, context)
  if (command === 'answers')
    return reviewAnswersMotion3d(rest, context)
  if (command === 'examples')
    return reviewExamplesMotion3d(rest, context)
  try {
    if (command === 'render')
      return await render(rest, context)
    if (command === 'serve')
      return await serve(rest, context)
    throw new ReviewUsageError(command ? `unknown review command ${command}` : 'a review command is required')
  }
  catch (error) {
    if (context.signal.aborted && command !== 'serve')
      return 130
    console.error(`lab:motion3d review: ${errorMessageFrom(error) ?? 'failed'}${error instanceof ReviewUsageError ? `\n${USAGE}` : ''}`)
    return error instanceof ReviewUsageError || error instanceof VmdUsageError ? 2 : 1
  }
}
