# Gate

`pnpm lab:motion3d gate <run directory>...` reads each `trace.json`, writes
`gate.json` beside it, and prints each metric's value, band, basis, and status.
Gate `mmd-motion-quality` compares idle, speech, and walking with their own
reference classes. Gaze and emotions use episode pools; touch is report only.
Pass requires at least one passing gated metric and no failing metric.
Undefined motion fails an applicable band; missing bones or insufficient
episodes skip the metric. A smoothness region of a character trace with fewer than 8 episodes is
skipped only when it is not frozen; a frozen one fails. Refusals never count as passes or failures.
Exit codes are 1 if any trace fails, otherwise 2 if any trace is refused or the
arguments are invalid, otherwise 0; interruption exits 130.

Use `--require <metric id>[,<metric id>...]` to demand `PASS` for every listed
metric in every given directory. A skipped, report-only, failing or absent
metric makes the requirement fail and exits 1. `gate.json` records
`requirements.metrics` and `requirements.passed`; unknown ids are usage errors
with exit 2. Without this flag the existing verdict policy is unchanged.

Idle runs need more than 60 scored seconds for the declared `period.*.loopPeak`
bands to be judged: a 60 s request yields about 59.98 s and skips them.
Idle acceptance therefore uses 90 s and explicitly requires the loop metrics:

```bash
pnpm lab:motion3d gate <idle-90s directory> --require period.head.loopPeak,period.rootForeAft.loopPeak,period.rootLateral.loopPeak
```

Emotion directories supplied together pool their trials, including placebo.
They must share bones, parents, rest offsets, leg length, `source.level` and
`source.gitSha`. All non-null `rig.assetSha256` values must agree; structure is
always checked even when a hash is unavailable. `rig.id` is a display/controller
key and may vary with the seed (`qa-1`, `qa-2`, and so on).
Copied trace content, measurement payloads, or a trial id repeated across traces
refuses the pool. Pulse and hold labels with the same trial id within one trace
still count once. Unlabelled trials remain distinct observations.
Each pooled verdict records `pooledFrom.traces` with directories, whole-file
SHA-256 digests and measurement `fingerprint` hashes, and `pooledFrom.trialCounts`
with the count per condition. Fingerprints hash the encoded rotation, root and
channel blocks plus frames, bones and parents. Events, trial ids, seeds, the
nominal `hz` header and provenance labels are excluded, so relabelling a capture
cannot manufacture replication.

Reuse is also identified at the unit that is counted. An observation's frame
set is exactly the raw frames whose rotations its baseline and hold averages
read. Each frame's identity is a hash of its raw float32 rotations for every
bone, with each quaternion sign-normalised because `q` and `-q` are one pose;
time, frame index, `hz`, events and provenance do not enter it. No frame
content may belong to two observations, whether in two traces or in one trace
with overlapping trial windows; otherwise the pool is refused as
`pool-duplicate`, naming both trials and directories. Header edits, trimmed or
shifted frames, rewritten root/yaw blocks and repeated frames therefore cannot
recount the same measured samples. A character that is completely motionless
across two observations is refused rather than failed: identical samples cannot
count as replication, and a refusal is never a pass. Perturbed or fabricated
trajectories are outside this check.
Run seeds 1 through 6 together for the
scenario's trial guarantee. Gaze episodes outside the fitting head-rotation
P5 to P95 range are excluded and listed in metric details. Gaze onset bands
use head episodes only.

| Refusal | Meaning |
| --- | --- |
| `trace-unreadable`, `trace-kind`, `trace-shape` | Unreadable file, unsupported format, or invalid rig/header/block shape. |
| `trace-nonfinite`, `trace-unnormalized`, `time-nonmonotonic` | Unusable numeric data or arithmetic overflow inside detectors, non-unit rotations, or time that does not increase. |
| `rate-too-low`, `frame-gap`, `trace-too-short` | Sampling or duration cannot support judging. |
| `rig-incomplete`, `non-upright`, `class-unknown` | Required rig or reference class is unavailable. |
| `bands-hash-mismatch` | Frozen band bytes or version do not match the definition. |
| `no-gated-metrics` | No applicable gated metric was judged. |
| `pool-duplicate` | Repeated trace digest, measurement fingerprint or trial id across emotion traces, or a measured frame shared by two emotion observations. |
| `pool-mismatch` | Emotion traces differ in rig structure, known asset hashes, source level or source revision. Display ids are ignored. |

## How the current gate judges

`src/t2-3d/gate/definition.ts` holds the version and what each earlier version changed.

- The bands are fitted from human capture with mirrored body sides pooled, and talk bands per clip from locomoting talk performers.
- Emotions are judged by their separation from neutral, on side-invariant posture features that stay continuous through 180 degrees.
- No window lies across an `idle:sleep:` marker. A window she sleeps through is measured against half of each activity floor (`DOZE_FLOOR_SCALE`), because the floors are fitted on people standing awake.
- Steps come from `gaitSteps` in `metrics/gait.ts`, as in [`walk-form`](walk-form.md). A foot's reach runs along the path she travels. Walking is horizontal root speed, without the bob of each stride. A peak of a foot that stayed planted is no step.
- `gait.armSwingLagMs` is the lag of the largest signed r within 0.5 s each way, in walking spans of at least 2 s. It is bounded above as well as below.
- A limb bone's activity leaves out its turn about its own length (`LENGTH_CHILD` in `metrics/bones.ts`), because a capture skeleton turns there and a rig hardly does.

## Changing the gate

Frozen band files are immutable. A change to a band, detector, formula, window or gated list needs the next version, a new file and its SHA-256, in an isolated freeze commit before any judging run. A hash mismatch refuses scoring. A failing run never authorizes retuning.

`gate.json` records `gate.fileSha256`, the SHA-256 of `src/t2-3d/gate/definition.ts`.

## Limits

Scores compare motion statistics with bands derived from human capture. They do not prove naturalness or appeal, which stay a visual review.

## Band sides

Says which side of its band a value lies on and what that means, for example `smooth.armL.ldlj FAIL -3.8 ... ; above upper edge -4.094: smoother than the reference pool`. Every gate line whose value is outside its printed band (a FAIL, or a REPORT value outside the band) ends with the side, the crossed edge in the value's own units (a Fisher-z edge is given as a correlation) and the meaning, compared with the reference pool for a fitted band or with the declared limit for a declared band;
`gate.json` records the same as `outside`. A SKIPPED line prints `skipped`, a judged metric without a value `undefined`, each with its reason; a refused trace prints REFUSED with the refusal name.
The descriptors live in `src/t2-3d/gate/meaning.ts`, one per metric family, read from each metric's code and the g1 design note;
`UNDESCRIBED_METRICS` lists any metric whose direction they do not state (none in bands version 3).
Output only: no band, value, status, verdict or exit code changes.

**Use it for:** Reading a band verdict aloud or in a report: quote the printed side and meaning, never infer the direction.

**Use another tool for:** Deciding whether a band is right: the side says where a value is, not whether the band or the motion is good.
