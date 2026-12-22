import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { StandFit } from '../stand/fit'
import type { StandReading } from '../stand/read'

import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { errorMessageFrom } from '@moeru/std'
import { readTrace } from '@proj-airi/qa-tools/t2-3d/read-trace'

import { sha256 } from '../gate/load'
import { readManifest } from '../reference/manifest'
import { fitStand, readStandFit, standDatasets, standLines } from '../stand/fit'
import { readStand, STAND_KEYS, standLegs, standMeasure } from '../stand/read'
import { readStandSources, STAND_SOURCE_IDS } from '../stand/sources'
import { takeFromTrace } from '../stand/take'

export const usage = 'Usage: lab:motion3d stand fit --from <reference directory> --out <new fit.json> [--manifest <clips.json>]\n       lab:motion3d stand <standing run directory>... [--table]'

function option(args: string[], name: string): string | undefined {
  const at = args.indexOf(name)
  if (at < 0)
    return undefined
  const [, value] = args.splice(at, 2)
  return value
}

const number = (value: number | null, digits: number) => value === null ? 'n/a' : value.toFixed(digits)

/** A reading's lines against the fit, then how its weight stays and shifts. */
export function standLineText(reading: StandReading, fit: StandFit): string[] {
  const legs = standLegs(reading.stays).map(leg => leg.seconds)
  return [
    ...standLines(reading, fit).map((line) => {
      const digits = Math.max(2, 3 - Math.floor(Math.log10(Math.max(Math.abs(line.high), 1e-9))))
      return `${line.pass ? 'PASS' : 'FAIL'} ${line.fault} ${line.id}: ${number(line.value, digits)} ${line.unit}; ${line.source} ${line.low.toFixed(digits)} to ${line.high.toFixed(digits)}; ${line.label}`
    }),
    `WEIGHT stays=${reading.stays.length} legs=${legs.length} longest leg=${legs.length ? Math.max(...legs).toFixed(1) : 'n/a'} s shifts=${reading.shifts}`,
  ]
}

/** Every reading of the runs beside each capture source's 5th, 50th and 95th percentile. */
export function standTable(readings: readonly StandReading[], fit: StandFit): string[] {
  const cell = (text: string, width: number) => text.padEnd(width)
  return [
    [cell('reading', 24), cell('unit', 20), ...STAND_SOURCE_IDS.map(id => cell(`${id} p5|p50|p95 (takes)`, 34)), ...readings.map(reading => cell(reading.id, 12))].join(' '),
    ...STAND_KEYS.map((key) => {
      const { unit, digits } = standMeasure(key)
      return [
        cell(key, 24),
        cell(unit, 20),
        ...STAND_SOURCE_IDS.map((id) => {
          const band = fit.bands[id][key]
          return cell(band ? `${band.p5.toFixed(digits)}|${band.p50.toFixed(digits)}|${band.p95.toFixed(digits)} (${band.takes})` : 'n/a', 34)
        }),
        ...readings.map(reading => cell(number(reading.values[key], digits), 12)),
      ].join(' ')
    }),
  ]
}

/**
 * `lab:motion3d stand fit` writes the fit the stand's generators are held to, from the capture of standing people.
 * `lab:motion3d stand <run>` reads a standing run the same way and prints each line of the fit, PASS or FAIL; with
 * `--table`, also every reading beside each capture source's spread. It exits 1 when a line fails.
 */
export async function standMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  const rest = [...args]
  const from = option(rest, '--from')
  const out = option(rest, '--out')
  const manifestOption = option(rest, '--manifest')
  const table = rest.includes('--table')
  if (table)
    rest.splice(rest.indexOf('--table'), 1)
  try {
    if (rest[0] === 'fit' && rest.length === 1 && from && out && !table)
      return await writeFit(from, out, manifestOption, context)
    if (rest.length && rest[0] !== 'fit' && rest.every(arg => !arg.startsWith('-')) && from === undefined && out === undefined && manifestOption === undefined)
      return await readRuns(rest, table, context)
    console.error(usage)
    return 2
  }
  catch (error) {
    if (context.signal.aborted)
      return 130
    console.error(`lab:motion3d stand: ${errorMessageFrom(error) ?? 'failed'}`)
    return 2
  }
}

