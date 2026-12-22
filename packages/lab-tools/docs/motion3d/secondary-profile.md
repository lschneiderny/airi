# Secondary profile

```sh
pnpm lab:motion3d secondary-profile --model <pmx> --scenario walk --seed 1 --warmup 10 --seconds 30 [--repeats 5] [--out <report.json>]
```

Shows where the secondary solver spends an update on an imported MMD rig, and what measuring that costs.
It takes the recipe flags of `qa:motion3d run`, and `--model` defaults to `AIRI_QA_MMD_MODEL`. It writes a JSON report (default `.temp/secondary-profile/report.json`) and, beside it, `<name>.raw.json` with every replay's per-update times.
It is a diagnostic, not a gate or a frame-rate check; use the matched app benchmark (#336) for frame rate.
It exits 0 when every equality check holds, 1 when one fails, 2 on a usage error.

- **Method.** The scenario runs twice through the product body with the secondary solver: once plain, and once with every stage timed.
  Each run records the frame inputs and seconds of every solver call and a digest of the solver's outputs after each update.
  The captured calls of the plain run are then replayed into fresh solvers on the same rig: one replay of each side to warm up, then `--repeats` pairs in alternating order (plain then timed, timed then plain).
  Only the replays are timed.
  A counting replay reads the work counts.
- **Equality.** `checks.live` compares the two live runs' frame inputs, solver outputs, substep counts, motion trace and pose recording. Every replay must reproduce the live run's outputs bit for bit. After the run the solver class must hold its shipped methods again.
- **No cost in the shipped loop.** The shipped solver and physics service carry no hook. The profiler wraps the methods of one solver instance and, for the capture only, the class's `step`, `reset` and `setGravity`, and it restores them before it returns.
- **Stages.** Each stage is one solver method's own time, without the stages it calls, so an update's stages add up to its whole `step` and nothing counts twice.
  The stages fall into collision search (collider candidates, contact pairs, contact sides, once per update), collision resolution (colliders, contacts, per substep), integration (the substep's own work), constraints (joints, links, bends, tethers, lengths), inputs, output, and the rest of `step`. Times are microseconds of wall time per update that ran a substep, with mean, median, p95 and max, each stage's share, its calls per update and its mean in each repeat.
- **Observer cost.** `observer.overheadShare` compares the median total of the timed replays with that of the plain ones. `step.off` and `step.on` give each repeat's total and per-update spread, and `totalCv` the repeats' variation. The report also gives the clock reads per update and the measured cost of one read.
- **Work counts.** Counts are tallies of loop iterations, not time: collider tests and contact-pair tests per update, active candidates and contact pairs per substep.
  Per joint group the report counts samples, segments, links and bend limits, and the collider tests of the group's samples.
  A contact pair always joins two groups, so its tests are listed per group pair and shown in full for each group, never split.
  Links between particles no sample sits on stay `unassigned`, and links across two groups would be `shared`. Time per group is not measured, because each stage runs one loop over the whole rig.
  Group labels name the first bone the group swings.
- **Run facts.** `run` records the revision, a dirty-tree flag, the command as an argument vector, the model hash, the recipe, the CPU, the Node version and the load average before and after each phase. `samples.captureDigest` is equal for two invocations that fed the solver the same run.

Limitations: wall times on a shared desktop move with other load, CPU frequency and the JIT; compare repeats and the load average before reading a difference. A replay runs the solver alone, so its caches are warmer than in the app. The headless run omits surface morphs, clip layers and rendering, so the profile covers the solver only.
