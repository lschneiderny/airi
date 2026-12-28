import type { Rule } from 'eslint'

type CallExpression = Parameters<NonNullable<Rule.RuleListener['CallExpression']>>[0]
type Expression = CallExpression['arguments'][number]

function propertyName(node: Expression | CallExpression['callee']): string | undefined {
  if (node.type !== 'MemberExpression')
    return undefined
  if (!node.computed)
    return node.property.type === 'Identifier' ? node.property.name : undefined
  return node.property.type === 'Literal' ? String(node.property.value) : undefined
}

/** The text of a string literal, or of a `const` in the same file that holds one. */
function staticText(node: Expression | undefined, sourceCode: Rule.RuleContext['sourceCode']): string | undefined {
  if (node?.type === 'Literal' && typeof node.value === 'string')
    return node.value
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0)
    return node.quasis[0].value.cooked ?? undefined
  if (node?.type !== 'Identifier')
    return undefined
  for (let scope: ReturnType<typeof sourceCode.getScope> | null = sourceCode.getScope(node); scope; scope = scope.upper) {
    const variable = scope.set.get(node.name)
    if (!variable)
      continue
    const definition = variable.defs[0]
    if (definition?.type !== 'Variable' || definition.parent.kind !== 'const')
      return undefined
    const init = definition.node.init
    // One step only: a constant that names another constant is not followed.
    return init && init.type !== 'Identifier' ? staticText(init, sourceCode) : undefined
  }
  return undefined
}

/** Whether the value joins a list with commas. A separator known only at run time passes. */
function isJoinedList(node: Expression | undefined, sourceCode: Rule.RuleContext['sourceCode']): boolean {
  return node?.type === 'CallExpression'
    && node.callee.type === 'MemberExpression'
    && ['Identifier', 'ArrayExpression'].includes(node.callee.object.type)
    && propertyName(node.callee) === 'join'
    && (staticText(node.arguments[0], sourceCode) ?? ',') === ','
}

/** Whether a loop repeats the call. A function between the two is not followed, because it runs when it is called. */
function repeatsInLoop(call: Rule.Node): boolean {
  for (let node = call; node.parent && !node.type.includes('Function'); node = node.parent) {
    const { parent } = node
    const runsOnce = parent.type === 'ForStatement' ? parent.init : parent.type === 'ForOfStatement' || parent.type === 'ForInStatement' ? parent.right : undefined
    if (/^(?:For|While|DoWhile)/.test(parent.type) && node !== runsOnce)
      return true
  }
  return false
}

/**
 * Chromium keeps one value per switch, so a second `enable-features` write drops the features of the first. The owner
 * file, marked with `{ owner: true }`, writes the switch once from a joined list. Every other file writes it never.
 */
export const singleFeatureSwitch: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: { description: 'Require one combined write of the Chromium enable-features switch' },
    schema: [{ type: 'object', properties: { owner: { type: 'boolean' } }, additionalProperties: false }],
    messages: {
      elsewhere: 'Add the Chromium feature to enabledFeatures in main/index.ts. A second enable-features write replaces the first.',
      separate: 'Write one enable-features list, joined with commas. A separate write replaces the others.',
      repeated: 'The enable-features switch is already written in this file, and this write replaces it. Keep one combined write.',
      looped: 'Each pass of the loop replaces the enable-features switch. Write the combined list once, outside the loop.',
    },
  },
  create(context) {
    const owner = Boolean(context.options[0]?.owner)
    let written = false
    return {
      CallExpression(node) {
        const { callee } = node
        const name = callee.type === 'Identifier' ? callee.name : propertyName(callee)
        if (name !== 'appendSwitch' || staticText(node.arguments[0], context.sourceCode) !== 'enable-features')
          return
        if (!owner)
          context.report({ node, messageId: 'elsewhere' })
        else if (!isJoinedList(node.arguments[1], context.sourceCode))
          context.report({ node, messageId: 'separate' })
        else if (written)
          context.report({ node, messageId: 'repeated' })
        else if (repeatsInLoop(node))
          context.report({ node, messageId: 'looped' })
        written = true
      },
    }
  },
}
