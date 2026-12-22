import type { Motion3dCliContext } from '../../../bin/motion3d'

import { formatTalkForm, talkFormReport } from '../reports/talk-form'
import { readTalkFit } from '../talk/fit'
import { runReportCommand } from './report-cli'

export const usage = 'lab:motion3d report talk-form <talk run directory>...'

/** `lab:motion3d report talk-form <run>...`: each talk run's body against capture of a person talking. */
export async function talkFormMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  return runReportCommand('talk-form', usage, args, context, (runs) => {
    const fit = readTalkFit()
    return runs.map((run) => {
      const report = talkFormReport(run, fit)
      return { dir: run.dir, report, text: formatTalkForm(report) }
    })
  })
}
