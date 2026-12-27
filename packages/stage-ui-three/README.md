# `@proj-airi/stage-ui-three`

Three.js runtime components, stores, composables, and diagnostics used by AIRI stage surfaces.

## What It Does

- Hosts the shared Three scene root used by stage pages.
- Loads, mounts, reuses, and disposes VRM models.
- Exposes a package-local model store for camera, light, environment, and model view state.
- Provides Three-specific hit testing, render-target helpers, and VRM preview generation.
- Exposes a local `trace` submodule for Three/VRM runtime diagnostics.

## Exports

- `ThreeScene`: the main Three-backed stage component.
- `useModelStore`: Pinia store for Three scene and model configuration.
- `@proj-airi/stage-ui-three/trace`: local Eventa trace bus and snapshot helpers.
- `@proj-airi/stage-ui-three/composables/vrm`: VRM loading and animation helpers.
- `@proj-airi/stage-ui-three/composables/vrm/library`: `readVRMLibraryRest` and `applyVRMLibraryPose`, which read the normalized humanoid's rest for the library rig solver and write a library rig pose to it before `vrm.update`. No Vue or Tres import, so Node tools load it. `pnpm lab:motion3d trial` and `VRMMotion` use it.
- `@proj-airi/stage-ui-three/stores/vrm-motion`: `useVRMMotionSettings`, the saved per-model mode (Natural, the default, or Animation), and `useVRMMotionStatus`, the stage's runtime status with a cross-window retry. Settings pages import this subpath, not the scene.
- `@proj-airi/stage-ui-three/utils/vrm-preview`: one-off VRM preview rendering.
- `composables/hit-test` and `composables/render-target`: renderer readback helpers.
- `@proj-airi/stage-ui-three/components/ThreeScene.vue`, `/stores/model-store`, `/stores/view-control`, and `/composables/hit-test`: direct subpaths for code that must not load the VRM scene. The package root re-exports `ThreeScene`, so importing anything from the root loads three-vrm and the Tres scene graph. Stores and hit-test helpers on a Live2D path use these subpaths, and hosts load `ThreeScene.vue` with `defineAsyncComponent`.

## VRM Lifecycle

VRM runtime management is explicit in this package.

