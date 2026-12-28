import type { Rule, Scope } from 'eslint'

type SourceCode = Rule.RuleContext['sourceCode']
type Node = Parameters<SourceCode['getAncestors']>[0]
type CallExpression = Extract<Node, { type: 'CallExpression' }>
type MemberExpression = Extract<Node, { type: 'MemberExpression' }>

/** Methods of a 2D context that put pixels on its canvas. */
const drawMethods = new Set(['drawImage', 'putImageData', 'fillRect', 'strokeRect', 'fill', 'stroke', 'fillText', 'strokeText'])
/** DOM methods that put a node on the page. */
const attachMethods = new Set(['append', 'appendChild', 'prepend', 'before', 'after', 'insertBefore', 'replaceChild', 'replaceChildren', 'replaceWith'])
/** Functions that read a canvas given to them. */
const readMethods = new Set(['drawImage', 'createPattern', 'createImageBitmap'])

/** A step of one function. Canvases have a key, which two names of one canvas share. */
type Step
  = | { type: 'wait' }
    | { type: 'clear', key: string, node: Node, hidden: 'always' | 'until-attached' | undefined }
    | { type: 'draw', key: string }
    /** A node moves into a fragment, or onto the page when there is none. */
    | { type: 'attach', key: string, fragment: string | undefined }
    /** Code that the rule does not order, such as a helper or a loop, may have drawn these canvases. */
    | { type: 'maybe-drawn', keys: Set<string>, loop?: Node }
    /** The name now stands for another value. */
    | { type: 'rebind', path: string }

interface CodePath {
  segments: Map<Rule.CodePathSegment, Node[]>
  current: Set<Rule.CodePathSegment>
  node: Node
}

/** What happened to one canvas since its last draw. */
interface Frame {
  /** Clears with no wait after them yet. */
  cleared: Set<Node>
  /** Clears that a wait followed, so the empty canvas was on screen. */
  waited: Set<Node>
  attached: boolean
  /** Fragments that hold the canvas and take it along to the page. */
  fragments: Set<string>
}

function isFunction(node: Node) {
  return node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression'
}

function isLoop(node: Node) {
  return /^(?:For|While|DoWhile)/.test(node.type)
}

/** The part of a loop that runs once, before the first round. */
function loopStart(node: Node | undefined) {
  if (node?.type === 'ForStatement')
    return node.init
  return node?.type === 'ForOfStatement' || node?.type === 'ForInStatement' ? node.right : undefined
}

/** Drops the TypeScript and optional-chaining nodes around an expression. ESTree has no types for the TypeScript ones. */
function unwrap(node: Node): Node {
  let inner = node
  while ((inner.type.startsWith('TS') || inner.type === 'ChainExpression') && 'expression' in inner && typeof inner.expression === 'object')
    inner = inner.expression
  return inner
}

function keyOf(node: MemberExpression): string | undefined {
  if (node.property.type === 'Literal')
    return String(node.property.value)
  return !node.computed && 'name' in node.property ? node.property.name : undefined
}

function calleeName({ callee }: CallExpression): string | undefined {
  const target = unwrap(callee)
  if (target.type === 'MemberExpression')
    return keyOf(target)
  return target.type === 'Identifier' ? target.name : undefined
}

/** `null` and `undefined`, which a variable or field holds before its value is known. */
function isEmpty(node: Node) {
  return (node.type === 'Literal' && node.raw === 'null') || (node.type === 'Identifier' && node.name === 'undefined')
}

/** `constructor(private canvas: HTMLCanvasElement)`, which also sets `this.canvas`. ESTree has no type for it. */
function isParameterProperty(node: Node | undefined) {
  return String(node?.type) === 'TSParameterProperty'
}

function isCanvasCreation(node: Node) {
  return node.type === 'CallExpression' && calleeName(node) === 'createElement'
    && node.arguments[0]?.type === 'Literal' && node.arguments[0].value === 'canvas'
}

