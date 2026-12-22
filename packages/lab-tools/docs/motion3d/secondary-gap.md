# Secondary gap trace

```sh
pnpm lab:motion3d secondary-gap --native <run dir> --onset forearm:right,garment-0,20.25 [--after 140] [--out <report.json>]
```

Explains a crossing that a native secondary report judged `between-samples`: whether no collision sample covered the spot, or something else let the surfaces cross ([issue 339](https://github.com/lschneiderny/airi/issues/339)).
`--native` is the run directory of a `qa:motion3d run --secondary-report` run on the secondary solver; the tool reruns the recorded recipe and model from its `run.json` (`--model` overrides the path).
`--onset` names a crossing by the report's part names and its interval's first scored second, and may repeat.
It writes a JSON report (default `.temp/secondary-gap/report.json`).
It exits 0 when the rerun reproduces the native run and re-judges every onset as reported, 1 when a check fails, 2 on a usage error.
It is a diagnostic, not a gate.

- **Reproduction.** The rerun must match the native report's performer digest, simulated-rotation digest and asset hash, and run one solver update per frame. The onset frame is re-judged with the report's own cause judge, and the cause and its evidence must equal the report's.
- **Trace.** From `--before` frames (default 30) before the onset to `--after` frames (default 10) after it, the tool records each substep of the update.
  For every sample that carries the crossing triangle and may touch a body of the crossed part, it records the clearance before collisions, after them, after contacts and after the last length pass.
  It also records whether the update's broad phase kept that pair and whether a push can move the sample; the solver tests the pair only when both hold.
  Clearance is the distance to the body's surface, less the sample radius, plus its rest allowance; negative means the solver must push.
  Per frame it records the triangle corners' distances to every body of the part, eligible or not, and each sample's position against where the posed bones put it.
  At the onset it records the crossing point's distances to each body, its nearest samples and the sheet cells around it.
- **Verdict.** `summary` reads the frames up to the onset and `afterOnset` the frames after it.
  The verdict is the first that holds: `candidate-missed`, `unresolved-contact` (a sample left inside after the last length pass), `disabled-body` (the point lies deeper inside a body of the part the triangle may not touch, which the report's judge does not consider), `held-sample-mesh-crossed`, `outside-bodies` (the point lies outside every body the triangle may touch, so no sample there could push it), `mesh-off-sample`, `mesh-off-sheet` (the point lies off the plane of the sheet cell triangle under it by more than the nearest sample's radius), or `support-gap`. Only samples a push can move count as missed or engaged, since the solver skips the others.
  A `disabled-body` verdict still lists the engaged frames and clearances of the bodies the triangle may touch.
  After the onset the crossing's place is not measured, so a window there with no contact reads `no-contact`.
- **Panel samples.** The trace adds no samples. A panel sample is worth testing only on a `support-gap` crossing, and none has reproduced; see the findings in [PR 378](https://github.com/lschneiderny/airi/pull/378).

Limitations: the trace reads private solver state by name and fails on a rename. The mesh is skinned with linear blend weights, as the surface measure skins it.
