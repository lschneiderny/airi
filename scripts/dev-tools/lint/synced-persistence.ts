import type { Rule, Scope } from 'eslint'

import { dirname, resolve } from 'node:path'

type Node = Parameters<Rule.RuleContext['sourceCode']['getAncestors']>[0]
type ObjectExpression = Extract<Node, { type: 'ObjectExpression' }>
type Property = Extract<ObjectExpression['properties'][number], { type: 'Property' }>

interface PersistentComposable {
  /** The position of the options argument. */
  options: number
  /** The option that stops the ref from following other windows. It defaults to true. */
  listen: 'listenToChanges' | 'listenToStorageChanges'
}

/** The composables that follow storage changes, by the module that exports them. */
const persistentComposables = new Map<unknown, Map<string, PersistentComposable>>([
  ['@proj-airi/stage-shared/storage', new Map([
    ['useProfileSetting', { options: 2, listen: 'listenToChanges' }],
    ['useDeviceSetting', { options: 2, listen: 'listenToChanges' }],
    ['useModelScopedSetting', { options: 3, listen: 'listenToChanges' }],
    ['useVersionedProfileSetting', { options: 2, listen: 'listenToChanges' }],
    ['useVersionedDeviceSetting', { options: 2, listen: 'listenToChanges' }],
    ['useProfileCharactersRef', { options: 0, listen: 'listenToChanges' }],
  ])],
  ['@proj-airi/stage-shared/composables', new Map([
    ['useLocalStorageManualReset', { options: 2, listen: 'listenToStorageChanges' }],
    ['useModelScopedLocalStorage', { options: 3, listen: 'listenToStorageChanges' }],
    ['useModelScopedLocalStorageManualReset', { options: 3, listen: 'listenToStorageChanges' }],
    ['useVersionedLocalStorage', { options: 2, listen: 'listenToStorageChanges' }],
    ['useVersionedLocalStorageManualReset', { options: 2, listen: 'listenToStorageChanges' }],
  ])],
  ['@vueuse/core', new Map([
    ['useLocalStorage', { options: 2, listen: 'listenToStorageChanges' }],
    ['useStorage', { options: 3, listen: 'listenToStorageChanges' }],
    ['useStorageAsync', { options: 3, listen: 'listenToStorageChanges' }],
  ])],
])

/** The package path of a relative import that leads into the storage or composables of `stage-shared`. */
function moduleOf(source: unknown, filename: string): unknown {
  if (typeof source !== 'string' || !source.startsWith('.'))
    return source
  const [, module] = /\/packages\/stage-shared\/src\/(storage|composables)(?:\/|$)/.exec(resolve(dirname(filename), source)) ?? []
  return module ? `@proj-airi/stage-shared/${module}` : source
}

/** Vue functions that return the given ref, or a proxy of it. Pinia replicates the result; it does not replicate a `computed`. */
const refWrappers = new Set(['readonly', 'shallowReadonly', 'markRaw'])
/** Vue functions whose object argument becomes state, so a ref inside it is state too. */
const objectWrappers = new Set(['ref', 'shallowRef', 'toRef', 'reactive', 'shallowReactive'])
/** The object wrappers that return a proxy, which `toRaw` takes off again. */
const proxies = new Set(['reactive', 'shallowReactive'])

/** Where a value sits: in the object that a setup store returns, there without its proxy, or inside its state. */
type Place = 'setup' | 'raw' | 'state'

function isFunction(node: Node | undefined) {
  return node?.type === 'FunctionDeclaration' || node?.type === 'FunctionExpression' || node?.type === 'ArrowFunctionExpression'
}

/** Drops the TypeScript and optional-chaining nodes around an expression. ESTree has no types for the TypeScript ones. */
function unwrap(node: Node): Node {
  let inner = node
  while ((inner.type.startsWith('TS') || inner.type === 'ChainExpression') && 'expression' in inner && typeof inner.expression === 'object')
    inner = inner.expression
  return inner
}

