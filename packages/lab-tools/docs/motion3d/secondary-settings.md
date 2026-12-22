# Secondary settings

```sh
pnpm lab:motion3d secondary-settings [--case <case or rig>]... [--seed 1] [--rates 60] [--config <name:key=value,...>]... [--repeats 2] [--out <report.json>]
pnpm lab:motion3d secondary-settings --merge <report.json> <report.json>... [--out <report.json>]
```

Compares solver settings on the [secondary stress](secondary-stress.md) cases before anyone proposes a solver change.
Each case and rate runs the unchanged rig, `baseline`, and each configuration on the same rig, movement, timeline and seed.
It writes a JSON report (default `.temp/secondary-settings/report.json`).
It is a diagnostic: its levels mark rows to look at and are not acceptance limits, which #337 freezes.
It exits 0 when the report is written and every repeat matched, 1 when a repeat read differently, and 2 on a usage error or a refused merge.

- **Settings.** A configuration is `name:key=value,...` with `damping` (0 to 1, every particle), `hang` (0 to 90 degrees, through the rest-sag rule; the stress rigs as generated have no rest spring) and `radius` (0.25 to 4, a factor on the sample radii the solver collides with).
  At most eight configurations run besides the baseline.
  Two configurations may not share a name or the same values.
  Without `--config` it runs `hang-8:hang=8`, `damped:damping=0.99`, `thick:radius=1.25` and `frozen:damping=1`; `--config baseline` runs the baseline alone.
  Settings change a copy of the stress rig's tables in this process.
  Production defaults, user controls, model files and acceptance limits stay as they are.
- **Same inputs.** Every row records digests of the recipe, of every update's frame inputs and seconds (the profiler's `inputDigest`), and of the generated rig, which the readings measure. Rows of one case and rate that differ in any of them are refused.
- **Rows.** Side by side per case and rate: contact (penetrating pair states, episodes, the deepest penetration and its pair and interval), motion (largest swing, fastest tip, narrowest hem), settling of the slowest chain, bone stretch, work, and `trajectory`, a digest of the solver's outputs after every update.
  Work is the profiler's counting replay: substeps, collider tests and contact-pair tests.
  It is deterministic, and the replay must reproduce the run's outputs.
  Each row names its worst interval: the deepest penetration episode, or the fastest tip when nothing penetrates.
  Each row also gives the command that replays it alone.
  `missing` and `inapplicable` say which readings a row lacks and why, for example a chain that never settles within the hold or a rig without a sheet.
  A missing reading is never filled with a number.
- **Highlights.** Each configuration is compared with the baseline.
  `false-win` marks contact that improved while the configuration kept less than half of the baseline's largest swing or fastest tip; full damping shows it on most moving cases.
  The other highlights are `non-finite`, `control-moved` (a still control that moves), `contact-worse`, `motion-lost`, `settle-slower`, `hem-narrower` and `work-up`; `contact-better` is listed for context.
  `review` lists the flagged rows, the most serious first, with their worst interval, the baseline's and the replay command.
- **Repeats.** `--repeats` runs every row that many times and reverses the order of the configurations on every second repeat.
  `determinism` reports any row whose digest changed, trajectory included.
  `run.timings` holds wall-clock `step` times per row: each repeat's median and p95 in microseconds, their median and their spread.
  Timings sit outside `digest`, so the same settings on the same build give the same rows in any order, alone or among others.
  `build` records the revision and whether the tree was dirty, inside `digest`.
- **Merge.** `--merge` combines at least two saved reports.
  Only `--out` can accompany it.
  Choose an output path distinct from both inputs.
  It refuses another report kind, a report that no longer matches its digest, a dirty tree or two builds, a run whose repeats disagreed, one name for two settings, the same settings reading differently, and rows of one case and rate fed different inputs, such as another seed.

Limitations: synthetic stress rigs only, with the limitations of `secondary-stress`.
`radius` keeps a gap the readings do not count as a fault.
The offline physics reference is not run per configuration, because it models the generated rig and so cannot judge a setting that changes the physics on purpose.
Wall times move with other load on the machine; compare their spread before reading a difference.
