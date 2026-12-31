# Dependency patches

## @ergosphere-it/electron 0.0.17

The launcher rolls back new pages that do not report healthy in time. It emitted `rollback` only after it had written its state and read the earlier bundle, so a [live inspection](../docs/ai/context/window-inspection-protocol.md#lifetime-of-a-session) could answer meanwhile. The patch adds one call to `rollbackInPlace` in `dist/launcher.mjs`: it emits the existing `health-timeout` event before the first `await`, as the launcher does for a bundle that does not report healthy after a start. `leavesBundle` in `apps/stage-tamagotchi/src/main/services/electron/auto-updater.ts` reads it.

The regression is "comes before the installed launcher begins to take back new pages" in `apps/stage-tamagotchi/src/main/services/airi/window-inspection/session.test.ts`, which runs the installed launcher with a synthetic update.

The launcher is part of the installer, and a bundle cannot replace it. When the patch changes or goes, raise `nativeVersion` and update `installerModules` in `apps/stage-tamagotchi/native-version.ts` in the same commit. Remove the patch when a release emits an event before it begins this rollback and the regression passes without the patch.

To update the patch:

```sh
pnpm patch @ergosphere-it/electron@0.0.17
# Edit the directory printed by pnpm.
pnpm patch-commit <directory>
```

## @moeru/three-mmd-physics-ammo 0.2.0-beta.3

This patch reorders one call in the adapter's `initialize()`, which `reset()` runs. The adapter now makes each simulated body kinematic before it writes the body's new transform. Before the patch, it wrote the transform while the body was still dynamic. Bullet then swept the body's bounds from its last place to the new one, and the broadphase paired every body whose sweep crossed another. The desktop stage's return home after a refused crossing is such a teleport: it added thousands of pairs at once, Ammo's fixed 64 MiB heap aborted with `abort(OOM)`, and hair and cloth stopped simulating until the app restarted. A resize that teleports her home ([issue 439](https://github.com/lschneiderny/airi/issues/439)) runs the same reset, but it was not reproduced with this patch.

On the development MMD rig (922 rigid bodies), in the desktop stage, before the patch, the reset after a refused crossing completed with Ammo's heap use at 18.5 MiB. The next update raised use to the fixed 64 MiB limit, and the update after it threw `abort(OOM)`. Updates kept throwing, including after a second reset during the next crossing. With the patch, four such resets left peak heap use at 18.3 MiB. The regression is `packages/qa-tools/src/t2-3d/runner/ammo-teleport.test.ts`, which resets 1000 synthetic spheres 68 units from their last place and expects the bodies to keep simulating.

The patch changes `dist` because the npm artifact ships compiled code. `dist/index.js` is one minified line, so the patch carries that line twice. To contribute upstream, port the reorder to `initialize()` in the physics-ammo package of [three-mmd](https://github.com/moeru-ai/three-mmd). Version 0.2.0-beta.4 still writes the transform first.

Remove the patch when an upstream release makes bodies kinematic before it writes their reset transform and the regression passes without the patch.

To update the patch:

```sh
pnpm patch @moeru/three-mmd-physics-ammo@0.2.0-beta.3
# Edit the directory printed by pnpm.
pnpm patch-commit <directory>
# Then restore "\ No newline at end of file" after the added line, so the patch keeps the file without a final newline.
```

## nano-staged 1.0.2

This patch splits `git add`, `git checkout`, and the `git diff` backup of partially staged files over long path lists into several commands. Without it, `pnpm nano-staged` fails with `spawn ENAMETOOLONG` once about 300 files are staged, or about 300 files are partially staged, because Windows rejects command lines over 32767 characters. The backup diff writes one patch file per chunk and joins them in order into the single patch that nano-staged applies afterwards.

In a scratch repository with 400 partially staged files (42000 characters of paths), nano-staged without the `git diff` chunking failed at "Backing up unstaged changes" with `spawn ENAMETOOLONG`, and with it the commit flow completed and kept every staged and unstaged change.

The root `nano-staged.mjs` splits the lint commands the same way. Remove the patch when nano-staged chunks its own git commands.

To update the patch:

```sh
pnpm patch nano-staged@1.0.2
# Edit the directory printed by pnpm.
pnpm patch-commit <directory>
```

## pixi-live2d-display 0.4.0

The patch combines upstream AIRI's changes with the fork's. A comment at each part names its origin: `upstream(#<pull request>)` or `upstream(<commit>)` for a part that `moeru-ai/airi` ships, and `fork(<topic>)` for a part that only this fork has.

- `upstream(#3323)`: drawable multiply and screen colors.
- `upstream(#3740)`: the canvas origin that the model declares.
- `upstream(#3804)`: adjacent drawables with the same state share one buffer upload.
- `upstream(#3868)`: a destroyed motion manager starts no motion, in all six builds.
- `upstream(#2219)` and `upstream(f42c56e76)`: non-ASCII archive paths, and VTube Studio's item list is not model settings.
- `fork(live2d-stage-items)`: the render order drawn in ranges, so that stage items draw between parts. Range positions count invisible drawables. A batch of shared buffers therefore forms inside one range, over a list of its visible drawables. Do not take upstream's compaction of `_sortedDrawableIndexList`: it shifts the positions of every later range.
- `fork(shader-per-context)`: one set of shader programs for each WebGL context.

The app loads `dist/cubism4.es.js`. The range draw, the colors, and the buffer sharing are only in that build.

Regressions are in `packages/stage-ui-live2d/src/utils/cubism-renderer.browser.test.ts`, `packages/stage-ui-live2d/src/utils/cubism-shader-context.browser.test.ts`, and the `live2d-*.browser.test.ts` files in `apps/stage-tamagotchi/src/test`.

When an upstream sync changes the patch, rebuild it from the clean package instead of merging the patch text:

```sh
pnpm patch pixi-live2d-display@0.4.0 --ignore-existing
# In the directory printed by pnpm, apply upstream's patch, then add the fork's parts.
pnpm patch-commit <directory>
# pnpm writes patches/pixi-live2d-display@0.4.0.patch and an entry for it in pnpm-workspace.yaml.
# Move that file over patches/pixi-live2d-display.patch, remove the new entry, and run pnpm install.
```