function keyOf(node: Property | Extract<Node, { type: 'MemberExpression' }>): string | undefined {
  const key = node.type === 'Property' ? node.key : node.property
  if (key.type === 'Literal')
    return String(key.value)
  return key.type === 'Identifier' && !node.computed ? key.name : undefined
}

/** Reads values and calls of one file through constants and aliases. It does not follow a call into its function. */
function createReader(sourceCode: Rule.RuleContext['sourceCode']) {
  // Guards against a constant that names itself, directly, through a property, or through a spread.
  const following = new Set<Scope.Variable | Node>()

  /** Runs a step of a trace, or gives `repeated` when the trace is already inside that step. */
  function guard<T>(step: Scope.Variable | Node, run: () => T, repeated: T): T {
    if (following.has(step))
      return repeated
    following.add(step)
    try {
      return run()
    }
    finally {
      following.delete(step)
    }
  }

  function variableOf(node: Extract<Node, { type: 'Identifier' }>): Scope.Variable | undefined {
    for (let scope: Scope.Scope | null = sourceCode.getScope(node); scope; scope = scope.upper) {
      const variable = scope.set.get(node.name)
      if (variable)
        return variable
    }
    return undefined
  }

  /**
   * The values that a read of a variable can see, judged by position. An assignment statement replaces the earlier
   * values when its own block also holds the read. Any other assignment, such as one in a branch, only adds a value.
   */
  function valuesAt(read: Extract<Node, { type: 'Identifier' }>, variable: Scope.Variable): Node[] {
    const { variableScope } = variable.scope
    const [start] = sourceCode.getRange(read)
    const around = sourceCode.getAncestors(read)
    // A function declaration can run before the statements above it, so the blocks outside it order nothing.
    const blocks: Node[] = around.slice(around.findLastIndex(node => node.type === 'FunctionDeclaration') + 1)
      .filter(node => node.type === 'Program' || node.type === 'BlockStatement' || node.type === 'SwitchCase')
    // A nested function reads the variable later, and a loop can come back to the read.
    const readsOnce = sourceCode.getScope(read).variableScope === variableScope && !around.some(node => /^(?:For|While|DoWhile)/.test(node.type))

    const writes = variable.references.flatMap(({ from, identifier, writeExpr }) => {
      if (!writeExpr || identifier.type !== 'Identifier')
        return []
      const [block, statement, assignment] = sourceCode.getAncestors(identifier).slice(-3)
      const [, end] = sourceCode.getRange(writeExpr)
      // A nested function can assign at any time.
      const ordered = from.variableScope === variableScope
      const replaces = ordered && end <= start && blocks.includes(block) && statement.type === 'ExpressionStatement'
        && assignment.type === 'AssignmentExpression' && assignment.operator === '=' && assignment.left === identifier
      return [{ value: writeExpr, end, ordered, replaces }]
    })
    const replaced = Math.max(0, ...writes.filter(write => write.replaces).map(write => write.end))
    return writes
      .filter(({ end, ordered }) => !ordered || (end >= replaced && (end <= start || !readsOnce)))
      .map(({ value }) => value)
  }

  /** The node behind constants and properties of constant objects, or the last node that it can reach. */
  function follow(start: Node): Node {
    const node = unwrap(start)
    if (node.type === 'MemberExpression') {
      return guard(node, () => {
        const key = keyOf(node)
        const value = key === undefined ? undefined : read(node.object, key)
        return value ? follow(value) : node
      }, node)
    }
    if (node.type !== 'Identifier')
      return node
    const variable = variableOf(node)
    const definition = variable?.defs[0]
    if (definition?.type === 'FunctionName')
      return definition.node
    if (!variable || definition?.type !== 'Variable' || definition.parent.kind !== 'const' || !definition.node.init)
      return node
    const { id, init } = definition.node
    return guard(variable, () => {
      if (id.type === 'Identifier')
        return follow(init)
      const property = id.type === 'ObjectPattern' ? id.properties.find(property => property.type === 'Property' && property.value === definition.name) : undefined
      const key = property?.type === 'Property' ? keyOf(property) : undefined
      const value = key === undefined ? undefined : read(init, key)
      return value ? follow(value) : node
    }, node)
  }

  /**
   * The properties that an object literal ends up with. A spread or a computed key that the file does not tell can
   * replace an earlier property, which is then not `certain`, or add one, which leaves the object `open`.
   */
  function propertiesOf(object: ObjectExpression): { named: Map<string, { property: Property, certain: boolean }>, open: boolean } {
    const named = new Map<string, { property: Property, certain: boolean }>()
    let open = false
    for (const property of object.properties) {
      const key = property.type === 'Property' ? keyOf(property) : undefined
      const spread = property.type === 'SpreadElement' ? follow(property.argument) : undefined
      const inner = spread?.type === 'ObjectExpression' ? guard(object, () => propertiesOf(spread), undefined) : undefined
      if (key === undefined && (!inner || inner.open)) {
        open = true
        named.forEach(entry => entry.certain = false)
      }
      if (property.type === 'Property' && key !== undefined)
        named.set(key, { property, certain: true })
      inner?.named.forEach((entry, name) => named.set(name, entry))
    }
    return { named, open }
  }

  /** The value of a property: `undefined` when the object lacks it, `null` when the file does not tell. */
  function read(start: Node, key: string): Node | undefined | null {
    const object = follow(start)
    if (object.type !== 'ObjectExpression')
      return null
    const { named, open } = propertiesOf(object)
    const entry = named.get(key)
    if (!entry)
      return open ? null : undefined
    return entry.certain ? entry.property.value : null
  }

  /** Whether a switch that defaults to true is on. A switch that the file does not tell counts as off. */
  function isOn(options: Node | undefined, key: string): boolean {
    if (!options || isUndefined(options))
      return true
    const value = read(options, key)
    if (value === null)
      return false
    return !value || isUndefined(value) || isTrue(value)
  }

  function isTrue(node: Node): boolean {
    const value = follow(node)
    return value.type === 'Literal' && value.value === true
  }

  /** Whether the node is this global. A local variable of the same name is not. */
  function isGlobal(node: Node, names: readonly string[]): boolean {
    const value = follow(node)
    return value.type === 'Identifier' && names.includes(value.name) && !variableOf(value)?.defs.length
  }

  function isUndefined(node: Node): boolean {
    return isGlobal(node, ['undefined'])
  }

  /** The module and exported name behind a callee, under any import name. */
  function importOf(callee: Node): { source: unknown, name: string | undefined } | undefined {
    const target = follow(callee)
    const local = target.type === 'MemberExpression' ? follow(target.object) : target
    const definition = local.type === 'Identifier' ? variableOf(local)?.defs[0] : undefined
    if (definition?.type !== 'ImportBinding')
      return undefined
    const source = definition.parent.source.value
    if (target.type === 'MemberExpression')
      return definition.node.type === 'ImportNamespaceSpecifier' ? { source, name: keyOf(target) } : undefined
    if (definition.node.type !== 'ImportSpecifier')
      return undefined
    const { imported } = definition.node
    return { source, name: imported.type === 'Identifier' ? imported.name : String(imported.value) }
  }

  /** Visits a node and its children until `visit` returns false for a branch. */
  function walk(node: Node, visit: (node: Node) => boolean | void) {
    if (visit(node) === false)
      return
    for (const key of sourceCode.visitorKeys[node.type] ?? []) {
      for (const child of [Reflect.get(node, key)].flat()) {
        if (child)
          walk(child, visit)
      }
    }
  }

  /** The values that a function returns, without those of the functions inside it. */
  function returnsOf(node: Node): Node[] {
    if (node.type !== 'FunctionDeclaration' && node.type !== 'FunctionExpression' && node.type !== 'ArrowFunctionExpression')
      return []
    if (node.body.type !== 'BlockStatement')
      return [node.body]
    const returned: Node[] = []
    walk(node.body, (child) => {
      if (child.type === 'ReturnStatement' && child.argument)
        returned.push(child.argument)
      return !isFunction(child)
    })
    return returned
  }

  return { follow, guard, importOf, isGlobal, isOn, isTrue, isUndefined, propertiesOf, read, returnsOf, valuesAt, variableOf, walk }
}

