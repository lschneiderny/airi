import type { Rule, Scope } from 'eslint'

type Node = Parameters<Rule.RuleContext['sourceCode']['getAncestors']>[0]
type Identifier = Extract<Node, { type: 'Identifier' }>
type MemberExpression = Extract<Node, { type: 'MemberExpression' }>
type ObjectPattern = Extract<Node, { type: 'ObjectPattern' }>
type Property = Extract<Node, { type: 'Property' }>

const composer = 'composeMMDStages'

/** Drops the TypeScript and optional-chaining nodes around an expression. ESTree has no types for the TypeScript ones. */
function unwrap(node: Node): Node {
  let inner = node
  while ((inner.type.startsWith('TS') || inner.type === 'ChainExpression') && 'expression' in inner && typeof inner.expression === 'object')
    inner = inner.expression
  return inner
}

function nameOf(node: Node): string | undefined {
  if (node.type === 'Literal')
    return String(node.value)
  return node.type === 'Identifier' ? node.name : undefined
}

function keyOf(node: Property | MemberExpression): string | undefined {
  const key = node.type === 'Property' ? node.key : node.property
  return node.computed && key.type !== 'Literal' ? undefined : nameOf(key)
}

/**
 * `MMDStageAssembly` composes the stages of an MMD scene and runs the frame around them, for the app and the headless
 * runner. A host that composes them itself skips the director section and drifts from the other host. The rule reports
 * `composeMMDStages` and the stages of an `MMDBody` outside the assembly. A body built for what it measures, and a
 * pipeline with other stages, pass. The rule reads one file: it does not see a body that a class field holds under
 * another name, that a helper returns without a type, or that an object copy hides.
 */
export const mmdStageAssembly: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: { description: 'Assemble an MMD stage only through MMDStageAssembly' },
    schema: [],
    messages: {
      compose: 'Only `MMDStageAssembly` composes the MMD stages. Construct the assembly with this host\'s inputs.',
      stages: 'Only `MMDStageAssembly` places the stages of an `MMDBody`. Construct the assembly and add this host\'s stages in `animator.bind`.',
    },
  },
  create(context) {
    const { sourceCode } = context

    function variableOf(node: Identifier): Scope.Variable | undefined {
      for (let scope: Scope.Scope | null = sourceCode.getScope(node); scope; scope = scope.upper) {
        const variable = scope.set.get(node.name)
        if (variable)
          return variable
      }
      return undefined
    }

    /** Whether a name stands for the class, under its own name or the name of its import. */
    function isBodyClass(node: Identifier): boolean {
      const definition = variableOf(node)?.defs[0]
      return definition?.type === 'ImportBinding' && definition.node.type === 'ImportSpecifier'
        ? nameOf(definition.node.imported) === 'MMDBody'
        : node.name === 'MMDBody'
    }

    /** Whether the type annotation of a name or a pattern names the class. */
    function isTypedBody(node: Node): boolean {
      const annotation = 'typeAnnotation' in node ? node.typeAnnotation as Node | undefined : undefined
      return !!annotation && sourceCode.getTokens(annotation).some(token => token.type === 'Identifier'
        && isBodyClass({ ...node, type: 'Identifier', name: token.value }))
    }

    /** Whether an object pattern takes its properties from a body. */
    function isBodyPattern(pattern: ObjectPattern, seen: Set<Scope.Variable>): boolean {
      if (isTypedBody(pattern))
        return true
      const parent = sourceCode.getAncestors(pattern).at(-1)
      if (parent?.type === 'VariableDeclarator')
        return !!parent.init && isBody(parent.init, seen)
      if (parent?.type === 'AssignmentExpression')
        return isBody(parent.right, seen)
      return parent?.type === 'Property' && keyOf(parent) === 'body'
    }

    function isBody(expression: Node, seen = new Set<Scope.Variable>()): boolean {
      const node = unwrap(expression)
      if (node.type === 'NewExpression') {
        const callee = unwrap(node.callee)
        return callee.type === 'Identifier' ? isBodyClass(callee) : callee.type === 'MemberExpression' && keyOf(callee) === 'MMDBody'
      }
      // The assembly and the test fixture both hand out their body under this name.
      if (node.type === 'MemberExpression')
        return keyOf(node) === 'body'
      const variable = node.type === 'Identifier' ? variableOf(node) : undefined
      if (!variable || seen.has(variable))
        return false
      seen.add(variable)
      return variable.identifiers.some((name) => {
        const parent = sourceCode.getAncestors(name).at(-1)
        return isTypedBody(name) || (parent?.type === 'Property' && sourceCode.getAncestors(name).at(-2)?.type === 'ObjectPattern' && keyOf(parent) === 'body')
      }) || variable.references.some(({ identifier, writeExpr }) => {
        const parent = identifier.type === 'Identifier' ? sourceCode.getAncestors(identifier).at(-1) : undefined
        // A name inside a pattern takes a part of the value, not the value.
        return !!writeExpr && (parent?.type === 'VariableDeclarator' || parent?.type === 'AssignmentExpression') && isBody(writeExpr, seen)
      })
    }

    return {
      ImportSpecifier(node) {
        if (nameOf(node.imported) === composer)
          context.report({ node, messageId: 'compose' })
      },
      ExportNamedDeclaration(node) {
        for (const specifier of node.source ? node.specifiers : []) {
          if (nameOf(specifier.local) === composer)
            context.report({ node: specifier, messageId: 'compose' })
        }
      },
      ExportAllDeclaration(node) {
        if (/(?:^|\/)stage-composition$/.test(String(node.source.value)))
          context.report({ node, messageId: 'compose' })
      },
      MemberExpression(node) {
        const key = keyOf(node)
        const parent = sourceCode.getAncestors(node).at(-1)
        const writes = parent?.type === 'AssignmentExpression' && parent.left === node
        if (key === composer)
          context.report({ node, messageId: 'compose' })
        // Only a body has a `surfaceStage`. A pipeline has `poseStages` too. `MMDBody` writes its own stages.
        else if (!writes && (key === 'surfaceStage' || (key === 'poseStages' && isBody(node.object))))
          context.report({ node, messageId: 'stages' })
      },
      ObjectPattern(node) {
        for (const property of node.properties) {
          const key = property.type === 'Property' ? keyOf(property) : undefined
          if (key === composer)
            context.report({ node: property, messageId: 'compose' })
          else if (key === 'surfaceStage' || (key === 'poseStages' && isBodyPattern(node, new Set())))
            context.report({ node: property, messageId: 'stages' })
        }
      },
    }
  },
}
