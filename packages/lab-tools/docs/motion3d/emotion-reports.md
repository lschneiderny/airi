# Emotion reports

## `emotion-table`

C002 (version 5): on the gate's posture features and sigma (gate version 5: side-invariant, continuous through 180 degrees; the not-vacuous and release lines keep the signed trial vectors), each non-neutral emotion at least 2 SD from neutral and from the placebo (the 22 pairs of `emotion.minSeparationFromNeutral`, whose value it prints); the full 13 by 13 table is report only.
Every `gate.json` must come from `lab:motion3d gate <runs> --require emotion.minSeparationFromNeutral,emotion.armShare` and have passed it;
`onset.attackFraction` and `onset.easedOrAnticipated` must PASS in every `gate.json`, each from at least the gate's 8 episodes per run (the counts are printed); the release window +8 to +11 s stays inside the placebo trials' p95, and the vacuity guards hold.
By the owner's decision of 2026-11-12, three of these lines are printed with their readings and bars but are report only (status `REPORT`, left out of the verdict) and judged by visual review: `release`, because idle motion already reaches as far as the smallest stuck poses, so no per-trial bar separates them;
`onset-not-vacuous`, because the detector cannot register a head pulse of the designed size; and `not-vacuous`, because its bar is beyond the designed poses, so head-only emotions are checked by visual review until the next gate version.
Owed later: a release statistic with a narrower idle tail, a time-locked onset-shape statistic, and separation features without head and neck in the next gate version.
`pairs-from-neutral`, `gate-required` and `placebo-trials` decide the verdict.
It also prints, report only, the first scale of the architecture 4c posture table (0.25 to 8 in steps of 0.25) at which each emotion clears 2 SD from neutral and placebo on a designed overlay of the same runs (`src/t2-3d/reports/posture-scale.ts`).

## `cue-body`

C002 (version 5): per cue kind, the kind's events (at least 6) are aligned at the cue marker, mirrored to their consensus side (the sign of each event in the top eigenvector of the events' antisymmetric parts, because Natural's cues go to a random side and a response toward the left and the same response toward the right must add up, not cancel), and their below-neck bone turns averaged frame by frame; the largest averaged turn over the cue and 0.5 s after it, in units of that bone's SD over same-length placebo windows of the same runs (1 s clear of every cue window, of each neutral or placebo event's first 2 s, and of each posed emotion from its event to the next trial's or cue's event, so that no window holds a posed hold or release, whose sided arm forms consensus mirroring would otherwise align into the null), must exceed the 99th percentile of the same statistic on 1000 seeded averages of as many placebo windows.
Every average with one event left out must also exceed the 99th percentile of the null for one window fewer, so no single event carries a kind; every null draw and every left-out set is mirrored the same way.
The version 2 per-event counts (5 of 6) are printed, report only.
`cue-lean` is printed with its reading and bar but is report only (status `REPORT`, left out of the verdict, by the owner's decision of 2026-11-12): the null of the bone-normalised maximum is set by idle drift of a near-still shoulder, so a FAIL means not shown above idle, not a motion fault.
Her lean is judged by visual review; a per-bone null, each bone against its own null, is owed in a later version.
`cue-nod`, `cue-shake`, `cue-shrug` and `cue-glance` decide the verdict.
Stated limits: for shrug and glance only the leave-one-out keeps false positives within 5 %; the design shake at 0.32 of the head turn reads like no response, and the smallest passing shake is 0.48; a response that cannot be told from mirrored idle reads FAIL. `--calibrate <run>...` prints the split-half control: pseudo-events of 6 placebo windows from one half judged by the full rule against the nulls of the other, nominal 1 %, exit 1 above 5 %.
