import type { Rule, Scope } from 'eslint'

type Node = Parameters<Rule.RuleContext['sourceCode']['getAncestors']>[0]
type Identifier = Extract<Node, { type: 'Identifier' }>

/** The parts of the TypeScript parser's nodes that the rule reads. ESTree has no types for them. */
interface TypeScriptNode {
  type: string
  expression?: Node
  typeAnnotation?: Node
  typeName?: Node
  typeArguments?: { params: Node[] }
  types?: Node[]
  members?: Node[]
  /** The name and type of a constructor parameter that is also a field. */
  parameter?: Node
}

/** A node with a property name. */
interface Keyed {
  key: Node
  computed: boolean
}

/** Where a value or a type comes from: one of the two classes, or a node that lists its members. */
type Origin = 'MMDBody' | 'MMDStageAssembly' | Node

const composer = 'composeMMDStages'
const stageKeys = new Set<string | undefined>(['poseStages', 'surfaceStage'])
/** Utility types that keep the members of their first argument. */
const views = new Set(['Readonly', 'Partial', 'Required', 'NonNullable', 'Pick', 'Omit'])

function nameOf(node: Node): string | undefined {
  if (node.type === 'Literal')
    return String(node.value)
  if (node.type === 'PrivateIdentifier')
    return `#${node.name}`
  return node.type === 'Identifier' ? node.name : undefined
}

function keyOf({ key, computed }: Keyed): string | undefined {
  return computed && key.type !== 'Literal' ? undefined : nameOf(key)
}

function memberKey(node: Extract<Node, { type: 'MemberExpression' }>): string | undefined {
  return keyOf({ key: node.property, computed: node.computed })
}

function typeScript(node: Node): TypeScriptNode {
  return node as TypeScriptNode
}

