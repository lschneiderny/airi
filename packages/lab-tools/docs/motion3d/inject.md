# Labelled fault cases

Labelled fault cases scored against a report.
A `motion3d-inject-labels` version 1 file lists cases: a stored run folder (`source`, relative to the labels file), operations, a single-run command (`gate`, `pops`, `walk-form`, `gaze-order`, `rest` or `talk-form`, with `flags`), and the expected status of named lines (`PASS`, `FAIL`, `NOT-EXERCISED`, `REPORT`, `SKIPPED`, `REFUSED`, or `unchanged`: the same status and value as the unedited run) and optionally of the verdict.
Operations, each on one bone in its recorded (`local`, default) or posed `world` rotation, inside `from` to `to` seconds of motion time (whole trace by default): `scale` (`factor` about the window's mean rotation), `shift` (`axis` and `deg`, in the bone's own frame), `sway` (`axis`, `deg` amplitude, `hz`), `freeze` (held at its value at `at`), `position-step` (`deg` from the frame at `at` on) and `velocity-step` (`degPerSecond` from `at` on); and `drop-frames` (`single`, `pairs`, or `runs` of `length`, once in every `every` recorded frames, keeping the first frame of each cycle).
`--seal` writes `<labels file>.seal.json` with the labels file's sha256, the time, and the sha256 of every source `trace.json`; it never overwrites a seal.
Scoring copies each source run twice (`trace.json`, `summary.json`, `run.json`; the source is never written), edits one copy, runs the command on both through `--json`, and prints expected against read with the unedited reading beside it.
It writes `receipt.json` with the seal's hash and time and the newest output's modification time, so a reader can see the labels were fixed before any score.
Exit 0 when every case reads as labelled, 1 on a mismatch, 2 when it refuses: no seal, a labels file or source trace that changed after its seal, a bone, window or pattern the trace cannot take, or an existing `--out`. Worked example: `fixtures/motion3d/inject-pops-example.json` beside a `speak-1` folder from `qa:motion3d run --scenario speak --seed 1 --seconds 60`; a one-frame 2.3 deg step of the right upper arm makes `upper-body-pops` FAIL where the unedited run passes, and the same step on the right index finger leaves the line unchanged.
A summary's per-frame rows are not edited, so after `drop-frames` the summary still lists every original frame.

**Use it for:** Writing a measurement change's labelled cases before scoring, including faults that must fail the changed line, and letting a reviewer see the labels did not move.

**Use another tool for:** Multi-run reports (`gesture-timing`, `ownership`, `emotion-table`, `cue-body`, `idle-acts`, `turn`): they need several runs or a `gate.json`, and the harness scores one run per case.
