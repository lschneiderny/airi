import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { ReferenceManifest } from '../reference/manifest'
import type { ArmSide, WalkArmsBand, WalkArmSeries, WalkArmsFit, WalkArmsStyle, WalkArmsWhole } from '../walk-arms/fit'

import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { errorMessageFrom } from '@moeru/std'
import { parseTrace, readTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import { sha256 } from '../gate/load'
import { ingestClip } from '../reference/ingest'
import { readManifest } from '../reference/manifest'
import { ARM_SIDES, armStatistic, bothArms, fitWalkArms, readWalkArms, readWalkArmsFit, WALK_ARM_BAND_KEYS, WALK_ARM_MEASURES, WALK_ARM_SERIES } from '../walk-arms/fit'

export const usage = 'Usage: lab:motion3d walk-arms fit --from <reference directory> --out <new fit.json> [--manifest <clips.json>]\n       lab:motion3d walk-arms <walk run directory>...'

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name)
  if (at < 0)
    return undefined
  const [, value] = args.splice(at, 2)
  return value
}

function styleOf(clip: string, reading: WalkArmsWhole): WalkArmsStyle {
  const side = (name: ArmSide) => {
    const forearm = reading.forearmLag[name]
    if (!reading.sides || !forearm)
      throw new Error(`${clip} has no walking span of enough strides, or no walk window`)
    return { ...reading.sides[name], forearmLagMs: forearm.lagMs, forearmLagR: forearm.r }
  }
  if (reading.stepRate === null)
    throw new Error(`${clip} has no walking span of enough strides`)
  return { clip, strides: reading.strides, stepRate: reading.stepRate, left: side('left'), right: side('right') }
}

/** Reads every walk clip of the manifest, fit and held-out alike, and fits the arm swing over them. */
export async function fitWalkArmsFromCapture(directory: string, manifest: ReferenceManifest, signal: AbortSignal): Promise<Pick<WalkArmsFit, 'styles' | 'fit' | 'bands'>> {
  const styles: WalkArmsStyle[] = []
  for (const clip of manifest.clips.filter(clip => clip.class === 'walk')) {
    signal.throwIfAborted()
    const trace = await ingestClip(directory, clip)
    styles.push(styleOf(trace.rig.id, readWalkArms(parseTrace(trace))))
  }
  if (!styles.length)
    throw new Error('the manifest lists no walk clip')
  return { styles, ...fitWalkArms(styles) }
}

const lagText = (lag: number) => `${lag < 0 ? '-' : '+'}${Math.abs(lag).toFixed(3)}`
const bandText = (band: WalkArmsBand, digits: number) => `p5 ${band.p5.toFixed(digits)}, p25 ${band.p25.toFixed(digits)}, median ${band.p50.toFixed(digits)}, p75 ${band.p75.toFixed(digits)}, p95 ${band.p95.toFixed(digits)}`
const read = (value: number | null, digits: number) => value === null ? 'n/a' : value.toFixed(digits)

/**
 * `lab:motion3d walk-arms fit` writes the fit the gait's arms swing by, and the bands `walk-form` judges the arms
 * against, from the capture walks. `lab:motion3d walk-arms <run>` reads a walk run the same way, turns left in, and
 * prints each arm beside them.
 */
export async function walkArmsMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  const rest = [...args]
  const from = option(rest, '--from')
  const out = option(rest, '--out')
  const manifestOption = option(rest, '--manifest')
  try {
    if (rest[0] === 'fit' && rest.length === 1 && from && out)
      return await writeFit(from, out, manifestOption, context)
    if (rest.length && rest[0] !== 'fit' && rest.every(arg => !arg.startsWith('-')) && from === undefined && out === undefined && manifestOption === undefined)
      return await readRuns(rest, context)
    console.error(usage)
    return 2
  }
  catch (error) {
    if (context.signal.aborted)
      return 130
    console.error(`lab:motion3d walk-arms: ${errorMessageFrom(error) ?? 'failed'}`)
    return 2
  }
}

