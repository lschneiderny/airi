import type { Motion3dCliContext } from '../../../bin/motion3d'

import { formatTalkForm, talkFormReport } from '../reports/talk-form'
import { readTalkFit } from '../talk/fit'
import { runReportCommand } from './report-cli'

/** `lab:motion3d report talk-form <run>...`: each talk run's body against capture of a person talking. */
export async function talkFormMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  return runReportCommand('talk-form', 'lab:motion3d report talk-form <talk run directory>...', args, context, (runs) => {
    const fit = readTalkFit()
    return runs.map((run) => {
      const report = talkFormReport(run, fit)
      return { dir: run.dir, report, text: formatTalkForm(report) }
    })
  })
}
