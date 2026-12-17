import { SecondarySolver } from '@proj-airi/motion-driver-humanoid/secondary-solver'
import { Motion3dUsageError } from '@proj-airi/qa-tools/t2-3d/runner/recipe'

/** Run flags of `qa:motion3d run` that take measures or name outputs; a trace reruns the recipe without them. */
const DROPPED_FLAGS = ['--out', '--verify-determinism', '--secondary-report', '--baseline', '--track-bone', '--model', '--solver', '--clearance', '--secondary']

/** The recipe flags of a native run's recorded command, without the flags that take measures or name outputs. */
export function nativeRecipeArguments(command: readonly string[]): { recipe: string[], model: string | null } {
  const start = command.indexOf('run')
  if (start < 0)
    throw new Motion3dUsageError('the native run.json command is no `qa:motion3d run`')
  let model: string | null = null
  const recipe: string[] = []
  for (const arg of command.slice(start + 1)) {
    const name = arg.split('=')[0]
    if (name === '--model')
      model = arg.slice('--model='.length)
    if (name === '--solver' && arg !== '--solver=secondary')
      throw new Motion3dUsageError('the native run did not use the secondary solver')
    if (!DROPPED_FLAGS.includes(name))
      recipe.push(arg)
  }
  return { recipe, model }
}

/**
 * Hands `attach` the run's one secondary solver the first time it is stepped, reset or given gravity, and throws if a
 * second one runs. Returns the function that removes the class patch; call it once the run ends.
 *
 * The shipped class is patched only to find the instance; `attach` then wraps that instance alone.
 */
export function attachRunSolver(attach: (solver: SecondarySolver) => void): () => void {
  const proto = SecondarySolver.prototype
  const originals = { step: proto.step, reset: proto.reset, setGravity: proto.setGravity }
  let found: SecondarySolver | null = null
  const restore = () => Object.assign(proto, originals)
  const discover = (instance: SecondarySolver) => {
    if (found) {
      if (found !== instance)
        throw new Error('a second secondary solver ran during the trace')
      return
    }
    found = instance
    restore()
    attach(instance)
  }
  proto.step = function (this: SecondarySolver, seconds: number) {
    discover(this)
    return this.step(seconds)
  }
  proto.reset = function (this: SecondarySolver) {
    discover(this)
    return this.reset()
  }
  proto.setGravity = function (this: SecondarySolver, x: number, y: number, z: number) {
    discover(this)
    return this.setGravity(x, y, z)
  }
  return restore
}