/**
 * A store that `pinia-plugin-synced` replicates has one owner for its state. A returned ref that also follows storage
 * changes, or a `storage` listener in the store, gives the same state a second writer in every window. The rule reads
 * one file and leaves out what it cannot trace: a ref or listener inside a helper, and a watcher that copies a value. It
 * orders assignments by position, so a ref that every branch replaces still counts as returned.
 */
export const syncedPersistence: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep two-way persistence out of replicated Pinia state' },
    schema: [],
    messages: {
      returned: 'pinia-plugin-synced replicates {{name}}, and {{composable}} also changes it from other windows. Pass { {{option}}: false }, or keep the ref private.',
      listener: 'pinia-plugin-synced carries the state of this store between windows. Remove the storage listener.',
    },
  },
  create(context) {
    const reader = createReader(context.sourceCode)
    const { follow, guard, importOf, isGlobal, isOn, isUndefined } = reader
    const reported = new Set<Node>()

    function report(node: Node, descriptor: { messageId: string, data?: Record<string, string> }) {
      if (reported.has(node))
        return
      reported.add(node)
      context.report({ node, ...descriptor })
    }

    /**
     * The composable that makes this value follow storage changes. A ref inside an object or array counts only when that
     * container is in `state`: Pinia leaves out a plain container that a setup store returns. One trace visits a node once
     * for each place, because the place decides what the node means.
     */
    function listeningComposable(start: Node, place: Place, visited = { setup: new Set<Node>(), raw: new Set<Node>(), state: new Set<Node>() }): { composable: string, option: string } | undefined {
      const trace = (node: Node, inside = place) => listeningComposable(node, inside, visited)
      const value = follow(start)
      if (visited[place].has(value))
        return undefined
      visited[place].add(value)
      if (value.type === 'ConditionalExpression')
        return trace(value.consequent) ?? trace(value.alternate)
      if (value.type === 'LogicalExpression')
        return trace(value.left) ?? trace(value.right)
      if (value.type === 'ObjectExpression')
        return place === 'state' ? [...reader.propertiesOf(value).named.values()].map(({ property }) => trace(property.value)).find(Boolean) : undefined
      if (value.type === 'ArrayExpression')
        return place === 'state' ? value.elements.map(element => element ? trace(element.type === 'SpreadElement' ? element.argument : element) : undefined).find(Boolean) : undefined
      if (value.type === 'Identifier') {
        const variable = reader.variableOf(value)
        if (!variable || variable.defs[0]?.type !== 'Variable' || variable.defs[0].node.id.type !== 'Identifier')
          return undefined
        return reader.valuesAt(value, variable).map(node => trace(node)).find(Boolean)
      }
      if (value.type !== 'CallExpression' || value.arguments.some(argument => argument.type === 'SpreadElement'))
        return undefined
      const { source, name = '' } = importOf(value.callee) ?? {}
      const persistent = persistentComposables.get(moduleOf(source, context.filename))?.get(name)
      if (persistent)
        return isOn(value.arguments[persistent.options], persistent.listen) ? { composable: name, option: persistent.listen } : undefined
      if (source !== 'vue')
        return undefined
      const [argument, key] = value.arguments
      if (name === 'toRef' && key) {
        const property = follow(key)
        const ref = property.type === 'Literal' ? reader.read(reactiveSource(argument), String(property.value)) : undefined
        return ref ? trace(ref, 'state') : undefined
      }
      if (value.arguments.length !== 1)
        return undefined
      if (name === 'toRef' && isFunction(follow(argument))) {
        const read = reader.returnsOf(follow(argument)).map(unwrap)
        return read.map(body => body.type === 'MemberExpression' && keyOf(body) === 'value' ? trace(body.object) : undefined).find(Boolean)
      }
      if (name === 'toRaw')
        return trace(argument, place === 'state' ? 'state' : 'raw')
      if (objectWrappers.has(name))
        return trace(argument, place === 'raw' && proxies.has(name) ? 'raw' : 'state')
      return refWrappers.has(name) ? trace(argument) : undefined
    }

    /** The object behind a `reactive` proxy, or the node itself. */
    function reactiveSource(start: Node): Node {
      const value = follow(start)
      if (value.type !== 'CallExpression' || !value.arguments.length)
        return value
      const imported = importOf(value.callee)
      return imported?.source === 'vue' && (imported.name === 'reactive' || imported.name === 'shallowReactive') ? value.arguments[0] : value
    }

    function checkState(start: Node, place: Place) {
      const state = follow(start)
      if (state.type === 'ConditionalExpression')
        guard(state, () => [state.consequent, state.alternate].forEach(branch => checkState(branch, place)), undefined)
      if (state.type !== 'ObjectExpression')
        return
      for (const [name, { property }] of reader.propertiesOf(state).named) {
        const found = listeningComposable(property.value, place)
        if (found)
          report(property, { messageId: 'returned', data: { name, ...found } })
      }
    }

    function isWindow(node: Node): boolean {
      const value = follow(node)
      return isGlobal(value, ['window', 'globalThis', 'self'])
        || (value.type === 'MemberExpression' && keyOf(value) === 'window' && isGlobal(value.object, ['globalThis']))
    }

    function isStorageEvent(start: Node | undefined): boolean {
      const event = start && follow(start)
      if (event?.type === 'ArrayExpression')
        return guard(event, () => event.elements.some(element => element && isStorageEvent(element)), false)
      return event?.type === 'Literal'
        ? event.value === 'storage'
        : event?.type === 'TemplateLiteral' && event.expressions.length === 0 && event.quasis[0].value.cooked === 'storage'
    }

    /** `null` or `undefined`, which clears an event handler. */
    function isEmpty(node: Node): boolean {
      const value = follow(node)
      return isUndefined(value) || (value.type === 'Literal' && value.raw === 'null')
    }

    function isStorageListener(node: Node): boolean {
      if (node.type === 'AssignmentExpression')
        return node.left.type === 'MemberExpression' && keyOf(node.left) === 'onstorage' && isWindow(node.left.object) && !isEmpty(node.right)
      if (node.type !== 'CallExpression')
        return false
      const [first, second] = node.arguments
      const callee = follow(node.callee)
      if (isGlobal(callee, ['addEventListener']) || (callee.type === 'MemberExpression' && keyOf(callee) === 'addEventListener' && isWindow(callee.object)))
        return isStorageEvent(first)
      const imported = importOf(callee)
      // Without a target, VueUse listens on the window.
      return imported?.source === '@vueuse/core' && imported.name === 'useEventListener'
        && (isStorageEvent(first) || (first !== undefined && isWindow(first) && isStorageEvent(second)))
    }

    /** `synced: true` and a record without `state: false` both replicate the state. */
    function replicatesState(synced: Node): boolean {
      return follow(synced).type === 'ObjectExpression' ? isOn(synced, 'state') : reader.isTrue(synced)
    }

    return {
      CallExpression(node) {
        const callee = importOf(node.callee)
        if (callee?.source !== 'pinia' || callee.name !== 'defineStore' || !node.arguments[1])
          return
        const definition = follow(node.arguments[1])
        const isSetup = isFunction(definition)
        const options = isSetup ? node.arguments[2] : definition
        const synced = options && reader.read(options, 'synced')
        if (!synced || !replicatesState(synced))
          return
        const state = isSetup ? definition : reader.read(definition, 'state')
        if (state)
          reader.returnsOf(follow(state)).forEach(returned => checkState(returned, isSetup ? 'setup' : 'state'))
        reader.walk(definition, (child) => {
          if (isStorageListener(child))
            report(child, { messageId: 'listener' })
        })
      },
    }
  },
}
