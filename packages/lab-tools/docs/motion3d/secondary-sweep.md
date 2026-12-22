# Secondary sweep

```sh
pnpm lab:motion3d secondary-sweep --native <run dir> [--cause between-updates] [--out <report.json>]
```

Checks whether the secondary solver missed a contact between the instants it tests ([issue 340](https://github.com/lschneiderny/airi/issues/340)).
The solver tests each sample against its candidate bodies once per substep, after integration, and each contact pair once, after collisions.
A fast limb could cross a sample between two of those tests and never be pushed.
`--native` and `--model` work as in the [gap trace](secondary-gap.md), and the same reproduction checks apply.
It writes a JSON report (default `.temp/secondary-sweep/report.json`).
It exits 0 when the rerun reproduces the native run, 1 when a check fails, 2 on a usage error.
It is a diagnostic, not a gate.

- **Tested places.** The trace reads the solver's own reads: where `solveCollisions` read each kept entry, the sample's place at that moment, after the pushes of the entries before it, and where `solveContacts` read each contact pair, both samples' places. A sweep ends at those places, not at the substep's start of collisions.
- **Sweep.** Within one substep the sample moves straight from where the previous substep left it (after its last length pass) to where the solver tested it, and the body moves straight from its previous substep's place to its current one; a box turns rigidly along the shortest arc, the spherical interpolation the solver uses between updates.
  The sweep finds the smallest clearance on that relative path by branch and bound on a bound of how fast the clearance can change: the sample's move plus the body's farthest point move, with a box's turn adding its angle times its half-diagonal.
  A path whose two ends' clearances add up to more than that bound cannot dip, and is not searched.
  The search is breadth-first, exact to `1e-6` model units below 0, and stops after 1024 evaluations, which the report counts as `exhausted` with `exhaustedFloor`, the deepest an unseen dip could be.
  That happens on samples sliding along a surface at a clearance near 0.
  After collisions the body stands still while contacts and the length pass move the sample, and that path is swept too.
  A contact pair's relative path is straight, so its closest approach is exact.
- **Census.** For every substep of the run, warm-up and scored apart, the report counts per sample and candidate body: entries the broad phase kept (`tested`) and dropped (`untested`);
  `caught`, in contact where the solver tested it, which is its condition to push, and of those `caughtUnmoved`, whose sample the pass did not move;
  `unread`, kept entries the pass never read;
  `missedImpact`, tested and clear at both ends of its path to the test but in contact on it, a missed time of contact;
  `missedCandidate`, a dropped entry that touched at either end, on its path to collisions, or on its path after them, counted once per substep;
  `startedInside`; samples left inside after the length pass; and `missedAfterCollisions`.
  `ruledOut` and `swept` count the paths the bound ruled out and the paths it searched.
  Contact pairs are counted by distance alone: closer than the distance they keep where the contact pass read them, or closer only on the way there.
  The trace does not follow the pass's response to a pair, which skips a near-coincident pair and pushes a pair that crossed a sheet beyond that distance, so pair counts are distance events, not catches or misses by the solver.
  Only samples a push can move count.
  `sweepsPerSubstep` is how many paths the selective search had to search, which is what a runtime sweep would add;
  `sweepMsPerSubstep` times the trace's own search and overstates it.
  Around each followed crossing the census also reads every entry's path with clear ends, kept or dropped, at 64 even steps (`checked`), and `selectiveMissed` counts dips that the even steps found and the selective search did not.
- **Events.** Each missed impact or candidate records its update, substep, sample, body or other sample, clearances and depth, with `reach` the sample's radius less its allowance, or the distance a pair keeps.
  `depths` gives per kind the deepest dip in model units and as a share of the reach, and how many dipped past half the reach;
  `noReach` counts events on entries whose rest allowance is at least the sample radius, which have no share.
  `precedingCrossings` lists the events on a sample of a reported crossing's triangles in the update before its first frame or that frame's own.
  An event's depth is a sample's clearance to a collision body, not the cloth-surface distance the native report measures, so the two do not compare.
- **Crossings.** Each crossing the native report judged `--cause` (default `between-updates`), or each `--onset`, is followed from `--before` frames (default 2) before its first frame to `--after` frames (default 2) after it.
  For a cloth against a body it follows each sample of the cloth triangle with each candidate body of the crossed part; for two cloths, each pair of their samples that may touch.
  Per substep it records each item's clearance at the substep's start, where the solver tested it and after the length pass, its swept minimum and search floor, and whether the broad phase kept it.
  A dropped item's swept minimum also covers its path after collisions, as the census does.
  The verdict up to the first frame is the first that holds: `no-data`; `missed-candidate`; `missed-impact`; `inconclusive`, when a search ran out with room for a dip;
  `caught`, a tested item in contact where the solver tested it;
  `separated`, a tested item that started the substep inside and was clear by its test;
  `entered-after-test`, a tested item clear at its test but inside after the length pass;
  `immobile`, only samples a push cannot move touched; or `clear`, no item touched on the paths the samples and bodies took, so there was no impact to miss.

Limitations: the straight path inside a substep is a model, not what the solver computes; the solver has no motion between its tests. Contact pairs outside the update's contact list are swept only for followed crossings. The trace reads private solver state by name and fails on a rename.