/**
 * `MMDStageAssembly` composes the stages of an MMD scene and runs the frame around them, for the app and the headless
 * runner. A host that composes them itself skips the director section and drifts from the other host. The rule reports
 * `composeMMDStages` and the stages of an `MMDBody` outside the assembly. A body built for what it measures, and a
 * pipeline with other stages, pass. A stage property counts only on a value that this file traces to `MMDBody` or to the
 * body of an `MMDStageAssembly`: through names, casts, destructuring, class fields, object literals and local types. The
 * rule does not see a body that a call or an array returns, or that an object copy hides.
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

    // Guards against a name that takes its value from itself.
    const following = new Set<Node>()
    /** The values that a class gives its own fields, by class body. */
    const fieldWrites = new Map<Node, { key: string | undefined, value: Node }[]>()
    /** Checked at the end, when every field write is known. */
    const stageReads: { node: Node, from: () => Origin[] }[] = []

    function classAround(node: Node) {
      return sourceCode.getAncestors(node).findLast(ancestor => ancestor.type === 'ClassDeclaration' || ancestor.type === 'ClassExpression')
    }

    function ofClass(node: Extract<Node, { type: 'ClassDeclaration' | 'ClassExpression' }>): Origin[] {
      return [node.body, ...(node.superClass ? ofName(node.superClass) : [])]
    }

    /** What the name of a class or a type stands for. An import counts under the name that its module exports. */
    function ofName(node: Node): Origin[] {
      const definition = node.type === 'Identifier' ? variableOf(node)?.defs[0] : undefined
      const imported = definition?.type === 'ImportBinding' && definition.node.type === 'ImportSpecifier' ? definition.node.imported : node
      const name = imported.type === 'MemberExpression' ? memberKey(imported) : nameOf(imported)
      if (name === 'MMDBody' || name === 'MMDStageAssembly')
        return [name]
      const declared = definition?.node as Node | undefined
      if (declared?.type === 'ClassDeclaration')
        return ofClass(declared)
      if (!declared || !typeScript(declared).type.startsWith('TS'))
        return []
      return 'body' in declared ? [declared.body as Node] : ofType(declared)
    }

    function ofType(node: Node): Origin[] {
      const { type, typeAnnotation, typeName, typeArguments, types } = typeScript(node)
      if (type === 'TSTypeLiteral')
        return [node]
      if (types)
        return types.flatMap(originsOf)
      if (typeAnnotation)
        return originsOf(typeAnnotation)
      if (!typeName)
        return []
      const name = nameOf(typeName)
      return name && views.has(name) && typeArguments ? originsOf(typeArguments.params[0]) : ofName(typeName)
    }

    /** What a name or an object pattern takes from its type and from the value it is bound to. */
    function ofTarget(target: Node): Origin[] {
      const { typeAnnotation } = typeScript(target)
      const typed = typeAnnotation ? originsOf(typeAnnotation) : []
      const [pattern, parent] = sourceCode.getAncestors(target).slice(-2)
      if (parent?.type === 'VariableDeclarator' && parent.init)
        return [...typed, ...originsOf(parent.init)]
      if (parent?.type === 'AssignmentExpression' && parent.left === target)
        return [...typed, ...originsOf(parent.right)]
      if (parent?.type === 'Property' && pattern.type === 'ObjectPattern')
        return [...typed, ...ofField(ofTarget(pattern), keyOf(parent as Keyed))]
      return typed
    }

    function ofField(origins: Origin[], key: string | undefined): Origin[] {
      return key === undefined
        ? []
        : origins.flatMap((origin) => {
            if (typeof origin === 'string')
              return origin === 'MMDStageAssembly' && key === 'body' ? ['MMDBody'] : []
            const members = origin.type === 'ObjectExpression' ? origin.properties : typeScript(origin).members ?? ('body' in origin ? origin.body as Node[] : [])
            const written = (fieldWrites.get(origin) ?? []).filter(write => write.key === key).flatMap(({ value }) => originsOf(value))
            return [...written, ...members.flatMap((member) => {
              if (member.type === 'MethodDefinition' && member.kind === 'constructor') {
                return member.value.params.flatMap((param) => {
                  const { parameter } = typeScript(param)
                  return parameter && nameOf(parameter) === key ? ofTarget(parameter) : []
                })
              }
              if (!('key' in member) || keyOf(member as Keyed) !== key)
                return []
              const { typeAnnotation } = typeScript(member)
              const value = 'value' in member ? member.value as Node | null : null
              return [typeAnnotation, value].flatMap(part => part ? originsOf(part) : [])
            })]
          })
    }

    function follow(node: Node): Origin[] {
      const { type, expression } = typeScript(node)
      if (type.startsWith('TS'))
        return [...ofType(node), ...(expression ? originsOf(expression) : [])]
      switch (node.type) {
        case 'ChainExpression':
          return originsOf(node.expression)
        case 'NewExpression':
          return ofName(node.callee)
        case 'ObjectExpression':
          return [node]
        case 'ConditionalExpression':
          return [node.consequent, node.alternate].flatMap(originsOf)
        case 'LogicalExpression':
          return [node.left, node.right].flatMap(originsOf)
        case 'ThisExpression': {
          const owner = classAround(node)
          return owner ? ofClass(owner) : []
        }
        case 'MemberExpression':
          return ofField(originsOf(node.object), memberKey(node))
        case 'Identifier': {
          const variable = variableOf(node)
          const written = variable?.references.filter(reference => reference.writeExpr).map(({ identifier }) => identifier as Node)
          return [...new Set<Node>([...variable?.identifiers ?? [], ...written ?? []])].flatMap(ofTarget)
        }
        default:
          return []
      }
    }

    /** Where an expression or a type comes from, as far as this file tells. */
    function originsOf(node: Node): Origin[] {
      if (following.has(node))
        return []
      following.add(node)
      const origins = follow(node)
      following.delete(node)
      return origins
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
      AssignmentExpression({ left, right }) {
        if (left.type !== 'MemberExpression' || left.object.type !== 'ThisExpression')
          return
        const owner = classAround(left)?.body
        if (owner)
          fieldWrites.set(owner, [...fieldWrites.get(owner) ?? [], { key: memberKey(left), value: right }])
      },
      MemberExpression(node) {
        const key = memberKey(node)
        const parent = sourceCode.getAncestors(node).at(-1)
        const writes = parent?.type === 'AssignmentExpression' && parent.left === node
        if (key === composer)
          context.report({ node, messageId: 'compose' })
        // `MMDBody` writes its own stages.
        else if (!writes && stageKeys.has(key))
          stageReads.push({ node, from: () => originsOf(node.object) })
      },
      ObjectPattern(node) {
        for (const property of node.properties) {
          const key = property.type === 'Property' ? keyOf(property as Keyed) : undefined
          if (key === composer)
            context.report({ node: property, messageId: 'compose' })
          else if (stageKeys.has(key))
            stageReads.push({ node: property as Node, from: () => ofTarget(node) })
        }
      },
      'Program:exit': function () {
        for (const { node, from } of stageReads) {
          if (from().includes('MMDBody'))
            context.report({ node, messageId: 'stages' })
        }
      },
    }
  },
}
