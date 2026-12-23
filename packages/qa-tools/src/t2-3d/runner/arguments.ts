import process from 'node:process'

import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { extname, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'

import { parseMovementFault } from '../movement/faults'
import { clipClaimsAnArm } from '../scenarios'
import { isHeadlessMMDSolver } from './loader'
import { Motion3dUsageError, RUN_RECIPE_OPTIONS, runRecipeFrom } from './recipe'

/** Parses user inputs once, before creating evidence: the run recipe, plus where the run reads its model and writes its evidence. */
export function parseRunArguments(args: readonly string[], cwd: string) {
  try {
    const { values } = parseArgs({
      args: [...args],
      options: {
        ...RUN_RECIPE_OPTIONS,
        'model': { type: 'string' },
        'out': { type: 'string' },
        'verify-determinism': { type: 'boolean', default: false },
        'clearance': { type: 'boolean', default: false },
        'secondary': { type: 'boolean', default: false },
        'solver': { type: 'string', default: 'bullet' },
        'secondary-report': { type: 'boolean', default: false },
        'baseline': { type: 'string' },
        'track-bone': { type: 'string', multiple: true, default: [] },
        'inject-fault': { type: 'string', multiple: true, default: [] },
      },
      strict: true,
      allowPositionals: false,
    })
    const modelPath = values.model ?? process.env.AIRI_QA_MMD_MODEL
    if (!modelPath)
      throw new Motion3dUsageError('--model <pmx> is required when AIRI_QA_MMD_MODEL is unset')
    const model = resolve(cwd, modelPath)
    if (extname(model).toLowerCase() !== '.pmx' || !statSync(model).isFile())
      throw new Motion3dUsageError(`${values.model === undefined ? 'AIRI_QA_MMD_MODEL' : '--model'} must name a PMX file`)
    accessSync(model, constants.R_OK)
    const recipe = runRecipeFrom(values)
    if (!values.out)
      throw new Motion3dUsageError('--out <directory> is required')
    const out = resolve(cwd, values.out)
    if (existsSync(out))
      throw new Motion3dUsageError(`--out already exists: ${out}`)
    // The secondary report marks the frames a clip owns an arm, so it reads clip-driven arms apart from procedural ones.
    if (values.clearance && clipClaimsAnArm(recipe.scenario, recipe.seed, recipe.seconds))
      throw new Motion3dUsageError(`--clearance does not judge clip-driven arms, and a clip claims an arm in ${recipe.scenario.id}`)
    if (values.baseline !== undefined && !values['secondary-report'])
      throw new Motion3dUsageError('--baseline names the runtime a --secondary-report claims, so it needs --secondary-report')
    for (const flag of ['track-bone', 'inject-fault'] as const) {
      if (values[flag].length && !values['secondary-report'])
        throw new Motion3dUsageError(`--${flag} reads into the --secondary-report, so it needs --secondary-report`)
    }
    const faults = values['inject-fault'].map(text => parseMovementFault(text, 60))
    const solver = values.solver
    if (!isHeadlessMMDSolver(solver))
      throw new Motion3dUsageError('--solver must be bullet or secondary')
    return { ...recipe, model, out, verifyDeterminism: values['verify-determinism'], clearance: values.clearance, secondary: values.secondary, solver, secondaryReport: values['secondary-report'], baseline: values.baseline ?? null, trackBones: values['track-bone'], faults }
  }
  catch (error) {
    if (error instanceof Motion3dUsageError)
      throw error
    throw new Motion3dUsageError(errorMessageFrom(error) ?? 'invalid run arguments', { cause: error })
  }
}
