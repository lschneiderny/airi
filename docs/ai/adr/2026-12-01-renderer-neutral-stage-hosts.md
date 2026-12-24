# Renderer-neutral stage hosts: Live2D on the desktop stage

Date: 2026-12-01
Status: accepted. The owner prefers Live2D, sees potential in MMD and other 3D models, and asked for a reasonable way to support both; the owner chose the plan's recommended options and delegated the rest. Supersedes in part the [lazy 3D renderers ADR](2026-11-04-lazy-3d-renderers.md) (its tier list), item 9 of the [Live2D stage items ADR](2026-11-22-live2d-stage-items.md), and the "Live2D stage mode" exclusion of the [full-screen stage ADR](2026-10-31-fullscreen-stage-and-locomotion.md). Amended in effect on 2026-12-18: VRM joined the supported set (PR 388, issue 373).

## Context

The model type picked the host. `selectHostMode` built the full-screen desktop stage only for an MMD model while the setting was on, and every other model got the classic 450x600 window. A Live2D user could not have the desktop stage at all, and the setting was named "Experimental 3D stage".

A Live2D model is fitted to its canvas. `useFitModel` draws her at twice the canvas height, centred, so the canvas bottom cuts her off at the waist; many Live2D models are bust-ups with no feet. A floor, a walk and a hand-off mean nothing to her, and drawing her into a full-screen canvas would make her full-screen. She declares no `body` performer capability, so the director never gives her a goal.

## Decision

1. **The setting and the platform pick the host; the renderer is a support check.** `selectHostMode` keeps its order: the development override, the setting, Linux eligibility. Its last rule builds the desktop stage for a renderer in the supported set, Live2D and MMD (`isDesktopStageRenderer` in `apps/stage-tamagotchi/src/main/windows/stage/mode.ts`). `StageConfig.activeRenderer` is `'mmd' | 'live2d' | 'other'`.
2. **One stage page, two placements.** MMD keeps its world placement: floor, home, walking, hand-off. Live2D gets a frame placement (`useStageFramePlacement`): a rectangle she draws into as she draws into the classic window. Both give the page her rect for the click-through gate and the Controls Island anchor, and a `StageCharacterPlacement` for the chat anchor. The page keeps the click-through, the hit read, the Controls Island, the context menu and the model-settings runtime owner. `StageCanvasHitReader` reads the canvas through its client rect, so a frame-sized canvas needed no hit-read change.
3. **The frame stands on the bottom edge and moves in x only.** It is as tall as the character height and three quarters as wide (`stageFrameRect` in `packages/stage-shared/src/stage-placement/frame.ts`), no taller than the work area, and clamped inside it. Her cut-off edge sits on the bottom of the work area, so she rises from the screen edge as a VTuber overlay does; a frame placed mid-screen would show her body ending in the air. Standing on other windows waits for M4, for both renderers together.
4. **One character height for both renderers.** The frame's height is the desktop stage's Character height, the MMD store's `stageCharacterHeight`, and the Desktop stage section shows that control for Live2D too. The plan recommended the classic window's saved size instead. That size is a main-process window bound that the stage page cannot read, and it would have been a second size the user cannot change on the desktop stage. The value stays in the MMD store, so nothing persisted moves.
5. **One saved home.** The frame's centre is the home that MMD saves (`homes[displayId].xDip` in the stage config), so switching between an MMD and a Live2D model keeps where she lives. No field is added.
6. **The grip moves her; a press on her is a touch.** The Controls Island grip invoked `electronStartDraggingWindow`, which only the classic window handles, so it was a dead control on the desktop stage. The stage page now passes it a `moveCharacter` handler: for Live2D it moves the frame, for MMD it starts the same floor drag as a press on her body. A release saves the home. Pressing a Live2D character stays a touch, so a stroke still pets her head; moving her by pressing her would turn every stroke longer than the drag threshold into a drag.
7. **No travel for frames.** No hand-off and no Follow me; the section hides Follow me for Live2D. Changing the home display in settings moves her there, as it does for MMD.
8. **Live switch.** Between Live2D and MMD, the page picks the placement from the renderer, so no relaunch is needed. Switching to any other renderer (VRM, Spine, tachie, Godot) keeps the running stage until the next launch, and main shows the existing native notice, generalized, which offers to turn the setting off and relaunch into the classic window.
9. **Natural's screen inputs stay as they are.** `headScreenX` and `chatTargetOffset` convert through the canvas client rect and the window's content bounds, so a frame inside a full-screen window is placed correctly with `windowBounds` left as the real window. Passing the frame rect would count its offset twice. Node tests in `screen-placement.test.ts` pin both conversions with an offset frame.
10. **Settings.** The setting keeps its stage-config key and its default, off. Its label is "Desktop stage (experimental)". `DesktopStageSection` is shared by the Live2D and MMD settings.

The three tiers of the lazy 3D renderers ADR stay for bundle loading. Its framing that the desktop stage is part of the 3D track does not: the desktop stage is a host for Live2D and MMD, and Live2D stays the tuning reference for shared layers.

## Features by host

| Feature | Classic window | Desktop stage, Live2D | Desktop stage, MMD |
| --- | --- | --- | --- |
| Click-through outside her pixels | Yes, where the platform forwards it | Yes; emulated on KWin and EWMH | Yes; emulated on KWin and EWMH |
| Move her | Grip moves the window | Grip moves the frame | Grip or a press on her moves her along the floor |
| Walking, wander, hand-off, Follow me | No | No | Yes |
| Stage items | Yes | Yes, inside the frame | No (Live2D only) |
| Auto Hide, Keep on top, Center window | Yes | No: the menu shows them, they do nothing | No: the menu shows them, they do nothing |
| Fullscreen workspace | Experimental, off by default | No | No |

## Consequences

- A Live2D user can turn on the desktop stage. The setting stays experimental and off by default.
- Auto Hide on the desktop stage was the plan's slice S4b. It is deferred: it needs the fade to cooperate with KWin's emulated click-through, and the gap already existed for MMD. Until then the Controls Island menu shows three window controls that do nothing on the desktop stage.
- Cost, measured on 2026-12-01 in a KWin QA display on Linux with the NVIDIA GPU: three alternating pairs of 2.5-minute Live2D sessions (Hiyori, `qa:app --perf-dir`, `pnpm perf sessions`). Both hosts held 60.0 fps with no frame at or above 36 ms; the stage window's median CPU was 11.2 % of a core in the classic window and 11.4 % on the desktop stage. The frame rate is capped at 60, so the ratio shows no headroom; the CPU difference is within run-to-run spread (10.4 to 11.6 %). A real desktop compositor, macOS, and a heavier model are not measured yet, so the setting stays experimental.

## Alternatives

- **A full-screen Live2D canvas with a world placement.** Rejected: her fit is relative to the canvas, so she would be full-screen, and her body would need a floor she does not have.
- **A free frame that moves in x and y and saves a `yDip`.** Rejected for now: a cut-off body floating mid-screen reads wrong, and it adds a persisted field.
- **A resize handle on the frame.** Rejected: more UI for what Character height already does.