function isOffscreenCreation(node: Node) {
  return node.type === 'NewExpression' && node.callee.type === 'Identifier' && node.callee.name === 'OffscreenCanvas'
}

function isFragmentCreation(node: Node) {
  return (node.type === 'CallExpression' && calleeName(node) === 'createDocumentFragment')
    || (node.type === 'NewExpression' && node.callee.type === 'Identifier' && node.callee.name === 'DocumentFragment')
}

/** Names the values of one file. A name with one value stands for that value, so aliases share a path. */
function createNames(sourceCode: SourceCode, nodes: readonly Node[]) {
  const variableIds = new Map<Scope.Variable, string>()
  const memberValues = new Map<string, Node[]>()
  const following = new Set<string>()
  const checking = new Set<Node | Scope.Variable>()

  function variableOf(node: Extract<Node, { type: 'Identifier' }>): Scope.Variable | undefined {
    for (let scope: Scope.Scope | null = sourceCode.getScope(node); scope; scope = scope.upper) {
      const variable = scope.set.get(node.name)
      if (variable)
        return variable
    }
    return undefined
  }

  function pathOfVariable(variable: Scope.Variable): string {
    const id = variableIds.get(variable) ?? `v${variableIds.size}`
    variableIds.set(variable, id)
    return id
  }

  function pathOfClass(node: Node): string {
    const owner = sourceCode.getAncestors(node).findLast(ancestor => ancestor.type === 'ClassBody')
    return owner ? `this${sourceCode.getRange(owner)[0]}` : 'this'
  }

  /** The path of a name itself, without following its value. */
  function ownPath(node: Node): string | undefined {
    if (node.type === 'ThisExpression')
      return pathOfClass(node)
    if (node.type === 'Identifier') {
      const variable = variableOf(node)
      return variable ? pathOfVariable(variable) : `global:${node.name}`
    }
    if (node.type !== 'MemberExpression')
      return undefined
    const object = trace(node.object).path
    const key = keyOf(node)
    return object !== undefined && key !== undefined ? `${object}.${key}` : undefined
  }

  /** The values that a name gets in the file. */
  function valuesOf(node: Node, path: string): Node[] {
    return (node.type === 'Identifier' ? valuesOfVariable(variableOf(node)) : memberValues.get(path)) ?? []
  }

  /** Whether a name, or the object that holds it, stands for more than one value. */
  function isReassigned(start: Node): boolean {
    const node = unwrap(start)
    if (node.type === 'MemberExpression')
      return (memberValues.get(ownPath(node) ?? '')?.length ?? 0) > 1 || isReassigned(node.object)
    const variable = node.type === 'Identifier' ? variableOf(node) : undefined
    const isParameter = variable?.defs[0]?.type === 'Parameter'
    const writes = variable?.references.filter(({ init, writeExpr }) => writeExpr && !isEmpty(writeExpr) && (!isParameter || !init)) ?? []
    return writes.length > (isParameter ? 0 : 1)
  }

  function valuesOfVariable(variable: Scope.Variable | undefined): Node[] | undefined {
    if (variable?.defs[0]?.type !== 'Variable')
      return undefined
    const values: Node[] = []
    for (const { identifier, writeExpr } of variable.references) {
      if (!writeExpr)
        continue
      const parent = sourceCode.getAncestors(identifier as Node).at(-1)
      const whole = (parent?.type === 'VariableDeclarator' && parent.id === identifier && parent.init === writeExpr)
        || (parent?.type === 'AssignmentExpression' && parent.left === identifier)
      // A loop variable or a destructured one holds a part of the expression.
      if (!whole)
        return undefined
      if (!isEmpty(writeExpr))
        values.push(writeExpr)
    }
    return values
  }

  /**
   * Whether a parameter is an offscreen canvas, or its 2D context, by its declared type. A union with a visible type is
   * not. Without a type, the default value and every later one tell it. A canvas that `transferControlToOffscreen` tied
   * to the page is not offscreen, but the type does not tell when a caller passes one.
   */
  function isOffscreenParameter(node: Node): boolean {
    const variable = node.type === 'Identifier' ? variableOf(node) : undefined
    const definition = variable?.defs[0]
    if (!variable || definition?.type !== 'Parameter')
      return false
    // In `buffer = buffer ?? other`, the parameter itself adds no other canvas.
    if (checking.has(variable))
      return true
    const name = definition.name as Node
    const [owner, pattern] = sourceCode.getAncestors(name).slice(-2)
    const fallback = pattern?.type === 'AssignmentPattern' && (isFunction(owner) || isParameterProperty(owner)) ? pattern.right : undefined
    const [, ...annotation] = sourceCode.getText(name).split(':')
    const types = annotation.join(':').split('|').map(type => type.trim()).filter(type => type !== 'null' && type !== 'undefined')
    const isDeclared = types.length > 0 && types.every(type => type === 'OffscreenCanvas' || type === 'OffscreenCanvasRenderingContext2D')
    // The default value is one of these.
    const values = variable.references.flatMap(({ writeExpr }) => writeExpr ?? [])
    checking.add(variable)
    const offscreen = fallback && !annotation.length ? values.every(isOffscreen) : isDeclared && !values.some(isTransferred)
    checking.delete(variable)
    return offscreen
  }

  /** The canvas of a `getContext` call, or the value itself. */
  function sourceOf(value: Node): Node {
    const callee = value.type === 'CallExpression' && calleeName(value) === 'getContext' ? unwrap(value.callee) : undefined
    return callee?.type === 'MemberExpression' ? trace(callee.object).value : value
  }

  /** Whether an expression is an offscreen canvas that draws to the page. */
  function isTransferred(node: Node): boolean {
    const source = sourceOf(trace(node).value)
    return source.type === 'CallExpression' && calleeName(source) === 'transferControlToOffscreen'
  }

  /** Whether every value of an expression is an offscreen canvas, or its 2D context, for sure. */
  function isOffscreen(node: Node): boolean {
    const source = sourceOf(trace(node).value)
    // A value that leads back to itself proves nothing.
    if (checking.has(source))
      return false
    checking.add(source)
    const offscreen = source.type === 'ConditionalExpression'
      ? [source.consequent, source.alternate].every(isOffscreen)
      : isOffscreenCreation(source) || isOffscreenParameter(source)
    checking.delete(source)
    return offscreen
  }

  function readerOf(node: Node): Node | undefined {
    return sourceCode.getAncestors(node).findLast(ancestor => isFunction(ancestor) || ancestor.type === 'Program')
  }

  /** Whether the function that reads a field writes this value to it later, so the field still held another one. */
  function isReadBefore(node: MemberExpression, value: Node): boolean {
    const [start] = sourceCode.getRange(value)
    const reader = readerOf(node)
    return sourceCode.getRange(node)[1] <= start && reader !== undefined && start < sourceCode.getRange(reader)[1]
  }

  /** Whether one function reads a field twice and writes it between the reads. The order of two functions is unknown. */
  function isWrittenBetween(first: MemberExpression, second: MemberExpression): boolean {
    const [start] = sourceCode.getRange(second)
    const values = memberValues.get(ownPath(first) ?? '') ?? []
    return readerOf(first) === readerOf(second) && values.some(value => isReadBefore(first, value) && sourceCode.getRange(value)[1] <= start)
  }

  /**
   * Follows a name to its value: the path that names it, and the last expression that the file tells. `earlier` is the
   * field on the way that the code reads before it gets that value.
   */
  function trace(start: Node): { path: string | undefined, value: Node, earlier?: string } {
    const node = unwrap(start)
    if (node.type === 'LogicalExpression') {
      const left = trace(node.left)
      // In `buffer ?? page`, with or without `getContext`, the right side may be a visible canvas.
      const mayBeVisible = isOffscreenParameter(sourceOf(left.value)) && !isEmpty(node.right) && !isOffscreen(node.right)
      return mayBeVisible ? { path: left.path, value: node } : left
    }
    if (node.type === 'AssignmentExpression')
      return trace(node.right)
    const path = ownPath(node)
    const values = path === undefined || following.has(path) ? [] : valuesOf(node, path)
    const [value] = values
    if (path === undefined || values.length !== 1)
      return { path, value: node }
    following.add(path)
    const target = trace(value)
    following.delete(path)
    const earlier = node.type === 'MemberExpression' && isReadBefore(node, value) ? path : target.earlier
    return { path: target.path ?? path, value: target.value, earlier }
  }

  for (const node of nodes) {
    let path: string | undefined
    let value: Node | null | undefined
    if (node.type === 'AssignmentExpression' && node.left.type === 'MemberExpression') {
      path = ownPath(node.left)
      value = node.right
    }
    else if (node.type === 'PropertyDefinition' && node.key.type === 'Identifier' && !node.computed) {
      path = `${pathOfClass(node)}.${node.key.name}`
      value = node.value
    }
    else if (node.type === 'Identifier' && isParameterProperty(sourceCode.getAncestors(node).at(-1))) {
      path = `${pathOfClass(node)}.${node.name}`
      value = node
    }
    if (path !== undefined && value && !isEmpty(value))
      memberValues.set(path, [...memberValues.get(path) ?? [], value])
  }

  return { isOffscreen, isReassigned, isWrittenBetween, ownPath, pathOfVariable, trace, valuesOf, variableOf }
}

