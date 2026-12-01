# desktop-stage-every-renderer - Work Plan

Status: executed, 2026-12-01. The owner chose the recommended options and delegated the rest. The [renderer-neutral stage hosts ADR](../../docs/ai/adr/2026-12-01-renderer-neutral-stage-hosts.md) records what was built. Where the build left this plan:

- O1, O3 and O4 as recommended.
- O2: the frame's height is the desktop stage's Character height, not the classic window's saved size. That size is a main-process window bound the stage page cannot read, and it would have been a size the user cannot change on the desktop stage. The value stays in the MMD store, so nothing persisted moves. D8 changed with it: the section shows Character height for Live2D and hides only Follow me and Roam.
- S1 was skipped: the page picks between the world placement and `useStageFramePlacement` inline, which needed no extraction.
- S1b and S6: measured in a KWin QA display with the GPU, three alternating pairs of Live2D sessions: 60.0 fps on both hosts, median stage-window CPU 11.2 % (classic window) and 11.4 % (desktop stage). The ADR records the numbers and what is not measured yet.
- S4b (Auto Hide on the desktop stage) is deferred; the ADR records the gap.

## TL;DR (For humans)

**Goal.** The user picks the model type and the host separately. Today the model type picks the host: an MMD model gets the desktop stage while the Experimental 3D stage setting is on, and every other model gets the classic window. After this plan, Live2D and MMD both run on both hosts, and the setting is the only thing that decides the host.

**What changes.**

- The desktop stage page gets two placement kinds behind one seam. MMD keeps its world placement: floor, home, walking, hand-off. Live2D gets a frame placement: a rectangle on the desktop that she draws into exactly as she draws into the classic window.
- Live2D does not travel. It declares no `body` capability, so the director never gives her a goal. The user drags her frame.
- Switching between Live2D and MMD while the desktop stage runs works without a relaunch. Switching to a renderer the desktop stage does not support yet shows the existing notice, generalized.
- The setting is renamed from "Experimental 3D stage" to "Desktop stage (experimental)" and shows for Live2D models too. It stays off by default.

**What does not change.** The classic window, MMD behaviour on the desktop stage, the click-through and hit-read code, the motion stack, and lazy loading of the 3D renderers.

## 1. Why a frame, not a world, for Live2D

A Live2D model is fitted to its canvas: `Model.vue` normalizes it to the canvas size, then applies the user's own position and scale (`useL2dViewControl`). Many Live2D models are bust-ups with no feet, so a floor and a character height mean nothing to them. Drawing her into a full-screen canvas would make her full-screen.

A frame keeps what already works. The stage page sizes the `WidgetStage` container to the frame, and Live2D draws into it as in the classic window, so she looks the same in both hosts. The rest follows from that:

- `StageCanvasHitReader` maps the cursor through the canvas's client rect, so a frame-sized canvas needs no hit-read change.
- Stage items draw inside her render pass, so they are inside the frame. The separate item hit rect that the [stage items ADR](../../docs/ai/adr/2026-11-22-live2d-stage-items.md) (item 9, "B later") planned is not needed.
- The WebGL surface is the frame, not the work area. The window is still full-screen and transparent, so compositing cost must be measured (S6).

## 2. Decisions

D1. **The host follows the setting and the platform, not the renderer.** `selectHostMode` keeps its order: the development override, the setting, Linux eligibility. The renderer rule becomes a support check: the desktop stage builds for a renderer in the supported set, now `mmd` and `live2d`. `StageConfig.activeRenderer` becomes `'mmd' | 'live2d' | 'other'`.

D2. **One page, two placement kinds.** Both kinds give the page the same things: her rect in work-area DIP (for the click-through rect gate and the Controls Island anchor), a `StageCharacterPlacement` (for the chat anchor), drag handling, and whether she is unseen. The page keeps the click-through, the hit read, the Controls Island, the context menu and the model-settings runtime owner.

- World placement (MMD): what `stage.vue` does today, moved behind the seam unchanged.
- Frame placement (Live2D): a DIP rectangle on the stage display.

D3. **The frame.** Its size follows O2. Its bottom edge stands on the floor row, and its default x is beside the chat, through `defaultHomeDipX`. The Controls Island grip moves it along the floor (O1, O4), and release saves it. Her own Live2D position and scale settings apply inside the frame unchanged.

