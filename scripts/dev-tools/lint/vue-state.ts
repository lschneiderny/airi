import type { Rule } from 'eslint'

type Callee = Parameters<NonNullable<Rule.RuleListener['CallExpression']>>[0]['callee']

/** The name that Vue exports the called function under. A bare name that the file does not declare counts as Vue's. */
function vueFunction(callee: Callee, sourceCode: Rule.RuleContext['sourceCode']): string | undefined {
  const name = callee.type === 'MemberExpression' ? callee.object : callee
  if (name.type !== 'Identifier')
    return undefined
  const definition = sourceCode.getScope(name).references.find(({ identifier }) => identifier === name)?.resolved?.defs[0]
  if (!definition)
    return callee === name ? name.name : undefined
  if (definition.type !== 'ImportBinding' || definition.parent.source.value !== 'vue')
    return undefined
  const member = definition.node.type === 'ImportNamespaceSpecifier' && callee.type === 'MemberExpression' && !callee.computed
    ? callee.property
    : definition.node.type === 'ImportSpecifier' && callee === name ? definition.node.imported : undefined
  return member?.type === 'Identifier' ? member.name : undefined
}

/** Require the named variables to be created by one of their listed Vue functions, under any import name. */
export const vueState: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: { description: 'Require in-memory Vue state for the named variables' },
    schema: [{ type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } }],
    messages: { constructor: 'Create {{ name }} with {{ allowed }} from Vue.' },
  },
  create(context) {
    const variables = new Map<string, string[]>(Object.entries(context.options[0] ?? {}))
    return {
      VariableDeclarator({ id, init }) {
        const allowed = id.type === 'Identifier' ? variables.get(id.name) : undefined
        if (id.type !== 'Identifier' || !allowed)
          return
        const created = init?.type === 'CallExpression' ? vueFunction(init.callee, context.sourceCode) : undefined
        if (!created || !allowed.includes(created))
          context.report({ node: id, messageId: 'constructor', data: { name: id.name, allowed: allowed.join(' or ') } })
      },
    }
  },
}
