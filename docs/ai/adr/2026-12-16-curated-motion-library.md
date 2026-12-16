# Curated motion library: the app ships approved motion

Date: 2026-12-16
Status: accepted. On 2026-12-16 the owner chose to bundle a curated offline motion library limited to original or verified redistributable assets, to revise the rule that the app ships no motion, and to keep imports private. The [whole-body acting spec](https://github.com/lschneiderny/airi/issues/365) records the decision; [issue 367](https://github.com/lschneiderny/airi/issues/367) builds the first library. The owner has not seen the library's motion in the running app.

Supersedes decisions 1 and 2 of the [generated motion ADR](2026-12-05-generated-motion.md) for the curated library. That ADR's rules for capture data stand.

## Context

The generated motion ADR ruled that the app ships no recorded take and plays none. Five weeks of hand-written generators and fits still read as robotic: a walk that stares along its route and holds the arms away from the sides, rests that linger, gestures detached from the hips, and a planted foot that slides at a late reversal. The spec asks for one performance that reads as expressive stylized acting on MMD and VRM, on rigs nobody tuned by hand, from authored poses and timing with live transitions. Authored motion has to ship for that.

The rule had a second gap. Upstream's VRM stage ships `idle_loop.vrma`, and the rule's check did not read `.vrma` files. The file came into the repository on 2024-12-06 in the commit `feat: idle animation`, next to an acknowledgement of pixiv/ChatVRM. pixiv/ChatVRM ships a byte-identical `public/idle_loop.vrma` (157,664 bytes) under an MIT licence whose text covers the software. Neither ChatVRM nor ChatVRM-js says where the motion came from or that the licence covers it; its node names (`torso_1` to `torso_7`, `ENDSITE`) read as a converted BVH take. Its provenance cannot be verified, so it does not meet the bar below.

## Decision

1. The app may ship motion from one curated library, `packages/motion-library`. An entry is original, authored for this repository, or third-party material verified for transformation, repository distribution and packaged redistribution. Capture data and research recordings never enter it; they still fit constants, train models, diagnose faults and serve as references in review, offline, as the generated motion ADR rules. Clips that a user imports, and the clip actions made from them, stay local and unchanged.
2. The library holds versioned humanoid tracks and a travel index. A track holds rotations local to a T-pose rest, as on a normalized VRM humanoid, root travel in leg lengths of a reference body, contacts with heel, flat and ball pivots, the action groups it writes, gesture phases with accents and hand targets, and safe exits. The travel index lists each travel entry's role, stepping foot, distance, duration and the pose and speed it starts and ends with.
3. The library's manifest lists every file with its provenance, permitted uses, attribution and content identity: SHA-256 of the file's JSON as `JSON.stringify` writes it. A redistributable entry also names its licence, source address and how it was verified.
4. Tracks are prepared offline. `pnpm -F @proj-airi/motion-library bake` turns authored key poses into tracks and refuses to write unless every entry passes validation: joint mapping, timing, root speed and per-frame turn and acceleration limits, every planted pivot within 0.012 leg lengths of where it landed and of the ground, sampled between frames as a performer samples it, with heel and ball both down on a flat foot, groups, gesture phases, exits, and travel features that agree with their tracks and chain to a next entry. The loader validates each track again before use and leaves out any it rejects, with the reasons.
5. The library loads with the active 3D renderer as lazy chunks, one per track. A fresh offline build needs no network request and no private content for it.
6. `scripts/dev-tools/recorded-motion.test.ts` approves library files by the manifest. It fails on a library file the manifest does not list, a listed file whose content identity changed, provenance that is not original or verified redistributable, lacks a permitted use or names a research dataset, a motion file (`.vmd`, `.vpd`, `.bvh`, `.vrma`) anywhere in a shipped package, a long numeric table in a body-motion package outside the approved files, and a lab or QA dependency. `pnpm check:bundle` fails on a motion file in the build output and on the library in the Live2D startup chunks.
7. The VRM stage idles on the library's `idle-breathe` track, converted to a clip on the normalized humanoid. Both copies of `idle_loop.vrma` are removed.
8. The generated system stays. It is the comparison for library trials, and a performer that falls back to it marks the fallback in its diagnostics, as the spec requires.

[Body ownership](../context/body-ownership.md) rule 7 states the rule that results.

## The starter library

Every entry is original: key poses authored in `packages/motion-library/authoring` and baked at 30 fps. No capture, recording or third-party clip is read.

- Travel, each on both feet: a start from the stance with a dip, a weight shift and a backward rock before the first step; the everyday stride; a livelier stride on the same contacts with more bounce, wider arms and a head that nods with each landing; a shorter, quicker stride; and a stop in which the trunk carries forward and settles back past upright. Strides travel 0.68 leg lengths (0.46 for the short stride) in 0.53 s (0.47 s). The trailing ball carries her until it lifts, and the pelvis drops on the swinging side.
- Gestures: a directed wave with either hand. The head turns first, the shoulder dips, the arm rises with the hand trailing, three waves from the elbow with the wrist following through land at 0.59, 0.96 and 1.33 s, a short hold, and a recovery that overshoots the side.
- Rest: `idle-breathe`, a 6.4 s loop of two breaths, a slow weight shift from foot to foot and a head that drifts on its own rhythm.

In the travel index, the everyday and lively strides chain to each other on the other foot and to the stop, the stop to either start, and each start to the everyday stride. The short stride chains only to itself. In every travel and rest track each planted pivot holds its place to within 0.0015 leg lengths and the ground to within 0.011, sampled at 600 Hz, because the bake plants each foot by leg IK under the keyed root and changes contacts only on frames.

## Consequences

- Motion review now judges authored motion as well as generated motion. An agent that cannot see motion wrote these keys; the owner's verdict decides whether they read as intended.
- A new entry needs its provenance in the manifest and a passing bake. A hand edit to a baked file fails the content identity check, and the package test fails when the committed library differs from what the keys bake to.
- The VRM idle changed motion. Any comparison with the earlier VRM idle compares against `idle_loop.vrma`, which no longer ships.

## Not met

- Nothing plays the travel or gesture tracks yet. [Issue 368](https://github.com/lschneiderny/airi/issues/368) matches the walk and directs the wave on MMD and Three.js VRM.
- Validation runs on the reference body. On a rig of other proportions the performer has to adapt reach and contact; issue 369 covers that.
- The library has no turn, reversal, brake, varied rest, speech or reaction entry, and no entry into or out of the short stride. Later tickets of the spec add them.
