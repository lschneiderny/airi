# Milestones and status when the roadmap was retired (2026-12-21)

Without an issue on that date: M4 (windows as terrain), props, and a `go_to` tool, which M3 did not add.

## Sources

The original roadmap lived in an out-of-repository design draft. That draft was not available when this page was written (2026-11-04, on a Mac, where the draft's Windows path does not exist). This page was therefore rebuilt from the sources in the repository:

- [3D character motion for MMD models](../../adr/2026-10-30-3d-character-motion.md) (M0 and M1)
- [Full-screen desktop stage and locomotion](../../adr/2026-10-31-fullscreen-stage-and-locomotion.md) (M2)
- [Clip actions for MMD models](../../adr/2026-11-03-mmd-clip-actions.md) (M3)
- [Whole-body performer](../../adr/2026-11-11-whole-body-performer.md) and [body motion quality gate](../../adr/2026-11-11-body-motion-quality-gate.md) (whole-body performance, below)
- [Generated motion](../../adr/2026-12-05-generated-motion.md), which supersedes the [captured motion base](../../adr/2026-12-04-captured-motion-base.md), and the [generated motion spec](https://github.com/lschneiderny/airi/issues/174) (body motion from 2026-12-05, below)
- The motion plans and their drafts: `.omo/plans/mmd-natural-full-body.md`, `.omo/plans/fullscreen-stage-locomotion.md`, `.omo/plans/mmd-actions-library.md`, and `.omo/drafts/mmd-actions-library.md` (the decision list D1 to D10)

The draft's three 3D-only tiers are not recorded in any of these sources, so they are not reproduced here. The owner should reconcile this page with the draft and add the tiers.

## Where the 3D work lives

The 3D work is on `main`. It landed from `feat/fullscreen-stage` on 2026-11-06 in six slices (PRs #13 to #17 and this page's update), under the trunk-and-flag structure in [Lazy 3D renderers](../../adr/2026-11-04-lazy-3d-renderers.md):

- The MMD and VRM scenes load only when such a model is selected. `pnpm check:bundle` fails if three, three-mmd, three-vrm, Tres, or the motion library reach the Live2D startup chunks, and the `airi/lazy-3d-renderers` lint rule rejects static imports of the 3D renderers outside their lazy entries.
- The Desktop stage setting is off by default and gates only the desktop stage host: the transparent full-screen window, click-through, dragging, locomotion, home persistence, and floating-chat anchoring. MMD clips, curation, and the body work in the classic window whenever an MMD model is selected.
- `AIRI_STAGE_HOST=desktop` overrides the setting in development builds only.

## Milestones

| Milestone | Scope | Status | Record |
| --- | --- | --- | --- |
| M0 and M1 | Parity with the Live2D Natural character, then full-body life before walking: Natural extracted into `packages/motion-driver-natural`, the humanoid package, the MMD frame pipeline with a clean pose, the morph runtime, planted feet, weight shift, whole-body look-at, touch, and sit and sleep stances from imported clips. | Landed | [3D character motion ADR](../../adr/2026-10-30-3d-character-motion.md) |
| M2 | Locomotion. The owner first chose window-follow as the movement host; the plan replaced it with a full-screen desktop stage: a stage world and camera contract, a procedural gait, a home, walking to the chat, chasing the cursor, roaming, the relaxed arm rest pose, clip bone masks, and the body tools `come_here`, `go_home` and `look_at`. | Landed; the desktop stage host is behind the Desktop stage setting | [Full-screen stage and locomotion ADR](../../adr/2026-10-31-fullscreen-stage-and-locomotion.md) |
| M3 | The action and gesture library: derived clip kinds and layers, per-model curation with an "AI may use" switch, layered gestures, full-body actions and dances that the director performs, the ACT `action` field, the `perform_action` tool, two stage gates and model-eval scoring. | Implemented on `main` (MMD); accepted only after the owner's QA | [Clip actions ADR](../../adr/2026-11-03-mmd-clip-actions.md) |
| M4 | Windows as terrain: a window-rect sensor, standing on and perching on windows (perching is decided by the director only), drag dangle, and pointing limited to the cursor, the chat and the foreground window. | Not built; waits for character mind slice CM6 ([roadmap](../../context/character-mind-roadmap.md#feature-and-tuning-work)). The env-gated Windows sensor spike is on `main` and was measured on 2026-11-04 (4 Hz worker polling: about 0.75 ms per sample, under 0.5% of one core, main thread unaffected); `apps/stage-tamagotchi/src/main/services/electron/window-rects-spike.md` records the results, and its gates are in the clip actions ADR. | [Clip actions ADR](../../adr/2026-11-03-mmd-clip-actions.md), "The window-rect sensor spike" |
| Props | Objects she holds or uses. | Split out of M4; planned after M4. | Decision D7 in `.omo/drafts/mmd-actions-library.md` |
| M5 | The VRM adapter, consuming the renderer-neutral motion-driver packages and the stage-world contract without MMD assumptions. | Waits for character mind slice CM7, which defines performers and declared capabilities ([roadmap](../../context/character-mind-roadmap.md#feature-and-tuning-work)) | [3D character motion ADR](../../adr/2026-10-30-3d-character-motion.md), Follow-ups |

## Decisions that shape the order

These decisions were taken on 2026-11-02 for M3 and recorded in `.omo/drafts/mmd-actions-library.md`:

- D1: M3 first, with the M4 window-rect spike in parallel in the same plan. M4 planning waits for both.
- D2: The space model is the ground line now, with a terrain layer added later. Nothing in M2 changes for it.
- D3: The model gets two channels: an ACT field for short masked gestures inline with speech, and the `perform_action` tool for full-body actions and dances, gated by the director. Only exposed clips reach the prompt.
- D4: Dances play at native rate. Beat matching is a follow-up.
- D5 to D7: Perching is decided by the director only, pointing is limited to the cursor, the chat and the foreground window, and props are split out until after M4.

## Whole-body performance and generated motion

Work outside the milestone order. "Not reviewed" means the owner has not judged it by [motion review](../../context/glossary.md#motion-review).

| Area | Status | Record |
| --- | --- | --- |
| Rendered chat turn | Not met: posture after a cue during speech, and missed frames in a talk capture | [Whole-body performance](2026-11-14-whole-body-performance.md) |
| Idle life, rest and doze, hands, emotions and touch | Tuning; not reviewed in the rendered app | [Whole-body performance](2026-11-14-whole-body-performance.md) |
| Idle agency | Landed; not visually reviewed when recorded | [Idle agency](2026-11-12-idle-agency.md) |
| Pep and attention-led head motion | Landed; visual review open | [Natural pep](2026-11-24-natural-pep.md), [Attention-led head motion](2026-11-25-attention-led-head-motion.md) |
| Body model | Landed; resting arm carriage not visually reviewed | [Body model](2026-11-25-body-model.md) |
| Generated walk, stand and talk | Fitted to capture; the owner has not rated the three scenes in the running app. The first scene reviews of the stand ([190](https://github.com/lschneiderny/airi/issues/190)) and the talk ([191](https://github.com/lschneiderny/airi/issues/191)) are open | [Where generated motion stands](2026-12-12-where-generated-motion-stands.md) |
| Hair and cloth | Baseline limits approved on 2026-12-16; solver work is tracked in spec [331](https://github.com/lschneiderny/airi/issues/331) | [Secondary motion baseline](2026-12-15-the-secondary-motion-baseline.md) |

## Library-driven acting

The [whole-body acting spec](https://github.com/lschneiderny/airi/issues/365) replaces generated-only motion with a curated offline library: motion matching for travel and directed selection for acting, played by a shared performer on MMD and Three.js VRM. The [curated motion library ADR](../../adr/2026-12-16-curated-motion-library.md) records the source rule. The generated motion stays as the comparison.

| Ticket | Scope | Status |
| --- | --- | --- |
| [366](https://github.com/lschneiderny/airi/issues/366) | The 30-second performance and current MMD and VRM baselines | Done ([PR 377](https://github.com/lschneiderny/airi/pull/377)) |
| [367](https://github.com/lschneiderny/airi/issues/367) | The approved offline starter library: policy, tracks, travel index, validation, loading and the guard | Built: `packages/motion-library` holds starts, three strides and stops on both feet, a directed wave with either hand, and the idle the VRM stage now plays in place of `idle_loop.vrma` |
| [368](https://github.com/lschneiderny/airi/issues/368) | Match a walk and direct a wave on MMD and Three.js VRM | Built as a controlled trial: `@proj-airi/motion-driver-humanoid/library` and `pnpm lab:motion3d trial` ([record](2026-12-17-the-first-matched-walk-and-wave.md)). No app host plays it yet. |
| [369](https://github.com/lschneiderny/airi/issues/369) | New humanoid imports: calibration, the VRM Natural and Animation modes, failure and recovery | Built ([record](2026-12-17-new-imports.md)) |
| [370](https://github.com/lschneiderny/airi/issues/370) | Weight through short walks, turns, reversals and stops | Built in the controlled trial: turns on the spot, short steps, pivot stops, stride changes and reversals at a heel strike ([record](2026-12-17-weight-through-turns-short-walks-reversals-and-stops.md)). In the app it plays through issue 373. |
| [371](https://github.com/lschneiderny/airi/issues/371) | Everyday acting: rests, support changes, glances, waves, nods, a bow, touch reactions, ordinary travel attention, a per-model style | Built: in the trial on both formats, and as directed acts in the app on MMD Natural and VRM Natural ([record](2026-12-18-everyday-acting.md)) |
| [372](https://github.com/lschneiderny/airi/issues/372) | Speech timing: library beats on the stresses of her played speech, with one opening lead-in | Built: in the trial on both formats, and in the app on MMD Natural while the library holds her standing and on VRM Natural ([record](2026-12-18-speech-timing.md)) |
| [373](https://github.com/lschneiderny/airi/issues/373) | Matched desktop walking on Three.js VRM and MMD | Built: both renderers walk on the desktop stage with library travel ([record](2026-12-18-desktop-walking-on-mmd-and-vrm.md)) |
| [374](https://github.com/lschneiderny/airi/issues/374) | Interruptions, Stop walking and ordinary attention while she walks, on MMD and Three.js VRM | Built ([record](2026-12-18-interruptions-and-walking-glances.md)) |
| [375](https://github.com/lschneiderny/airi/issues/375) to [376](https://github.com/lschneiderny/airi/issues/376) | Display hand-off, platform verification | 375 built. 376 checks run on KDE Wayland and macOS ([record](2026-12-19-integrated-verification-on-kde-wayland-and-macos.md)); open on the owner's verdict, the defects found and the checks not yet run |

Done is the spec's 30-second performance on both formats, unseen rigs included, and live desktop walking and interruptions on both renderers, rated by the owner.