/** Finds the canvas behind an expression. */
function createCanvases(sourceCode: SourceCode, nodes: readonly Node[]) {
  const names = createNames(sourceCode, nodes)
  const { trace } = names
  const sharedContexts = new Map<string, Node | undefined>()
  const resolving = new Set<Node>()

  interface Canvas {
    key: string
    /** The expression that made the canvas, or the last one that the file tells. */
    value: Node
    /** The field that held another canvas when the code read it, as `trace` tells. */
    earlier?: string
    /** The read of a field `canvas` that gave the canvas, when the file does not tell one value for that field. */
    read?: MemberExpression
  }

  /** `x.canvas` is the canvas of the context `x`, or a field of another object. */
  function canvasOf(node: Node): Canvas | undefined {
    const { path, value, earlier } = trace(node)
    if (value.type === 'MemberExpression' && keyOf(value) === 'canvas') {
      const canvas = contextOf(value.object)
      return canvas && { read: value, ...canvas }
    }
    return path === undefined ? undefined : { key: path, value, earlier }
  }

  /** One value of a context that the file sets more than once, if every value belongs to the same canvas. */
  function sharedContext({ path, value }: ReturnType<typeof trace>): Node | undefined {
    const values = path === undefined ? [] : names.valuesOf(value, path)
    if (path === undefined || values.length < 2)
      return undefined
    if (!sharedContexts.has(path)) {
      // A value that leads back to this name finds no shared context yet, which ends the cycle.
      sharedContexts.set(path, undefined)
      const contexts = values
        .map(unwrap)
        .flatMap<Node>(option => option.type === 'LogicalExpression' ? [option.left, option.right] : [option])
        .map(option => ({ option, canvas: contextOf(option) }))
        .filter(({ canvas }) => canvas?.key !== `${path}.canvas`)
      const [first] = contexts
      const reads = contexts.flatMap(({ canvas }) => canvas?.read ?? [])
      const isSwapped = reads.some(read => reads.some(later => names.isWrittenBetween(read, later)))
      if (first?.canvas && !isSwapped && !names.isReassigned(first.canvas.value) && contexts.every(({ canvas }) => canvas?.key === first.canvas?.key && canvas?.earlier === first.canvas?.earlier))
        sharedContexts.set(path, first.option)
    }
    return sharedContexts.get(path)
  }

  function contextOf(node: Node): Canvas | undefined {
    const { path, value } = trace(node)
    const shared = sharedContext({ path, value })
    if (shared)
      return contextOf(shared)
    const own = path === undefined ? undefined : `${path}.canvas`
    if (value.type !== 'CallExpression' || calleeName(value) !== 'getContext' || value.callee.type === 'Super' || resolving.has(value))
      return own === undefined ? undefined : { key: own, value }
    const [type] = value.arguments
    const callee = unwrap(value.callee)
    if (type?.type !== 'Literal' || type.value !== '2d' || callee.type !== 'MemberExpression')
      return undefined
    // `pen = pen.canvas.getContext('2d')` leads back to the same call.
    resolving.add(value)
    const canvas = canvasOf(callee.object)
    resolving.delete(value)
    if (canvas)
      return canvas
    return own === undefined ? undefined : { key: own, value: trace(callee.object).value }
  }

  /** Whether an expression is a 2D context for sure. Other objects have a `reset` method too. */
  function is2dContext(node: Node): boolean {
    const { path, value } = trace(node)
    const shared = sharedContext({ path, value })
    if (shared)
      return is2dContext(shared)
    if (value.type === 'LogicalExpression')
      return is2dContext(value.left)
    if (value.type === 'CallExpression')
      return calleeName(value) === 'getContext' && contextOf(value) !== undefined
    const name = value.type === 'Identifier' ? names.variableOf(value)?.defs[0]?.name : undefined
    return name !== undefined && /CanvasRenderingContext2D\b/.test(sourceCode.getText(name as Node))
  }

  /** Whether the file hands a canvas that it made to code that may show it. */
  function escapes(key: string): boolean {
    return nodes.some((node) => {
      if ((node.type !== 'Identifier' && node.type !== 'MemberExpression') || trace(node).path !== key)
        return false
      const parent = sourceCode.getAncestors(node).findLast(ancestor => !ancestor.type.startsWith('TS'))
      switch (parent?.type) {
        case 'CallExpression':
          return parent.callee !== node && !readMethods.has(calleeName(parent) ?? '')
        case 'AssignmentExpression':
          return parent.right === node && trace(parent.left).path !== key
        case 'Property':
          return parent.value === node
        case 'NewExpression':
        case 'ReturnStatement':
        case 'ArrowFunctionExpression':
        case 'ArrayExpression':
        case 'ExportSpecifier':
          return true
        default:
          return false
      }
    })
  }

  /** Whether nobody can see a canvas: never, or not before the function that made it attaches it. */
  function hiddenIn(code: Node, { key, value }: Canvas): 'always' | 'until-attached' | undefined {
    if (names.isOffscreen(value))
      return 'always'
    if (!isCanvasCreation(value))
      return undefined
    const maker = sourceCode.getAncestors(value).findLast(node => isFunction(node) || node.type === 'Program')
    if (maker === code)
      return 'until-attached'
    return escapes(key) ? undefined : 'always'
  }

  return { ...names, canvasOf, contextOf, hiddenIn, is2dContext }
}

