# Idle acts report

C001 of goal 4 (version 7, goal 4 unit M2, rules amendments 4, 5, 7 and 8): the acts are Natural's reports of the acts the runner's character mind decided, recorded by the runner as `idle:<kind>:<start|end>` markers; every reported kind except `sleep` and the host cues `about-to-speak` and `let-go` is an act.
The pair is REFUSED (exit 2) when it differs in scenario, class, seed, length, model, bone list or clean commit, when the two runs record different knobs apart from acts (walk style, mood, energy or pep, compared as the trace source records them), when the run is recorded `acts: 'off'`, when the companion is not acts-off, names a drive or carries an `idle:` marker, or on a malformed `idle:` marker.
Lines: `drive`, the provenance names `qa-neutral-day` with its values, compared by value in any field order;
`distinct-acts`, at least 6 distinct kinds among the acts that started in the scored span, ended, and moved the body.
Per channel (every traced body bone's local rotation except the eyes and fingers, the root yaw and the hips position), a window's excursion is the largest change between two frames at most 1.5 s apart whose later frame lies in it.
The act's window is [start, end + 1.6 s].
Each channel is scaled by the larger of its floor (10 deg, or 0.1736 L for the hips: the goal-2 gaze-shift criterion of 10 deg within 1.5 s) and its own 95th percentile over act-free windows of the same length (0.5 s grid, clear with their 1.5 s lead of every behaviour widened by the 1.6 s exit and 2.2 s of settling).
The act moved when its largest scaled excursion exceeds both 1 and the 95th percentile of the same score over those windows (with fewer than 20 windows its movement is not scored; it still counts among the printed countable acts).
So a channel counts only when it changed within 1.5 s by more than max(1, bar) times the larger of 10 deg and its own act-free 95th percentile; each act prints the scale and the change its deciding channel needed (`detail.acts[].movement.scale` and `.needed` in the JSON), and a motionless act counts in at most about 5 % of its spans.
`no-repeat`, no two consecutive started behaviours share a kind (NOT-EXERCISED with fewer than two).
`pair` is printed with status REPORT and kept out of the verdict since version 7 (amendment 8).
On her runs its rule fails the unperturbed product run: the trace's root yaw is the hips' heading, which carries the weight shift and the drift that the rule leaves out, and its delay fit can lock on a short interval and carry the lock forward.
The visual review is the check, and `detail.pair.reading` keeps the rule's own reading.
As printed (amendment 7): an activity slows the performer's weight-shift countdown by at most 60 % while it contributes (`maxShiftCalm`), so after an act her weight shifts come later by a delay that never decreases.
Each act-free interval is compared with the companion delayed by the least-squares whole-frame delay, at least the previous interval's and at most 0.6 s per second of behaviour [start, end + 1.6 s] since the trace started, plus a frame at each end of a behaviour; an interval whose fit sits at that bound is printed and not judged, and version 6's reading (`detail.pair.reading`) is then NOT-EXERCISED unless something fails; the line itself reads REPORT. Judged per interval: the hips position (lateral, vertical and forward in the body frame), the hips rotation, the root yaw and every foot and toe joint (forward kinematics: the planted contacts the leg solve reaches).
No frame may exceed its visible tolerance, and neither each interval's mean signed difference nor the mean pooled over the judged intervals after the first behaviour may exceed its own.
The tolerances come from the performer's time-indexed drift (`performance/posture.ts`: 0.004 L lateral, 0.006 L forward, 5.408 deg x 0.004 / lateralGain on the hips rotation;
Ornstein-Uhlenbeck time constants 0.9, 3.5 and 14 s, so an interval mean's tolerance shrinks with its length) at a 5 % false-alarm rate per test family (Bonferroni), plus half a frame of the fastest designed weight shift, never under 0.25 deg (0.00436 L); a foot or toe joint may differ by twice the stage gates' foot error (0.05 model units) in a frame and by 0.00436 L on average.
The leg bones' own rotations are printed, not judged: near a straight knee they amplify the hips' drift beyond any design bound.
It prints lateralGain, the three quantiles and every interval's delay, bound, largest visible difference and largest mean against their tolerances, the act timeline with each act's score, bar and needed change, the largest difference on every other traced bone (Natural's breath, head and gaze streams, which keep state after an activity by design; not judged), repeated blocks of two or more acts, the C001 review list, and `inter.speedCv` with the O2 values when the run has a `gate.json`.

## What `idle-acts` and the goal 4 reports prove (unit M2)

An `idle-acts` PASS proves:

- the run was made with the fixed QA idle drive (neutral mood, daytime, the
  user present), so Natural's idle scheduler decided her idle;
- the scheduler started and ended at least six distinct kinds in the scored
  span, and under each counted act some channel of her body changed within
  1.5 s by more than max(1, bar) times the larger of 10 deg and that channel's
  own act-free 95th percentile;
- no kind started twice in a row.

It does not prove that she keeps no lasting change after an act: the `pair`
line is printed, not judged (version 7, amendment 8), and the visual review
is the check.

It does not prove what the body did: an act counts when the body moved more
than her idle does, whatever moved and however it looked. A motionless act is
counted in at most about 5 % of its spans by construction. The threshold an
act must pass is the larger of 10 deg and the channel's own idle range, times
max(1, bar), so a head-led act must exceed her own idle head range: a 12 deg
nod reached in 1 s counts on 2 of 13 acts of Chisa seed 1, 0 of 11 of Ellen
seed 2, 2 of 8 of Chisa seed 3 and 4 of 13 of Ellen seed 1, while a 20 deg nod
in the product's zone-out envelope counts on every act (second review). The
10 deg floor is a convention, the goal-2 gaze-order rule's event threshold
(`gaze-order.ts` `CRITERION_DEG`), not a measured visibility threshold. A
change made over more than about 3 s counts only the part made within 1.5 s;
a wider window was measured to count an 8 deg drift and to lose product-shaped
nods on Ellen. Acts are identified only from the scheduler's reports, so an
act the body plays without a report is never judged, and a repeat under
another kind is not seen; a behaviour still open at the trace's end is not
judged. `no-repeat` judges only a kind started twice in a row; longer repeated
blocks (A B A B) are printed, and the visual review alone enforces "no
repeated cycle".

Under `qa-neutral-day` (`body: true` since rules amendment 9) ten kinds are
drawable while she stands (look-around, check-in, peer, zone-out, stretch,
yawn, sigh, shoulder-roll, arm-swing, shift-stance; clasp-hands on a rig whose
arms reach its anchor, which Chisa's and Ellen's do not, and hair-touch on a rig
with the `hairTouch` capability, which Chisa has and Ellen and Vivian do not),
plus, since the idle variance plan's slice S2c, its kinds (hand-inspect,
side-bend, neck-stretch, shake-out, look-up, outfit-look, shoulder-look,
fly-follow, head-shake, eye-rub, cheek-scratch, lip-tap, thigh-drum, since
S3 nape-scratch and head-rub, since S4a hand-rub, hand-wring and
thumb-twiddle, since S4b clap, push-stretch and wrist-glance, and since S5a
to S5d the held postures clasp-hold, contrapposto, hands-on-hips and hands-behind) on a rig whose
`selfTouch`, `hands`, `handInspect` and `wristGlance` capabilities allow them. Once she has
settled after 120 s, six of the older kinds stay drawable (look-around,
check-in, zone-out, yawn, sigh, shift-stance) and four of the new ones
(neck-stretch, look-up, fly-follow, head-shake). Nod-off and sway weigh 0, and
so does heel-rock at its valence of 0. On a body host the draw prefers kinds not
started in the last 300 s. The scheduler alone, under the QA drive for 610 s on
10,000 seeds, drew six distinct kinds that start in the scored span and end in
48.2 % of runs (idle unit I and its review, before clasp-hands and the plan's
kinds were drawn); a head-only drive read 13.0 %. About half of correct runs
therefore failed the line by the draw alone then.

No line judges lasting state after an act (the arm hang, a foot left turned,
the stance) since `pair` left the verdict. The visual review must check that
she returns after each counted act, on the following intervals the report
prints in its review list.

As printed, `pair` would see a lasting hips or root change larger than its
tolerance on one interval or pooled, whatever the other intervals hold, a foot or toe joint
off its place, a weight shift out of step with the companion's, and a schedule
further behind than the delay bound (not judged, so not PASS). It does not
see a leg pose that reaches the same foot position (the leg bones are printed
only), a delay that grows faster than 0.6 s per s during one act while the
total stays under the bound, a delay that decreases after an interval without
a weight shift, or a lasting hips change under its tolerance, which grows as
the interval shortens. On her runs it also reads the hips' heading, carried in
the root yaw, as a difference, so it fails the product as designed; that is
why it is not judged. Natural's breath, head and gaze keep state after an
activity by design and are printed, not judged.

Measured detection (versions 5 and 6, unit M2 rules amendments 4, 6 and 7; `distinct-acts` is the same in both). Each
perturbation was added inside every judged act of a recorded tip run (copies
of Chisa `idle-drive` seed 1 and Ellen seed 2, 600 s), and the act-free
windows were left as recorded. Neither run counts any act unperturbed.

| Perturbation inside every judged act | Chisa s1 | Ellen s2 |
| --- | --- | --- |
| toe twitch 0.1 or 0.25 deg for 0.2 s | 0 of 13 | 0 of 11 |
| spine yaw drift to 8 deg and back over the act | 0 of 13 | 0 of 11 |
| extra breath only: a 2 deg sine at a 3.5 s period, in phase on the trunk, shoulders and upper arms (second review, B1) | 0 of 13 | 0 of 11 |
| trunk, shoulder and upper-arm motion doubled, relative to the act's first frame (this doubles arm movement, not breath) | 1 of 13 | 2 of 11 |
| head pitch 20 deg, ramped over 30 % of the act and held | 12 of 13 | 6 of 11 |
| head pitch 12 deg, reached in 1 s and held (second review, N3) | 2 of 13 | 0 of 11 |
| head pitch 20 deg, reached in 1 s and held | 13 of 13 | 11 of 11 |
| head pitch 20 deg in the product's zone-out envelope: 1.5 s up, held, 0.6 s down (second review, N2) | 13 of 13 | 11 of 11 |
| spine yaw 30 deg, ramped over 30 % of the act and held | 12 of 13 | 10 of 11 |
| spine yaw 30 deg, reached in 1 s and held | 13 of 13 | 11 of 11 |
| wrist 30 deg, held | 13 of 13 | 11 of 11 |
| hand to hair, upper arm 15 and forearm 30 deg, or 60 and 100 deg | 13 of 13 | 11 of 11 |
| toe 30 deg, held | 13 of 13 | 11 of 11 |
| spine yaw drift to 30 deg and back over the act | 4 of 13 | 6 of 11 |
| the companion's body under the run's markers (no act) | 1 of 13 | 0 of 11 |

Three rows differ from what the cases expected:

- The ramped nod and spine turn miss on zone-outs of 15 to 18 s, where the
  ramp takes about 5 s, so the movement changes less than 10 deg within 1.5 s.
- On Ellen they also miss on two 8.5 s acts. There a 2.6 s ramp gives about
  17.6 deg within 1.5 s, while her own head moves about 17 deg in 95 % of her
  act-free windows that long.
- Doubling counts where her own chest or arm already moved 6 to 11 deg within
  1.5 s under the act, so the doubled movement passes 10 deg.

So a slow head sink, such as a zone-out or nod-off that sinks 20 deg over 5
s, is not counted. The visual review covers it.

A PASS alone is NOT accepted for the idle criterion (C001). It must be read
with a visual review, from the report's act timeline, on both rigs and seeds 1
to 3, that covers every counted `look-around` and `peer` span (the criterion's
look-arounds and peeks), whether the count of six depends on them, every
consecutive pair of counted acts, and every repeated block the report prints.
The review is the owner's, or an independent reviewer's from rendered captures via
`qa:display`; a reviewer-only pass is recorded as passed subject to the owner's
confirmation.

Contact skate (`skateContactPeak`, `stage-walk-skate`) has two stated limits:
a row's `mode` is the mode at publish time while its peak covers the previous
100 ms, so a skate burst in the last 100 ms of a stop whose window publishes
`idle` can be dropped; and nothing is proven on a rendered app, because the
peak is proven by headless unit tests only.

`rest`'s `doze-head` reads NOT-EXERCISED, so C004 cannot pass until it has a
scored rule. The third review's rule fails correct onset dozes on seed 3 of
both rigs, because its peak bar is the seed's standing-baseline head pitch. A
sound rule needs a peak bar tied to the doze itself (for example relative to
the away pose), not to the seed's standing head pitch; an onset clause scored
against mid-sink entries; a rate limit that admits 4f's nod sizes at its sink
durations; and scoring on seeds 1 to 3 of both rigs.