async function readRuns(dirs: readonly string[], context: Motion3dCliContext): Promise<number> {
  const { fit, bands } = readWalkArmsFit()
  for (const dir of dirs) {
    context.signal.throwIfAborted()
    const reading = readWalkArms(await readTrace(join(resolve(context.cwd, dir), 'trace.json')))
    console.info(`RUN ${dir} strides=${reading.strides} steps/s=${reading.stepRate?.toFixed(2) ?? 'n/a'}`)
    const { sides } = reading
    if (!sides)
      continue
    for (const series of WALK_ARM_SERIES) {
      const { label, unit, digits } = WALK_ARM_MEASURES[series]
      for (const key of WALK_ARM_BAND_KEYS) {
        const share = key === 'change' || key === 'frontShare' || key === 'second' || key === 'shape' || key === 'stray'
        const kd = share ? 3 : digits
        console.info(`ARM ${label} ${key}${share ? '' : ` ${unit}${key === 'speed' ? ' a second' : ''}`}: left ${read(armStatistic(sides.left, series, key), kd)}, right ${read(armStatistic(sides.right, series, key), kd)}, both ${read(bothArms(sides, series, key), kd)}; capture ${bandText(bands[series][key], kd)}`)
      }
    }
    for (const [name, series] of [['upper arm swing', 'flex'], ['elbow', 'elbow'], ['clavicle', 'clavicle']] as const) {
      const fitted = fit[series === 'flex' ? 'swing' : series]
      console.info(`FIT ${name} range ${read(bothArms(sides, series, 'range'), 2)} deg, fit ${fitted.value.toFixed(3)} (${fitted.p5.toFixed(3)} to ${fitted.p95.toFixed(3)})`)
    }
    console.info(`FIT shoulder up range ${read(bothArms(sides, 'clavicleRise', 'range'), 2)} deg, fit ${fit.clavicleRise.value.toFixed(3)} (${fit.clavicleRise.p5.toFixed(3)} to ${fit.clavicleRise.p95.toFixed(3)})`)
    console.info(`FIT upper arm against the chest's pitch left ${read(sides.left.counter, 3)}, right ${read(sides.right.counter, 3)}, fit ${fit.counter.value.toFixed(3)} (${fit.counter.p5.toFixed(3)} to ${fit.counter.p95.toFixed(3)})`)
    for (const [name, part, fitted] of [['in step with', 'inStep', fit.elbowSecondInStep], ['an eighth of a stride after', 'late', fit.elbowSecondLate]] as const)
      console.info(`FIT elbow's sinusoid twice a stride, the part ${name} its sinusoid once a stride: left ${read(sides.left.elbowSecond?.[part] ?? null, 3)}, right ${read(sides.right.elbowSecond?.[part] ?? null, 3)}, fit ${fitted.value.toFixed(3)} (${fitted.p5.toFixed(3)} to ${fitted.p95.toFixed(3)})`)
    for (const [name, key, fitted] of [['elbow lag', 'elbowLag', fit.elbowLag], ['shoulder up lag', 'riseLag', fit.clavicleRiseLag]] as const)
      console.info(`FIT ${name} left ${lagText(sides.left[key])}, right ${lagText(sides.right[key])} stride, fit ${lagText(fitted.value)} (${lagText(fitted.p5)} to ${lagText(fitted.p95)}, agreement ${fitted.agreement.toFixed(3)})`)
    console.info(`LAG forearm behind upper arm: ${ARM_SIDES.map(side => `${side} ${reading.forearmLag[side] ? `${reading.forearmLag[side].lagMs.toFixed(1)} ms, r ${reading.forearmLag[side].r.toFixed(3)}` : 'n/a'}`).join('; ')}; capture ${bandText(bands.forearmLagMs, 1)} ms`)
  }
  return 0
}

