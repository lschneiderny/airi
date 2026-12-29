import type { Rule, Scope } from 'eslint'

type Node = Parameters<Rule.RuleContext['sourceCode']['getAncestors']>[0]
type Identifier = Extract<Node, { type: 'Identifier' }>
type MemberExpression = Extract<Node, { type: 'MemberExpression' }>
type Property = Extract<Node, { type: 'Property' }>

/** The parts of the Vue parser's template nodes that the rule reads. */
interface TemplateDirective {
  key: { name: { name: string } }
  value: { expression: Node | null } | null
}
interface TemplateListener {
  'VAttribute[directive=true]': (directive: TemplateDirective) => void
}
interface TemplateExpression {
  type: 'VExpressionContainer'
  /** The names that the expression does not declare. `variable` is set for one from `v-for` or a slot. */
  references: readonly { id: unknown, variable: unknown }[]
}

interface VueParserServices {
  defineTemplateBodyVisitor?: (template: TemplateListener, script: Rule.RuleListener) => Rule.RuleListener
}

interface Selection {
  /** The state that holds the selected provider, model, and voice. */
  state: ReadonlySet<string>
  /** The actions that commit a selection. */
  commands: ReadonlySet<string>
}

/** The stores that hold a selection, by the name of the function that returns them. */
const selections = new Map<string, Selection>([
  ['useSpeechStore', {
    state: new Set(['activeSpeechProvider', 'activeSpeechModel', 'activeSpeechVoiceId', 'activeSpeechVoice']),
    commands: new Set(['selectSource', 'selectProviderModel']),
  }],
  ['useHearingStore', {
    state: new Set(['activeTranscriptionProvider', 'activeTranscriptionModel', 'activeCustomModelName']),
    commands: new Set(),
  }],
])

/** What an expression stands for, as far as the file tells. */
type Meaning
  = | { type: 'module' }
    /** Something imported under this exported name. */
    | { type: 'import', name: string }
    | { type: 'store', selection: Selection }
    /** The result of `storeToRefs`. */
    | { type: 'refs', selection: Selection }
    | { type: 'ref', name: string }
    /** A selected value in the store, or a part of the selected voice object. */
    | { type: 'state', name: string }
    | { type: 'command', name: string }
    /** What object rest makes. Its own properties are local, and an object or a method in one is still the original's. */
    | { type: 'copy', of: Meaning }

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

/** The names and properties that an assignment to this pattern writes. */
function targetsOf(pattern: Node): Node[] {
  const node = unwrap(pattern)
  switch (node.type) {
    case 'ObjectPattern':
      return node.properties.flatMap(property => targetsOf(property.type === 'Property' ? property.value : property.argument))
    case 'ArrayPattern':
      return node.elements.flatMap(element => element ? targetsOf(element) : [])
    case 'AssignmentPattern':
      return targetsOf(node.left)
    case 'RestElement':
      return targetsOf(node.argument)
    default:
      return [node]
  }
}

/**
 * A preview on a provider page plays or transcribes with the inputs of that page. Writing the active provider, model, or
 * voice would change what she speaks with or how she hears. The rule follows the speech and hearing stores through
 * imports, aliases, and refs of one file. It does not see a write inside a helper that gets the store or a ref.
 */
