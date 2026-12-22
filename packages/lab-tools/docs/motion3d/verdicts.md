# Machine-readable verdicts

Machine-readable verdicts.
`--json` writes one `motion3d-verdict` version 1 object: the report and its version, the verdict (`PASS`, `FAIL`, `REFUSED`, or `REPORT` for a command that judges nothing, such as `gaze-order`), the command's final exit code, refusal messages, the inputs (run folder, commit, model hash, scenario, seed) and every line with its run, id, status (the status the command prints: `PASS`, `FAIL` or `NOT-EXERCISED` for a report requirement, the metric's own status for a gate line), value, rule and note.
The verdict follows the final exit code, and the file is written on a refusal too.
Any report built through `runReportCommand` gets the flag without code of its own.
`--json` on a command that records nothing (`run`, `reference`, `diff`) writes a REFUSED file and exits 2.
`verdicts` prints one uncut line per file: verdict, report, version, exit code, runs, and the id, status and run of every line whose status `--fail-on` names (default `FAIL,REFUSED`; for example `--fail-on SKIPPED` catches a passing gate with a skipped metric).
A folder contributes every `*.json` file directly inside it that parses as a verdict file, whatever its name (a `*.verdict.json` must parse; any other JSON, such as `gate.json` or `summary.json`, is skipped and counted on the summary line).
Exit 0 when nothing matches, 1 when a file verdict or a line matches, 2 when a named file or a `*.verdict.json` is missing, unparsable or not a verdict file, or a folder holds no verdict.

**Use it for:** Reporting or gating on verdicts in scripts and summaries: read the file, never a printed summary line, which a terminal or a pipe can cut.

**Use another tool for:** Reading why a line failed: the report's own text and `<name>.json` hold its tables and detail.