/** The statistics a style's line prints, each the mean of its two arms. */
const STYLE_COLUMNS: readonly (readonly [WalkArmSeries, 'range' | 'mean' | 'change'])[] = [['flex', 'range'], ['elbow', 'range'], ['elbow', 'mean'], ['clavicle', 'range'], ['forearmFore', 'range'], ['handFore', 'range'], ['handInSpace', 'range'], ['flex', 'change']]

async function writeFit(from: string, out: string, manifestOption: string | undefined, context: Motion3dCliContext): Promise<number> {
  const manifestPath = resolve(context.cwd, manifestOption ?? join(context.repoRoot, 'packages/lab-tools/fixtures/motion3d/realism-clips.json'))
  const manifest = await readManifest(manifestPath)
  const fitted = await fitWalkArmsFromCapture(resolve(context.cwd, from), manifest, context.signal)
  const walkDatasets = new Set(manifest.clips.filter(clip => clip.class === 'walk').map(clip => clip.dataset))
  const file: WalkArmsFit = {
    kind: 'walk-arms-fit',
    version: 2,
    source: { manifestSha256: sha256(await readFile(manifestPath, 'utf8')), datasets: manifest.datasets.filter(dataset => walkDatasets.has(dataset.id)) },
    ...fitted,
  }
  const bytes = `${JSON.stringify(file, null, 2)}\n`
  await writeFile(resolve(context.cwd, out), bytes, { flag: 'wx' })
  for (const style of file.styles)
    console.info(`STYLE ${style.clip} strides=${style.strides} steps/s=${style.stepRate.toFixed(2)} ${STYLE_COLUMNS.map(([series, key]) => `${series}.${key}=${read(bothArms(style, series, key), 3)}`).join(' ')} elbowLag=${lagText(style.left.elbowLag)}/${lagText(style.right.elbowLag)} forearmLagMs=${style.left.forearmLagMs.toFixed(1)}/${style.right.forearmLagMs.toFixed(1)}`)
  const { fit } = file
  for (const key of ['swing', 'elbow', 'clavicle', 'clavicleRise'] as const)
    console.info(`FIT ${key} range ${fit[key].value.toFixed(3)} deg (p5 ${fit[key].p5.toFixed(3)}, p95 ${fit[key].p95.toFixed(3)})`)
  console.info(`FIT upper arm against the chest's pitch ${fit.counter.value.toFixed(3)} (p5 ${fit.counter.p5.toFixed(3)}, p95 ${fit.counter.p95.toFixed(3)})`)
  for (const key of ['elbowSecondInStep', 'elbowSecondLate'] as const)
    console.info(`FIT ${key} ${fit[key].value.toFixed(3)} of the elbow's sinusoid once a stride (p5 ${fit[key].p5.toFixed(3)}, p95 ${fit[key].p95.toFixed(3)})`)
  for (const key of ['elbowLag', 'clavicleRiseLag'] as const)
    console.info(`FIT ${key} ${lagText(fit[key].value)} stride (p5 ${lagText(fit[key].p5)}, p95 ${lagText(fit[key].p95)}, agreement ${fit[key].agreement.toFixed(3)})`)
  for (const series of WALK_ARM_SERIES)
    console.info(`BAND ${WALK_ARM_MEASURES[series].label} range ${WALK_ARM_MEASURES[series].unit}: ${bandText(file.bands[series].range, WALK_ARM_MEASURES[series].digits)}`)
  for (const series of ['flex', 'elbow'] as const)
    console.info(`BAND ${WALK_ARM_MEASURES[series].label} share of the range above the mean: ${bandText(file.bands[series].frontShare, 3)}`)
  for (const series of ['flex', 'elbow', 'clavicle', 'clavicleRise', 'handFore'] as const) {
    for (const key of ['shape', 'stray'] as const)
      console.info(`BAND ${WALK_ARM_MEASURES[series].label} ${key}: ${bandText(file.bands[series][key], 3)}`)
  }
  console.info(`BAND forearm lag ms: ${bandText(file.bands.forearmLagMs, 1)}`)
  console.info(`FIT ${out} sha256=${sha256(bytes)}`)
  return 0
}
