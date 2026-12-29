import type { Rule, Scope } from 'eslint'

type Node = Parameters<Rule.RuleContext['sourceCode']['getAncestors']>[0]
type Identifier = Extract<Node, { type: 'Identifier' }>
type MemberExpression = Extract<Node, { type: 'MemberExpression' }>
type Property = Extract<Node, { type: 'Property' }>

/** The parts of the Vue parser's template nodes that the rule reads. */
interface TemplateExpression {
  /** The names that the expression does not declare. `variable` is set for one from `v-for` or a slot. */
  references: readonly { id: Identifier, variable: unknown }[]
}
interface TemplateListener extends Pick<Rule.RuleListener, 'MemberExpression'> {
  VExpressionContainer: (expression: TemplateExpression) => void
}
interface VueParserServices {
  defineTemplateBodyVisitor?: (template: TemplateListener, script: Rule.RuleListener) => Rule.RuleListener
}

/** Whether an expression that came out truthy, or falsy, establishes what a guard has to establish. */
type Fact = (expression: Node, truthy: boolean) => boolean

/** The function that performs the mind's reaction, on the model and on the scene that exposes it. */
const admission = 'reactToTouch'

/** Drops the TypeScript and optional-chaining nodes around an expression. ESTree has no types for the TypeScript ones. */
function unwrap(node: Node): Node {
  let inner = node
  while ((inner.type.startsWith('TS') || inner.type === 'ChainExpression') && 'expression' in inner && typeof inner.expression === 'object')
    inner = inner.expression
  return inner
}

function keyOf(node: Property | MemberExpression): string | undefined {
  const key = node.type === 'Property' ? node.key : node.property
  if (key.type === 'Literal')
    return String(key.value)
  return key.type === 'Identifier' && !node.computed ? key.name : undefined
}

function isFunction(node: Node) {
  return node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression'
}

function isLiteral(node: Node, value: unknown) {
  return node.type === 'Literal' && node.value === value
}

/** Whether nothing after this statement in its block runs. */
function leaves(statement: Node): boolean {
  if (statement.type === 'BlockStatement')
    return statement.body.some(leaves)
  return ['ReturnStatement', 'ThrowStatement', 'ContinueStatement', 'BreakStatement'].includes(statement.type)
}

/** The value of a `const`, or `undefined` for any other variable. */
function constantOf(variable: Scope.Variable | undefined): Node | undefined {
  const definition = variable?.defs[0]
  return definition?.type === 'Variable' && definition.parent.kind === 'const' && definition.node.id.type === 'Identifier' && definition.node.init
    ? unwrap(definition.node.init)
    : undefined
}

/**
 * One decider answers a touch on a Live2D character. Under Natural the scene only reports it, and the mind's answer
 * arrives through `reactToTouch`. Under the other drivers upstream's tracker answers at once. The rule reads one
 * component, and follows its own computed guards and constants. It does not see a reaction that starts in a helper from
 * another module, through a destructured method, or through a copy of the adapter's inputs.
 */
