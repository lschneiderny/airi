import type { Rule } from 'eslint'

import { extname } from 'node:path'

import { scanTranslationKeys } from '../x18n-translation-keys'

/** The vue-i18n calls that `x18n check` reads keys from (its `vue-i18n` preset). */
const translateCalls = new Set(['t', '$t', 'tc', '$tc', 'te', '$te', 'tm', '$tm'])

type CallExpression = Parameters<NonNullable<Rule.RuleListener['CallExpression']>>[0]

interface VueParserServices {
  defineTemplateBodyVisitor?: (template: Rule.RuleListener, script: Rule.RuleListener) => Rule.RuleListener
}

function calleeName(node: CallExpression): string | undefined {
  const callee = node.callee
  if (callee.type === 'Identifier')
    return callee.name
  if (callee.type === 'MemberExpression' && !callee.computed && callee.property.type === 'Identifier')
    return callee.property.name
  return undefined
}

/** The offsets of the keys that string constants of the file complete. The x18n plugin of the repository checks them. */
function completedKeyOffsets(path: string, text: string): Set<number> {
  const extension = extname(path).slice(1)
  if (!['vue', 'ts', 'tsx'].includes(extension))
    return new Set()
  return new Set(scanTranslationKeys({ path, text, extension }, () => false).filter(usage => usage.dynamic === false).map(usage => usage.range.start))
}

/**
 * `x18n check` (run by `pnpm verify`) fails on a key missing from `en` only when the call names the key in full. A key
 * built at run time, such as `t(\`settings.x.${key}\`)`, hides a missing string until the page shows the raw key.
 * A key that only string constants of the same file complete, such as `t(\`${KEY}.title\`)`, is readable.
 */
export const noDynamicI18nKey: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: { description: 'Require translation keys that x18n can read' },
    schema: [],
    messages: {
      dynamic: 'x18n cannot check a translation key built at run time, so a key missing from en ships as raw text. Pass the full key as a string literal, for example t(\'settings.pages.foo.title\'). To choose a string by value, call t once per full key, for example { idle: () => t(\'x.idle\'), busy: () => t(\'x.busy\') }.',
    },
  },
  create(context) {
    let completed: Set<number> | undefined
    const visitor: Rule.RuleListener = {
      CallExpression(node) {
        const key = node.arguments[0]
        if (!key || !translateCalls.has(calleeName(node) ?? ''))
          return
        if (key.type === 'TemplateLiteral' && key.expressions.length > 0) {
          completed ??= completedKeyOffsets(context.filename, context.sourceCode.text)
          // The plugin gives the place of the text inside the backticks.
          if (!key.range || !completed.has(key.range[0] + 1))
            context.report({ node: key, messageId: 'dynamic' })
        }
        else if (key.type === 'BinaryExpression' && key.operator === '+') {
          context.report({ node: key, messageId: 'dynamic' })
        }
      },
    }
    // Vue templates reach a rule only through the Vue parser's template visitor.
    const services = context.sourceCode.parserServices as VueParserServices | undefined
    return services?.defineTemplateBodyVisitor ? services.defineTemplateBodyVisitor(visitor, visitor) : visitor
  },
}