- `VRMModel.vue` drives load, commit, and cleanup separately instead of relying on component remounts as the primary lifecycle.
- Detached VRM instances are cached through `components/Model/vrm-instance-cache.ts` as `ManagedVrmInstance` values.
- Cache entries are scoped by `scopeKey` and matched by `modelSrc` before reuse.
- `composables/vrm/motion.ts` `VRMMotion` is the one writer of the normalized pose. It calibrates the rig once per load, plays the saved mode, releases the old mode on every switch, and holds a standing pose while a mode loads or after it fails. A retry after a library file did not arrive reloads the stage, because the browser keeps a failed dynamic import for the page's life.
- On the desktop stage, `ThreeScene.vue` takes a `stageWorld` and a `travel` callback. `VRMModel.vue` measures the skinned model, stands it on the floor line under the orthographic stage camera, and emits `stageModel` (with her half width and sole reserve) and `placement`. Her baseline is the bottom of her standing mesh, measured without the invisible interaction colliders on her bones (`measureStageBounds`), but a walking heel, ball roll and settling toe draw below it, so `measureVRMSoleReserve` reserves the toe pitch the MMD stage allows (`TOE_PITCH_ALLOWANCE`, 15°) over the farthest horizontal reach of a foot or toe vertex from its ankle, read by `VRMMotion` in her rest pose once per load. The host raises the floor row by it, and her placement rectangle reaches it. Cursor tracking aims along the viewer's line of sight from the calibration eye, and a click picks with the ray the camera draws (`stageRayAt`), because three's `setFromCamera` follows the camera's perspective type. Each frame `VRMMotion.setTravel` takes the host's goal, and Natural walks her there through `createStageTravel`, placing `vrm.scene` at the library root. A drag, its release and a teleport (`place`) move her root at once and keep her heading, as on MMD. The first placement ends her walk or turn, and the pose it took her in eases out into standing over half a second; her feet slide with it and are not measured until it ends. Until she steps again, later placements carry her as she stands and start no new ease. During a drag the host asks for no facing and lets no wave turn her, so she turns to the viewer, stepping on the spot, only after the release. A wave asked for during the hold, or queued before the grab, plays without turning her; a wave whose turn had already started when she was grabbed is dropped ([#696](https://github.com/lschneiderny/airi/issues/696)). The host is `TravelStageHost` from `@proj-airi/stage-ui-mmd`, so VRM and MMD share one director. Without a `stageWorld` she stands at her origin as before. With tracking mode `none`, `travel` also carries the cursor beside her head for Natural's cursor notice, and `noticeCursor` turns her eyes and head to the cursor only while Natural fixates it; tracking `mouse` or `camera` aims her gaze alone. On the stage `camera` tracking aims at the calibration eye, because the stored camera position belongs to the window. With nothing to look at, the window's look-at aims at a fixed point past its camera, while on the stage it aims ahead of her body (`pointAhead`) and follows her heading and place each frame.
- `VRMModel.vue` and `ThreeScene.vue` take a `frameMeter` (`VrmFrameMeter` in `composables/vrm/frame-meter`). The model asks it once a frame whether a measurement runs and only then times its steps, `VRM_FRAME_STAGES`, at the trace boundaries; `VRM_RENDERER_STAGES` marks the three-vrm internals and `render`, which do not count as AIRI work. `useThreeSceneIsTransparentAtPoint` takes `onReadback` for the duration of each render-target read. The meter on the app's motion diagnostics is `SceneFrameMeter` from `@proj-airi/stage-ui-mmd`, which takes `VRM_RENDERER_STAGES` as its `engineStages`.
- `composables/vrm/facing.ts` owns the turn of the model's group: `loadedTurn` for the loader and the preview, `turnForWindow` for the classic window at the saved yaw, and `turnForStage` for the desktop stage. Each sets the whole rotation, so a host change or a cached instance leaves none of the previous turn. `pointAhead` gives the point ahead of her body that her eyes rest on there.
- Component unmount may stash the current instance for reuse.
- Model switch clears the active instance and any detached cache for the current scope.
- Fresh loads prepare the next VRM off-screen, then commit it into the active scene once ready.

This keeps ordinary remounts and HMR from immediately forcing deep VRM disposal, while still making model switches deterministic.

## Lip-Sync Boundary

`ThreeScene` receives the `AudioContext` and current audio source from its caller. The package does not import the Stage audio store.

The shared driver produces AEIOU weights. The VRM adapter maps these weights to `aa`, `ee`, `ih`, `oh`, and `ou` expressions.

## Scene Lifecycle

`ThreeScene` coordinates two independent async readiness signals before the scene becomes interactive:

- **VRM load**: `VRMModel` emits `sceneBootstrap` (geometry data) then `loaded` once the model is committed into the scene.
- **Controls init**: `OrbitControls` emits `orbitControlsReady` once it has obtained the camera and renderer references.

These two signals are coordinated through a binding transaction tracked in `useModelStore`:

- `scenePhase`: the current phase of the scene — `pending` → `loading` → `binding` → `mounted` (or `error` / `no-model`).
- `sceneTransactionDepth`: incremented at the start of a load or rebind cycle, decremented when binding completes. The scene is considered mid-flight whenever depth > 0.
- `sceneMutationLocked`: computed from `scenePhase` and `sceneTransactionDepth`. True whenever the scene is not yet mounted or a transaction is in progress. Used to gate user interactions like orbit controls.

When either signal arrives, `ThreeScene` calls `completeSceneBinding()`. That function:

1. Sets `scenePhase` to `'binding'` immediately to block premature `mounted` resolution.
2. Applies the pending `SceneBootstrap` payload (camera position, model origin, eye height, etc.) if one exists.
3. Calls `controlsRef.update()` after a `nextTick` so OrbitControls reads the updated camera state.
4. Resolves `scenePhase` to its final value based on current `modelPhase` and `canvasReady`.

Whichever signal arrives second completes the binding. The first signal to arrive finds the other not yet ready and resolves back to `'loading'`.

### Camera Preservation on Model Switch

`SceneBootstrap` carries a `cacheHit` flag. `ThreeScene.applySceneBootstrap` uses the transaction reason to decide how to apply bootstrap data:

- `initial-load` / `unknown`: camera position and target are reset to the model's computed defaults.
- `model-switch`: the user's existing camera offset and look-at angle relative to the previous model origin are preserved and projected onto the new model origin.

### Subtree Watch

`ThreeScene` watches `modelRef` and `controlsRef` with `flush: 'sync'` to detect immediate detach events within the same tick. When `controlsRef` goes null (e.g. TresJS internal remount), `controlsReady` resets and a new binding transaction opens. When `modelRef` goes null, `scenePhase` reverts to `loading` without opening a new transaction, since the next `loadStart` event from `VRMModel` will open one.

## Camera Gestures

When orbit input is enabled, the canvas cancels native `dragstart` events.
This prevents a retained text selection from cancelling the pointer stream during camera rotation.
The listener belongs to the controls component and ends when that component unmounts.
Text selection outside the canvas and incoming drag-over events remain unchanged.

## `trace` Submodule

`@proj-airi/stage-ui-three/trace` provides:

- A local Eventa context for Three/VRM runtime trace events.
- Ref-counted enable/disable controls so hot paths can short-circuit when tracing is off.
- Shared event definitions for:
  - Three render info
  - Three hit-test readback
  - VRM update frame breakdown
  - VRM load start / end / error
  - VRM dispose start / end
- Resource snapshot helpers for renderer memory and VRM scene summaries.

The trace bus is intentionally local to `stage-ui-three`. Desktop apps can bridge it across renderer windows when needed, but the source of truth stays in this package.

## When To Use It

- Use it when a stage surface needs a Three-backed renderer.
- Use `useModelStore` when the page needs to control camera, lighting, model transforms, or renderer-facing state.
- Use `@proj-airi/stage-ui-three/trace` when you need Three/VRM runtime telemetry without routing through Vue parent chains.
- Use `utils/vrm-preview` for isolated preview rendering that should not participate in the main stage lifecycle.

## When Not To Use It

- Do not use it as a global business event bus.
- Do not use the `trace` submodule for Live2D or non-Three runtime telemetry.
- Do not route renderer-to-main control flow through the `trace` submodule; keep control IPC in app-level contracts.
- Do not use the VRM instance cache as a general shared asset cache across apps or windows.
