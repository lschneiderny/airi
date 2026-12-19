# The desktop stage draws her orthographically and insets the ground line by her measured width

Date: 2026-12-19
Status: accepted, pending the owner's visual review. Issue [436](https://github.com/lschneiderny/airi/issues/436) under spec [365](https://github.com/lschneiderny/airi/issues/365). The parent agent of the explore run chose the orthographic projection over a depth-aware perspective; the owner has not yet judged how she looks. Supersedes in part the camera of the [full-screen stage ADR](2026-10-31-fullscreen-stage-and-locomotion.md). Current reference: the [3D character roadmap](../context/3d-character-roadmap.md) and the stage-shared, stage-ui-mmd and stage-ui-three READMEs.

## Context

The stage camera was a perspective camera five model heights in front of the ground line, its eye at half her height, with an off-axis frustum that maps the plane z = 0 to the window by a pure scale. Since the [root carries depth ADR](2026-12-19-library-travel-root-carries-depth.md), library travel can leave her root off that plane on both renderers, by up to about half a leg at rest and two thirds of a leg mid-walk. Through the perspective camera, a root at depth z toward the viewer is drawn larger by z / (D − z), her floor drops by half her drawn height times the same factor, and she moves outward from the middle of the screen. The placement rectangle, which hit testing, drag bounds and the chat's clearance read, is projected at z = 0, and the ground line keeps a fixed 0.3 of her height clear on each side whatever her measured width.

## Decision

1. **The stage camera is orthographic.** `calibrateCamera` keeps its scale, origin, floor row and eye, and its frustum is the work area itself relative to the eye, so every depth maps to the window by the same scale as z = 0 did. `applyStageCamera` writes `makeOrthographic` into the scene's `PerspectiveCamera`. `worldToDip` ignores depth. The camera does not move, and z = 0 stays the reference for calibration, homes and goals.
2. **The calibration's eye stays the viewer.** Gaze aims along the viewer's line of sight: `dipToPlane` still gives the ray from the eye through a pixel on z = 0, MMD attention and VRM cursor tracking use it, and her gaze at the camera aims at the eye. The camera object keeps its perspective type, so three shades from the eye as before.
3. **Raycasts that pick what is drawn use the drawn ray.** Three's `Raycaster.setFromCamera` follows the camera's type, so MMD touch and VRM picking cast `stageRayAt`: from the near plane along −Z through the pixel. The presence bubble sizes itself from the projection matrix, which holds for both projections.
4. **Her measured half width insets the ground line.** Both renderers publish `stageModel.halfWidth`, the wider side of the extent they already measure for her placement rectangle (`stageHalfWidth`), and `layoutStageRow` takes it in model units. Until a model is measured, 0.3 of the provisional model height stands in.

## Consequences

- Her feet stay on the floor row and her placement rectangle matches her drawing at any depth, on both renderers, with no moving camera.
- Depth no longer reads on screen: a walk toward or away from the viewer does not change her size. Within the small field of view of the old camera, about 5.7° either side of her middle, the drawing otherwise matches the old one at z = 0.
- At either end of the ground line her rectangle stays on the work area, because the inset is her measured width.
- Node tests: `index.test.ts` (depth does not move a drawn point; the drawn ray), `stage-world.test.ts` (the orthographic matrix and three's projection at depth), `row.test.ts` (the inset in model units) and `eye-tracking.test.ts` (VRM cursor tracking aims where the perspective camera did).