/**
 * A canvas shows its last frame until something clears it. An `await` between the clear and the next draw lets the
 * empty canvas reach the screen. The rule follows the code paths of one function and the 2D canvases that it can name.
 * It leaves out a clear or draw inside a helper or callback, other renderers, a frame that is only partly drawn before
 * the wait, and a new canvas that reaches the page inside another new element or a fragment that a helper attaches.
 */
export const canvasFrame: Rule.RuleModule = {
  meta: {
    type: 'problem',
    docs: { description: 'Keep the last frame of a visible 2D canvas until the next one is ready' },
    schema: [],
    messages: {
      gap: 'This clears a visible canvas, and the function waits before it draws again, so an empty frame can show. Prepare the content first, then clear and draw without a wait between them.',
    },
  },
  create(context) {
    const { sourceCode } = context
    // Most files have no canvas. These words are in every file that the rule can report.
    if (!/\bawait\b/.test(sourceCode.text) || ![...drawMethods].some(method => sourceCode.text.includes(method)))
      return {}

    const paths: CodePath[] = []
    const open: CodePath[] = []
    const nodes: Node[] = []

    function record(node: Node) {
      nodes.push(node)
      const path = open.at(-1)
      path?.current.forEach(segment => path.segments.get(segment)?.push(node))
    }

    function isInside(node: Node, outer: Node): boolean {
      const [start, end] = sourceCode.getRange(outer)
      const range = sourceCode.getRange(node)
      return range[0] >= start && range[1] <= end
    }

    /** An `await`, or the left side of `for await`, which waits before each round. */
    function isWait(node: Node): boolean {
      const parent = sourceCode.getAncestors(node).at(-1)
      return node.type === 'AwaitExpression' || (parent?.type === 'ForOfStatement' && parent.await && parent.left === node)
    }

    function check() {
      const canvases = createCanvases(sourceCode, nodes)

      const keysOf = (canvas: { key: string } | undefined) => canvas ? [canvas.key] : []

      /** The canvases that code inside a node draws, also through the functions of this file that it calls. */
      function drawnIn(outer: Node, visited = new Set<Node>()): Set<string> {
        if (visited.has(outer))
          return new Set()
        visited.add(outer)
        return new Set(nodes.flatMap(node => node.type === 'CallExpression' && isInside(node, outer) ? drawnBy(node, visited) : []))
      }

      function functionOf(node: Node): Node | undefined {
        const { value } = canvases.trace(node)
        if (isFunction(value))
          return value
        if (value.type === 'Identifier') {
          const definition = canvases.variableOf(value)?.defs[0]
          return definition?.type === 'FunctionName' ? definition.node : undefined
        }
        if (value.type !== 'MemberExpression' || value.object.type !== 'ThisExpression')
          return undefined
        const owner = sourceCode.getAncestors(value).findLast(ancestor => ancestor.type === 'ClassBody')
        const method = owner?.body.find(member => member.type === 'MethodDefinition' && member.key.type === 'Identifier' && member.key.name === keyOf(value))
        return method?.type === 'MethodDefinition' ? method.value : undefined
      }

      /** The canvases that a call draws, or may draw because it receives them. */
      function drawnBy(call: CallExpression, visited = new Set<Node>()): string[] {
        const callee = unwrap(call.callee)
        const name = calleeName(call) ?? ''
        if (callee.type === 'MemberExpression' && drawMethods.has(name))
          return keysOf(canvases.contextOf(callee.object))
        const given = (node: Node | null): string[] => {
          if (!node)
            return []
          if (node.type === 'ObjectExpression')
            return node.properties.flatMap(property => given(property.type === 'Property' ? property.value : property.argument))
          if (node.type === 'ArrayExpression')
            return node.elements.flatMap(given)
          const callback = functionOf(node)
          if (callback)
            return [...drawnIn(callback, visited)]
          return [...keysOf(canvases.canvasOf(node)), ...keysOf(canvases.contextOf(node))]
        }
        const target = functionOf(callee)
        return [
          ...target ? drawnIn(target, visited) : [],
          ...readMethods.has(name) || attachMethods.has(name) ? [] : call.arguments.flatMap(given),
        ]
      }

      function stepsOfCall(node: CallExpression, code: Node): Step[] {
        const callee = unwrap(node.callee)
        const name = calleeName(node) ?? ''
        const drawn = drawnBy(node)
        if (callee.type === 'MemberExpression') {
          if (drawMethods.has(name))
            return drawn.map(key => ({ type: 'draw', key }))
          if (name === 'clearRect' || (name === 'reset' && canvases.is2dContext(callee.object))) {
            const canvas = canvases.contextOf(callee.object)
            return canvas ? [{ type: 'clear', key: canvas.key, node, hidden: canvases.hiddenIn(code, canvas) }] : []
          }
          if (attachMethods.has(name)) {
            // An element made in this file may not be on the page itself.
            const { path, value: parent } = canvases.trace(callee.object)
            const isFragment = isFragmentCreation(parent)
            if ((parent.type === 'CallExpression' && calleeName(parent) === 'createElement') || (isFragment && path === undefined))
              return []
            const fragment = isFragment ? path : undefined
            return node.arguments.flatMap(argument => keysOf(canvases.canvasOf(argument))).map(key => ({ type: 'attach', key, fragment }))
          }
        }
        return drawn.length ? [{ type: 'maybe-drawn', keys: new Set(drawn) }] : []
      }

      function stepsOf(node: Node, code: Node): Step[] {
        if (isLoop(node)) {
          // A loop over nothing leaves nothing to draw, so a loop that draws counts as a drawn frame.
          return [{ type: 'maybe-drawn', keys: drawnIn(node), loop: node }]
        }
        if (node.type === 'CallExpression')
          return stepsOfCall(node, code)
        if (node.type === 'VariableDeclarator')
          return sourceCode.getDeclaredVariables(node).map(variable => ({ type: 'rebind', path: canvases.pathOfVariable(variable) }))
        if (node.type !== 'AssignmentExpression' && node.type !== 'UpdateExpression')
          return []
        const target = unwrap(node.type === 'AssignmentExpression' ? node.left : node.argument)
        if (target.type === 'MemberExpression' && ['width', 'height'].includes(keyOf(target) ?? '')) {
          const canvas = canvases.canvasOf(target.object)
          return canvas ? [{ type: 'clear', key: canvas.key, node, hidden: canvases.hiddenIn(code, canvas) }] : []
        }
        let parts: (Node | null)[] = [target]
        if (target.type === 'ArrayPattern')
          parts = target.elements
        else if (target.type === 'ObjectPattern')
          parts = target.properties.map(part => part.type === 'Property' ? part.value : part.argument)
        return parts.flatMap((part): Step[] => {
          const path = part ? canvases.ownPath(part) : undefined
          return path === undefined ? [] : [{ type: 'rebind', path }]
        })
      }

      for (const path of paths) {
        const visited = [...path.segments.values()].flat()
        // A frame needs a wait to be lost, so other functions need no analysis.
        if (visited.some(isWait))
          checkPath(path, node => stepsOf(node, path.node))
      }
    }

    /** Runs the steps of one function over its branches and loops until no canvas changes. */
    function checkPath({ segments }: CodePath, stepsOf: (node: Node) => Step[]) {
      const events = new Map([...segments].map(([segment, visited]) => [
        segment,
        visited.flatMap((node): Step[] => isWait(node) ? [{ type: 'wait' }] : stepsOf(node)),
      ]))
      const all = [...events.values()].flat()
      if (!['clear', 'draw'].every(type => all.some(step => step.type === type)))
        return

      const inputs = new Map([...segments.keys()].map(segment => [segment, new Map<string, Frame>()]))
      const gaps = new Set<Node>()

      function run(segment: Rule.CodePathSegment): Map<string, Frame> {
        const frames = new Map([...inputs.get(segment) ?? []].map(([key, frame]) => [key, { cleared: new Set(frame.cleared), waited: new Set(frame.waited), attached: frame.attached, fragments: new Set(frame.fragments) }]))
        const frameOf = (key: string) => {
          const frame = frames.get(key) ?? { cleared: new Set<Node>(), waited: new Set<Node>(), attached: false, fragments: new Set<string>() }
          frames.set(key, frame)
          return frame
        }
        for (const step of events.get(segment) ?? []) {
          if (step.type === 'wait') {
            for (const frame of frames.values()) {
              frame.cleared.forEach(node => frame.waited.add(node))
              frame.cleared.clear()
            }
          }
          else if (step.type === 'clear') {
            const frame = frameOf(step.key)
            if (step.hidden === 'always' || (step.hidden && !frame.attached))
              continue
            // The same clear in the next round of a loop starts a new frame. The one before it was left empty on purpose.
            frame.waited.delete(step.node)
            frame.cleared = new Set([step.node])
          }
          else if (step.type === 'draw') {
            const frame = frameOf(step.key)
            frame.waited.forEach(node => gaps.add(node))
            frame.waited.clear()
            frame.cleared.clear()
          }
          else if (step.type === 'attach') {
            const moved = frameOf(step.key)
            moved.attached = false
            // The node leaves its old place. Its own key makes the loop move it along with what it holds as a fragment.
            moved.fragments = new Set([step.key])
            for (const frame of frames.values()) {
              if (!frame.fragments.delete(step.key))
                continue
              if (step.fragment === undefined)
                frame.attached = true
              else
                frame.fragments.add(step.fragment)
            }
          }
          else if (step.type === 'maybe-drawn') {
            // The paths through a loop already order the clears of its rounds. Only the clears before them are open.
            const start = loopStart(step.loop)
            for (const key of step.keys) {
              const cleared = frames.get(key)?.cleared
              cleared?.forEach((node) => {
                if (!step.loop || !isInside(node, step.loop) || (start && isInside(node, start)))
                  cleared.delete(node)
              })
            }
          }
          else {
            for (const [key, frame] of frames) {
              frame.fragments.delete(step.path)
              if (key === step.path || key.startsWith(`${step.path}.`))
                frames.delete(key)
            }
          }
        }
        return frames
      }

      /** Adds what one branch knows to the start of the next segment. */
      function join(target: Map<string, Frame>, source: Map<string, Frame>): boolean {
        let changed = false
        for (const [key, frame] of source) {
          const known = target.get(key)
          const joined = {
            cleared: new Set([...known?.cleared ?? [], ...frame.cleared]),
            waited: new Set([...known?.waited ?? [], ...frame.waited]),
            attached: frame.attached || known?.attached === true,
            fragments: new Set([...known?.fragments ?? [], ...frame.fragments]),
          }
          changed ||= !known || joined.fragments.size > known.fragments.size || joined.cleared.size > known.cleared.size || joined.waited.size > known.waited.size || joined.attached !== known.attached
          target.set(key, joined)
        }
        return changed
      }

      const queue = [...segments.keys()]
      for (let segment = queue.shift(); segment; segment = queue.shift()) {
        const frames = run(segment)
        for (const next of segment.nextSegments) {
          const input = inputs.get(next)
          if (input && join(input, frames))
            queue.push(next)
        }
      }
      gaps.forEach(node => context.report({ node, messageId: 'gap' }))
    }

    return {
      'onCodePathStart': (_, node) => {
        open.push({ segments: new Map(), current: new Set(), node })
      },
      'onCodePathEnd': () => {
        const path = open.pop()
        if (path)
          paths.push(path)
        if (!open.length)
          check()
      },
      'onCodePathSegmentStart': (segment) => {
        const path = open.at(-1)
        path?.segments.set(segment, path.segments.get(segment) ?? [])
        path?.current.add(segment)
      },
      'onCodePathSegmentEnd': (segment) => {
        open.at(-1)?.current.delete(segment)
      },
      'Identifier': node => void nodes.push(node),
      'MemberExpression': node => void nodes.push(node),
      'PropertyDefinition': node => void nodes.push(node),
      'ForOfStatement[await=true] > .left': record,
      ':matches(AwaitExpression, CallExpression, AssignmentExpression, UpdateExpression, VariableDeclarator):exit': record,
      ':matches(ForStatement, ForOfStatement, ForInStatement, WhileStatement, DoWhileStatement):exit': record,
    }
  },
}
