import type { Motion3dCliContext } from '../../../bin/motion3d'
import type { Example } from '../review/store'

import { existsSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'
import { Motion3dUsageError, runRecipeArguments, runRecipeFrom } from '@proj-airi/qa-tools/t2-3d/runner/recipe'
import { format } from 'date-fns'

import { FolderReviewStore, writeExample } from '../review/folder-store'
import { REVIEW_DIRECTORY } from '../review/pair'
import { MARK_WORDS, ReviewRefusal } from '../review/store'
import { WORD_EXAMPLE_RUN, WORD_EXAMPLES } from '../review/word-examples'
import { runMotion3dChild } from './motion3d-child'

export const REVIEW_EXAMPLES_USAGE = 'lab:motion3d review examples --model <pmx> [--words <word>,...] [--store <motion-review directory>] [--runs <new directory>]'

function readArguments(args: readonly string[]) {
  try {
    const { values, positionals } = parseArgs({ args: [...args], allowPositionals: true, strict: true, options: { model: { type: 'string' }, words: { type: 'string' }, store: { type: 'string' }, runs: { type: 'string' } } })
    if (positionals.length)
      throw new Error(`unexpected argument ${positionals[0]}`)
    if (!values.model)
      throw new Error('--model <pmx> is required')
    const words: readonly string[] = values.words === undefined ? MARK_WORDS : values.words.split(',')
    const known: readonly string[] = MARK_WORDS
    const unknown = words.find(word => !known.includes(word))
    if (unknown !== undefined)
      throw new Error(`--words takes mark words among: ${MARK_WORDS.join(', ')}; ${unknown} is not one`)
    return { ...values, model: values.model, words: MARK_WORDS.filter(word => words.includes(word)) }
  }
  catch (error) {
    throw new ReviewRefusal(`${errorMessageFrom(error) ?? 'the arguments cannot be read'}\nUsage: ${REVIEW_EXAMPLES_USAGE}`)
  }
}

/**
 * `review examples`: builds a word example for each mark word into the review store. For each scenario the words need,
 * it records the unbroken run once, then each word's broken run with its fault, all with `qa:motion3d run` at this
 * checkout, and stores each broken run beside the unbroken run with its recipe. The runs stay in `--runs`. Exits 1 when
 * a run fails and 2 when an example is refused or the arguments are wrong.
 */
export async function reviewExamplesMotion3d(args: readonly string[], context: Motion3dCliContext): Promise<number> {
  try {
    const given = readArguments(args)
    const model = resolve(context.cwd, given.model)
    const reviewDirectory = resolve(context.cwd, given.store ?? join(context.repoRoot, '.temp/qa', REVIEW_DIRECTORY))
    const runs = resolve(context.cwd, given.runs ?? join(context.repoRoot, '.temp/qa/word-examples', format(new Date(), 'yyyyMMdd-HHmmss')))
    if (existsSync(runs))
      throw new ReviewRefusal(`${runs} exists; name a new directory with --runs`)
    await mkdir(runs, { recursive: true })

    /** Runs one recipe into `runs/<name>` and returns the run directory. */
    const record = async (name: string, recipeArguments: readonly string[]) => {
      const out = join(runs, name)
      console.info(`RUN ${name}: qa:motion3d run ${recipeArguments.join(' ')}`)
      const { exitCode } = await runMotion3dChild(['run', `--model=${model}`, ...recipeArguments, `--out=${out}`], join(runs, `${name}.log`), context.signal)
      if (exitCode !== 0)
        throw new Error(`the run ${name} exited ${exitCode}; its log is ${join(runs, `${name}.log`)}`)
      return out
    }

    const unbroken = new Map<string, string>()
    const made: Example[] = []
    for (const word of given.words) {
      const { fault, scenario } = WORD_EXAMPLES[word]
      const values = { scenario, seed: String(WORD_EXAMPLE_RUN.seed), seconds: String(WORD_EXAMPLE_RUN.seconds) }
      const recipe = runRecipeFrom({ ...values, fault })
      let plain = unbroken.get(scenario)
      if (!plain) {
        plain = await record(`${scenario}-unbroken`, runRecipeArguments(runRecipeFrom(values)))
        unbroken.set(scenario, plain)
      }
      const recipeArguments = runRecipeArguments(recipe)
      const broken = await record(`${scenario}-${fault}`, recipeArguments)
      const { dir, example, written } = await writeExample(reviewDirectory, {
        word,
        runs: { broken, unbroken: plain },
        recipe: { fault, broken: recipe.fault?.broken ?? '', arguments: recipeArguments },
      })
      console.info(`EXAMPLE ${word} ${dir}${written ? '' : ' (the store already held it)'}\n  ${example.recipe.broken}`)
      made.push(example)
    }
    const listed = await new FolderReviewStore([reviewDirectory]).examples()
    const missing = made.filter(example => !listed.some(known => known.id === example.id))
    if (missing.length)
      throw new Error(`the store at ${reviewDirectory} does not list ${missing.map(example => example.id).join(', ')}`)
    console.info(`The store at ${reviewDirectory} lists ${listed.length} word ${listed.length === 1 ? 'example' : 'examples'}. The runs are in ${runs}.`)
    return 0
  }
  catch (error) {
    console.error(`lab:motion3d review examples: ${errorMessageFrom(error) ?? 'failed'}`)
    return error instanceof ReviewRefusal || error instanceof Motion3dUsageError ? 2 : 1
  }
}
