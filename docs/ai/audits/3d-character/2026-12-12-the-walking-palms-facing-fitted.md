# The walking palm's facing, fitted (2026-12-12)

[Issue 203](https://github.com/lschneiderny/airi/issues/203): the owner said of the walk beside the reference walk, "Both sides have unnatural hand/finger positions and movement." `lab:motion3d walk-hands` now reads each hand from joint places: the wrist's bend both ways, the palm's turn and facing, the hand's line against the forearm, and the fingers' bend and spread ([walk hands doc](../../../../packages/lab-tools/docs/motion3d/walk-hands.md)).

Which readings have a source: the wrist and the palm have walking capture, 26 walks of six people (the 14 everyday 100STYLE walks and 12 LAFAN1 walks, through the Geno retargets). The fingers have only standing and talking capture (BEAT, ZeroEGGS); no walking source on hand records them, so how fingers move with each step has none.

What was outside capture: the walking palm faced about 6 degrees forward of the thigh on Chisa and Ellen, where every capture walk turns it backward (7.3 to 46.3 degrees, median 21.4). The reference walk's captured palm reads 28 to 35 degrees back, inside capture; its fingers are the generated walk's own, which is the part both sides share. The held finger shape lies inside standing and talking capture. The wrist's bend with each stride was under capture's (0.4 degrees against 0.7 to 23.2); at commit 3c4cf2d87, the walk the owner judged, the wrist flopped with a larger swing (its bend toward the thumb ranged 15 to 19 degrees), which the arm refits have since reduced.

The gait now turns the walking forearm in by the capture walks' median, 21.446 degrees (`WALK_HAND_FIT`, held equal to `fixtures/motion3d/walk-hands-v1.json` by a test), and rolls with the swing about it. The `walk` scenario, seed 1, 60 s, headless, on `main` at 5db5c62f6 and after:

| Reading, mean of the two hands | Chisa before, after | Ellen before, after | Capture P5 to P95 (median) |
| --- | --- | --- | --- |
| Palm facing backward, deg | -6.13, 13.29 | -5.75, 13.71 | 7.30 to 46.34 (21.45) |
| Wrist's bend toward the palm over a stride, deg | 0.45, 2.16 | 0.37, 2.16 | 0.69 to 23.19 (9.60) |
| Palm's turn over a stride, deg | 6.85, 5.41 | 5.92, 4.87 | 9.29 to 41.38 (18.92) |

The palm lands short of the fit's median because the rigs' rest palm reads 6 degrees forward of the thigh ([issue 283](https://github.com/lschneiderny/airi/issues/283)); the value was not adjusted to the rig. With the palm turned, part of the wrist's existing trail goes to its bend toward the palm, which brings that bend inside capture. `walk-form` version 13 judges the facing (`palm-facing`): the walk on `main` fails it on both rigs and the walk after passes; every other line passes before and after on both. Only the hands and fingers of the walk change: the hand up to 21.7 degrees, the fingers up to 1.1 through their drag. The `idle`, `speak` and `talk` scenarios are bit-identical on both rigs, so the stand's and the talk's hands do not change.

Still outside or without a source:

- The palm barely turns with each stride and moves at a sixth of capture's speed ([issue 282](https://github.com/lschneiderny/airi/issues/282)).
- The stand's hanging palm reads 9 to 11 degrees forward of the thigh (issue 283).
- The walking fingers hold still; no walking capture records fingers ([issue 284](https://github.com/lschneiderny/airi/issues/284)).
