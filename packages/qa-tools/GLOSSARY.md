# QA and performance

The language for checking a change: what a check asks, what a change costs the machine, and how one measurement is compared with another. Terms for the character herself are in the [domain glossary](../../docs/ai/context/glossary.md).

## Kinds of check

**Check kind**:
The question a check answers: correctness, cost, behavior, feel, or usage. A check has one kind, whatever level it runs at and whenever it runs.
_Avoid_: test type, perf test

**Correctness check**:
A check that a change does what it should. It passes or fails, and a failure blocks a merge.

**Cost check**:
A fast measurement of a change's cost that runs in the author's session after the final rebase, on macOS or Linux (`pnpm perf:cost check`). It runs cost scenarios headless at the tip and at its merge base, alternated, and compares their frame-step timings. Its verdict is ok or off. Milliseconds compare only within one machine; tip-to-base ratios compare roughly across machines. Counts of frame work belong to cost limits, not to the cost check.
_Avoid_: dev tests, quick bench, smoke

**Benchmark**:
A measurement of cost in the rendered app on the workstation, repeated on a quiet machine so that its runs compare across commits. It runs nightly or by hand.
_Avoid_: nightly check, perf test

**Behavior check**:
A measurement of what the character does at a fixed seed, such as motion scores or how often idle acts happen. It informs tuning and never blocks.
_Avoid_: gate (for scores)

**Feel review**:
A person's later judgment, from a backlog, of whether motion, expression, or speech looks and feels right. It never blocks.

**Usage recording**:
Measurements the app takes during real use. Two recordings differ in more than the code, so they inform and never decide.
_Avoid_: bench

## Cost

**Cost**:
What a change adds to the work or the time of a frame, read against the frame budget.
_Avoid_: perf hit, overhead

**Frame budget**:
The time one frame may take at the target frame rate: 16.7 ms at 60 fps.

**Frame step**:
One timed step of a renderer's frame loop, such as physics or drawing.
_Avoid_: stage (a stage is a mounted renderer)

**Cost profile**:
The cost of each frame step at one commit, set against the frame budget.

**Starting profile**:
The cost profile of the commit a change starts from, measured before any edit (`pnpm perf:cost profile`). It is context for the change; the cost check does not compare against it.

**Cost limit**:
A committed ceiling on a count of frame work. Exceeding it blocks the change until the limit is raised with a stated reason. The work budget holds the cost limits.
_Avoid_: gate

**Hidden cost**:
Cost that a benchmark measures over a range of commits and that the cost checks in that range did not report, such as GPU or compositor time, memory growth, or startup time.

## Comparison

**Baseline**:
The commit a measurement is compared against: the merge base for a cost check, and the previous benchmarked `main` tip for a benchmark.

**Batch**:
The commits that landed on `main` between two consecutive benchmarked `main` tips. The benchmark compares the two tips and comments the result on each render-loop pull request in the batch, so a merged pull request's nightly record is its batch's.

**Off**:
A cost check's verdict that a change's cost crosses the threshold for an obvious problem. A pull request whose cost check is off carries an accepted cost.
_Avoid_: fail, regression (only a benchmark confirms a regression)

**Accepted cost**:
A cost that its author states, with a reason, in the pull request that adds it.

**Finding**:
The benchmark's record of a confirmed cost change over a range of commits. It closes as fixed, accepted, or noise.

**Regression**:
A cost increase that a benchmark confirms and that no one accepted.

**Behavior change**:
A change in a behavior check's output at the same seed. It is neither good nor bad, and it is not a regression.

## Shared

**Scenario**:
A scripted, seeded drive of the character: a model, a script, a seed, and a duration. A cost check runs it headless; a benchmark runs it in the rendered app.
_Avoid_: case, matrix entry

**Workstation**:
The Linux machine that holds the benchmark history. Benchmarks compare only runs made on it.
_Avoid_: desktop (the desktop is a stage host), the box

## Conflicting usages

- **Stage.** Bench records, `pnpm perf compare --bench`, and the MMD frame pipeline call a frame step a stage ("stage attribution", the `stages` field). In this glossary a stage is a mounted renderer.
- **Accepted cost.** `packages/qa-tools/perf/accepted-costs.json` records accepted costs after the benchmark finds them. The term above means a cost accepted in its pull request.
- **Scenario.** Benchmark scenarios (`mmd-idle`, `mmd-talk`, `live2d-idle`) and `qa:motion3d` scenarios (`idle`, `speak`, `walk`) are two separate catalogs today.
- **Gate.** `lab:motion3d gate` scores behavior and blocks nothing, and `pnpm verify --gate` is the upstream-sync run of verify. Neither is a cost limit.