async function readRuns(dirs: readonly string[], table: boolean, context: Motion3dCliContext): Promise<number> {
  const fit = readStandFit()
  const readings: StandReading[] = []
  let failed = false
  for (const dir of dirs) {
    context.signal.throwIfAborted()
    const reading = readStand(takeFromTrace(await readTrace(join(resolve(context.cwd, dir), 'trace.json')), dir))
    readings.push(reading)
    console.info(`RUN ${dir} planted=${reading.seconds.toFixed(0)} s in ${reading.stretches} stretch${reading.stretches === 1 ? '' : 'es'}`)
    console.info(standLineText(reading, fit).join('\n'))
    failed ||= standLines(reading, fit).some(line => !line.pass)
  }
  if (table)
    console.info(standTable(readings.map((reading, k) => ({ ...reading, id: `run ${k + 1}` })), fit).join('\n'))
  return failed ? 1 : 0
}

async function writeFit(from: string, out: string, manifestOption: string | undefined, context: Motion3dCliContext): Promise<number> {
  const manifestPath = resolve(context.cwd, manifestOption ?? join(context.repoRoot, 'packages/lab-tools/fixtures/motion3d/realism-clips.json'))
  const sources = await readStandSources(resolve(context.cwd, from), await readManifest(manifestPath), context.signal)
  const file: StandFit = {
    kind: 'stand-fit',
    version: 2,
    source: { manifestSha256: sha256(await readFile(manifestPath, 'utf8')), datasets: standDatasets(sources) },
    ...fitStand(sources),
  }
  const bytes = `${JSON.stringify(file, null, 2)}\n`
  await writeFile(resolve(context.cwd, out), bytes, { flag: 'wx' })
  for (const dataset of file.source.datasets)
    console.info(`SOURCE ${dataset.id} takes=${dataset.takes} read=${dataset.read} seconds=${dataset.seconds} licence=${dataset.licence}`)
  const { leg, crossing, offset, pelvis, hipsRoll, answer, lean, fore } = file.fit
  for (const side of ['home', 'off'] as const)
    console.info(`FIT leg ${side} median=${leg[side].median} s sigma=${leg[side].sigma} (most likely sigma ${leg[side].likelySigma}; ${leg[side].legs} legs, ${leg[side].cut} cut; ${leg.source})`)
  console.info(`FIT leg deviation scale ${leg.scale} (mean ${leg.mean} s) shortest=${leg.shortest} s longest=${leg.longest} s`)
  console.info(`FIT crossing ${crossing.seconds.value} s (takes' medians p5 ${crossing.seconds.p5}, p95 ${crossing.seconds.p95}; ${crossing.crossings} shifts; ${crossing.source})`)
  console.info(`FIT offset ${offset.value} half ankle spacings (people's medians p5 ${offset.p5}, p95 ${offset.p95}; ${offset.stays} stays of ${offset.least} s or more from ${offset.people} people; ${offset.source})`)
  console.info(`FIT offset of one person's stays over that person's median: p5 ${offset.own.p5}, p25 ${offset.own.p25}, p50 ${offset.own.p50}, p75 ${offset.own.p75}, p95 ${offset.own.p95} (${offset.own.stays} stays from ${offset.own.people} people)`)
  console.info(`FIT pelvis parked ${pelvis.parked.value} leg lengths from the middle of the feet (takes p5 ${pelvis.parked.p5}, p95 ${pelvis.parked.p95}; ${pelvis.source})`)
  console.info(`FIT hips roll while parked, 95th percentile ${hipsRoll.parked.value} deg (takes p5 ${hipsRoll.parked.p5}, p95 ${hipsRoll.parked.p95}; ${hipsRoll.source})`)
  for (const link of ['hipsYaw', 'hipsRoll', 'lowerRoll', 'midRoll', 'upperRoll', 'chestYaw', 'clavicleLift'] as const)
    console.info(`FIT answer ${link} ${answer[link].value} deg a half ankle spacing (p5 ${answer[link].p5}, p95 ${answer[link].p95}; ${answer.source})`)
  console.info(`FIT lean lower trunk pitch slow ${lean.slowDegrees} deg (${lean.takes} take; ${lean.source})`)
  console.info(`FIT fore pelvis fore-aft slow ${fore.slow.value} L (takes p5 ${fore.slow.p5}, p95 ${fore.slow.p95}; ${fore.takes} takes; ${fore.source})`)
  console.info(`FIT ${out} sha256=${sha256(bytes)}`)
  return 0
}