export const live2dTouch: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep each Live2D touch with the decider of the selected driver' },
    schema: [],
    messages: {
      upstream: 'Check that the performer declares no posture before this starts upstream\'s touch handling. Under Natural, a touch is only reported, so the capabilities declare a posture there whatever else they depend on.',
      poke: 'Only `reactToTouch` pokes the Natural adapter, after it checks that the intent\'s gesture is `poke`. Report a touch anywhere else.',
      admission: 'Only the stage calls `reactToTouch`, with the mind\'s intent. Report the touch here instead of answering it.',
      grant: 'Only `reactToTouch` grants a pet, on the intent\'s `start` phase. Any other write must be `false`.',
      pet: 'Pass the hand to Natural only while the pet is granted: a variable that starts as `false` and that `reactToTouch` sets.',
    },
  },
  create(context) {
    const { sourceCode } = context
    const moduleScope = sourceCode.scopeManager.scopes.find(scope => scope.type === 'module')

    function variableOf(node: Identifier): Scope.Variable | undefined {
      for (let scope: Scope.Scope | null = sourceCode.getScope(node); scope; scope = scope.upper) {
        const variable = scope.set.get(node.name)
        if (variable)
          return variable
      }
      return undefined
    }

    /** The function that a name of the component's setup stands for. */
    function setupFunction(name: string): Node | undefined {
      const variable = moduleScope?.set.get(name)
      const definition = variable?.defs[0]
      const node = definition?.type === 'FunctionName' ? definition.node : constantOf(variable)
      return node && isFunction(node) ? node : undefined
    }

    /** Where a variable is read or written. A Vue script has no JSX, whose names have another type. */
    function usesOf(variable: Scope.Variable | undefined) {
      return variable?.references.flatMap(reference => reference.identifier.type === 'Identifier'
        ? [{ node: reference.identifier, writes: reference.isWrite(), declares: !!reference.init }]
        : []) ?? []
    }

    function functionAround(node: Node): Node | undefined {
      return sourceCode.getAncestors(node).findLast(isFunction)
    }

    /** What `name.value` computes, when the name is a computed ref with one expression. */
    function computedValue(node: Node): Node | undefined {
      const object = node.type === 'MemberExpression' && keyOf(node) === 'value' ? unwrap(node.object) : undefined
      const call = object?.type === 'Identifier' ? constantOf(variableOf(object)) : undefined
      const getter = call?.type === 'CallExpression' && call.callee.type === 'Identifier' && call.callee.name === 'computed' ? call.arguments[0] : undefined
      if (getter?.type !== 'ArrowFunctionExpression')
        return undefined
      if (getter.body.type !== 'BlockStatement')
        return getter.body
      const [only, ...others] = getter.body.body
      return only?.type === 'ReturnStatement' && !others.length ? only.argument ?? undefined : undefined
    }

    function proves(expression: Node, truthy: boolean, fact: Fact): boolean {
      const node = unwrap(expression)
      if (fact(node, truthy))
        return true
      if (node.type === 'UnaryExpression' && node.operator === '!')
        return proves(node.argument, !truthy, fact)
      if (node.type === 'LogicalExpression' && node.operator !== '??') {
        const sides = [node.left, node.right]
        // A true `&&` and a false `||` settle both sides. Otherwise either side can be the reason.
        return (node.operator === '&&') === truthy
          ? sides.some(side => proves(side, truthy, fact))
          : sides.every(side => proves(side, truthy, fact))
      }
      if (node.type === 'Identifier') {
        const variable = variableOf(node)
        const value = constantOf(variable)
        // A constant of an outer function keeps the answer of an earlier moment.
        return !!value && variable?.scope.variableScope === sourceCode.getScope(node).variableScope && proves(value, truthy, fact)
      }
      const value = computedValue(node)
      return !!value && proves(value, truthy, fact)
    }

    /** Whether the code around and before a node, in its function, lets it run only when the fact holds. */
    function isGuarded(start: Node, fact: Fact): boolean {
      let node = start
      for (const parent of sourceCode.getAncestors(start).toReversed()) {
        if (isFunction(parent))
          return false
        if (parent.type === 'IfStatement' || parent.type === 'ConditionalExpression') {
          if (node !== parent.test && proves(parent.test, node === parent.consequent, fact))
            return true
        }
        else if (parent.type === 'LogicalExpression') {
          if (node === parent.right && parent.operator !== '??' && proves(parent.left, parent.operator === '&&', fact))
            return true
        }
        else if (parent.type === 'BlockStatement' || parent.type === 'Program') {
          const before = parent.body.slice(0, parent.body.findIndex(statement => statement === node))
          if (before.some(statement => statement.type === 'IfStatement' && leaves(statement.consequent) && proves(statement.test, false, fact)))
            return true
        }
        node = parent
      }
      return false
    }

    /** Whether an expression reads the selected driver: `live2dMotionDriver` from the settings, also under another name. */
    function isDriver(expression: Node): boolean {
      const node = unwrap(expression)
      const value = computedValue(node)
      if (value)
        return isDriver(value)
      const ref = node.type === 'MemberExpression' && keyOf(node) === 'value' ? unwrap(node.object) : undefined
      const definition = ref?.type === 'Identifier' ? variableOf(ref)?.defs[0] : undefined
      return definition?.type === 'Variable' && definition.node.id.type === 'ObjectPattern'
        && definition.node.id.properties.some(property => property.type === 'Property' && property.value === definition.name && keyOf(property) === 'live2dMotionDriver')
    }

    /** The selected driver is not Natural: it differs from `natural`, or it equals another driver. */
    const notNatural: Fact = (node, truthy) => {
      if (node.type !== 'BinaryExpression' || !['===', '!=='].includes(node.operator) || node.left.type === 'PrivateIdentifier')
        return false
      const [driver, name] = isDriver(node.left) ? [node.left, node.right] : [node.right, node.left]
      const equal = truthy === (node.operator === '===')
      return isDriver(driver) && name.type === 'Literal' && equal !== (name.value === 'natural')
    }

    /** Whether a selection of capabilities declares a posture whenever the driver is Natural, whatever else it checks. */
    function declaresPosture(selection: Node): boolean {
      const node = unwrap(selection)
      if (isGuarded(node, notNatural))
        return true
      if (node.type === 'ConditionalExpression')
        return declaresPosture(node.consequent) && declaresPosture(node.alternate)
      const definition = node.type === 'Identifier' ? variableOf(node)?.defs[0] : undefined
      if (definition?.type === 'ImportBinding' && definition.node.type === 'ImportSpecifier') {
        const { imported } = definition.node
        return imported.type === 'Identifier' && imported.name === 'LIVE2D_NATURAL_CAPABILITIES'
      }
      const value = computedValue(node)
      return !!value && declaresPosture(value)
    }

    /** The performer of the selected driver declares no posture, so the driver is not Natural. */
    const noPosture: Fact = (node, truthy) => {
      if (truthy || node.type !== 'MemberExpression' || keyOf(node) !== 'posture')
        return false
      const selection = computedValue(unwrap(node.object))
      return !!selection && declaresPosture(selection)
    }

    const admitting = setupFunction(admission)
    const isAdmitting = (node: Node) => !!admitting && functionAround(node) === admitting

    /** The mind's intent has this value under the key. */
    const intends = (key: 'gesture' | 'phase', value: string): Fact => (node, truthy) => {
      if (node.type !== 'BinaryExpression' || !['===', '!=='].includes(node.operator) || truthy !== (node.operator === '==='))
        return false
      const sides = [node.left, node.right].map(unwrap)
      const field = sides.find(side => side.type === 'MemberExpression' && keyOf(side) === key)
      const intent = field?.type === 'MemberExpression' ? unwrap(field.object) : undefined
      const definition = intent?.type === 'Identifier' ? variableOf(intent)?.defs[0] : undefined
      return definition?.type === 'Parameter' && definition.node === admitting && sides.some(side => isLiteral(side, value))
    }
    const poked = intends('gesture', 'poke')
    const started = intends('phase', 'start')

    /** The variables that hold the mind's grant: they start as `false`, and `reactToTouch` sets them. */
    const grants = new Set(moduleScope?.variables.filter((variable) => {
      const definition = variable.defs[0]
      return definition?.type === 'Variable' && !!definition.node.init && isLiteral(definition.node.init, false)
        && usesOf(variable).some(({ node, writes }) => writes && isAdmitting(node))
    }))
    const granted: Fact = (node, truthy) => {
      const variable = truthy && node.type === 'Identifier' ? variableOf(node) : undefined
      return !!variable && grants.has(variable)
    }

    /** Whether the value of `pet` holds no hand unless the pet is granted. */
    function keepsHand(value: Node): boolean {
      const node = unwrap(value)
      if (isLiteral(node, null) || (node.type === 'Identifier' && node.name === 'undefined') || isGuarded(node, granted))
        return true
      if (node.type === 'ConditionalExpression')
        return keepsHand(node.consequent) && keepsHand(node.alternate)
      const constant = node.type === 'Identifier' ? constantOf(variableOf(node)) : undefined
      return !!constant && functionAround(constant) === functionAround(node) && keepsHand(constant)
    }

    function isExposed(node: Node) {
      return sourceCode.getAncestors(node).some(parent => parent.type === 'CallExpression' && parent.callee.type === 'Identifier' && parent.callee.name === 'defineExpose')
    }

    function isUpstreamStart(node: MemberExpression) {
      if (keyOf(node) !== 'down')
        return keyOf(node) === 'setPointerCapture'
      const object = unwrap(node.object)
      const tracker = object.type === 'Identifier' ? constantOf(variableOf(object)) : undefined
      return tracker?.type === 'CallExpression' && tracker.callee.type === 'Identifier' && tracker.callee.name === 'createLive2DTouchGestureTracker'
    }

    /** Handlers with a report. A capture and a tracker start in one handler miss the same guard. */
    const unguarded = new Set<Node | undefined>()

    const visitor = {
      MemberExpression(node) {
        const key = keyOf(node)
        if (key === 'poke' && (!isAdmitting(node) || !isGuarded(node, poked)))
          context.report({ node, messageId: 'poke' })
        if (key === admission && !isExposed(node))
          context.report({ node, messageId: 'admission' })
        if (isUpstreamStart(node) && !isGuarded(node, noPosture) && !unguarded.has(functionAround(node))) {
          unguarded.add(functionAround(node))
          context.report({ node, messageId: 'upstream' })
        }
      },
    } satisfies Rule.RuleListener

    const script: Rule.RuleListener = {
      ...visitor,
      Program() {
        for (const { node, declares } of usesOf(moduleScope?.set.get(admission))) {
          if (!declares && !isExposed(node))
            context.report({ node, messageId: 'admission' })
        }
        for (const { node, writes, declares } of [...grants].flatMap(usesOf)) {
          if (!writes || declares)
            continue
          const write = sourceCode.getAncestors(node).at(-1)
          const value = write?.type === 'AssignmentExpression' && write.operator === '=' && write.left === node ? unwrap(write.right) : undefined
          const withdraws = !!value && isLiteral(value, false)
          const admitted = !!value && isAdmitting(node) && (proves(value, true, started) || isGuarded(node, started))
          if (!withdraws && !admitted)
            context.report({ node, messageId: 'grant' })
        }
      },
      Property(node) {
        if (node.parent.type === 'ObjectExpression' && keyOf(node) === 'pet' && !keepsHand(node.value))
          context.report({ node, messageId: 'pet' })
      },
    }
    const services = sourceCode.parserServices as VueParserServices | undefined
    return services?.defineTemplateBodyVisitor
      ? services.defineTemplateBodyVisitor({
          ...visitor,
          VExpressionContainer({ references }) {
            for (const { id, variable } of references) {
              if (id.name === admission && !variable)
                context.report({ node: id, messageId: 'admission' })
            }
          },
        }, script)
      : script
  },
}