D4. **Persistence.** A frame uses the home that MMD already saves (`homes[displayId].xDip` in the stage config) as its centre, so switching between an MMD and a Live2D model keeps where she lives. No field is added.

D5. **No travel for frames.** No hand-off and no Follow me. The window stays on the home display. Changing the home display in settings moves her there, as it does today. The Follow me switch hides for Live2D.

D6. **Live renderer switch.** Between supported renderers, the page picks the placement kind from the renderer, so no relaunch is needed. When the user switches to an unsupported renderer (VRM, Spine, tachie, Godot), the stage shows the existing non-MMD notice, generalized. It offers to turn the setting off and relaunch. That is the way out, as the root `AGENTS.md` requires.

D7. **Natural's screen inputs stay as they are.** Live2D converts every screen point through the canvas's client rect and the window's content bounds: `headScreenX` and `chatTargetOffset` in `packages/stage-ui-live2d/src/composables/live2d/screen-placement.ts`, and the cursor through the canvas rect in `Live2D.vue`. A frame inside a full-screen window is therefore placed correctly with `screenPlacement.windowBounds` left as the real window. Passing the frame's rect instead would count the frame's offset twice. S2 adds Node tests for both conversions with a frame offset inside a full-screen window, so a later change cannot break this unnoticed.

D8. **Settings.** The setting keeps its stage-config key and default. Its label becomes "Desktop stage (experimental)". It shows in the Desktop stage section of the model settings for Live2D and MMD. For Live2D the section hides the MMD-only fields: character height and roam mode.

D9. **Documentation.**

