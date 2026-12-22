import process from 'node:process'

import { parseArgs } from 'node:util'

import { errorMessageFrom } from '@moeru/std'

import { runCompareCli } from './compare/command'
import { runJudgeCli } from './judge/command'
import { runProbeCli } from './probe/command'
import { runPromptCli } from './prompt'
import { runCaptureCli } from './run/capture-command'
import { runRunCli } from './run/command'
import { runScoreCli } from './score/command'

export const modelUsage = `Usage: pnpm lab:model <command> [options]

Commands:
  run --scenario <id|file.json> --base-url <url> --model <id> [--config <name>] [--history raw|canonical|accepted] [--reasoning none|low|medium|high] [--app-request <file> [--max-steps <n>]] [--out <dir>] [--machine-label <l>] [--json]  run a scenario against a live OpenAI-compatible chat endpoint and record the replies
  capture <qa:app run dir|requests.jsonl> --out <file>  save the app's system prompt and tools for run --app-request
  score <transcripts.jsonl> [--set <id>] [--label <l>] [--exposed-actions <label:kind,...>]  score a transcript file with the real runtime replay
  compare <transcripts|run dir|set id>... [--exposed-actions <label:kind,...>] [--json]  score runs together and print one row per model and config
  probe cache-events|cold-start|overflow|server-sweep --model <id> ...  measure how a local server handles the app's requests (see packages/lab-tools/docs/model-evaluation.md)
  prompt [--locale en] [--card <file>] [--full <fixture>] [--exposed-actions <label:kind,...>] [--json]  print the system prompt the app sends and its hashes
  judge serve <transcripts|run dir|set id>... [--out <f>] [--judge <l>] [--contenders <a,b>] [--port <n>] [--seed <n>]  judge replies blind, two at a time, in a local page
  judge report <judgments.jsonl>... [--json]  aggregate saved judgments into standings and tag rates
  help                                                   print this usage

Kinds are gesture, action, and dance.

Exit codes: 0 success, 1 command failure, 2 invalid arguments.
`

export type ModelCommandHandler = (argv: string[], repoRoot: string, env: NodeJS.ProcessEnv) => Promise<number>

export interface ModelCliIo {
  handlers?: {
    run: ModelCommandHandler
    prompt: ModelCommandHandler
    score: ModelCommandHandler
    judge: ModelCommandHandler
    capture: ModelCommandHandler
    compare: ModelCommandHandler
    probe: ModelCommandHandler
  }
  stdout?: (text: string) => void
  stderr?: (text: string) => void
}

/**
 * Dispatches `lab:model` subcommands.
 *
 * Use when:
 * - `bin/model.ts` or a test needs the subcommand router with injectable handlers and output.
 *
 * Returns:
 * - 0 on success, 2 with usage on stderr for invalid arguments, 1 when a handler throws.
 */
export async function runModelCli(
  argv: string[],
  repoRoot: string,
  env: NodeJS.ProcessEnv,
  io: ModelCliIo = {},
): Promise<number> {
  const stdout = io.stdout ?? ((text: string) => process.stdout.write(text))
  const stderr = io.stderr ?? ((text: string) => process.stderr.write(text))
  const handlers = io.handlers ?? {
    run: runRunCli,
    prompt: runPromptCli,
    score: runScoreCli,
    judge: runJudgeCli,
    capture: runCaptureCli,
    compare: runCompareCli,
    probe: runProbeCli,
  }

  const [command, ...rest] = argv
  if (command === 'help' || command === '--help' || command === '-h') {
    try {
      parseArgs({ args: rest, strict: true, allowPositionals: false })
    }
    catch (error) {
      stderr(`lab:model: ${errorMessageFrom(error) ?? 'invalid arguments'}\n\n${modelUsage}`)
      return 2
    }
    stdout(modelUsage)
    return 0
  }

  const handler = command !== undefined && Object.hasOwn(handlers, command) ? handlers[command as keyof typeof handlers] : undefined
  if (!handler) {
    stderr(`lab:model: ${command === undefined ? 'missing command' : `unknown command ${JSON.stringify(command)}`}\n\n${modelUsage}`)
    return 2
  }

  try {
    return await handler(rest, repoRoot, env)
  }
  catch (error) {
    stderr(`lab:model ${command}: ${errorMessageFrom(error) ?? 'model command failed'}\n`)
    return 1
  }
}
