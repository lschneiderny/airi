import type { ChangedFile } from './lib/git'
import type { ScannedLine } from './private-data-plan'

import { babelParse, parse as parseVue } from 'vue/compiler-sfc'
import { parseDocument } from 'yaml'

type Statement = ReturnType<typeof babelParse>['program']['body'][number]
type Expression = Extract<Statement, { type: 'ExpressionStatement' }>['expression']
type ObjectProperty = Extract<Extract<Expression, { type: 'ObjectExpression' }>['properties'][number], { type: 'ObjectProperty' }>
type Value = ObjectProperty['key' | 'value'] | Extract<Expression, { type: 'CallExpression' }>['arguments'][number]

const pageFolder = /^(?:packages\/stage-pages\/src|apps\/stage-tamagotchi\/src\/renderer)\/pages\/(?:settings|devtools)(?:\/|\.vue$)/
const source = /^(?:packages\/[^/]+\/src|apps\/(?:stage-tamagotchi|stage-web-host|motion-review)\/src|scripts|engines\/stage-tamagotchi-godot|integrations\/minecraft\/src|plugins\/airi-plugin-web-extension\/src)\//
const generated = /\/(?:generated|vendor|addons|__fixtures__)\/|\.(?:gen|d)\.ts$/

/** The paths the README's support table keeps from upstream. A row such as `evals/*` names the directory. */
export function upstreamPaths(readme: string): string[] {
  return readme.split('\n').map(row => row.split('|')).filter(cells => cells[2]?.trim() === 'Kept').flatMap(cells => [...cells[1].matchAll(/`([^`]+)`/g)].map(match => match[1].replace(/\/\*$/, '')))
}

/** Whether the fork's rules cover `path`. The fork owns every instruction file, also under a path kept from upstream. */
export function inFork(path: string, kept: readonly string[]): boolean {
  return /(?:^|\/)(?:AGENTS|CLAUDE)\.md$/.test(path) || !kept.some(prefix => path === prefix || path.startsWith(`${prefix}/`))
}

/**
 * The router configs of the desktop app and the stage-pages tests skip `components/` folders, and route a component beside
 * a page. The desktop app also skips the stage-pages files it replaces, which are still pages in the other config.
 */
function isSettingsPage(path: string): boolean {
  return pageFolder.test(path) && !path.includes('/components/')
}

const pnpmValueFlags = new Set(['-C', '--dir', '--loglevel', '--reporter', '--workspace-concurrency'])
/** Words before the program a command starts: a variable, a flag, or a wrapper that starts the program after it. */
const commandPrefix = /^(?:\w+=.*|-.*|\/c|cross-env(?:-shell)?|env|exec|time|npx|pnpx|corepack|call|cmd(?:\.exe)?)$/is

/** Shell words that a command follows. The shell reads one only where a command starts and only without quotes. */
const controlWord = /^(?:if|then|elif|else|while|until|do|!|\{)$/

/**
 * The words of each command in a script, without their quotes or leading control words. A separator inside quotes stays
 * in its word.
 */
function commandWords(script: string): string[][] {
  const commands: string[][] = [[]]
  for (const [token] of script.matchAll(/(?:"(?:\\.|[^"\\])*"|'[^']*'|[^\s"'&|;()])+|[&|;()\n]/g)) {
    if (/^[&|;()\n]$/.test(token))
      commands.push([])
    else if (commands.at(-1)?.length || !controlWord.test(token))
      commands.at(-1)?.push(token.replace(/"((?:\\.|[^"\\])*)"|'([^']*)'/g, '$1$2'))
  }
  return commands
}

/**
 * Whether a command starts a `.cmd` shim or filters workspace packages through pnpm. Only the program counts, so an
 * argument may name a `.cmd` file or quote a command. Only pnpm's own flags count: a `--filter` after the script or
 * command name belongs to that command.
 */
function startsThroughShim(words: readonly string[]): boolean {
  const start = words.findIndex(word => !commandPrefix.test(word))
  if (start === -1)
    return false
  if (/\.cmd(?:\s|$)/i.test(words[start]))
    return true
  if (words[start] !== 'pnpm')
    return false
  for (let index = start + 1; index < words.length; index++) {
    const word = words[index]
    if (/^(?:--filter(?:-prod)?(?:=|$)|-F)/.test(word))
      return true
    if (pnpmValueFlags.has(word))
      index++
    else if (!word.startsWith('-') && !['run', 'exec', 'recursive'].includes(word))
      return startsThroughShim(words.slice(index))
  }
  return false
}

/** The value under type assertions such as `as const`, which do not exist at run time. */
function withoutType(node: Value | undefined): Value | undefined {
  return node?.type === 'TSAsExpression' || node?.type === 'TSSatisfiesExpression' ? withoutType(node.expression) : node
}

/** The text of a string literal or of a template without substitutions. */
function staticText(node: Value | undefined): string | undefined {
  const value = withoutType(node)
  if (value?.type === 'StringLiteral')
    return value.value
  return value?.type === 'TemplateLiteral' && !value.expressions.length ? value.quasis[0].value.cooked ?? undefined : undefined
}

/**
 * The value an object literal ends up with for a property. The last write wins, also from a spread object literal. A
 * spread or a computed key that is not a literal is not followed.
 */
function objectValue(node: Value | undefined, name: string): Value | undefined {
  const object = withoutType(node)
  let value: Value | undefined
  for (const property of object?.type === 'ObjectExpression' ? object.properties : []) {
    if (property.type === 'SpreadElement') {
      value = objectValue(property.argument, name) ?? value
    }
    else if (property.type === 'ObjectProperty') {
      const { computed, key } = property
      if ((!computed && key.type === 'Identifier' ? key.name : staticText(key)) === name)
        value = property.value
    }
  }
  return value
}

/** Keys the router reads at build time. It merges the macro into the route only for another key, and only an unquoted one. */
const buildTimeKeys = new Set(['name', 'path', 'alias', 'params'])

/**
 * The layout that the page's `definePage` macro puts over the route block, which may be an expression. The router reads
 * the macro only as a top-level statement.
 */
function macroLayout(script: string): string | undefined {
  if (!script.includes('definePage'))
    return undefined
  const { body } = babelParse(script, { sourceType: 'module', plugins: ['typescript'], errorRecovery: true }).program
  for (const statement of body) {
    const call = statement.type === 'ExpressionStatement' ? statement.expression : undefined
    if (call?.type !== 'CallExpression' || call.callee.type !== 'Identifier' || call.callee.name !== 'definePage')
      continue
    const [record] = call.arguments
    const properties = record?.type === 'ObjectExpression' ? record.properties : []
    if (!properties.some(property => property.type === 'ObjectProperty' && property.key.type === 'Identifier' && !buildTimeKeys.has(property.key.name)))
      return undefined
    const layout = objectValue(objectValue(record, 'meta'), 'layout')
    return layout && (staticText(layout) ?? `the expression ${script.slice(layout.start ?? 0, layout.end ?? 0)}`)
  }
  return undefined
}

function componentProblems(path: string, text: string): string[] {
  const { descriptor } = parseVue(text, { filename: path })
  const problems: string[] = []
  if ((descriptor.script || descriptor.scriptSetup) && descriptor.scriptSetup?.lang !== 'ts')
    problems.push(`${path} uses a script. Use <script setup lang="ts">.`)

  if (isSettingsPage(path)) {
    const routes = descriptor.customBlocks.filter(block => block.type === 'route')
    const route = routes[0]
    const doc = route?.lang === 'yaml' ? parseDocument(route.content) : undefined
    const block = routes.length === 1 && doc && !doc.errors.length ? doc.getIn(['meta', 'layout']) : undefined
    // Each message names its own source and layout, so an existing alternate layout excuses only itself.
    if (block !== 'settings')
      problems.push(`${path} needs a <route lang="yaml"> block with meta.layout set to settings (found: ${block ?? 'none'}). If it is not a page, move it into a components/ folder, which the router skips.`)
    const macro = macroLayout((descriptor.scriptSetup ?? descriptor.script)?.content ?? '')
    if (macro !== undefined && macro !== 'settings')
      problems.push(`${path} sets another layout in definePage, which the router puts over the route block (found: ${macro}). Remove it from definePage.`)
  }
  return problems
}

/**
 * Check the branch as a whole so a deleted companion file cannot disappear from incremental lint. `read` returns no text
 * for a tracked link, so only `isTracked` tells whether a file exists.
 */
export function projectProblems(changes: readonly ChangedFile[], isTracked: (path: string) => boolean, read: (path: string) => string | undefined, original: (path: string) => string): string[] {
  const problems: string[] = []
  const directories = new Set<string>()
  for (const { path, status } of changes) {
    if (/^.+\/(?:CLAUDE|AGENTS)\.md$/.test(path))
      directories.add(path.slice(0, path.lastIndexOf('/')))
    const entry = /^((?:packages|apps)\/[^/]+)\/(?:package\.json|README\.md)$/.exec(path)?.[1]
    if (entry && ((status === 'added' && path.endsWith('package.json')) || path.endsWith('README.md'))
      && read(`${entry}/package.json`) && !read(`${entry}/README.md`)?.trim()) {
      problems.push(`${entry} needs a README.md.`)
    }
    if (status === 'deleted')
      continue
    if (path === 'package.json') {
      const manifest: { scripts?: Record<string, string> } = JSON.parse(read(path) ?? '{}')
      for (const [key, value] of Object.entries(manifest.scripts ?? {})) {
        if (/^dev(?::|$)/.test(key) && commandWords(value).some(startsThroughShim))
          problems.push(`${key} must launch the workspace script through scripts/dev.mjs.`)
      }
    }
    if (path === 'scripts/package.json')
      problems.push('The repository root owns scripts. Remove scripts/package.json.')
    if (path.startsWith('plugins/airi-plugin-web-extension/.wxt/'))
      problems.push(`${path} is generated by WXT. Edit the source instead.`)
    if (!source.test(path) || generated.test(path))
      continue
    const name = path.slice(path.lastIndexOf('/') + 1)
    if (status === 'added' && /\.[cm]?[jt]sx?$/.test(name) && !/^[a-z0-9]+(?:[-.][a-z0-9]+)*$/.test(name))
      problems.push(`${path} needs a kebab-case filename.`)
    if (path.endsWith('.vue')) {
      const violations = componentProblems(path, read(path) ?? '')
      // A few existing pages use another layout. Reject only new problems.
      if (violations.length) {
        const existing = status === 'added' ? [] : componentProblems(path, original(path))
        problems.push(...violations.filter(message => !existing.includes(message)))
      }
    }
  }
  for (const dir of directories) {
    const companion = `${dir}/CLAUDE.md`
    if (isTracked(`${dir}/AGENTS.md`) ? !/^@AGENTS\.md(?:\r?\n)?$/.test(read(companion) ?? '') : isTracked(companion))
      problems.push(`${dir} needs both AGENTS.md and a CLAUDE.md containing only @AGENTS.md, or neither.`)
  }
  return problems
}

/** One package script with no flag of its own, inline in backticks or alone on a line, as in a fenced block. */
const standardCommand = /pnpm (?:run )?(?:-F|--filter)[ =][\w@/.-]+ (?:run )?(?:typecheck|build|test|test:run)/.source
const listedCommand = new RegExp(`\`${standardCommand}\`|^\\s*(?:\\$ )?${standardCommand}\\s*(?:#.*)?$`)

/** A story or scenario that reproduces an operating system's look may declare and use that system's fonts. */
const reproduction = /\.story\.vue$|\/scenarios-/

/** Only additions count. Existing UI and older comments stay outside an unrelated change. */
export function addedSourceProblems(lines: readonly ScannedLine[], read: (path: string) => string | undefined): string[] {
  const problems: string[] = []
  for (const { path, text, line } of lines) {
    const at = `${path}:${line}`
    if (/(?:^|\/)AGENTS\.md$/.test(path) && listedCommand.test(text))
      problems.push(`${at} omit standard package commands from guidance.`)
    if (/(?:^|\/)package\.json$/.test(path) && /^\s*"@fontsource(?:-variable)?\//.test(text))
      problems.push(`${at} use the fonts from the shared preset.`)
    if (!source.test(path) || generated.test(path))
      continue
    const script = /\.(?:[cm]?[jt]sx?|vue)$/.test(path)
    if (script && /^\s*\/\/ NOTICE:\s*$/.test(text)) {
      const details = read(path)?.split('\n').slice(line, line + 4) ?? []
      if (details.length !== 4 || details.some(detail => !/^\s*\/\/\s*\S/.test(detail)))
        problems.push(`${at} follow NOTICE with four comment lines giving the reason, cause, source and removal condition.`)
    }
    if (script && !/^\s*(?:\/\/|\*)/.test(text) && /\b24\s*\*\s*60\s*\*\s*60\s*\*\s*1_?000\b/.test(text.replace(/(["'`]).*?\1|\/\/.*$/g, '')))
      problems.push(`${at} use date-fns or millisecondsInDay from date-fns/constants.`)
    if (script && /^\s*(?:\/\/|\/\*+|\*|<!--)\s*={5,}/.test(text))
      problems.push(`${at} remove the divider comment.`)
    const styled = /\.(?:vue|css|scss)$/.test(path) && !reproduction.test(path)
    if (styled && /(?:^|[;{"])\s*font-family\s*:\s*(?:['"]|(?!var\(|inherit\b|unset\b|initial\b|revert\b)[a-z])/i.test(text))
      problems.push(`${at} set font families with the shared font utilities.`)
    if (styled && /^\s*@font-face\b|fonts\.(?:googleapis|gstatic)\.com\//i.test(text))
      problems.push(`${at} use the bundled fonts or configure an approved family in the shared preset.`)
    if (path.endsWith('.vue') && !path.endsWith('.story.vue') && !/^\s*(?:\/\/|\*)/.test(text) && /\.createAnalyser\s*\(|new\s+AnalyserNode\s*\(/.test(text))
      problems.push(`${at} consume spectrum data from the audio pipeline.`)
  }
  return problems
}

const conventional = /^(?:feat|fix|refactor|test|docs|chore|perf|build|ci|style|revert)$/

export function historyProblems(branch: string | null, subjects: readonly string[]): string[] {
  const problems: string[] = []
  if (branch && branch !== 'main') {
    const parts = branch.split('/')
    if (parts.length !== 3 || !conventional.test(parts[1]))
      problems.push(`Branch ${branch}: use username/type/short-name with a Conventional Commit type.`)
  }
  for (const subject of subjects) {
    const match = /^([a-z]+)(?:\([^)]+\))?!?: \S/.exec(subject)
    if (!match || !conventional.test(match[1]) || /\p{Extended_Pictographic}|: :[a-z_]+:/u.test(subject))
      problems.push(`Commit "${subject}": use a Conventional Commit subject without gitmoji.`)
  }
  return problems
}
