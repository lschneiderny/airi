# Reference bands

```bash
pnpm lab:motion3d reference --from <reference directory> --out <new bands.json>
```

The directory supplies `clips.json` and the raw BVH sources. The manifest fixes
dataset, subject, class, role, and split before measurement. The command never
moves a clip or overwrites an output. Detector floors are half the P10 of
fitting clip activities; move speeds are medians of fitting clip median speeds.
Episode-only clips do not fit detector scales. Metrics are recomputed after
these scales are fitted. Pooled episodes use the detector scales of the class
being judged, even when a source clip belongs to another class.
Every fixed entry is attempted. Named fitting-source refusals remain in the
admission context and do not count toward the class minimum; the manifest is
never rewritten. A refused held-out source prevents derivation.

Clip bands need ten fitting values. Percentiles interpolate rank `(n - 1) * p`.
Bounds are `2 * P5 - P50` and `2 * P95 - P50`, using only the declared side.
Correlation metrics fit and compare in `atanh(clamp(v, -0.9999, 0.9999))`.
A bound that reaches its natural limit becomes report only with `vacuous band`;
the tool does not silently change its side.

Episode bands need forty fitting and sixteen held-out episodes. Each of 2,000
draws samples eight episodes with replacement using the fixed 20261111 seed,
then takes the median, or the mean for indicator rates. The same percentile
margin rule fits those draws. Held-out episodes are checked in consecutive
groups of eight, in manifest then time order; incomplete final groups are
dropped. Counts per subject expose actor imbalance. Every held-out clip and
episode-group result is stored, including failures.

Validation counts failing held-out units per class and per fitted metric.
Zero or one failing clip, or episode group for a pooled metric, leaves the
metric gated with its fitted bounds unchanged. Two or more failures make it
report only with `holdout-failures: <n>`. Declared bands are unchanged.
`reference` writes the bands and exits 0 under this rule while retaining the
original held-out verdicts.

These bands cover the P5 to P95 range plus a fixed margin. Checking roughly
25 metrics on each held-out clip makes an isolated miss plausible by chance;
repeated misses on unseen human motion make a metric unreliable as a gate.
This tolerance was set after inspecting the held-out results and before any
character trace was judged. It is not an independent validation decision.

The current gate is version 7 (see [Gate](gate.md)). The detailed refit notes of
versions 2 to 5 are in the [body-motion gate ADR](../../../../docs/ai/adr/2026-11-11-body-motion-quality-gate.md#band-history),
and those of version 7 in [REFERENCE.md](../../fixtures/motion3d/REFERENCE.md).

A rebuild from the reference directory must equal the frozen classes, with
numbers equal to a relative 1e-9: the same clips give results that differ in the
last digits on another platform (up to 4.6e-12 between the machine that
fitted versions 1 to 6 and an arm64 Mac).

The counts below describe frozen version 3 and hold for versions 4 to 7.
`fixtures/motion3d/bands-v3.json`
records each metric, bound and report-only reason; `bands-v2.json` and
`bands-v1.json` keep versions 2 and 1.

| Scenario | Fitted gates and sides | Declared gates | Report only |
| --- | --- | --- | --- |
| idle | 27: non-vacuous chain correlation upper; ACF upper; core/arm coverage lower; bilateral upper; arm spike rates upper; head LDLJ two-sided; speed CV two-sided; core dimensionality lower | 5: head and two root loop peaks below 0.3; active-wrist finger coverage at least 0.5; frozen fingers equal 0 | 41: vacuous axial correlations, vacuous arm lags and other vacuous bounds, insufficient clip fits, spectra, arm LDLJ, long intermittency and idle acts |
| speak (talk) | 3: head LDLJ; onset attack two-sided and eased share lower | 4: finger coverage and frozen fingers; stroke binomial tail at most 0.01 and hit lag -200 to 200 ms | 68: the 18 clip-unit talk bands reported for a standing speaker, arm LDLJ with two held-out failures, insufficient clip fits, vacuous bounds, spectra, ACF, long intermittency, speech gains and anticipation |
| walk | 28: non-vacuous chain correlations and axial lags, coverage, bilateral, spike rates, speed CV and dimensions; pelvis twist, arm lag, heel pitch and turn head lead lower; chest counter and toe pitch upper | 2: finger coverage and frozen fingers | 43: vacuous bounds including neck-head correlation and arm lags, spectra, ACF, LDLJ and long intermittency |
| gaze-shift | 3: settle and head onset attack two-sided; head eased share lower, from idle/talk episodes | 1: eye lead at least 0 ms | 69: chest lag with three held-out failures, vacuous order/overshoot bands, all core metrics and anticipation |
| emotions | 2: onset attack two-sided and eased share lower from idle/talk episodes | 2: separation of every non-neutral emotion from neutral and from placebo at least 2; arm share at least half the smallest of four emotion-style shares on one skeleton | 68: all core metrics, all-pairs and median separation, anticipation and unavailable long statistics |
| touch | none | none | 68: every metric; cannot produce a gate pass |

Fitted candidates without sufficient samples, vacuous bands, and metrics with
repeated held-out failures remain report only with their reason in the file.
No raw clip is committed. Short
windows (idle/walk 10 s, talk 5 s) cannot establish long-term motion variation;
talk is dominated by one storyteller. Bootstrap episodes are dependent within
actors and mix actors, so the fixed tail margin is the sole allowance.
Finger, gaze order, speech coupling, and emotion bands include lead judgments.
Body-only capture cannot fit eye floors. Under the current metric contract,
an eye-bearing trace skips eye lead with `missing-eye-floors`; choosing an
ordinal eye detector policy requires a lead decision.

Chain metrics already use parent-relative angular velocity. Some axial pairs
in the 100STYLE idle and walk clips are almost perfectly correlated: idle
neck-head has median 0.999626. Their vacuous correlation bands remain report
only, so versions 1 to 3 cannot reject neck-head synchrony through zero-lag correlation
in idle or walk. The CMU talk band could in versions 1 and 2; version 3 reports
it with the other talk chains. Upper-arm/lower-arm and lower-arm/hand pairs
remain gated in idle and walk. UNVERIFIED: the capture solve may
split one measured axial rotation across neighbouring segments of the 23-joint
skeleton. The capture process has not been checked. The proposed duplicate
chainRel family was withdrawn after examining reference values and before any
character trace was judged; the metric library is unchanged.

Idle ACF detects repeated components with periods from 1 to 6 s, and faster
ones through a repeated period. It cannot reliably see slower oscillation,
low-power repetition, common periods beyond the lag cap, or distinguish
narrow-band noise in a short window. Long-span loop peaks use lags 2 to 30 s
over at least 60 s and can detect a dominant repeating component. The 0.3 root
limit transfers a head rule without a human root calibration. Short idle loop
values and the two desk-session head summaries are context, never fitted bands.
