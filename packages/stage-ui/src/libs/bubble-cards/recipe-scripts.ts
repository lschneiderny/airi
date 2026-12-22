import type { Recipe } from '@proj-airi/core-agent'

import type { CardScript } from './script'

/**
 * Two loads of one module. A module can keep a value in a variable between two calls, so the calls that read the work of
 * another recipe run in `mixed`, and no call of `own` finds that work.
 */
export interface CardScripts {
  own: CardScript
  mixed: CardScript
}

/**
 * The loaded module of each recipe, for the tools of the recipes and the runtime of their parts. A module loads once
 * and stays until its recipe changes the module or leaves the usable recipes. A caller reads a script and uses it at
 * once, without an await between, so a release never frees a script in use.
 *
 * The calls that read the work of another recipe (`mixed`) use a load of their own, as in {@link CardScripts}.
 */
const loaded = new Map<string, { recipeId: string, module: string, script: Promise<CardScript> }>()

/** The loaded module of a recipe. A module that failed leaves the cache, so a fixed module loads on the next call. */
export function recipeScriptOf(recipe: Pick<Recipe, 'id' | 'module'>, mixed: boolean): Promise<CardScript> {
  const module = recipe.module ?? ''
  const key = `${mixed ? 'mixed' : 'own'}:${recipe.id}`
  const cached = loaded.get(key)
  if (cached?.module === module)
    return cached.script
  if (cached)
    void cached.script.then(script => script.dispose(), () => {})
  const script = import('./script').then(({ CardScript }) => CardScript.load(module, `recipe-${recipe.id}.js`))
  loaded.set(key, { recipeId: recipe.id, module, script })
  script.catch(() => {
    if (loaded.get(key)?.script === script)
      loaded.delete(key)
  })
  return script
}

/** The runtime of the parts calls it when the usable recipes change, so a recipe that leaves frees its QuickJS runtime. */
export function keepRecipeScripts(ids: ReadonlySet<string>) {
  for (const [key, entry] of loaded) {
    if (ids.has(entry.recipeId))
      continue
    loaded.delete(key)
    void entry.script.then(script => script.dispose(), () => {})
  }
}