export const previewSelection: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep provider previews from changing the active provider, model, or voice' },
    schema: [],
    messages: {
      write: 'A provider preview must not change {{name}}. Keep the choice in a local ref, or in the provider configuration.',
      command: 'A provider preview must not call {{name}}, which commits a selection. Pass the provider, model, and voice to the preview request.',
    },
  },
  create(context) {
    const { sourceCode } = context
    // Guards against a variable that names itself.
    const following = new Set<Scope.Variable>()

    /** The template expression around a node, or `undefined` in the script. */
    function templateOf(node: Node): TemplateExpression | undefined {
      let around: unknown = node
      while (around && typeof around === 'object') {
        if ('type' in around && around.type === 'VExpressionContainer')
          return around as TemplateExpression
        around = 'parent' in around ? around.parent : undefined
      }
      return undefined
    }

    function variableOf(node: Identifier): Scope.Variable | undefined {
      const template = templateOf(node)
      if (template) {
        const reference = template.references.find(({ id }) => id === node)
        return reference && !reference.variable
          ? sourceCode.scopeManager.scopes.find(scope => scope.type === 'module')?.set.get(node.name)
          : undefined
      }
      for (let scope: Scope.Scope | null = sourceCode.getScope(node); scope; scope = scope.upper) {
        const variable = scope.set.get(node.name)
        if (variable)
          return variable
      }
      return undefined
    }

    function memberOf(object: Meaning | undefined, key: string | undefined): Meaning | undefined {
      if (object?.type === 'copy')
        return memberOf(object.of, key)
      if (object?.type === 'state')
        return object
      if (!object || key === undefined)
        return undefined
      if (object.type === 'module')
        return { type: 'import', name: key }
      if (object.type === 'store') {
        if (key === '$state')
          return object
        if (object.selection.commands.has(key))
          return { type: 'command', name: key }
        return object.selection.state.has(key) ? { type: 'state', name: key } : undefined
      }
      if (object.type === 'refs')
        return object.selection.state.has(key) ? { type: 'ref', name: key } : undefined
      return object.type === 'ref' && key === 'value' ? { type: 'state', name: object.name } : undefined
    }

    function meaningOfVariable(variable: Scope.Variable): Meaning | undefined {
      const definition = variable.defs[0]
      if (definition?.type === 'ImportBinding') {
        if (definition.node.type === 'ImportNamespaceSpecifier')
          return { type: 'module' }
        if (definition.node.type !== 'ImportSpecifier')
          return undefined
        const { imported } = definition.node
        return { type: 'import', name: imported.type === 'Identifier' ? imported.name : String(imported.value) }
      }
      // `store.$patch(state => ...)` gives the store's state to its callback.
      if (definition?.type === 'Parameter') {
        const call = sourceCode.getAncestors(definition.node).at(-1)
        return call?.type === 'CallExpression' && call.arguments[0] === definition.node && definition.node.params[0] === definition.name
          ? patchedStore(call)
          : undefined
      }
      if (definition?.type !== 'Variable')
        return undefined

      const { id, init } = definition.node
      // A variable that gets another value can hold a copy, so a selected value counts only in one that keeps its first.
      const replacements = variable.references.filter(reference => reference.isWrite() && !reference.init).length
      const keepsValue = replacements <= (init ? 0 : 1)
      const held = (meaning: Meaning | undefined) => keepsValue || meaning?.type !== 'state' ? meaning : undefined
      if (id.type === 'ObjectPattern' && init) {
        const property = id.properties.find(property => targetsOf(property.type === 'Property' ? property.value : property)[0] === definition.name)
        const object = meaningOf(init)
        const meaning = property && held(property.type === 'Property' ? memberOf(object, keyOf(property)) : object)
        const isRest = sourceCode.getAncestors(definition.name).at(-1)?.type === 'RestElement'
        return meaning && isRest ? { type: 'copy', of: meaning } : meaning
      }
      if (id.type !== 'Identifier')
        return undefined
      // A `let` can get the store later.
      return variable.references
        .flatMap(({ writeExpr }) => writeExpr ? [held(meaningOf(writeExpr))] : [])
        .find(meaning => meaning)
    }

    function meaningOf(start: Node): Meaning | undefined {
      const node = unwrap(start)
      if (node.type === 'MemberExpression')
        return memberOf(meaningOf(node.object), keyOf(node))
      if (node.type === 'Identifier') {
        const variable = variableOf(node)
        if (!variable || following.has(variable))
          return undefined
        following.add(variable)
        try {
          const meaning = meaningOfVariable(variable)
          // A template unwraps a ref, so its name reads and writes the value.
          return meaning?.type === 'ref' && templateOf(node) ? { type: 'state', name: meaning.name } : meaning
        }
        finally {
          following.delete(variable)
        }
      }
      if (node.type !== 'CallExpression')
        return undefined
      const callee = meaningOf(node.callee)
      if (callee?.type !== 'import')
        return undefined
      const selection = selections.get(callee.name)
      if (selection)
        return { type: 'store', selection }
      const [argument, key] = node.arguments
      const store = argument && ['storeToRefs', 'toRefs', 'toRef'].includes(callee.name) ? meaningOf(argument) : undefined
      if (store?.type !== 'store')
        return undefined
      const refs: Meaning = { type: 'refs', selection: store.selection }
      if (callee.name !== 'toRef')
        return refs
      return key?.type === 'Literal' ? memberOf(refs, String(key.value)) : undefined
    }

    function patchedStore(call: Extract<Node, { type: 'CallExpression' }>): Meaning | undefined {
      const callee = unwrap(call.callee)
      // The `$patch` of a copy changes the store, which `$state` stands for.
      const object = callee.type === 'MemberExpression' && keyOf(callee) === '$patch' ? memberOf(meaningOf(callee.object), '$state') : undefined
      return object?.type === 'store' ? object : undefined
    }

    /** Whether a template name holds a ref. Vue unwraps it, so an assignment to the name writes the ref's value. */
    function isUnwrappedRef(node: Node): boolean {
      const variable = node.type === 'Identifier' && templateOf(node) ? variableOf(node) : undefined
      return !!variable && meaningOfVariable(variable)?.type === 'ref'
    }

    /** Reports a selected value that an assignment to this pattern, or its deletion, changes. */
    function checkWrite(pattern: Node) {
      for (const target of targetsOf(pattern)) {
        const written = meaningOf(target)
        // Any other assignment to a bare name changes a variable of the file.
        const isShared = target.type === 'MemberExpression' ? meaningOf(target.object)?.type !== 'copy' : isUnwrappedRef(target)
        if (written?.type === 'state' && isShared)
          context.report({ node: target, messageId: 'write', data: { name: written.name } })
      }
    }

    /** Reports the selected values that an object literal brings into the store. */
    function checkMerge(store: Meaning | undefined, source: Node | undefined) {
      const values = source && unwrap(source)
      if (store?.type !== 'store' || values?.type !== 'ObjectExpression')
        return
      for (const property of values.properties) {
        const name = property.type === 'Property' ? keyOf(property) : undefined
        if (name !== undefined && store.selection.state.has(name))
          context.report({ node: property, messageId: 'write', data: { name } })
      }
    }

    function checkCommand(node: Node, callee: Node) {
      const command = meaningOf(callee)
      if (command?.type === 'command')
        context.report({ node, messageId: 'command', data: { name: command.name } })
    }

    const visitor: Rule.RuleListener = {
      AssignmentExpression(node) {
        checkWrite(node.left)
        // Pinia patches the store with an object given to `$state`, the only member that stands for the store.
        if (node.left.type === 'MemberExpression')
          checkMerge(meaningOf(node.left), node.right)
      },
      UpdateExpression: node => checkWrite(node.argument),
      UnaryExpression(node) {
        if (node.operator === 'delete')
          checkWrite(node.argument)
      },
      ForOfStatement: node => checkWrite(node.left),
      CallExpression(node) {
        checkCommand(node, node.callee)
        checkMerge(patchedStore(node), node.arguments[0])
        const callee = unwrap(node.callee)
        const [target, ...sources] = node.arguments
        if (target && callee.type === 'MemberExpression' && callee.object.type === 'Identifier' && callee.object.name === 'Object' && keyOf(callee) === 'assign') {
          const written = meaningOf(target)
          // A selected voice is the store's own object, so any source changes it.
          if (written?.type === 'state' && sources.length > 0)
            context.report({ node: target, messageId: 'write', data: { name: written.name } })
          sources.forEach(source => checkMerge(written, source))
        }
      },
    }
    const template: TemplateListener = {
      ...visitor,
      'VAttribute[directive=true]': ({ key, value }) => {
        if (!value?.expression)
          return
        if (key.name.name === 'model')
          checkWrite(value.expression)
        // `@select="store.selectSource"` calls the command with the event.
        else if (key.name.name === 'on')
          checkCommand(value.expression, value.expression)
      },
    }
    const services = sourceCode.parserServices as VueParserServices | undefined
    return services?.defineTemplateBodyVisitor ? services.defineTemplateBodyVisitor(template, visitor) : visitor
  },
}
