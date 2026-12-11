import type { HeadlessMMDSolver } from './loader'

import { accessSync, constants, existsSync, statSync } from 'node:fs'
import { extname, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'

import { clipClaimsAnArm } from '../scenarios'
import { Motion3dUsageError, RUN_RECIPE_OPTIONS, runRecipeFrom } from './recipe'

function isSolver(value: string): value is HeadlessMMDSolver {
  return value === 'bullet' || value === 'secondary'
}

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
      },
      strict: true,
      allowPositionals: false,
    })
    if (!values.model)
      throw new Motion3dUsageError('--model <pmx> is required')
    const model = resolve(cwd, values.model)
    if (extname(model).toLowerCase() !== '.pmx' || !statSync(model).isFile())
      throw new Motion3dUsageError('--model must name a PMX file')
    accessSync(model, constants.R_OK)
    const recipe = runRecipeFrom(values)
    if (!values.out)
      throw new Motion3dUsageError('--out <directory> is required')
    const out = resolve(cwd, values.out)
    if (existsSync(out))
      throw new Motion3dUsageError(`--out already exists: ${out}`)
    if (values.clearance && clipClaimsAnArm(recipe.scenario, recipe.seed, recipe.seconds))
      throw new Motion3dUsageError(`--clearance does not judge clip-driven arms, and a clip claims an arm in ${recipe.scenario.id}`)
    const solver = values.solver
    if (!isSolver(solver))
      throw new Motion3dUsageError('--solver must be bullet or secondary')
    return { ...recipe, model, out, verifyDeterminism: values['verify-determinism'], clearance: values.clearance, secondary: values.secondary, solver }
  }
  catch (error) {
    if (error instanceof Motion3dUsageError)
      throw error
    throw new Motion3dUsageError(errorMessageFrom(error) ?? 'invalid run arguments', { cause: error })
  }
}
