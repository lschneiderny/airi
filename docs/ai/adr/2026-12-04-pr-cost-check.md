# PR cost check

Date: 2026-12-04
Status: accepted. Current mechanics: [cost check](../../../packages/qa-tools/README.md#cost-check) and [Testing and QA](../context/testing.md). Terms: [QA and performance glossary](../../../packages/qa-tools/GLOSSARY.md).

## Context

The [perf regression loop](2026-11-21-perf-regression-loop.md) made the nightly tracker the perf evidence of a render-loop pull request: it benched open PRs and commented the comparison, and `pnpm evidence status` waited for that comment. An audit of the 159 changes that landed from #65 to 2026-12-04 showed that this evidence almost never existed:

- PRs merged a median of about 1 minute after they opened (130 PRs). The tracker never benched an open PR, and 0 of 29 render-loop changes made on the workstation got a nightly comparison. Benches run by hand stopped after 2026-11-26.
- 120 of the 159 changes had sessions on the MacBook, which has no tracker, and 47 had sessions on the workstation.
- 92 of 96 PRs ended on a newer `main` than they started from (median 23 commits, and 80 of the 92 crossed render-loop commits). A reading taken at the start of a change does not describe its final merge base.
- A median of 2 other agent sessions were running when a session ended, on both machines.

So cost was measured in the authoring session or not at all.

A spike on the workstation (load average about 2.6) measured headless `qa:motion3d run` with `--seconds 15 --warmup 5`:

- One run takes about 21 s of wall time.
- Over four repeats at one commit, the summed frame-step mean spread 0.4% (`idle-drive`), 1.9% (`speak`) and 1.6% (`walk`). The worst single frame step above 0.1 ms varied by 1.07x.
- `physics.update` is about 85% of the summed time.
- A reused worktree switched between two commits 30 apart took 8.3 s to install and 1.6 s to build.

## Decision

1. **The author's session measures cost.** A render-loop PR carries a report from `pnpm perf:cost check`, run after the final rebase on macOS or Linux. It compares the tip with its merge base: each of the cost scenarios `idle-scripted`, `speak` and `walk` runs base, tip, tip, base in headless MMD, and the report compares the median frame-step means. Base runs come from one locked, reused base checkout per machine.
2. **It looks for obvious problems only.** The verdict is `off` when the summed frame steps rise by at least 1.25x and 0.5 ms, or one frame step rises by at least 1.5x and 0.25 ms. These limits sit far above the spike's noise, so a busy machine does not trip them. Smaller regressions are the nightly benchmark's job.
3. **`off` asks for a reason, not a fix.** An `off` report needs an `Accepted cost: <reason>` line in the PR body. `pnpm evidence status` checks that the report's base is the merge base and that no render-loop path changed between the report's tip and HEAD. `Not run (perf)` no longer stands in for the report.
4. **Times compare only within one machine.** The report names its machine (platform, architecture and CPU model) and model. Ratios between tip and base compare roughly across machines; milliseconds do not.
5. **A starting profile is context.** `pnpm perf:cost profile` records HEAD's frame-step times at the start of a change and caches them by commit, model, machine and recipe, because start commits are widely shared and end commits rarely are. The end comparison does not reuse it.
6. **MMD first.** Live2D is left out until its headless rig records frame-step timings. Work counts stay with the cost limits that `pnpm verify` enforces.

This replaces decision 2 of the perf regression loop for open PRs: the nightly tracker's PR comment is no longer a PR's perf evidence. The tracker itself is unchanged here; moving it to benchmarking `main` only and comparing against PR reports is a follow-up.

## Consequences

- A render-loop PR takes about 5 minutes of headless runs before it can file, plus a base checkout preparation when the merge base is new.
- Two checks on one machine run one after the other, because they share the base checkout lock.
- An `off` verdict lands with a written reason in the PR, where the nightly benchmark can find it later.
- The thresholds come from the workstation. If repeated runs on the MacBook spread wider, the limits need raising.