- A new ADR records D1 to D8 and supersedes in part the lazy 3D renderers ADR's tier list: Live2D and 3D are both supported, and Live2D stays the tuning reference for shared layers. It also supersedes item 9 of the stage items ADR, and the full-screen stage ADR's "a Live2D stage mode" exclusion. Only the status lines of those ADRs change.
- The glossary, the 3D character roadmap ("A Live2D stage mode, which no milestone has scheduled") and `docs/ai/context/ui-components.md` (if the desktop-stage component's API changes) are updated with the code.
- The root `AGENTS.md` line about the Experimental 3D stage changes in a commit of its own.

## 3. Slices

Each slice is one atomic, passing commit on a feature branch, landed through one PR against the fork.

| Slice | Change | Done when |
| --- | --- | --- |
| S1 | Move the MMD world placement out of `apps/stage-tamagotchi/src/renderer/pages/stage.vue` into a composable behind the placement seam (D2). No behaviour change. | `pnpm verify` passes. The desktop stage smoke and `qa:stage handoff` in a two-output KWin QA display pass as before. |
| S1b | Spike, not landed: under `AIRI_STAGE_HOST=desktop`, draw a Live2D model in a fixed frame on the stage page and measure it against the classic window. | The `stage-frame-budget` criteria hold for Live2D: at least 3 pairs, median desktop/window FPS ratio at least 0.9. Measured on a session with a real GPU, not a software renderer. If they fail, the plan stops here for the owner. |
| S2 | Pure frame placement in `packages/stage-shared/src/stage-placement/`: default frame, clamp to the work area, drag, frame to home DIP and back. | Node tests cover the default, the clamp on every edge, a display smaller than the frame, the round trip through the saved home, and D7's two screen conversions with an offset frame. |
| S3 | Main process: host selection by the supported set (D1), the `activeRenderer` values, and the generalized notice (D6). | `mode.test.ts` covers every row of the selection order, including Live2D on an ineligible Linux session. |
| S4 | The stage page: frame placement for Live2D (D3, D5, D7), a live switch between MMD and Live2D (D6), the Live2D model-settings snapshot through `createMainStageModelSettingsSnapshot`, and stage item pruning as on the classic page. | In a KWin QA display: a clean start on the desktop stage with a Live2D model, a screenshot, a drag that survives a relaunch, the chat unfolding beside her frame, an MMD to Live2D switch and back without a relaunch, and the notice for a VRM model. |
| S4b | Auto Hide on the desktop stage, for Live2D and MMD: the stage page reuses `resolveFadeOnHoverInteraction` with the hit read it already has, fades her, and lets clicks through while she is faded. | Node tests cover the decision inputs that the stage page supplies. In the QA display, Auto Hide fades her under the cursor, and she returns when the cursor leaves. |
| S5 | Settings section and English strings (D8). Docs and the ADR (D9). | `pnpm verify` passes, including `x18n check`. |
| S6 | Evidence. Live2D frame rate in the classic window against the desktop stage. `qa:stage measure` reads MMD diagnostics only, so it is extended to Live2D or replaced for this check by `qa:bench`; S6 decides which. | Measured before and after values are in the PR body. Owner-run checks are listed: real OS clicks through the stage on macOS and KDE, with another app in front. |

## 4. Risks

- **Compositing.** The 2026-10-31 spike measured an FPS ratio of 0.869 with a full-resolution canvas over the work area, and 1.060 once the canvas's drawing buffer was capped at one pixel per DIP. The window did not change between the two runs, so the cost followed the canvas, and a frame-sized canvas is the cheap case. S1b measures this before anything is built on it. If it fails, the levers are Live2D's existing render scale and frame-rate cap, then the same drawing-buffer cap as MMD. The setting stays experimental until S6 passes.
- **Natural's screen reading.** Settled by reading the code (D7). The tests in S2 keep it settled.
- **Parity gaps.**
  - Auto Hide: S4b brings it to the desktop stage, for MMD as well.
  - Fullscreen workspace: it is an off-by-default experiment that only the classic window hosts. S4 checks that its control does nothing harmful on the desktop stage, and hides the control there if it does.
  - Future drift: host services go through `useStageHostWiring`, so they start on both hosts. The ADR carries a feature-by-host table, so a gap is written down rather than found by a user.

## 5. Open decisions for the owner

Background for O1, O2 and O4: `useFitModel` (`packages/stage-ui-live2d/src/composables/live2d/fit-model.ts`) draws a Live2D model at twice the canvas height, centred, showing her upper half. By default the canvas's bottom edge cuts her off at the waist, in the classic window and in a frame alike. In the classic window the Controls Island grip moves the window, and a press on her is a touch: a poke, or a stroke that pets her head.

- O1. **Where a frame may stand.** Recommended: on the floor row, moving in x only, like MMD's home. Her cut-off edge then sits on the bottom of the work area, so she rises from the screen edge as a VTuber overlay does. A frame placed mid-screen would show her body ending in the air. Staying on the floor also needs no new persisted field (D4). The alternative moves freely in x and y and adds `yDip`. Standing on other windows is M4 terrain, for both renderers together.
- O2. **The frame's size.**
  - Recommended for now: the classic window's saved size. She looks the same in both hosts, and no setting is added. The cost is a hidden link: the size can only be changed in the classic window, while her Live2D scale setting still works inside the frame.
  - Cleaner later: one character height for every renderer on the desktop stage, moving MMD's `stageCharacterHeight` out of its MMD store. It is one concept and one control, but it moves a persisted setting, which needs a migration and an entry in [State persistence](../../docs/ai/context/state-persistence.md).
  - Not recommended: a resize handle on the frame, which is more UI for the same result.
- O4. **What moves a frame.** Recommended: the Controls Island grip, as in the classic window. A press on her stays a touch, so a stroke still pets her head. Moving her by pressing her, as MMD does, would turn every stroke longer than the 8 DIP drag threshold into a drag. While reading this, I found that the grip invokes `electronStartDraggingWindow`, which only the classic main window and the dashboard handle. On the desktop stage the grip is a dead control today, for MMD too. S4 makes the grip move the frame and, for MMD, slide her root along the floor, so the grip moves her in both hosts.
- O3. **Branch.** Recommended: implement on a feature branch from `main` (for example `username/feat/desktop-stage-live2d`), with this plan and the ADR in the same PR. The stage options branch holds one unrelated commit that is not on `main` (`refactor(stage-ui-mmd): let the body answer the director's world for every host`), That commit sits directly on top of `main`, and it is a small, self-contained refactor with its own tests. Under the root `AGENTS.md` it can land on `main` once `pnpm verify` passes, as a fast-forward, before the feature branch is cut.

## 6. Out of scope

- VRM, Spine and tachie on the desktop stage. Each needs its hit read checked: VRM's classic window reads Three's render target, not the canvas. A later plan adds them to the supported set.
- The Godot sidecar, which has no canvas to read.
- Dragging a frame to another display, resizing a frame, and the fullscreen workspace on the desktop stage.
- Turning the desktop stage on by default, and whether the classic window stays a user choice. Both wait for S6's evidence and a feedback cycle.
