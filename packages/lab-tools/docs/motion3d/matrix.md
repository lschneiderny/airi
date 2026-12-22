# Matrix

One declared scenario x seed x rig matrix and its reports at one commit, with one receipt.
A `motion3d-matrix` version 1 file declares `rigs` by name, each an environment variable (`{ "env": "AIRI_QA_MMD_MODEL" }`, read from the shell or as `qa-tools` loads `.env.qa`, never by splitting its lines) or a `path` relative to the matrix file;
`runs` as groups (`id`, `rig`, `scenario`, `seeds`, optional `seconds`, `warmup`, `acts`, `criterion`), each seed becoming run `<id>-s<seed>`; and `reports` (`id`, `command`, `runs`, `options` that take run folders such as `--idle`, other `flags` such as `--require <ids>`, `criterion`), where a group id stands for its seeds in declared order.
It refuses (exit 2) before running anything when the worktree is dirty (unless `--allow-dirty`, recorded in the receipt), a rig's variable is unset or its model is missing, the output folder holds anything, a run group names a recipe that `qa:motion3d run` would refuse (an unknown scenario, or a length or warm-up out of range), a report names a run the matrix does not declare, or an id repeats.
Each run's arguments are the recipe's own `runRecipeArguments`, with the scenario's length and warm-up written out where the group names none.
It creates `runs/`, `verdicts/` and `logs/` under `--out`; runs go `--parallel` at a time (default 2) through the same `qa:motion3d run` code in child Node processes, each waiting while `/proc/meminfo` MemAvailable is under `--memory-floor` (default 8000 MB; without `/proc/meminfo` the receipt says so and runs do not wait); then reports go one at a time with `--json verdicts/<id>.json`.
`--runs-from <folder>` copies `<folder>/<run id>` (`trace.json`, `summary.json`, `run.json`) instead of running, to score stored runs with the current reports; the receipt names the folder.
`receipt.json` and `receipt.md` hold the commit, the dirty flag, each rig's model path and sha256, every command's argument vector as spawned with its exit code and duration, and for every report the verdict read from its JSON: report, version, verdict and the `<run>:<line> <status>` of every FAIL or NOT-EXERCISED line.
A run whose trace has another scenario, seed, model or commit, a report whose verdict file is missing or unreadable, records another exit code than the process, or judged a folder it was not given, is an error line.
Exit 0 when every command ran and every verdict was read, whatever the verdicts say; 1 on an error, on a verdict `--fail-on` names, or on a `--compare` difference; 2 on a refusal.
`--compare` (and `matrix compare`) prints per command id the exit code, verdict and failing lines then and now, and exits 1 on any difference or a command one side lacks.
`fixtures/motion3d/matrix-goal3-acceptance.json` is goal 3's acceptance matrix (49 runs and 31 reports of the lead's 87-row ledger, both rigs by name: set `AIRI_QA_MMD_MODEL_ELLEN` to the Ellen PMX); it leaves out the five Vitest suites, the `qa:stage gate` on stage fixtures and the `verdicts` summary, which the receipt replaces.

**Use it for:** Acceptance or a before-and-after comparison of many runs and reports at one commit, read from verdict files rather than printed lines.

**Use another tool for:** One run or one report: call `run` or the report directly. Vitest suites and `qa:stage`: the matrix runs only `qa:motion3d run` and `lab:motion3d` report commands.
