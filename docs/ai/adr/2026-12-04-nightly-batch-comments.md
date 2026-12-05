# Nightly batch comments

Date: 2026-12-04
Status: accepted. Current mechanics: [batch comments](../../../packages/qa-tools/README.md#batch-comments). Terms: [QA and performance glossary](../../../packages/qa-tools/GLOSSARY.md).

## Context

The [PR cost check](2026-12-04-pr-cost-check.md) made the author's session measure a render-loop pull request's cost before it merges, and named a follow-up: move the nightly tracker to benchmarking `main` only. The tracker already benchmarks each new `main` tip against the previous one, but it comments only on pull requests that are open at 01:00, and pull requests merge about a minute after they open, so a merged pull request has no nightly record at all.

The nightly benchmark is not a merge gate. Its job is evidence: when a cost problem shows up later, the commits and pull requests around it should already carry clues. A comment that arrives after the merge does that job.

Benchmarking each merged pull request does not fit the night. From 2026-11-24 to 2026-12-04, up to 17 render-loop pull requests merged in one day (UTC). One launch of the benchmark takes about 2.5 to 3 minutes, a pull request's side takes 20 to 30 minutes, and the tracker's window is 01:00 to 06:30. The `main` tip alone takes about 45 minutes on a normal night.

## Decision

1. **The nightly benchmark is post-merge evidence.** Its comments may arrive after the merge, and nothing waits for them.
2. **A merged pull request gets its batch's result.** A batch is the commits between two consecutive benched `main` tips. After each tick, every render-loop pull request in the newest batch gets one comment with the batch comparison in the scenarios it touches, including when nothing moved, so it records that nothing did.
3. **No new benches for it.** The comments reuse the `main` tip benches the tracker already runs.
4. **Splitting a batch that moved stays manual.** The comment gives the command that benches one pull request alone. The November backfill found one regression in 35 pull requests by splitting by hand; automatic splitting waits until that becomes a chore.

This replaces the "benchmarking `main` only" follow-up of the PR cost check: the tracker keeps benching open pull requests when it finds them.

## Consequences

- A merged render-loop pull request gets a comment the night after it lands, or later when a night is deferred.
- A batch that moved names several pull requests as suspects; the batch comment lists them in landing order.
- The open-PR path still runs, for the rare pull request open at 01:00, under its own comment marker.
